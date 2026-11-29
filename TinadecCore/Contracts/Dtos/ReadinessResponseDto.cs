namespace TinadecCore.Contracts.Dtos;

/// <summary>
/// Engine, storage, runtime configuration and module readiness.
/// </summary>
public sealed class ReadinessResponseDto
{
    public string Status { get; init; } = "ready";
    public bool EngineReady { get; init; } = true;
    public string EngineName { get; init; } = "Tinadec Harness";
    public string EngineVersion { get; init; } = "0.1.0";
    public ReadinessStorageDto? Storage { get; init; }
    public ReadinessAgentRuntimeDto? AgentRuntime { get; init; }
    public IReadOnlyList<ReadinessModuleDto> Modules { get; init; } = [];
}

public sealed class ReadinessModuleDto
{
    public string ModuleId { get; init; } = string.Empty;
    public string ModuleState { get; init; } = "not_configured";
    public string? Detail { get; init; }
}

/// <summary>
/// Agent runtime TOML diagnostic. An invalid edit keeps the previous valid snapshot
/// active and is surfaced here instead of failing readiness hard.
/// </summary>
public sealed class ReadinessAgentRuntimeDto
{
    public string State { get; init; } = "ready";
    public string? Detail { get; init; }
    public string? SourcePath { get; init; }
    public DateTimeOffset? CheckedAt { get; init; }
}

/// <summary>
/// Shared database abstraction readiness receipt (provider-agnostic).
/// </summary>
public sealed class ReadinessStorageDto
{
    public string Provider { get; init; } = "sqlite";
    public string State { get; init; } = "not_configured";
    public string? Detail { get; init; }
}
