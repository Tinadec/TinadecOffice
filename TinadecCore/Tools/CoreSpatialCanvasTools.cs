using System.Text.Json;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Tools;

/// <summary>
/// Manifest metadata and Core-virtual execution adapter for the 7 governed AI Spatial Canvas virtual tools
/// (<c>canvas_read_viewport</c>, <c>canvas_read_selection</c>, <c>canvas_create_objects</c>,
/// <c>canvas_group_section</c>, <c>canvas_link_objects</c>, <c>canvas_reply_comment</c>,
/// <c>canvas_promote_to_work</c>). Execution delegates to <see cref="ISpatialCanvasToolGateway"/> in Runtime.
/// </summary>
public static class CoreSpatialCanvasTools
{
    private static readonly JsonSerializerOptions WireJson = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    public static IReadOnlyList<ToolManifestEntryDto> AllManifestEntries() =>
        CoreVirtualToolPolicy.CanvasToolIds.Select(ManifestEntry).ToArray();

    public static ToolManifestEntryDto ManifestEntry(string toolId) => toolId.ToLowerInvariant() switch
    {
        CoreVirtualToolPolicy.CanvasReadViewportToolId => Entry(
            CoreVirtualToolPolicy.CanvasReadViewportToolId,
            "Read visible objects and comment pins inside a spatial canvas viewport keyed by board_id.",
            ReadViewportSchema, requiresApproval: false, risk: "low", retrySafety: "safe"),
        CoreVirtualToolPolicy.CanvasReadSelectionToolId => Entry(
            CoreVirtualToolPolicy.CanvasReadSelectionToolId,
            "Read currently selected objects (and optional children/comments) on a spatial canvas keyed by board_id.",
            ReadSelectionSchema, requiresApproval: false, risk: "low", retrySafety: "safe"),
        CoreVirtualToolPolicy.CanvasCreateObjectsToolId => Entry(
            CoreVirtualToolPolicy.CanvasCreateObjectsToolId,
            "Create sticky notes, text, sections, or cards on a spatial canvas. Defaults to proposal_layer=true and never overwrites human-dragged objects.",
            CreateObjectsSchema, requiresApproval: false, risk: "medium", retrySafety: "unsafe"),
        CoreVirtualToolPolicy.CanvasGroupSectionToolId => Entry(
            CoreVirtualToolPolicy.CanvasGroupSectionToolId,
            "Cluster objects into a named section on a spatial canvas. Defaults to proposal_layer=true and skips any object actively dragged by a human.",
            GroupSectionSchema, requiresApproval: false, risk: "medium", retrySafety: "unsafe"),
        CoreVirtualToolPolicy.CanvasLinkObjectsToolId => Entry(
            CoreVirtualToolPolicy.CanvasLinkObjectsToolId,
            "Draw a labeled connector edge between two spatial canvas objects. Defaults to proposal_layer=true.",
            LinkObjectsSchema, requiresApproval: false, risk: "medium", retrySafety: "unsafe"),
        CoreVirtualToolPolicy.CanvasReplyCommentToolId => Entry(
            CoreVirtualToolPolicy.CanvasReplyCommentToolId,
            "Post an AI reply onto an existing spatial canvas comment pin.",
            ReplyCommentSchema, requiresApproval: false, risk: "low", retrySafety: "unsafe"),
        CoreVirtualToolPolicy.CanvasPromoteToWorkToolId => Entry(
            CoreVirtualToolPolicy.CanvasPromoteToWorkToolId,
            "Promote selected canvas objects into a WorkCard. Defaults to proposal_layer=true (creates a draft/proposed work card awaiting confirmation).",
            PromoteToWorkSchema, requiresApproval: false, risk: "medium", retrySafety: "unsafe"),
        _ => throw new InvalidOperationException($"No spatial canvas tool named '{toolId}'.")
    };

