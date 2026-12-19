using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Runtime.DenvBridge;

/// <summary>
/// Extracts Denv Unified Node Bus <see cref="DenvSessionArtifactDto"/> deliverables (PR URLs,
/// Live Preview URLs, Canvas refs, explicit artifact markers, and Repo Wiki snapshots) from
/// completed native Tinadec mode and external CLI session outputs.
/// Strictly emits only canonical <see cref="DenvSessionArtifactKinds"/> wire values
/// (<c>pr</c>, <c>file</c>, <c>diff</c>, <c>image</c>, <c>canvas_ref</c>) compatible with
/// TinadecDenv's <c>SessionArtifactPayload</c> validator and Doc 08 auto-backfill hooks.
/// </summary>
public static partial class DenvSessionArtifactExtractor
{
    private const int MaxArtifactsPerRun = 12;

    private static readonly HashSet<string> ValidKinds = new(StringComparer.Ordinal)
    {
        DenvSessionArtifactKinds.Diff,
        DenvSessionArtifactKinds.File,
        DenvSessionArtifactKinds.Image,
        DenvSessionArtifactKinds.PullRequest,
        DenvSessionArtifactKinds.CanvasRef
    };

    /// <summary>
    /// Extracts deduplicated artifacts from run output, tool output, and optional prompt context.
    /// </summary>
    public static IReadOnlyList<DenvSessionArtifactDto> Extract(
        string? outputText,
        string? toolOutputText = null,
        string? dispatchId = null,
        string? promptContext = null)
    {
        var results = new List<DenvSessionArtifactDto>();
        var seenUris = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        var combined = BuildCombinedText(outputText, toolOutputText);
        if (!string.IsNullOrWhiteSpace(combined))
        {
            ExtractExplicitMarkers(combined, results, seenUris);
            ExtractPullRequestUrls(combined, results, seenUris);
            ExtractLivePreviewUrls(combined, results, seenUris);
            ExtractCanvasRefs(combined, results, seenUris);
        }

        TryAppendRepoWikiSnapshot(outputText, promptContext, dispatchId, results, seenUris);
        return results;
    }

    private static string BuildCombinedText(string? outputText, string? toolOutputText)
    {
        if (string.IsNullOrWhiteSpace(outputText))
            return toolOutputText ?? string.Empty;
        if (string.IsNullOrWhiteSpace(toolOutputText))
            return outputText;
        return string.Concat(outputText, "\n", toolOutputText);
    }

    private static void ExtractExplicitMarkers(
        string text,
        List<DenvSessionArtifactDto> results,
        HashSet<string> seenUris)
    {
        foreach (Match match in ExplicitArtifactMarkerRegex().Matches(text))
        {
            if (results.Count >= MaxArtifactsPerRun) return;
            var body = match.Groups["attrs"].Value;
            var rawKind = ExtractAttribute(body, "kind")?.Trim().ToLowerInvariant() ?? DenvSessionArtifactKinds.File;
            var title = ExtractAttribute(body, "title")?.Trim() ?? string.Empty;
            var uri = CleanUri(ExtractAttribute(body, "uri") ?? ExtractAttribute(body, "url") ?? ExtractAttribute(body, "preview_url"));
            if (string.IsNullOrWhiteSpace(uri) || !seenUris.Add(uri))
                continue;

            var isPreview = string.Equals(rawKind, "preview", StringComparison.OrdinalIgnoreCase)
                || (!string.IsNullOrWhiteSpace(title) && title.Contains("preview", StringComparison.OrdinalIgnoreCase));

            var wireKind = ValidKinds.Contains(rawKind) ? rawKind : DenvSessionArtifactKinds.File;
            if (string.IsNullOrWhiteSpace(title))
            {
                title = isPreview
                    ? "Live Preview"
                    : wireKind == DenvSessionArtifactKinds.PullRequest
                        ? "Pull Request"
                        : "Artifact";
            }

            JsonElement meta = isPreview
                ? JsonSerializer.SerializeToElement(new
                {
                    preview_url = uri,
                    source = "explicit_marker",
                    original_kind = rawKind
                })
                : JsonSerializer.SerializeToElement(new
                {
                    source = "explicit_marker",
                    original_kind = rawKind
                });

            results.Add(new DenvSessionArtifactDto
            {
                ArtifactId = MakeArtifactId(isPreview ? "preview" : wireKind, uri),
                Kind = wireKind,
                Title = title,
                UriOrBlobId = uri,
                Meta = meta
            });
        }
    }

