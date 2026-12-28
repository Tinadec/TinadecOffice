using Microsoft.Extensions.DependencyModel;
using NetArchTest.Rules;
using System.Reflection;

namespace TinadecCore.Architecture.Tests;

public sealed class ArchitectureTests
{
    private static readonly Assembly ContractsAssembly = typeof(Contracts.Dtos.HealthResponseDto).Assembly;
    private static readonly Assembly AbstractionsAssembly = typeof(Abstractions.ITinadecCoreBuilder).Assembly;
    private static readonly Assembly PersistenceAssembly = typeof(Persistence.ServiceCollectionExtensions).Assembly;
    private static readonly Assembly VectorStoreAssembly = typeof(VectorStore.VectorStoreModuleRegistrar).Assembly;
    private static readonly Assembly StrategiesAssembly = typeof(Strategies.ContextBudget).Assembly;
    private static readonly Assembly DmaEAAssembly = typeof(DmaEA.DmaEAModuleRegistrar).Assembly;
    private static readonly Assembly ModelsAssembly = typeof(Models.ModelsModuleRegistrar).Assembly;
    private static readonly Assembly ContextAssembly = typeof(Context.ContextModuleRegistrar).Assembly;
    private static readonly Assembly PromptsAssembly = typeof(Prompts.PromptsModuleRegistrar).Assembly;
    private static readonly Assembly MemoryAssembly = typeof(Memory.MemoryModuleRegistrar).Assembly;
    private static readonly Assembly SkillsAssembly = typeof(Skills.SkillsModuleRegistrar).Assembly;
    private static readonly Assembly LoopGuardAssembly = typeof(LoopGuard.LoopGuardModuleRegistrar).Assembly;
    private static readonly Assembly LifecycleAssembly = typeof(Lifecycle.LifecycleModuleRegistrar).Assembly;
    private static readonly Assembly GovernanceAssembly = typeof(Governance.GovernanceModuleRegistrar).Assembly;
    private static readonly Assembly TinaChatAssembly = typeof(TinaChat.TinaChatModuleRegistrar).Assembly;
    private static readonly Assembly RuntimeAssembly = typeof(Runtime.TinadecCoreBuilder).Assembly;
    private static readonly Assembly AspNetCoreAssembly = typeof(TinadecCore.AspNetCore.TinadecCoreHttpExtensions).Assembly;
    private static readonly Assembly ApiAssembly = typeof(Program).Assembly;

    private static readonly Assembly[] AllModuleAssemblies =
    [
        ContractsAssembly, AbstractionsAssembly, PersistenceAssembly, VectorStoreAssembly, StrategiesAssembly,
        DmaEAAssembly, ModelsAssembly, ContextAssembly, PromptsAssembly,
        MemoryAssembly, SkillsAssembly, LoopGuardAssembly, LifecycleAssembly, GovernanceAssembly,
        TinaChatAssembly, typeof(ExternalIm.ExternalImModuleRegistrar).Assembly, RuntimeAssembly, AspNetCoreAssembly, ApiAssembly,
        typeof(Tenancy.TenancyModuleRegistrar).Assembly, typeof(AgentConfiguration.AgentConfigurationModuleRegistrar).Assembly,
        typeof(AgentGraph.AgentGraphModuleRegistrar).Assembly, typeof(Tools.ToolsModuleRegistrar).Assembly,
        typeof(Companion.CompanionModuleRegistrar).Assembly, typeof(ExternalIm.ExternalImModuleRegistrar).Assembly, typeof(Exploration.ExplorationModuleRegistrar).Assembly,
        typeof(Peers.PeersModuleRegistrar).Assembly, typeof(AcpServer.AcpHostRunner).Assembly,
        typeof(Storage.Migrations.Sqlite.ActionApprovalNonce).Assembly, typeof(Storage.Migrations.PostgreSql.ActionApprovalNonce).Assembly
    ];