    public static async Task<ToolWireResponseDto> ExecuteAsync(
        ISpatialCanvasToolGateway? gateway,
        ToolInvocationScope scope,
        ToolWireRequestDto wire,
        CancellationToken cancellationToken)
    {
        if (gateway is null)
        {
            return new ToolWireResponseDto
            {
                CallId = wire.ToolCallId,
                IsSuccess = false,
                Error = "Spatial canvas tools are not available in this host."
            };
        }

        var rawParams = wire.Params ?? JsonSerializer.SerializeToElement(new { });
        try
        {
            return wire.ToolId.ToLowerInvariant() switch
            {
                CoreVirtualToolPolicy.CanvasReadViewportToolId => WrapResult(
                    wire.ToolCallId,
                    await gateway.ReadViewportAsync(DeserializeWithFallbackBoard<CanvasReadViewportRequestDto>(rawParams, scope), cancellationToken).ConfigureAwait(false)),
                CoreVirtualToolPolicy.CanvasReadSelectionToolId => WrapResult(
                    wire.ToolCallId,
                    await gateway.ReadSelectionAsync(DeserializeWithFallbackBoard<CanvasReadSelectionRequestDto>(rawParams, scope), cancellationToken).ConfigureAwait(false)),
                CoreVirtualToolPolicy.CanvasCreateObjectsToolId => WrapResult(
                    wire.ToolCallId,
                    await gateway.CreateObjectsAsync(DeserializeWithFallbackBoard<CanvasCreateObjectsRequestDto>(rawParams, scope), cancellationToken).ConfigureAwait(false)),
                CoreVirtualToolPolicy.CanvasGroupSectionToolId => WrapResult(
                    wire.ToolCallId,
                    await gateway.GroupSectionAsync(DeserializeWithFallbackBoard<CanvasGroupSectionRequestDto>(rawParams, scope), cancellationToken).ConfigureAwait(false)),
                CoreVirtualToolPolicy.CanvasLinkObjectsToolId => WrapResult(
                    wire.ToolCallId,
                    await gateway.LinkObjectsAsync(DeserializeWithFallbackBoard<CanvasLinkObjectsRequestDto>(rawParams, scope), cancellationToken).ConfigureAwait(false)),
                CoreVirtualToolPolicy.CanvasReplyCommentToolId => WrapResult(
                    wire.ToolCallId,
                    await gateway.ReplyCommentAsync(DeserializeWithFallbackBoard<CanvasReplyCommentRequestDto>(rawParams, scope), cancellationToken).ConfigureAwait(false)),
                CoreVirtualToolPolicy.CanvasPromoteToWorkToolId => WrapResult(
                    wire.ToolCallId,
                    await gateway.PromoteToWorkAsync(DeserializeWithFallbackBoard<CanvasPromoteToWorkRequestDto>(rawParams, scope), cancellationToken).ConfigureAwait(false)),
                _ => new ToolWireResponseDto
                {
                    CallId = wire.ToolCallId,
                    IsSuccess = false,
                    Error = $"Unsupported spatial canvas tool '{wire.ToolId}'."
                }
            };
        }
        catch (JsonException ex)
        {
            return new ToolWireResponseDto
            {
                CallId = wire.ToolCallId,
                IsSuccess = false,
                Error = $"Invalid parameters for '{wire.ToolId}': {ex.Message}"
            };
        }
    }

    private static T DeserializeWithFallbackBoard<T>(JsonElement raw, ToolInvocationScope scope) where T : new()
    {
        var dto = raw.Deserialize<T>(WireJson) ?? new T();
        // If caller omitted board_id inside a session run, fall back to scope.SessionId.
        var prop = typeof(T).GetProperty("BoardId");
        if (prop is not null && prop.CanWrite && string.IsNullOrWhiteSpace(prop.GetValue(dto) as string) && scope.SessionId != Guid.Empty)
        {
            prop.SetValue(dto, scope.SessionId.ToString("D"));
        }
        return dto;
    }

    private static ToolWireResponseDto WrapResult<T>(long callId, SpatialCanvasToolResult<T> result) =>
        result.IsSuccess
            ? new ToolWireResponseDto
            {
                CallId = callId,
                IsSuccess = true,
                Result = JsonSerializer.SerializeToElement(result.Value, WireJson)
            }
            : new ToolWireResponseDto
            {
                CallId = callId,
                IsSuccess = false,
                Error = string.IsNullOrWhiteSpace(result.Message)
                    ? (result.ErrorCode ?? "canvas_tool_failed")
                    : $"{result.ErrorCode}: {result.Message}"
            };

