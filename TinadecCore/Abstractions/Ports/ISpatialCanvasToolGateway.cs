using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Abstractions.Ports;

/// <summary>
/// Structured outcome for governed AI spatial canvas virtual tool calls.
/// Refusals and human-lock skips are returned as structured data rather than thrown exceptions.
/// </summary>
public sealed record SpatialCanvasToolResult<T>(T? Value, string? ErrorCode, string? Message)
{
    public bool IsSuccess => ErrorCode is null;

    public static SpatialCanvasToolResult<T> Ok(T value) => new(value, null, null);

    public static SpatialCanvasToolResult<T> Fail(string errorCode, string? message = null) =>
        new(default, errorCode, message);
}

/// <summary>
/// Frozen port for governed AI Spatial Canvas virtual tools keyed by first-class <c>board_id</c>
/// (03-office-ui-and-canvas-refactor §三).
/// </summary>
/// <remarks>
/// Implementations must enforce the polite AI canvas invariants:
/// mutating tools default to the proposal layer (<c>proposal_layer = true</c>) or an explicit target
/// section and must never silently overwrite objects currently dragged/locked by a human collaborator.
/// </remarks>
public interface ISpatialCanvasToolGateway
{
    /// <summary>Executes <c>canvas_read_viewport</c>.</summary>
    Task<SpatialCanvasToolResult<CanvasReadViewportResultDto>> ReadViewportAsync(
        CanvasReadViewportRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>Executes <c>canvas_read_selection</c>.</summary>
    Task<SpatialCanvasToolResult<CanvasReadSelectionResultDto>> ReadSelectionAsync(
        CanvasReadSelectionRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>Executes <c>canvas_create_objects</c> respecting the polite proposal-layer flag.</summary>
    Task<SpatialCanvasToolResult<CanvasCreateObjectsResultDto>> CreateObjectsAsync(
        CanvasCreateObjectsRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>Executes <c>canvas_group_section</c> respecting proposal-layer and human-drag locks.</summary>
    Task<SpatialCanvasToolResult<CanvasGroupSectionResultDto>> GroupSectionAsync(
        CanvasGroupSectionRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>Executes <c>canvas_link_objects</c> respecting the polite proposal-layer flag.</summary>
    Task<SpatialCanvasToolResult<CanvasLinkObjectsResultDto>> LinkObjectsAsync(
        CanvasLinkObjectsRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>Executes <c>canvas_reply_comment</c>.</summary>
    Task<SpatialCanvasToolResult<CanvasReplyCommentResultDto>> ReplyCommentAsync(
        CanvasReplyCommentRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>Executes <c>canvas_promote_to_work</c> respecting the polite proposal-layer flag.</summary>
    Task<SpatialCanvasToolResult<CanvasPromoteToWorkResultDto>> PromoteToWorkAsync(
        CanvasPromoteToWorkRequestDto request,
        CancellationToken cancellationToken = default);
}
