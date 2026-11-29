namespace TinadecCore.Contracts.Dtos;

/// <summary>
/// Runtime identity, engine capabilities and registered modules.
/// </summary>
public sealed class HarnessManifestDto
{
    public string Runtime { get; init; } = "tinadec-core";
    public string OwnershipModel { get; init; } = "core-authoritative";
    public ToolRegistrySummaryDto ToolRegistry { get; init; } = new();
    public IReadOnlyList<AgentLayerManifestDto> AgentLayers { get; init; } = [];
    public IReadOnlyList<ToolProviderManifestDto> ToolProviders { get; init; } = [];
    public IReadOnlyList<ToolRiskManifestDto> ToolRisks { get; init; } = [];
    public IReadOnlyList<ToolDescriptorDto> Tools { get; init; } = [];
    public IReadOnlyList<string> DesignNotes { get; init; } = [];

    public HarnessEngineDto Engine { get; init; } = new();
    public IReadOnlyList<ModuleDescriptorDto> Modules { get; init; } = [];
}

public sealed class HarnessEngineDto
{
    public string Name { get; init; } = "Tinadec Harness";
    public string Version { get; init; } = "0.1.0";
    public IReadOnlyList<string> Primitives { get; init; } =
    [
        "agent",
        "workflow",
        "context",
        "memory",
        "skills",
        "loop",
        "approval",
        "session",
        "checkpoint"
    ];
}

public sealed class ModuleDescriptorDto
{
    public string ModuleId { get; init; } = string.Empty;
    public string Version { get; init; } = "0.1.0";
    public IReadOnlyList<string> Dependencies { get; init; } = [];
    public IReadOnlyList<string> Capabilities { get; init; } = [];
    public string Language { get; init; } = "C#";
    public IReadOnlyList<string> HarnessPrimitives { get; init; } = [];
    public string RegistrationStatus { get; init; } = "registered";
}