    private static void ExtractPullRequestUrls(
        string text,
        List<DenvSessionArtifactDto> results,
        HashSet<string> seenUris)
    {
        foreach (Match match in ExplicitPrLabelRegex().Matches(text))
        {
            if (results.Count >= MaxArtifactsPerRun) return;
            var url = CleanUri(match.Groups["url"].Value);
            if (!IsHttpUrl(url) || !seenUris.Add(url)) continue;

            results.Add(new DenvSessionArtifactDto
            {
                ArtifactId = MakeArtifactId("pr", url),
                Kind = DenvSessionArtifactKinds.PullRequest,
                Title = FormatPrTitle(url),
                UriOrBlobId = url,
                Meta = JsonSerializer.SerializeToElement(new { source = "auto_extracted" })
            });
        }

        foreach (Match match in KnownPrUrlRegex().Matches(text))
        {
            if (results.Count >= MaxArtifactsPerRun) return;
            var url = CleanUri(match.Value);
            if (!IsHttpUrl(url) || !seenUris.Add(url)) continue;

            results.Add(new DenvSessionArtifactDto
            {
                ArtifactId = MakeArtifactId("pr", url),
                Kind = DenvSessionArtifactKinds.PullRequest,
                Title = FormatPrTitle(url),
                UriOrBlobId = url,
                Meta = JsonSerializer.SerializeToElement(new { source = "auto_extracted" })
            });
        }
    }

    private static void ExtractLivePreviewUrls(
        string text,
        List<DenvSessionArtifactDto> results,
        HashSet<string> seenUris)
    {
        foreach (Match match in ExplicitPreviewLabelRegex().Matches(text))
        {
            if (results.Count >= MaxArtifactsPerRun) return;
            var url = CleanUri(match.Groups["url"].Value);
            if (!IsHttpUrl(url) || !seenUris.Add(url)) continue;

            AddPreviewArtifact(url, "explicit_label", results);
        }

        foreach (Match match in KnownPreviewHostUrlRegex().Matches(text))
        {
            if (results.Count >= MaxArtifactsPerRun) return;
            var url = CleanUri(match.Value);
            if (!IsHttpUrl(url) || !seenUris.Add(url)) continue;

            AddPreviewArtifact(url, "known_preview_host", results);
        }
    }

    private static void AddPreviewArtifact(string url, string source, List<DenvSessionArtifactDto> results)
    {
        results.Add(new DenvSessionArtifactDto
        {
            ArtifactId = MakeArtifactId("preview", url),
            Kind = DenvSessionArtifactKinds.File,
            Title = "Live Preview",
            UriOrBlobId = url,
            Meta = JsonSerializer.SerializeToElement(new
            {
                preview_url = url,
                source
            })
        });
    }

    private static void ExtractCanvasRefs(
        string text,
        List<DenvSessionArtifactDto> results,
        HashSet<string> seenUris)
    {
        foreach (Match match in CanvasRefRegex().Matches(text))
        {
            if (results.Count >= MaxArtifactsPerRun) return;
            var uri = CleanUri(match.Groups["uri"].Value);
            if (string.IsNullOrWhiteSpace(uri) || !seenUris.Add(uri)) continue;

            results.Add(new DenvSessionArtifactDto
            {
                ArtifactId = MakeArtifactId("canvas", uri),
                Kind = DenvSessionArtifactKinds.CanvasRef,
                Title = "Canvas Board",
                UriOrBlobId = uri,
                Meta = JsonSerializer.SerializeToElement(new { source = "auto_extracted" })
            });
        }
    }

    private static void TryAppendRepoWikiSnapshot(
        string? outputText,
        string? promptContext,
        string? dispatchId,
        List<DenvSessionArtifactDto> results,
        HashSet<string> seenUris)
    {
        if (results.Count >= MaxArtifactsPerRun || string.IsNullOrWhiteSpace(outputText))
            return;

        var looksLikeWikiPrompt = !string.IsNullOrWhiteSpace(promptContext)
            && (promptContext.Contains("Repo Wiki", StringComparison.OrdinalIgnoreCase)
                || promptContext.Contains("Architecture & Directory Map", StringComparison.OrdinalIgnoreCase));
        var looksLikeWikiOutput = outputText.Contains("# Repo Wiki", StringComparison.OrdinalIgnoreCase)
            || outputText.Contains("## Architecture & Directory Map", StringComparison.OrdinalIgnoreCase);

        if (!looksLikeWikiPrompt && !looksLikeWikiOutput)
            return;

        var safeKey = string.IsNullOrWhiteSpace(dispatchId)
            ? MakeShortHash(outputText)
            : dispatchId.Trim();
        var uri = $"wiki://{safeKey}";
        if (!seenUris.Add(uri))
            return;

        var excerpt = outputText.Trim();
        if (excerpt.Length > 1200)
            excerpt = excerpt[..1200] + "...";

        results.Add(new DenvSessionArtifactDto
        {
            ArtifactId = MakeArtifactId("wiki", uri),
            Kind = DenvSessionArtifactKinds.File,
            Title = "Repo Wiki Snapshot",
            UriOrBlobId = uri,
            Meta = JsonSerializer.SerializeToElement(new
            {
                artifact_role = "repo_wiki",
                source = "auto_extracted",
                excerpt
            })
        });
    }

