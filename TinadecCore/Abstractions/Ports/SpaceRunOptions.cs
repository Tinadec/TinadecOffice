using System.Text.Json;
using System.Text.Json.Serialization;

namespace TinadecCore.Abstractions.Ports;

/// <summary>
/// Optional per-session or per-mode overrides for context governance parameters.
/// Null members inherit from the next lower tier (Mode Defaults, then Workspace Defaults).
/// </summary>
public sealed record ContextPolicyParamsOverride(
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? RecallFidelity = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? CompactionTriggerRatio = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? RecentMessageLimit = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? AllowCrossSessionRecall = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? EvolutionMode = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? CoreMarkdownMaxTokens = null)
{
    [JsonIgnore]
    public bool IsEmpty =>
        RecallFidelity is null
        && CompactionTriggerRatio is null
        && RecentMessageLimit is null
        && AllowCrossSessionRecall is null
        && EvolutionMode is null
        && CoreMarkdownMaxTokens is null;

    public static ContextPolicyParamsOverride? Normalize(ContextPolicyParamsOverride? value)
    {
        if (value is null) return null;
        var normalized = new ContextPolicyParamsOverride(
            RecallFidelity: value.RecallFidelity?.Trim().ToLowerInvariant(),
            CompactionTriggerRatio: value.CompactionTriggerRatio,
            RecentMessageLimit: value.RecentMessageLimit,
            AllowCrossSessionRecall: value.AllowCrossSessionRecall,
            EvolutionMode: value.EvolutionMode?.Trim().ToLowerInvariant(),
            CoreMarkdownMaxTokens: value.CoreMarkdownMaxTokens);
        return normalized.IsEmpty ? null : normalized;
    }
}

/// <summary>
/// Optional explicit advisor/mentor model override used when <c>advisor_enabled</c> is active.
/// When omitted or empty, Core resolves the configured <c>advisor</c> route and falls back to <c>chat</c>.
/// </summary>
public sealed record AdvisorModelSelection(
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? ProviderInstanceId = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Model = null)
{
    [JsonIgnore]
    public bool IsEmpty => ProviderInstanceId is null && string.IsNullOrWhiteSpace(Model);

    public static AdvisorModelSelection? Normalize(AdvisorModelSelection? value)
    {
        if (value is null) return null;
        var model = string.IsNullOrWhiteSpace(value.Model) ? null : value.Model.Trim();
        var normalized = new AdvisorModelSelection(value.ProviderInstanceId, model);
        return normalized.IsEmpty ? null : normalized;
    }
}

/// <summary>
/// A user's composable choices for the next spatial task (and optional session/mode context
/// governance overrides). These are captured with the submitted message and frozen at admission;
/// changing the session never changes an admitted run.
/// </summary>
public sealed record SpaceRunOptions(
    bool PlanFirst = false,
    bool SpecEnabled = false,
    bool MultiAgent = false,
    Guid? WorkflowModeVersionId = null,
    bool BulletinBoard = false,
    bool Worktree = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ContextStrategy = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ContextPolicyParamsOverride? ContextAdvanced = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool AdvisorEnabled = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AdvisorModelSelection? AdvisorModel = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool SwarmBoard = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool HierarchicalDelegation = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool PeerDelegation = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool StrictReviewGate = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool PersistentRun = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? MaxParallelWorkers = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? MaxWorkerTurns = null)
{
    public const int MinParallelWorkers = 1;
    public const int MaxParallelWorkersCeiling = 16;
    public const int MinWorkerTurns = 8;
    public const int MaxWorkerTurnsCeiling = 120;

    public static SpaceRunOptions? Normalize(SpaceRunOptions? options) =>
        options is null
            ? null
            : options with
            {
                ContextStrategy = options.ContextStrategy?.Trim().ToLowerInvariant(),
                ContextAdvanced = ContextPolicyParamsOverride.Normalize(options.ContextAdvanced),
                AdvisorModel = AdvisorModelSelection.Normalize(options.AdvisorModel)
            };
}

