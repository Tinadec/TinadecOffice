using System.Text.Json;
using System.Text.Json.Serialization;

namespace TinadecCore.Contracts.Dtos;

/// <summary>
/// Proposal-layer and human-lock etiquette policy attached to AI-initiated spatial canvas mutations
/// (03-office-ui-and-canvas-refactor §三).
/// </summary>
public sealed class SpatialCanvasProposalPolicyDto
{
    /// <summary>
    /// Polite proposal-layer flag. Defaults to <c>true</c> so AI writes land in a reviewable proposal layer
    /// (or tagged sticky/section) rather than silently overwriting canonical human layout.
    /// </summary>
    [JsonPropertyName("proposal_layer")]
    public bool ProposalLayer { get; init; } = true;

    /// <summary>
    /// When <c>true</c> (default), AI never mutates objects actively dragged or locked by a human collaborator.
    /// </summary>
    [JsonPropertyName("respect_human_locks")]
    public bool RespectHumanLocks { get; init; } = true;

    /// <summary>Optional explicit section id the user asked the AI to organize.</summary>
    [JsonPropertyName("target_section_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? TargetSectionId { get; init; }

    [JsonPropertyName("proposal_tag")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ProposalTag { get; init; }

    [JsonPropertyName("author_agent_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? AuthorAgentId { get; init; }

    [JsonPropertyName("author_display_name")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? AuthorDisplayName { get; init; }
}

/// <summary>
/// Object skipped because it is currently locked or being dragged by a human collaborator.
/// </summary>
public sealed class SpatialCanvasSkippedObjectDto
{
    [JsonPropertyName("object_id")]
    public string ObjectId { get; init; } = string.Empty;

    [JsonPropertyName("reason")]
    public string Reason { get; init; } = "human_locked";

    [JsonPropertyName("locked_by_client_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? LockedByClientId { get; init; }
}

// --- 1. canvas_read_viewport ---

public sealed class CanvasReadViewportRequestDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("viewport")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public SpatialViewportDto? Viewport { get; init; }

    [JsonPropertyName("width")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public double? Width { get; init; }

    [JsonPropertyName("height")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public double? Height { get; init; }

    [JsonPropertyName("client_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ClientId { get; init; }

    [JsonPropertyName("include_comments")]
    public bool IncludeComments { get; init; } = true;

    [JsonPropertyName("limit")]
    public int Limit { get; init; } = 100;
}

public sealed class CanvasReadViewportResultDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("seq")]
    public long Seq { get; init; }

    [JsonPropertyName("viewport")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public SpatialViewportDto? Viewport { get; init; }

    [JsonPropertyName("objects")]
    public IReadOnlyList<SpatialBoardObjectDto> Objects { get; init; } = [];

    [JsonPropertyName("comments")]
    public IReadOnlyList<SpatialBoardCommentPinDto> Comments { get; init; } = [];

    [JsonPropertyName("truncated")]
    public bool Truncated { get; init; }
}

// --- 2. canvas_read_selection ---

public sealed class CanvasReadSelectionRequestDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("client_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ClientId { get; init; }

    [JsonPropertyName("object_ids")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<string>? ObjectIds { get; init; }

    [JsonPropertyName("include_children")]
    public bool IncludeChildren { get; init; } = true;

    [JsonPropertyName("include_comments")]
    public bool IncludeComments { get; init; } = true;
}

public sealed class CanvasReadSelectionResultDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("seq")]
    public long Seq { get; init; }

    [JsonPropertyName("selected_ids")]
    public IReadOnlyList<string> SelectedIds { get; init; } = [];

    [JsonPropertyName("objects")]
    public IReadOnlyList<SpatialBoardObjectDto> Objects { get; init; } = [];

    [JsonPropertyName("comments")]
    public IReadOnlyList<SpatialBoardCommentPinDto> Comments { get; init; } = [];
}

// --- 3. canvas_create_objects ---

public sealed class CanvasCreateObjectInputDto
{
    [JsonPropertyName("object_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ObjectId { get; init; }

    /// <summary>Supported kinds: <c>work</c>, <c>section</c>, <c>sticky</c>, <c>text</c>, <c>drawing</c>, <c>media</c>, <c>connector</c>, <c>board</c>.</summary>
    [JsonPropertyName("kind")]
    public string Kind { get; init; } = "sticky";

    [JsonPropertyName("parent_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ParentId { get; init; }

    [JsonPropertyName("x")]
    public double X { get; init; }

    [JsonPropertyName("y")]
    public double Y { get; init; }

    [JsonPropertyName("width")]
    public double Width { get; init; } = 220;

    [JsonPropertyName("height")]
    public double Height { get; init; } = 160;

    [JsonPropertyName("rotation")]
    public double Rotation { get; init; }

    [JsonPropertyName("props")]
    public Dictionary<string, JsonElement> Props { get; init; } = new(StringComparer.Ordinal);
}

public sealed class CanvasCreateObjectsRequestDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("objects")]
    public IReadOnlyList<CanvasCreateObjectInputDto> Objects { get; init; } = [];

    /// <summary>Polite proposal-layer flag (defaults to <c>true</c>).</summary>
    [JsonPropertyName("proposal_layer")]
    public bool ProposalLayer { get; init; } = true;

    [JsonPropertyName("policy")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public SpatialCanvasProposalPolicyDto? Policy { get; init; }
}

public sealed class CanvasCreateObjectsResultDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("seq")]
    public long Seq { get; init; }

    [JsonPropertyName("proposal_layer")]
    public bool ProposalLayer { get; init; } = true;

    [JsonPropertyName("created_objects")]
    public IReadOnlyList<SpatialBoardObjectDto> CreatedObjects { get; init; } = [];

    [JsonPropertyName("rejected_ops")]
    public IReadOnlyList<SpatialBoardRejectedOpDto> RejectedOps { get; init; } = [];
}

// --- 4. canvas_group_section ---

public sealed class CanvasGroupSectionRequestDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("section_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SectionId { get; init; }

    [JsonPropertyName("title")]
    public string Title { get; init; } = string.Empty;

    [JsonPropertyName("object_ids")]
    public IReadOnlyList<string> ObjectIds { get; init; } = [];

    [JsonPropertyName("padding")]
    public double Padding { get; init; } = 32;

    /// <summary>Polite proposal-layer flag (defaults to <c>true</c>).</summary>
    [JsonPropertyName("proposal_layer")]
    public bool ProposalLayer { get; init; } = true;

    [JsonPropertyName("policy")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public SpatialCanvasProposalPolicyDto? Policy { get; init; }
}

public sealed class CanvasGroupSectionResultDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("seq")]
    public long Seq { get; init; }

    [JsonPropertyName("proposal_layer")]
    public bool ProposalLayer { get; init; } = true;

    [JsonPropertyName("section")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public SpatialBoardObjectDto? Section { get; init; }

    [JsonPropertyName("grouped_object_ids")]
    public IReadOnlyList<string> GroupedObjectIds { get; init; } = [];

    [JsonPropertyName("skipped_objects")]
    public IReadOnlyList<SpatialCanvasSkippedObjectDto> SkippedObjects { get; init; } = [];
}

// --- 5. canvas_link_objects ---

public sealed class CanvasLinkObjectsRequestDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("source_object_id")]
    public string SourceObjectId { get; init; } = string.Empty;

    [JsonPropertyName("target_object_id")]
    public string TargetObjectId { get; init; } = string.Empty;

    [JsonPropertyName("label")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Label { get; init; }

    [JsonPropertyName("connector_kind")]
    public string ConnectorKind { get; init; } = "arrow";

    /// <summary>Polite proposal-layer flag (defaults to <c>true</c>).</summary>
    [JsonPropertyName("proposal_layer")]
    public bool ProposalLayer { get; init; } = true;

    [JsonPropertyName("policy")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public SpatialCanvasProposalPolicyDto? Policy { get; init; }
}

public sealed class CanvasLinkObjectsResultDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("seq")]
    public long Seq { get; init; }

    [JsonPropertyName("proposal_layer")]
    public bool ProposalLayer { get; init; } = true;

    [JsonPropertyName("connector")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public SpatialBoardObjectDto? Connector { get; init; }
}

// --- 6. canvas_reply_comment ---

public sealed class CanvasReplyCommentRequestDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("pin_id")]
    public string PinId { get; init; } = string.Empty;

    [JsonPropertyName("body")]
    public string Body { get; init; } = string.Empty;

    [JsonPropertyName("mentions")]
    public IReadOnlyList<string> Mentions { get; init; } = [];

    /// <summary>Polite proposal-layer flag (defaults to <c>true</c>).</summary>
    [JsonPropertyName("proposal_layer")]
    public bool ProposalLayer { get; init; } = true;

    [JsonPropertyName("policy")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public SpatialCanvasProposalPolicyDto? Policy { get; init; }
}

public sealed class CanvasReplyCommentResultDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("pin_id")]
    public string PinId { get; init; } = string.Empty;

    [JsonPropertyName("proposal_layer")]
    public bool ProposalLayer { get; init; } = true;

    [JsonPropertyName("reply")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public SpatialBoardCommentReplyDto? Reply { get; init; }
}

// --- 7. canvas_promote_to_work ---

public sealed class CanvasPromoteToWorkRequestDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("source_object_ids")]
    public IReadOnlyList<string> SourceObjectIds { get; init; } = [];

    [JsonPropertyName("title")]
    public string Title { get; init; } = string.Empty;

    [JsonPropertyName("description_md")]
    public string DescriptionMd { get; init; } = string.Empty;

    [JsonPropertyName("project_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ProjectId { get; init; }

    [JsonPropertyName("mode_slug")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ModeSlug { get; init; }

    [JsonPropertyName("target_node_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? TargetNodeId { get; init; }

    /// <summary>
    /// Polite proposal-layer flag (defaults to <c>true</c>): when <c>true</c>, creates a draft/proposed work
    /// card awaiting human confirmation rather than silently launching autonomous execution.
    /// </summary>
    [JsonPropertyName("proposal_layer")]
    public bool ProposalLayer { get; init; } = true;

    [JsonPropertyName("policy")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public SpatialCanvasProposalPolicyDto? Policy { get; init; }
}

public sealed class CanvasPromoteToWorkResultDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("seq")]
    public long Seq { get; init; }

    [JsonPropertyName("proposal_layer")]
    public bool ProposalLayer { get; init; } = true;

    [JsonPropertyName("work_card_object")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public SpatialBoardObjectDto? WorkCardObject { get; init; }

    [JsonPropertyName("work_item_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? WorkItemId { get; init; }

    [JsonPropertyName("office_session_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? OfficeSessionId { get; init; }

    [JsonPropertyName("thread_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ThreadId { get; init; }
}