    private static string? ExtractAttribute(string attrs, string name)
    {
        var pattern = $@"\b{Regex.Escape(name)}\s*=\s*(?:""(?<v>[^""]*)""|'(?<v>[^']*)')";
        var m = Regex.Match(attrs, pattern, RegexOptions.IgnoreCase);
        return m.Success ? m.Groups["v"].Value : null;
    }

    private static string CleanUri(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return string.Empty;
        var trimmed = raw.Trim();
        while (trimmed.Length > 0 && trimmed[^1] is ')' or ']' or '}' or '.' or ',' or ';' or '`' or '"' or '\'' or '>')
        {
            trimmed = trimmed[..^1];
        }
        return trimmed.Trim();
    }

    private static bool IsHttpUrl(string value)
    {
        return Uri.TryCreate(value, UriKind.Absolute, out var uri)
            && (string.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase)
                || string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
            && !string.IsNullOrWhiteSpace(uri.Host);
    }

    private static string FormatPrTitle(string url)
    {
        var m = PrNumberRegex().Match(url);
        return m.Success ? $"PR #{m.Groups["num"].Value}" : "Pull Request";
    }

    private static string MakeArtifactId(string prefix, string key) => $"art_{prefix}_{MakeShortHash(key)}";

    private static string MakeShortHash(string input)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(input));
        return Convert.ToHexString(bytes, 0, 5).ToLowerInvariant();
    }

    [GeneratedRegex(@"<!--\s*denv:artifact\s+(?<attrs>[^>]+?)\s*-->", RegexOptions.IgnoreCase | RegexOptions.Singleline)]
    private static partial Regex ExplicitArtifactMarkerRegex();

    [GeneratedRegex(@"(?:^|\s)(?:pr_url|pr\s+url|pull\s+request\s+url)\s*[:=]\s*(?<url>https?://[^\s\)\]`""'<>]+)", RegexOptions.IgnoreCase | RegexOptions.Multiline)]
    private static partial Regex ExplicitPrLabelRegex();

    [GeneratedRegex(@"https?://(?:github\.com/[^\s/]+/[^\s/]+/pull/\d+|cnb\.cool/[^\s]+/-/pulls/\d+|gitlab\.com/[^\s]+/-/merge_requests/\d+|gitee\.com/[^\s/]+/[^\s/]+/pulls/\d+)(?:[^\s\)\]`""'<>]*)", RegexOptions.IgnoreCase)]
    private static partial Regex KnownPrUrlRegex();

    [GeneratedRegex(@"(?:^|\s)(?:preview_url|preview\s+url|live\s+preview(?:\s+url)?)\s*[:=]\s*(?<url>https?://[^\s\)\]`""'<>]+)", RegexOptions.IgnoreCase | RegexOptions.Multiline)]
    private static partial Regex ExplicitPreviewLabelRegex();

    [GeneratedRegex(@"https?://[a-z0-9][a-z0-9.-]*\.(?:trycloudflare\.com|ts\.net|vercel\.app|netlify\.app|pages\.dev|ngrok-free\.app|ngrok\.io)(?::\d+)?(?:/[^\s\)\]`""'<>]*)?", RegexOptions.IgnoreCase)]
    private static partial Regex KnownPreviewHostUrlRegex();

    [GeneratedRegex(@"(?:canvas_ref\s*[:=]\s*(?<uri>[^\s\)\]`""'<>]+)|(?<uri>canvas://[a-z0-9._:/-]+))", RegexOptions.IgnoreCase)]
    private static partial Regex CanvasRefRegex();

    [GeneratedRegex(@"/(?:pull|pulls|merge_requests)/(?<num>\d+)\b", RegexOptions.IgnoreCase)]
    private static partial Regex PrNumberRegex();
}
