using System.Text.Json;
using System.Text.Json.Serialization;

namespace TinadecCore.Contracts.Dtos;

/// <summary>
/// Logical LWW timestamp ordered by <see cref="Lamport"/> ascending, then ordinal <see cref="WriterId"/>.
/// </summary>
public sealed record SpatialLwwTimestampDto(
    [property: JsonPropertyName("lamport")] long Lamport,
    [property: JsonPropertyName("writer_id")] string WriterId)
{
    public static int Compare(SpatialLwwTimestampDto a, SpatialLwwTimestampDto b)
    {
        var cmp = a.Lamport.CompareTo(b.Lamport);
        if (cmp != 0) return cmp;
        return string.CompareOrdinal(a.WriterId ?? string.Empty, b.WriterId ?? string.Empty);
    }
}

/// <summary>
/// Authoritative object projection on a session's multiplayer spatial board.
/// </summary>
public sealed class SpatialBoardObjectDto
{
    [JsonPropertyName("id")]
    public string Id { get; init; } = string.Empty;

    /// <summary>Supported kinds: <c>work</c>, <c>section</c>, <c>sticky</c>, <c>text</c>, <c>drawing</c>, <c>media</c>, <c>connector</c>, <c>board</c>.</summary>
    [JsonPropertyName("kind")]
    public string Kind { get; init; } = "sticky";