/// <summary>
/// Dual snake_case and camelCase JSON parser for <see cref="SpaceRunOptions"/> and
/// <see cref="ContextPolicyParamsOverride"/>, rejecting unknown fields when requested.
/// </summary>
public static class SpaceRunOptionsJson
{
    public static SpaceRunOptions Parse(JsonElement element, bool rejectUnknownFields = true)
    {
        if (element.ValueKind != JsonValueKind.Object)
            throw new JsonException("space_options must be a JSON object.");

        bool planFirst = false, specEnabled = false, multiAgent = false, bulletinBoard = false, worktree = false;
        bool advisorEnabled = false, swarmBoard = false, hierarchicalDelegation = false, peerDelegation = false, strictReviewGate = false, persistentRun = false;
        Guid? workflowModeVersionId = null;
        string? contextStrategy = null;
        ContextPolicyParamsOverride? contextAdvanced = null;
        AdvisorModelSelection? advisorModel = null;
        int? maxParallelWorkers = null;
        int? maxWorkerTurns = null;

        foreach (var prop in element.EnumerateObject())
        {
            switch (prop.Name)
            {
                case "plan_first" or "planFirst":
                    planFirst = ReadRequiredBoolean(prop);
                    break;
                case "spec_enabled" or "specEnabled":
                    specEnabled = ReadRequiredBoolean(prop);
                    break;
                case "multi_agent" or "multiAgent":
                    multiAgent = ReadRequiredBoolean(prop);
                    break;
                case "bulletin_board" or "bulletinBoard":
                    bulletinBoard = ReadRequiredBoolean(prop);
                    break;
                case "worktree":
                    worktree = ReadRequiredBoolean(prop);
                    break;
                case "workflow_mode_version_id" or "workflowModeVersionId":
                    if (prop.Value.ValueKind == JsonValueKind.Null)
                    {
                        workflowModeVersionId = null;
                    }
                    else if (prop.Value.ValueKind == JsonValueKind.String && Guid.TryParse(prop.Value.GetString(), out var parsedGuid))
                    {
                        workflowModeVersionId = parsedGuid;
                    }
                    else
                    {
                        throw new JsonException($"Property '{prop.Name}' must be a GUID string or null.");
                    }
                    break;
                case "context_strategy" or "contextStrategy":
                    contextStrategy = ReadNullableString(prop);
                    break;
                case "context_advanced" or "contextAdvanced":
                    contextAdvanced = ParseContextAdvanced(prop.Value, rejectUnknownFields);
                    break;
                case "advisor_enabled" or "advisorEnabled":
                    advisorEnabled = ReadRequiredBoolean(prop);
                    break;
                case "advisor_model" or "advisorModel":
                    advisorModel = ParseAdvisorModel(prop.Value, rejectUnknownFields);
                    break;
                case "swarm_board" or "swarmBoard":
                    swarmBoard = ReadRequiredBoolean(prop);
                    break;
                case "hierarchical_delegation" or "hierarchicalDelegation":
                    hierarchicalDelegation = ReadRequiredBoolean(prop);
                    break;
                case "peer_delegation" or "peerDelegation":
                    peerDelegation = ReadRequiredBoolean(prop);
                    break;
                case "strict_review_gate" or "strictReviewGate":
                    strictReviewGate = ReadRequiredBoolean(prop);
                    break;
                case "persistent_run" or "persistentRun":
                    persistentRun = ReadRequiredBoolean(prop);
                    break;
                case "max_parallel_workers" or "maxParallelWorkers":
                    maxParallelWorkers = ReadNullableInt32(prop);
                    break;
                case "max_worker_turns" or "maxWorkerTurns":
                    maxWorkerTurns = ReadNullableInt32(prop);
                    break;
                default:
                    if (rejectUnknownFields)
                        throw new JsonException($"Unknown property '{prop.Name}' in space_options.");
                    break;
            }
        }

        return SpaceRunOptions.Normalize(new SpaceRunOptions(
            PlanFirst: planFirst,
            SpecEnabled: specEnabled,
            MultiAgent: multiAgent,
            WorkflowModeVersionId: workflowModeVersionId,
            BulletinBoard: bulletinBoard,
            Worktree: worktree,
            ContextStrategy: contextStrategy,
            ContextAdvanced: contextAdvanced,
            AdvisorEnabled: advisorEnabled,
            AdvisorModel: advisorModel,
            SwarmBoard: swarmBoard,
            HierarchicalDelegation: hierarchicalDelegation,
            PeerDelegation: peerDelegation,
            StrictReviewGate: strictReviewGate,
            PersistentRun: persistentRun,
            MaxParallelWorkers: maxParallelWorkers,
            MaxWorkerTurns: maxWorkerTurns))!;
    }