    private static ToolManifestEntryDto Entry(
        string id,
        string description,
        string schema,
        bool requiresApproval,
        string risk,
        string retrySafety) => new()
    {
        Id = id,
        Description = description,
        RequiresApproval = requiresApproval,
        InputSchema = JsonDocument.Parse(schema).RootElement.Clone(),
        Risk = risk,
        MutatesWorkspace = false,
        RetrySafety = retrySafety,
        ConfirmationFields = []
    };

    private const string ReadViewportSchema =
        "{\"type\":\"object\",\"properties\":{\"board_id\":{\"type\":\"string\"},\"client_id\":{\"type\":\"string\"},\"width\":{\"type\":\"number\"},\"height\":{\"type\":\"number\"},\"include_comments\":{\"type\":\"boolean\"},\"limit\":{\"type\":\"integer\"}},\"required\":[\"board_id\"]}";
    private const string ReadSelectionSchema =
        "{\"type\":\"object\",\"properties\":{\"board_id\":{\"type\":\"string\"},\"client_id\":{\"type\":\"string\"},\"object_ids\":{\"type\":\"array\",\"items\":{\"type\":\"string\"}},\"include_children\":{\"type\":\"boolean\"},\"include_comments\":{\"type\":\"boolean\"}},\"required\":[\"board_id\"]}";
    private const string CreateObjectsSchema =
        "{\"type\":\"object\",\"properties\":{\"board_id\":{\"type\":\"string\"},\"objects\":{\"type\":\"array\",\"items\":{\"type\":\"object\"}},\"proposal_layer\":{\"type\":\"boolean\",\"default\":true}},\"required\":[\"board_id\",\"objects\"]}";
    private const string GroupSectionSchema =
        "{\"type\":\"object\",\"properties\":{\"board_id\":{\"type\":\"string\"},\"section_id\":{\"type\":\"string\"},\"title\":{\"type\":\"string\"},\"object_ids\":{\"type\":\"array\",\"items\":{\"type\":\"string\"}},\"padding\":{\"type\":\"number\"},\"proposal_layer\":{\"type\":\"boolean\",\"default\":true}},\"required\":[\"board_id\",\"title\",\"object_ids\"]}";
    private const string LinkObjectsSchema =
        "{\"type\":\"object\",\"properties\":{\"board_id\":{\"type\":\"string\"},\"source_object_id\":{\"type\":\"string\"},\"target_object_id\":{\"type\":\"string\"},\"label\":{\"type\":\"string\"},\"connector_kind\":{\"type\":\"string\"},\"proposal_layer\":{\"type\":\"boolean\",\"default\":true}},\"required\":[\"board_id\",\"source_object_id\",\"target_object_id\"]}";
    private const string ReplyCommentSchema =
        "{\"type\":\"object\",\"properties\":{\"board_id\":{\"type\":\"string\"},\"pin_id\":{\"type\":\"string\"},\"body\":{\"type\":\"string\"},\"mentions\":{\"type\":\"array\",\"items\":{\"type\":\"string\"}},\"proposal_layer\":{\"type\":\"boolean\",\"default\":true}},\"required\":[\"board_id\",\"pin_id\",\"body\"]}";
    private const string PromoteToWorkSchema =
        "{\"type\":\"object\",\"properties\":{\"board_id\":{\"type\":\"string\"},\"source_object_ids\":{\"type\":\"array\",\"items\":{\"type\":\"string\"}},\"title\":{\"type\":\"string\"},\"description_md\":{\"type\":\"string\"},\"project_id\":{\"type\":\"string\"},\"mode_slug\":{\"type\":\"string\"},\"target_node_id\":{\"type\":\"string\"},\"proposal_layer\":{\"type\":\"boolean\",\"default\":true}},\"required\":[\"board_id\",\"title\"]}";
}