    [JsonPropertyName("parent_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? ParentId { get; init; }

    [JsonPropertyName("sort_key")]
    public string SortKey { get; init; } = "V";

    [JsonPropertyName("x")]
    public double X { get; init; }

    [JsonPropertyName("y")]
    public double Y { get; init; }

    [JsonPropertyName("width")]
    public double Width { get; init; }

    [JsonPropertyName("height")]
    public double Height { get; init; }

    [JsonPropertyName("rotation")]
    public double Rotation { get; init; }

    [JsonPropertyName("props")]
    public Dictionary<string, JsonElement> Props { get; init; } = new(StringComparer.Ordinal);

    [JsonPropertyName("prop_timestamps")]
    public Dictionary<string, SpatialLwwTimestampDto> PropTimestamps { get; init; } = new(StringComparer.Ordinal);

    [JsonPropertyName("deleted")]
    public bool Deleted { get; init; }

    [JsonPropertyName("deleted_ts")]
    public SpatialLwwTimestampDto? DeletedTs { get; init; }

    [JsonPropertyName("updated_at_unix_ms")]
    public long UpdatedAtUnixMs { get; init; }
}

/// <summary>
/// Property-level LWW mutation operation for one object on the spatial board.
/// </summary>
public sealed class SpatialPropertyOpDto
{
    [JsonPropertyName("board_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? BoardId { get; init; }

    [JsonPropertyName("client_op_id")]
    public string ClientOpId { get; init; } = string.Empty;

    [JsonPropertyName("object_id")]
    public string ObjectId { get; init; } = string.Empty;

    [JsonPropertyName("kind")]
    public string? Kind { get; init; }

    [JsonPropertyName("parent_id")]
    public string? ParentId { get; init; }

    [JsonPropertyName("has_parent_id")]
    public bool HasParentId { get; init; }

    [JsonPropertyName("sort_key")]
    public string? SortKey { get; init; }

    [JsonPropertyName("x")]
    public double? X { get; init; }

    [JsonPropertyName("y")]
    public double? Y { get; init; }

    [JsonPropertyName("width")]
    public double? Width { get; init; }

    [JsonPropertyName("height")]
    public double? Height { get; init; }

    [JsonPropertyName("rotation")]
    public double? Rotation { get; init; }

    [JsonPropertyName("props")]
    public Dictionary<string, JsonElement>? Props { get; init; }

    [JsonPropertyName("timestamps")]
    public Dictionary<string, SpatialLwwTimestampDto>? Timestamps { get; init; }

    [JsonPropertyName("deleted")]
    public bool? Deleted { get; init; }

    [JsonPropertyName("deleted_ts")]
    public SpatialLwwTimestampDto? DeletedTs { get; init; }

    /// <summary>Optional actor role (<c>human</c> | <c>ai</c>) aligned with Denv <c>CanvasOp.actor_role</c>.</summary>
    [JsonPropertyName("actor_role")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ActorRole { get; init; }

    /// <summary>When <c>true</c>, forces mutation into the AI proposal layer (aligned with Denv <c>CanvasOp.proposal_only</c>).</summary>
    [JsonPropertyName("proposal_only")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? ProposalOnly { get; init; }
}

/// <summary>
/// Batched spatial property mutations submitted over REST or WebSocket.
/// </summary>
public sealed class SpatialBoardOpsRequestDto
{
    /// <summary>First-class spatial board document id (project/channel/personal board). Null falls back to legacy session route.</summary>
    [JsonPropertyName("board_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? BoardId { get; init; }

    [JsonPropertyName("client_id")]
    public string ClientId { get; init; } = string.Empty;

    [JsonPropertyName("base_seq")]
    public long BaseSeq { get; init; }

    /// <summary>Optional actor kind (<c>human</c> | <c>ai</c>) aligned with Denv <c>OpsRequest.actor_kind</c>.</summary>
    [JsonPropertyName("actor_kind")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ActorKind { get; init; }

    [JsonPropertyName("ops")]
    public List<SpatialPropertyOpDto> Ops { get; init; } = [];
}

/// <summary>
/// Individual operation rejected during batch validation (e.g., <c>parent_cycle_detected</c>).
/// </summary>
public sealed class SpatialBoardRejectedOpDto
{
    [JsonPropertyName("board_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? BoardId { get; init; }

    [JsonPropertyName("client_op_id")]
    public string ClientOpId { get; init; } = string.Empty;

    [JsonPropertyName("object_id")]
    public string ObjectId { get; init; } = string.Empty;

    [JsonPropertyName("code")]
    public string Code { get; init; } = string.Empty;

    [JsonPropertyName("message")]
    public string Message { get; init; } = string.Empty;
}

/// <summary>
/// Result of applying a batch of property-level LWW operations.
/// </summary>
public sealed class SpatialBoardOpsResponseDto
{
    [JsonPropertyName("board_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? BoardId { get; init; }

    [JsonPropertyName("seq")]
    public long Seq { get; init; }

    [JsonPropertyName("accepted_op_ids")]
    public List<string> AcceptedOpIds { get; init; } = [];

    [JsonPropertyName("rejected_ops")]
    public List<SpatialBoardRejectedOpDto> RejectedOps { get; init; } = [];

    [JsonPropertyName("objects")]
    public Dictionary<string, SpatialBoardObjectDto> Objects { get; init; } = new(StringComparer.Ordinal);
}

public sealed class SpatialBoardCommentReplyDto
{
    [JsonPropertyName("reply_id")]
    public string ReplyId { get; init; } = string.Empty;

    [JsonPropertyName("author_id")]
    public string AuthorId { get; init; } = string.Empty;

    [JsonPropertyName("author_name")]
    public string AuthorName { get; init; } = string.Empty;

    [JsonPropertyName("author_kind")]
    public string AuthorKind { get; init; } = "human";

    [JsonPropertyName("body")]
    public string Body { get; init; } = string.Empty;

    [JsonPropertyName("mentions")]
    public List<string> Mentions { get; init; } = [];

    [JsonPropertyName("created_at_unix_ms")]
    public long CreatedAtUnixMs { get; init; }
}

public sealed class SpatialBoardCommentPinDto
{
    [JsonPropertyName("pin_id")]
    public string PinId { get; init; } = string.Empty;

    /// <summary>First-class spatial board document id (preferred over legacy <see cref="SessionId"/>).</summary>
    [JsonPropertyName("board_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? BoardId { get; init; }

    /// <summary>Legacy session binding retained for backward compatibility during board_id refactor.</summary>
    [JsonPropertyName("session_id")]
    public Guid SessionId { get; init; }

    [JsonIgnore]
    public string EffectiveBoardId =>
        !string.IsNullOrWhiteSpace(BoardId)
            ? BoardId
            : SessionId != Guid.Empty
                ? SessionId.ToString("D")
                : string.Empty;

    [JsonPropertyName("object_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? ObjectId { get; init; }

    [JsonPropertyName("x")]
    public double X { get; init; }

    [JsonPropertyName("y")]
    public double Y { get; init; }

    [JsonPropertyName("author_id")]
    public string AuthorId { get; init; } = string.Empty;

    [JsonPropertyName("author_name")]
    public string AuthorName { get; init; } = string.Empty;

    [JsonPropertyName("author_kind")]
    public string AuthorKind { get; init; } = "human";

    [JsonPropertyName("body")]
    public string Body { get; init; } = string.Empty;

    [JsonPropertyName("mentions")]
    public List<string> Mentions { get; init; } = [];

    [JsonPropertyName("replies")]
    public List<SpatialBoardCommentReplyDto> Replies { get; init; } = [];

    [JsonPropertyName("resolved")]
    public bool Resolved { get; init; }

    [JsonPropertyName("created_at_unix_ms")]
    public long CreatedAtUnixMs { get; init; }

    [JsonPropertyName("updated_at_unix_ms")]
    public long UpdatedAtUnixMs { get; init; }
}

public sealed class CreateSpatialCommentRequestDto
{
    [JsonPropertyName("pin_id")]
    public string? PinId { get; init; }

    [JsonPropertyName("object_id")]
    public string? ObjectId { get; init; }

    [JsonPropertyName("x")]
    public double X { get; init; }

    [JsonPropertyName("y")]
    public double Y { get; init; }

    [JsonPropertyName("author_id")]
    public string? AuthorId { get; init; }

    [JsonPropertyName("author_name")]
    public string? AuthorName { get; init; }

    [JsonPropertyName("author_kind")]
    public string? AuthorKind { get; init; }

    [JsonPropertyName("body")]
    public string Body { get; init; } = string.Empty;

    [JsonPropertyName("mentions")]
    public List<string>? Mentions { get; init; }
}

public sealed class ReplySpatialCommentRequestDto
{
    [JsonPropertyName("reply_id")]
    public string? ReplyId { get; init; }

    [JsonPropertyName("author_id")]
    public string? AuthorId { get; init; }

    [JsonPropertyName("author_name")]
    public string? AuthorName { get; init; }

    [JsonPropertyName("author_kind")]
    public string? AuthorKind { get; init; }

    [JsonPropertyName("body")]
    public string Body { get; init; } = string.Empty;

    [JsonPropertyName("mentions")]
    public List<string>? Mentions { get; init; }
}

public sealed class PatchSpatialCommentRequestDto
{
    [JsonPropertyName("body")]
    public string? Body { get; init; }

    [JsonPropertyName("mentions")]
    public List<string>? Mentions { get; init; }

    [JsonPropertyName("resolved")]
    public bool? Resolved { get; init; }

    [JsonPropertyName("x")]
    public double? X { get; init; }

    [JsonPropertyName("y")]
    public double? Y { get; init; }

    [JsonPropertyName("object_id")]
    public string? ObjectId { get; init; }

    [JsonPropertyName("has_object_id")]
    public bool HasObjectId { get; init; }
}

public sealed record SpatialViewportDto(
    [property: JsonPropertyName("x")] double X,
    [property: JsonPropertyName("y")] double Y,
    [property: JsonPropertyName("zoom")] double Zoom);

/// <summary>
/// Live human or AI teammate collaborator presence on a spatial board.
/// </summary>
public sealed class SpatialCollaboratorDto
{
    [JsonPropertyName("client_id")]
    public string ClientId { get; init; } = string.Empty;

    [JsonPropertyName("display_name")]
    public string DisplayName { get; init; } = string.Empty;

    [JsonPropertyName("color")]
    public string Color { get; init; } = "#2563EB";

    /// <summary><c>human</c> or <c>ai</c>.</summary>
    [JsonPropertyName("role")]
    public string Role { get; init; } = "human";

    [JsonPropertyName("agent_instance_id")]
    public string? AgentInstanceId { get; init; }

    [JsonPropertyName("status")]
    public string? Status { get; init; }

    [JsonPropertyName("cursor_x")]
    public double? CursorX { get; init; }

    [JsonPropertyName("cursor_y")]
    public double? CursorY { get; init; }

    [JsonPropertyName("selection")]
    public string[] Selection { get; init; } = [];

    [JsonPropertyName("viewport")]
    public SpatialViewportDto? Viewport { get; init; }

    [JsonPropertyName("active_tool")]
    public string? ActiveTool { get; init; }

    [JsonPropertyName("following_client_id")]
    public string? FollowingClientId { get; init; }

    /// <summary>Optional ids of objects currently dragged/locked by this collaborator (honored by AI proposal guards).</summary>
    [JsonPropertyName("dragging_object_ids")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string[]? DraggingObjectIds { get; init; }

    [JsonPropertyName("updated_at_unix_ms")]
    public long UpdatedAtUnixMs { get; init; }
}

/// <summary>Canonical owner scopes for a first-class spatial board document.</summary>
public static class SpatialBoardOwnerKinds
{
    public const string Project = "project";
    public const string Channel = "channel";
    public const string Space = "space";
    public const string Personal = "personal";
    public const string Session = "session";
}

/// <summary>
/// First-class spatial board document descriptor keyed by <see cref="BoardId"/>, decoupled from a single
/// chat session so one canvas may host multiple <c>WorkCard</c> objects and sync between Office and Denv.
/// </summary>
public sealed class SpatialBoardDocumentDto
{
    [JsonPropertyName("board_id")]
    public string BoardId { get; init; } = string.Empty;

    [JsonPropertyName("title")]
    public string Title { get; init; } = string.Empty;

    /// <summary>Wire value from <see cref="SpatialBoardOwnerKinds"/> (<c>project</c> | <c>channel</c> | <c>personal</c> | <c>session</c>).</summary>
    [JsonPropertyName("owner_kind")]
    public string OwnerKind { get; init; } = SpatialBoardOwnerKinds.Project;

    [JsonPropertyName("project_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ProjectId { get; init; }

    [JsonPropertyName("space_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SpaceId { get; init; }

    [JsonPropertyName("channel_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ChannelId { get; init; }

    [JsonPropertyName("legacy_session_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Guid? LegacySessionId { get; init; }

    [JsonPropertyName("remote_board_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? RemoteBoardId { get; init; }

    [JsonPropertyName("seq")]
    public long Seq { get; init; }

    [JsonPropertyName("created_at_unix_ms")]
    public long CreatedAtUnixMs { get; init; }

    [JsonPropertyName("updated_at_unix_ms")]
    public long UpdatedAtUnixMs { get; init; }
}

/// <summary>
/// Full authoritative board state + active collaborators for a spatial board (keyed by <see cref="BoardId"/>,
/// with <see cref="SessionId"/> retained for backward compatibility during refactor).
/// </summary>
public sealed class SpatialBoardSnapshotDto
{
    /// <summary>First-class spatial board document id.</summary>
    [JsonPropertyName("board_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? BoardId { get; init; }

    /// <summary>Legacy session binding retained for backward compatibility during board_id refactor.</summary>
    [JsonPropertyName("session_id")]
    public Guid SessionId { get; init; }

    [JsonPropertyName("owner_kind")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? OwnerKind { get; init; }

    [JsonPropertyName("project_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ProjectId { get; init; }

    [JsonPropertyName("space_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SpaceId { get; init; }

    [JsonPropertyName("channel_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ChannelId { get; init; }

    [JsonPropertyName("title")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Title { get; init; }

    [JsonIgnore]
    public string EffectiveBoardId =>
        !string.IsNullOrWhiteSpace(BoardId)
            ? BoardId
            : SessionId != Guid.Empty
                ? SessionId.ToString("D")
                : string.Empty;

    [JsonPropertyName("seq")]
    public long Seq { get; init; }

    [JsonPropertyName("objects")]
    public Dictionary<string, SpatialBoardObjectDto> Objects { get; init; } = new(StringComparer.Ordinal);

    [JsonPropertyName("comments")]
    public List<SpatialBoardCommentPinDto> Comments { get; init; } = [];

    [JsonPropertyName("collaborators")]
    public List<SpatialCollaboratorDto> Collaborators { get; init; } = [];

    [JsonPropertyName("updated_at_unix_ms")]
    public long UpdatedAtUnixMs { get; init; }
}