    public static AdvisorModelSelection? ParseAdvisorModel(JsonElement element, bool rejectUnknownFields = true)
    {
        if (element.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
            return null;
        if (element.ValueKind != JsonValueKind.Object)
            throw new JsonException("advisor_model must be a JSON object or null.");

        Guid? providerInstanceId = null;
        string? model = null;

        foreach (var prop in element.EnumerateObject())
        {
            switch (prop.Name)
            {
                case "provider_instance_id" or "providerInstanceId":
                    if (prop.Value.ValueKind == JsonValueKind.Null)
                    {
                        providerInstanceId = null;
                    }
                    else if (prop.Value.ValueKind == JsonValueKind.String && Guid.TryParse(prop.Value.GetString(), out var parsedPid))
                    {
                        providerInstanceId = parsedPid;
                    }
                    else
                    {
                        throw new JsonException($"Property '{prop.Name}' must be a GUID string or null.");
                    }
                    break;
                case "model" or "model_id" or "modelId":
                    model = ReadNullableString(prop);
                    break;
                default:
                    if (rejectUnknownFields)
                        throw new JsonException($"Unknown property '{prop.Name}' in advisor_model.");
                    break;
            }
        }

        return AdvisorModelSelection.Normalize(new AdvisorModelSelection(providerInstanceId, model));
    }

    public static ContextPolicyParamsOverride? ParseContextAdvanced(JsonElement element, bool rejectUnknownFields = true)
    {
        if (element.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
            return null;
        if (element.ValueKind != JsonValueKind.Object)
            throw new JsonException("context_advanced must be a JSON object or null.");

        string? recallFidelity = null;
        double? compactionTriggerRatio = null;
        int? recentMessageLimit = null;
        bool? allowCrossSessionRecall = null;
        string? evolutionMode = null;
        int? coreMarkdownMaxTokens = null;

        foreach (var prop in element.EnumerateObject())
        {
            switch (prop.Name)
            {
                case "recall_fidelity" or "recallFidelity":
                    recallFidelity = ReadNullableString(prop);
                    break;
                case "compaction_trigger_ratio" or "compactionTriggerRatio":
                    compactionTriggerRatio = ReadNullableDouble(prop);
                    break;
                case "recent_message_limit" or "recentMessageLimit":
                    recentMessageLimit = ReadNullableInt32(prop);
                    break;
                case "allow_cross_session_recall" or "allowCrossSessionRecall":
                    allowCrossSessionRecall = ReadNullableBoolean(prop);
                    break;
                case "evolution_mode" or "evolutionMode":
                    evolutionMode = ReadNullableString(prop);
                    break;
                case "core_markdown_max_tokens" or "coreMarkdownMaxTokens":
                    coreMarkdownMaxTokens = ReadNullableInt32(prop);
                    break;
                default:
                    if (rejectUnknownFields)
                        throw new JsonException($"Unknown property '{prop.Name}' in context_advanced.");
                    break;
            }
        }

        return ContextPolicyParamsOverride.Normalize(new ContextPolicyParamsOverride(
            RecallFidelity: recallFidelity,
            CompactionTriggerRatio: compactionTriggerRatio,
            RecentMessageLimit: recentMessageLimit,
            AllowCrossSessionRecall: allowCrossSessionRecall,
            EvolutionMode: evolutionMode,
            CoreMarkdownMaxTokens: coreMarkdownMaxTokens));
    }

    private static bool ReadRequiredBoolean(JsonProperty prop) =>
        prop.Value.ValueKind is JsonValueKind.True or JsonValueKind.False
            ? prop.Value.GetBoolean()
            : throw new JsonException($"Property '{prop.Name}' must be a boolean.");

    private static bool? ReadNullableBoolean(JsonProperty prop) =>
        prop.Value.ValueKind switch
        {
            JsonValueKind.Null => null,
            JsonValueKind.True or JsonValueKind.False => prop.Value.GetBoolean(),
            _ => throw new JsonException($"Property '{prop.Name}' must be a boolean or null.")
        };

    private static string? ReadNullableString(JsonProperty prop) =>
        prop.Value.ValueKind switch
        {
            JsonValueKind.Null => null,
            JsonValueKind.String => prop.Value.GetString(),
            _ => throw new JsonException($"Property '{prop.Name}' must be a string or null.")
        };

    private static double? ReadNullableDouble(JsonProperty prop)
    {
        if (prop.Value.ValueKind == JsonValueKind.Null) return null;
        if (prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetDouble(out var parsed))
            return parsed;
        throw new JsonException($"Property '{prop.Name}' must be a number or null.");
    }

    private static int? ReadNullableInt32(JsonProperty prop)
    {
        if (prop.Value.ValueKind == JsonValueKind.Null) return null;
        if (prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetInt32(out var parsed))
            return parsed;
        throw new JsonException($"Property '{prop.Name}' must be an integer or null.");
    }
}