    // TinadecCore.AspNetCore is intentionally excluded: it is the second
    // ASP.NET-allowed host assembly alongside Api.
    private static readonly Assembly[] NonApiModuleAssemblies =
    [
        ContractsAssembly, AbstractionsAssembly, PersistenceAssembly, VectorStoreAssembly, StrategiesAssembly,
        DmaEAAssembly, ModelsAssembly, ContextAssembly, PromptsAssembly,
        MemoryAssembly, SkillsAssembly, LoopGuardAssembly, LifecycleAssembly, GovernanceAssembly,
        TinaChatAssembly, typeof(ExternalIm.ExternalImModuleRegistrar).Assembly, RuntimeAssembly
    ];

    [Fact]
    public void ContractsDoesNotDependOnAspNetOrFSharp()
    {
        var result = Types.InAssembly(ContractsAssembly)
            .Should().NotHaveDependencyOn("Microsoft.AspNetCore")
            .And().NotHaveDependencyOn("FSharp.Core")
            .GetResult();

        Assert.True(result.IsSuccessful, FormatFailures(result));
    }

    [Fact]
    public void OnlyHostProjectsUseAspNetCore()
    {
        // The API project should reference ASP.NET Core.
        var apiResult = Types.InAssembly(ApiAssembly)
            .That().ResideInNamespace("TinadecCore.Api")
            .Should().HaveDependencyOn("Microsoft.AspNetCore")
            .GetResult();

        Assert.True(apiResult.IsSuccessful, FormatFailures(apiResult));

        // No non-host module should reference Microsoft.AspNetCore.
        // (AspNetCoreAssembly is the other allowed host assembly and is
        // deliberately not part of NonApiModuleAssemblies.)
        foreach (var asm in NonApiModuleAssemblies)
        {
            var result = Types.InAssembly(asm)
                .Should().NotHaveDependencyOn("Microsoft.AspNetCore")
                .GetResult();
            Assert.True(result.IsSuccessful, $"{asm.GetName().Name} should not depend on ASP.NET Core.\n{FormatFailures(result)}");
        }
    }

    [Fact]
    public void ModulesDoNotReferenceEachOtherDirectly()
    {
        var businessModules = new[]
        {
            ("DmaEA", DmaEAAssembly),
            ("Models", ModelsAssembly),
            ("Context", ContextAssembly),
            ("Prompts", PromptsAssembly),
            ("Memory", MemoryAssembly),
            ("Skills", SkillsAssembly),
            ("LoopGuard", LoopGuardAssembly),
            ("Lifecycle", LifecycleAssembly),
            ("Governance", GovernanceAssembly),
            ("TinaChat", TinaChatAssembly),
            ("ExternalIm", typeof(ExternalIm.ExternalImModuleRegistrar).Assembly),
        };

        foreach (var (name, asm) in businessModules)
        {
            foreach (var (siblingName, siblingAsm) in businessModules)
            {
                if (name == siblingName) continue;
                var result = Types.InAssembly(asm)
                    .Should().NotHaveDependencyOn(siblingAsm.GetName().Name)
                    .GetResult();
                Assert.True(result.IsSuccessful,
                    $"{name} should not depend on {siblingName}.\n{FormatFailures(result)}");
            }
        }
    }

    [Fact]
    public void CoreModulesDoNotReferenceGateway_Desktop_TinadecTools()
    {
        string[] forbidden = ["TinadecGateway", "TinadecTools", "desktop"];
        foreach (var assembly in AllModuleAssemblies)
            Assert.DoesNotContain(assembly.GetReferencedAssemblies(), reference => forbidden.Any(name =>
                reference.Name == name || reference.Name!.StartsWith(name + ".", StringComparison.Ordinal)));
    }

    [Fact]
    public void ContractsDoesNotDependOnExtensionsAI()
    {
        var result = Types.InAssembly(ContractsAssembly)
            .Should().NotHaveDependencyOn("Microsoft.Extensions.AI")
            .GetResult();

        Assert.True(result.IsSuccessful, FormatFailures(result));
    }

