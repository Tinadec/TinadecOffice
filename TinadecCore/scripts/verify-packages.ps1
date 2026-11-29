[CmdletBinding()]
param(
    [string]$PackageVersion = "0.1.0-preview.1",
    [string]$Configuration = "Release",
    [string]$PackageSource,
    [switch]$SkipPack
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
if (-not $PackageSource) {
    $PackageSource = Join-Path $root "artifacts/packages"
}

Push-Location $root
try {
    # The Android SDK exports Version / Ice-Version into the environment on some machines.
    Remove-Item Env:Version, Env:Ice-Version -ErrorAction SilentlyContinue

    if (-not $SkipPack) {
        dotnet pack TinadecCore.slnx -c $Configuration -p:Version=$PackageVersion
        if ($LASTEXITCODE -ne 0) {
            throw "dotnet pack failed with exit code $LASTEXITCODE."
        }
    }

    $source = (Resolve-Path -LiteralPath $PackageSource).Path
    $packages = @(Get-ChildItem -LiteralPath $source -Filter "TinadecCore.*.$PackageVersion.nupkg")
    $packable = @(Get-ChildItem -Path "$root/*/*.*proj" -File |
        Where-Object { (Get-Content -LiteralPath $_.FullName -Raw) -match '<IsPackable>\s*true\s*</IsPackable>' })

    if ($packages.Count -ne $packable.Count) {
        throw "Expected $($packable.Count) packable projects but found $($packages.Count) packages for version $PackageVersion in $source."
    }

    $required = @(
        "TinadecCore.Contracts",
        "TinadecCore.Abstractions",
        "TinadecCore.Runtime",
        "TinadecCore.AspNetCore"
    )
    foreach ($id in $required) {
        $path = Join-Path $source "$id.$PackageVersion.nupkg"
        if (-not (Test-Path -LiteralPath $path)) {
            throw "Missing public package $id $PackageVersion."
        }
        $symbols = Join-Path $source "$id.$PackageVersion.snupkg"
        if (-not (Test-Path -LiteralPath $symbols)) {
            throw "Missing symbol package $id $PackageVersion.snupkg."
        }
    }

    $consumer = [IO.Directory]::CreateTempSubdirectory('tinadec-consumer-').FullName
    # Restore into a private package directory. The user's global cache would otherwise serve
    # an older build of the same version after a local re-pack, and the check would pass on
    # bits that are not in $source.
    $previousPackages = $env:NUGET_PACKAGES
    $env:NUGET_PACKAGES = Join-Path $consumer "nuget-packages"
    try {
        dotnet new web -f net11.0 -o $consumer --no-restore | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "dotnet new web failed with exit code $LASTEXITCODE."
        }

        # Build the README quick start, not the template's Hello World: the point of this
        # consumer is that AddTinadecCore() composes from packages alone. In particular the
        # runtime baseline is only available from the embedded copy here, because NuGet does
        # not copy contentFiles from a transitive package.
        @'
using TinadecCore.AspNetCore;
using TinadecCore.Persistence;
using TinadecCore.Runtime;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddTinadecPersistence(
    builder.Configuration, builder.Environment.ContentRootPath);
builder.Services.AddTinadecCore();
builder.Services.AddTinadecCoreHttp();

var app = builder.Build();
app.UseTinadecCoreExceptionHandler();
app.MapTinadecCore();
app.Run();
'@ | Set-Content -LiteralPath (Join-Path $consumer "Program.cs") -Encoding UTF8

        # The project gets the reference directly instead of through `dotnet add package
        # --source`: that command restores against the named source only, which cannot resolve
        # the transitive graph from an empty private cache. The feed list belongs in
        # nuget.config, where the local source complements nuget.org instead of replacing it.
        $project = Get-ChildItem -LiteralPath $consumer -Filter *.csproj | Select-Object -First 1
        [xml]$projectXml = Get-Content -LiteralPath $project.FullName
        $itemGroup = $projectXml.CreateElement("ItemGroup")
        $reference = $projectXml.CreateElement("PackageReference")
        $reference.SetAttribute("Include", "TinadecCore.AspNetCore")
        $reference.SetAttribute("Version", $PackageVersion)
        $itemGroup.AppendChild($reference) | Out-Null
        $projectXml.Project.AppendChild($itemGroup) | Out-Null
        $projectXml.Save($project.FullName)
        $escapedSource = [System.Security.SecurityElement]::Escape($source)
        @"
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <clear />
    <add key="local" value="$escapedSource" />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
  </packageSources>
</configuration>
"@ | Set-Content -LiteralPath (Join-Path $consumer "nuget.config") -Encoding UTF8

        Push-Location $consumer
        try {
            dotnet restore
            if ($LASTEXITCODE -ne 0) {
                throw "The consumer restore failed with exit code $LASTEXITCODE."
            }

            dotnet build -c $Configuration --no-restore
            if ($LASTEXITCODE -ne 0) {
                throw "The consumer build failed with exit code $LASTEXITCODE."
            }
        }
        finally {
            Pop-Location
        }

        $appHost = Join-Path $consumer "bin/$Configuration/net11.0/$($project.BaseName)"
        if ($IsWindows) { $appHost += ".exe" }
        $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
        $listener.Start()
        try { $port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port } finally { $listener.Stop() }
        $stdout = Join-Path $consumer "consumer.out"
        $stderr = Join-Path $consumer "consumer.err"
        $window = if ($IsWindows) { @{ WindowStyle = 'Hidden' } } else { @{} }
        $process = Start-Process @window -FilePath $appHost -ArgumentList @("--urls", "http://127.0.0.1:$port") `
            -WorkingDirectory $consumer -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
        try {
            $healthy = $false
            for ($attempt = 0; $attempt -lt 240; $attempt++) {
                Start-Sleep -Milliseconds 500
                if ($process.HasExited) { break }
                try {
                    $response = Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/v1/health" -TimeoutSec 3 -UseBasicParsing
                    if ($response.StatusCode -eq 200 -and $response.Content -match '"status":"ok"') { $healthy = $true; break }
                }
                catch { }
            }
            if (-not $healthy) {
                $cause = if (Test-Path -LiteralPath $stderr) { (Get-Content -LiteralPath $stderr -Tail 30) -join [Environment]::NewLine } else { "" }
                throw "The packaged consumer did not answer /api/v1/health. Exited=$($process.HasExited).`n$cause"
            }
        }
        finally {
            if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }
        }
    }
    finally {
        $env:NUGET_PACKAGES = $previousPackages
        $temp = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path.TrimEnd([IO.Path]::DirectorySeparatorChar)
        if ((Split-Path -Parent (Resolve-Path -LiteralPath $consumer).Path) -ne $temp) { throw "Unexpected consumer path: $consumer" }
        Remove-Item -LiteralPath $consumer -Recurse -Force
    }

    Write-Host "Package graph verified: $($packages.Count) packages for $PackageVersion; clean consumer built and answered /api/v1/health."
}
finally {
    Pop-Location
}