    [Fact]
    public void NoModuleReferencesMicrosoftAgentsAIAssemblies()
    {
        const string forbidden = "Microsoft.Agents.AI";
        Assert.DoesNotContain(DependencyContext.Default!.RuntimeLibraries, library => library.Name.StartsWith(forbidden, StringComparison.Ordinal));
        var unexpected = AllModuleAssemblies
            .SelectMany(assembly => assembly.GetReferencedAssemblies()
                .Where(reference => reference.Name?.StartsWith(forbidden, StringComparison.Ordinal) == true)
                .Select(reference => $"{assembly.GetName().Name} -> {reference.Name}"))
            .ToArray();

        Assert.Empty(unexpected);
    }

    [Fact]
    public void NoModuleTypeDependsOnMicrosoftAgentsAI()
    {
        var result = Types.InAssemblies(AllModuleAssemblies)
            .Should().NotHaveDependencyOn("Microsoft.Agents.AI")
            .GetResult();
        Assert.True(result.IsSuccessful, FormatFailures(result));
    }

    [Fact]
    public void PersistenceDoesNotDependOnBusinessModulesOrApi()
    {
        var forbidden = new[]
        {
            "TinadecCore.DmaEA",
            "TinadecCore.Models",
            "TinadecCore.Context",
            "TinadecCore.Prompts",
            "TinadecCore.Memory",
            "TinadecCore.Skills",
            "TinadecCore.LoopGuard",
            "TinadecCore.Lifecycle",
            "TinadecCore.Governance",
            "TinadecCore.Runtime",
            "TinadecCore.AspNetCore",
            "TinadecCore.Api",
            "TinadecGateway",
            "TinadecTools"
        };

        foreach (var dep in forbidden)
        {
            var result = Types.InAssembly(PersistenceAssembly)
                .Should().NotHaveDependencyOn(dep)
                .GetResult();
            Assert.True(result.IsSuccessful,
                $"Persistence should not depend on {dep}.\n{FormatFailures(result)}");
        }
    }

    [Fact]
    public void VectorStoreDependsOnlyOnFoundationCapabilities()
    {
        var forbidden = new[]
        {
            "TinadecCore.Models", "TinadecCore.Context", "TinadecCore.Memory", "TinadecCore.Runtime", "TinadecCore.AspNetCore", "TinadecCore.Api"
        };

        foreach (var dep in forbidden)
        {
            var result = Types.InAssembly(VectorStoreAssembly).Should().NotHaveDependencyOn(dep).GetResult();
            Assert.True(result.IsSuccessful, $"VectorStore should not depend on {dep}.\n{FormatFailures(result)}");
        }
    }

    [Fact]
    public void SharedStorageModelsDoNotDependOnPostgreSqlTypes()
    {
        foreach (var assembly in new[] { MemoryAssembly, LifecycleAssembly })
        {
            var result = Types.InAssembly(assembly)
                .Should().NotHaveDependencyOn("Npgsql")
                .GetResult();
            Assert.True(result.IsSuccessful,
                $"{assembly.GetName().Name} should retain provider-neutral shared entity mappings.\n{FormatFailures(result)}");
        }
    }

    [Fact]
    public void ContractsDoesNotDependOnEfCoreOrDatabaseProviders()
    {
        var result = Types.InAssembly(ContractsAssembly)
            .Should().NotHaveDependencyOn("Microsoft.EntityFrameworkCore")
            .And().NotHaveDependencyOn("Microsoft.Data.Sqlite")
            .And().NotHaveDependencyOn("Npgsql")
            .GetResult();

        Assert.True(result.IsSuccessful, FormatFailures(result));
    }

    [Fact]
    public void EventEnvelopeDoesNotExposeProviderOrFSharpTypes()
    {
        var eventEnvelopeType = typeof(Contracts.Events.EventEnvelope);
        var properties = eventEnvelopeType.GetProperties();

        foreach (var prop in properties)
        {
            var propType = prop.PropertyType;
            Assert.False(propType.Namespace?.StartsWith("Microsoft.Extensions.AI"),
                $"EventEnvelope.{prop.Name} exposes a model client type {propType.FullName}");
            Assert.False(propType.Namespace?.StartsWith("FSharp"),
                $"EventEnvelope.{prop.Name} exposes F# type {propType.FullName}");
        }
    }

    private static string FormatFailures(TestResult result) =>
        result.IsSuccessful ? "" : string.Join("\n", result.FailingTypeNames);
}
