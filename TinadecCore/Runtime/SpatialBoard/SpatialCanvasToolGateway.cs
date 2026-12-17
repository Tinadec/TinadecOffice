using System.Text.Json;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Runtime.SpatialBoard;

/// <summary>
/// Runtime implementation of <see cref="ISpatialCanvasToolGateway"/> covering all 7 governed AI
/// Spatial Canvas virtual tools keyed by first-class <c>board_id</c>:
/// <c>canvas_read_viewport</c>, <c>canvas_read_selection</c>, <c>canvas_create_objects</c>,
/// <c>canvas_group_section</c>, <c>canvas_link_objects</c>, <c>canvas_reply_comment</c>,
/// and <c>canvas_promote_to_work</c>.
/// Enforces the polite AI etiquette iron law: mutating tools default to <c>proposal_layer = true</c>
/// and NEVER overwrite objects actively dragged/locked by a human collaborator.
/// </summary>
public sealed class SpatialCanvasToolGateway : ISpatialCanvasToolGateway
{
    private const int DefaultViewportLimit = 100;
    private const int MaxViewportLimit = 500;
    private const double DefaultViewportWidth = 1440;
    private const double DefaultViewportHeight = 900;

    private readonly SpatialBoardCoordinator _coordinator;
    private readonly SpatialPresenceHub _presenceHub;

    public SpatialCanvasToolGateway(
        SpatialBoardCoordinator coordinator,
        SpatialPresenceHub presenceHub)
    {
        _coordinator = coordinator ?? throw new ArgumentNullException(nameof(coordinator));
        _presenceHub = presenceHub ?? throw new ArgumentNullException(nameof(presenceHub));
    }

    public async Task<SpatialCanvasToolResult<CanvasReadViewportResultDto>> ReadViewportAsync(
        CanvasReadViewportRequestDto request,
        CancellationToken cancellationToken = default)
    {
        if (request is null || string.IsNullOrWhiteSpace(request.BoardId))
            return SpatialCanvasToolResult<CanvasReadViewportResultDto>.Fail("invalid_request", "board_id is required.");

        var boardId = request.BoardId.Trim();
        var snapshot = await _coordinator.GetSnapshotAsync(boardId, includeDeleted: false, cancellationToken).ConfigureAwait(false);

        var viewport = request.Viewport;
        if (viewport is null && !string.IsNullOrWhiteSpace(request.ClientId))
        {
            viewport = snapshot.Collaborators
                .FirstOrDefault(c => string.Equals(c.ClientId, request.ClientId.Trim(), StringComparison.OrdinalIgnoreCase))
                ?.Viewport;
        }

        var limit = Math.Clamp(request.Limit <= 0 ? DefaultViewportLimit : request.Limit, 1, MaxViewportLimit);
        IEnumerable<SpatialBoardObjectDto> query = snapshot.Objects.Values;

        if (viewport is not null)
        {
            var zoom = viewport.Zoom > 0 && double.IsFinite(viewport.Zoom) ? viewport.Zoom : 1.0;
            var viewW = (request.Width is > 0 && double.IsFinite(request.Width.Value) ? request.Width.Value : DefaultViewportWidth) / zoom;
            var viewH = (request.Height is > 0 && double.IsFinite(request.Height.Value) ? request.Height.Value : DefaultViewportHeight) / zoom;
            var minX = viewport.X;
            var minY = viewport.Y;
            var maxX = minX + viewW;
            var maxY = minY + viewH;

            query = query.Where(o =>
                o.X + Math.Max(1, o.Width) >= minX
                && o.X <= maxX
                && o.Y + Math.Max(1, o.Height) >= minY
                && o.Y <= maxY);
        }

        var ordered = query
            .OrderBy(o => o.SortKey, StringComparer.Ordinal)
            .ThenBy(o => o.Id, StringComparer.Ordinal)
            .ToList();

        var truncated = ordered.Count > limit;
        var selectedObjects = truncated ? ordered.Take(limit).ToList() : ordered;
        var visibleIds = new HashSet<string>(selectedObjects.Select(o => o.Id), StringComparer.Ordinal);

        IReadOnlyList<SpatialBoardCommentPinDto> comments = [];
        if (request.IncludeComments)
        {
            comments = viewport is null
                ? snapshot.Comments
                : snapshot.Comments.Where(c =>
                    (!string.IsNullOrWhiteSpace(c.ObjectId) && visibleIds.Contains(c.ObjectId!))
                    || (c.X >= viewport.X
                        && c.X <= viewport.X + ((request.Width ?? DefaultViewportWidth) / Math.Max(0.01, viewport.Zoom))
                        && c.Y >= viewport.Y
                        && c.Y <= viewport.Y + ((request.Height ?? DefaultViewportHeight) / Math.Max(0.01, viewport.Zoom))))
                    .ToList();
        }

        return SpatialCanvasToolResult<CanvasReadViewportResultDto>.Ok(new CanvasReadViewportResultDto
        {
            BoardId = boardId,
            Seq = snapshot.Seq,
            Viewport = viewport,
            Objects = selectedObjects,
            Comments = comments,
            Truncated = truncated
        });
    }

    public async Task<SpatialCanvasToolResult<CanvasReadSelectionResultDto>> ReadSelectionAsync(
        CanvasReadSelectionRequestDto request,
        CancellationToken cancellationToken = default)
    {
        if (request is null || string.IsNullOrWhiteSpace(request.BoardId))
            return SpatialCanvasToolResult<CanvasReadSelectionResultDto>.Fail("invalid_request", "board_id is required.");

        var boardId = request.BoardId.Trim();
        var snapshot = await _coordinator.GetSnapshotAsync(boardId, includeDeleted: false, cancellationToken).ConfigureAwait(false);

        var selectedIds = new List<string>();
        if (request.ObjectIds is { Count: > 0 } explicitIds)
        {
            selectedIds.AddRange(explicitIds.Where(id => !string.IsNullOrWhiteSpace(id)).Select(id => id.Trim()).Distinct(StringComparer.Ordinal));
        }
        else if (!string.IsNullOrWhiteSpace(request.ClientId))
        {
            var collab = snapshot.Collaborators
                .FirstOrDefault(c => string.Equals(c.ClientId, request.ClientId.Trim(), StringComparison.OrdinalIgnoreCase));
            if (collab?.Selection is { Length: > 0 } sel)
                selectedIds.AddRange(sel.Distinct(StringComparer.Ordinal));
        }

        var idSet = new HashSet<string>(selectedIds, StringComparer.Ordinal);
        if (request.IncludeChildren && idSet.Count > 0)
        {
            var added = true;
            while (added)
            {
                added = false;
                foreach (var obj in snapshot.Objects.Values)
                {
                    if (!string.IsNullOrWhiteSpace(obj.ParentId)
                        && idSet.Contains(obj.ParentId!)
                        && idSet.Add(obj.Id))
                    {
                        added = true;
                    }
                }
            }
        }

        var objects = snapshot.Objects.Values
            .Where(o => idSet.Contains(o.Id))
            .OrderBy(o => o.SortKey, StringComparer.Ordinal)
            .ThenBy(o => o.Id, StringComparer.Ordinal)
            .ToList();

        var comments = request.IncludeComments
            ? snapshot.Comments.Where(c => !string.IsNullOrWhiteSpace(c.ObjectId) && idSet.Contains(c.ObjectId!)).ToList()
            : (IReadOnlyList<SpatialBoardCommentPinDto>)[];

        return SpatialCanvasToolResult<CanvasReadSelectionResultDto>.Ok(new CanvasReadSelectionResultDto
        {
            BoardId = boardId,
            Seq = snapshot.Seq,
            SelectedIds = selectedIds,
            Objects = objects,
            Comments = comments
        });
    }

    public async Task<SpatialCanvasToolResult<CanvasCreateObjectsResultDto>> CreateObjectsAsync(
        CanvasCreateObjectsRequestDto request,
        CancellationToken cancellationToken = default)
    {
        if (request is null || string.IsNullOrWhiteSpace(request.BoardId))
            return SpatialCanvasToolResult<CanvasCreateObjectsResultDto>.Fail("invalid_request", "board_id is required.");
        if (request.Objects is null || request.Objects.Count == 0)
            return SpatialCanvasToolResult<CanvasCreateObjectsResultDto>.Fail("invalid_request", "At least one object input is required.");

        var boardId = request.BoardId.Trim();
        var effectiveProposalLayer = ResolveProposalLayer(request.ProposalLayer, request.Policy);
        var respectLocks = request.Policy?.RespectHumanLocks ?? true;
        var writerId = ResolveAiWriterId(request.Policy);
        var humanLocks = respectLocks ? _presenceHub.GetHumanLockedObjectIds(boardId) : [];

        var ops = new List<SpatialPropertyOpDto>(request.Objects.Count);
        var preRejected = new List<SpatialBoardRejectedOpDto>();

        for (var i = 0; i < request.Objects.Count; i++)
        {
            var item = request.Objects[i];
            var objId = !string.IsNullOrWhiteSpace(item.ObjectId)
                ? item.ObjectId.Trim()
                : $"ai_{Guid.NewGuid():N}"[..20];
            var clientOpId = $"ai-create-{i}-{Guid.NewGuid():N}"[..28];

            if (respectLocks && humanLocks.TryGetValue(objId, out var lockingClient))
            {
                preRejected.Add(new SpatialBoardRejectedOpDto
                {
                    ClientOpId = clientOpId,
                    ObjectId = objId,
                    Code = "human_locked",
                    Message = $"Object '{objId}' is currently dragged/locked by human collaborator '{lockingClient}'."
                });
                continue;
            }

            var props = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
            if (item.Props is not null)
            {
                foreach (var (k, v) in item.Props)
                    props[k] = v.Clone();
            }
            ApplyProposalProps(props, effectiveProposalLayer, request.Policy);

            var effectiveParentId = !string.IsNullOrWhiteSpace(item.ParentId)
                ? item.ParentId.Trim()
                : (!string.IsNullOrWhiteSpace(request.Policy?.TargetSectionId) ? request.Policy!.TargetSectionId!.Trim() : null);

            ops.Add(new SpatialPropertyOpDto
            {
                ClientOpId = clientOpId,
                ObjectId = objId,
                Kind = string.IsNullOrWhiteSpace(item.Kind) ? "sticky" : item.Kind.Trim().ToLowerInvariant(),
                ParentId = effectiveParentId,
                HasParentId = effectiveParentId is not null,
                X = item.X,
                Y = item.Y,
                Width = item.Width > 0 ? item.Width : 220,
                Height = item.Height > 0 ? item.Height : 160,
                Rotation = item.Rotation,
                Props = props
            });
        }

        if (ops.Count == 0)
        {
            var snap = await _coordinator.GetSnapshotAsync(boardId, includeDeleted: false, cancellationToken).ConfigureAwait(false);
            return SpatialCanvasToolResult<CanvasCreateObjectsResultDto>.Ok(new CanvasCreateObjectsResultDto
            {
                BoardId = boardId,
                Seq = snap.Seq,
                ProposalLayer = effectiveProposalLayer,
                CreatedObjects = [],
                RejectedOps = preRejected
            });
        }

        try
        {
            var applied = await _coordinator.ApplyOpsAsync(boardId, new SpatialBoardOpsRequestDto
            {
                BoardId = boardId,
                ClientId = writerId,
                BaseSeq = 0,
                Ops = ops
            }, senderConnectionId: null, cancellationToken).ConfigureAwait(false);

            var allRejected = new List<SpatialBoardRejectedOpDto>(preRejected.Count + applied.RejectedOps.Count);
            allRejected.AddRange(preRejected);
            allRejected.AddRange(applied.RejectedOps);

            return SpatialCanvasToolResult<CanvasCreateObjectsResultDto>.Ok(new CanvasCreateObjectsResultDto
            {
                BoardId = boardId,
                Seq = applied.Seq,
                ProposalLayer = effectiveProposalLayer,
                CreatedObjects = applied.Objects.Values.ToList(),
                RejectedOps = allRejected
            });
        }
        catch (SpatialBoardValidationException ex)
        {
            return SpatialCanvasToolResult<CanvasCreateObjectsResultDto>.Fail(ex.Code, ex.Message);
        }
    }

    public async Task<SpatialCanvasToolResult<CanvasGroupSectionResultDto>> GroupSectionAsync(
        CanvasGroupSectionRequestDto request,
        CancellationToken cancellationToken = default)
    {
        if (request is null || string.IsNullOrWhiteSpace(request.BoardId))
            return SpatialCanvasToolResult<CanvasGroupSectionResultDto>.Fail("invalid_request", "board_id is required.");
        if (request.ObjectIds is null || request.ObjectIds.Count == 0)
            return SpatialCanvasToolResult<CanvasGroupSectionResultDto>.Fail("invalid_request", "object_ids must contain at least one object.");

        var boardId = request.BoardId.Trim();
        var effectiveProposalLayer = ResolveProposalLayer(request.ProposalLayer, request.Policy);
        var respectLocks = request.Policy?.RespectHumanLocks ?? true;
        var writerId = ResolveAiWriterId(request.Policy);

        var snapshot = await _coordinator.GetSnapshotAsync(boardId, includeDeleted: false, cancellationToken).ConfigureAwait(false);
        var humanLocks = respectLocks ? _presenceHub.GetHumanLockedObjectIds(boardId) : [];

        var sectionId = !string.IsNullOrWhiteSpace(request.SectionId)
            ? request.SectionId.Trim()
            : (!string.IsNullOrWhiteSpace(request.Policy?.TargetSectionId)
                ? request.Policy!.TargetSectionId!.Trim()
                : $"sec_{Guid.NewGuid():N}"[..20]);

        if (respectLocks && humanLocks.TryGetValue(sectionId, out var secLockHolder))
        {
            return SpatialCanvasToolResult<CanvasGroupSectionResultDto>.Fail(
                "human_locked",
                $"Target section '{sectionId}' is currently dragged/locked by human collaborator '{secLockHolder}'.");
        }

        var skipped = new List<SpatialCanvasSkippedObjectDto>();
        var eligible = new List<SpatialBoardObjectDto>();

        foreach (var rawId in request.ObjectIds.Where(id => !string.IsNullOrWhiteSpace(id)).Select(id => id.Trim()).Distinct(StringComparer.Ordinal))
        {
            if (string.Equals(rawId, sectionId, StringComparison.Ordinal))
                continue;

            if (!snapshot.Objects.TryGetValue(rawId, out var obj))
            {
                skipped.Add(new SpatialCanvasSkippedObjectDto
                {
                    ObjectId = rawId,
                    Reason = "not_found"
                });
                continue;
            }

            // Polite AI iron law: NEVER overwrite or reparent an object currently dragged by a human!
            if (respectLocks && humanLocks.TryGetValue(rawId, out var lockedBy))
            {
                skipped.Add(new SpatialCanvasSkippedObjectDto
                {
                    ObjectId = rawId,
                    Reason = "human_locked",
                    LockedByClientId = lockedBy
                });
                continue;
            }

            eligible.Add(obj);
        }

        if (eligible.Count == 0)
        {
            return SpatialCanvasToolResult<CanvasGroupSectionResultDto>.Ok(new CanvasGroupSectionResultDto
            {
                BoardId = boardId,
                Seq = snapshot.Seq,
                ProposalLayer = effectiveProposalLayer,
                Section = snapshot.Objects.GetValueOrDefault(sectionId),
                GroupedObjectIds = [],
                SkippedObjects = skipped
            });
        }

        var pad = Math.Clamp(double.IsFinite(request.Padding) ? request.Padding : 32, 8, 256);
        var minX = eligible.Min(o => o.X) - pad;
        var minY = eligible.Min(o => o.Y) - pad - 36; // room for section header
        var maxX = eligible.Max(o => o.X + Math.Max(1, o.Width)) + pad;
        var maxY = eligible.Max(o => o.Y + Math.Max(1, o.Height)) + pad;

        var sectionProps = new Dictionary<string, JsonElement>(StringComparer.Ordinal)
        {
            ["title"] = JsonSerializer.SerializeToElement(string.IsNullOrWhiteSpace(request.Title) ? "Proposed Group" : request.Title.Trim()),
            ["grouped_object_ids"] = JsonSerializer.SerializeToElement(eligible.Select(e => e.Id).ToArray())
        };
        ApplyProposalProps(sectionProps, effectiveProposalLayer, request.Policy);

        var ops = new List<SpatialPropertyOpDto>(1 + eligible.Count)
        {
            new()
            {
                ClientOpId = $"ai-sec-{Guid.NewGuid():N}"[..24],
                ObjectId = sectionId,
                Kind = "section",
                X = minX,
                Y = minY,
                Width = Math.Max(200, maxX - minX),
                Height = Math.Max(140, maxY - minY),
                Props = sectionProps
            }
        };

        // Only reparent existing objects directly when explicitly non-proposal OR when organizing a target section
        // (and NEVER any human-locked object, already filtered out above).
        var groupedIds = new List<string>(eligible.Count);
        foreach (var obj in eligible)
        {
            groupedIds.Add(obj.Id);
            if (!effectiveProposalLayer || !string.IsNullOrWhiteSpace(request.Policy?.TargetSectionId))
            {
                ops.Add(new SpatialPropertyOpDto
                {
                    ClientOpId = $"ai-grp-{obj.Id}"[..Math.Min(32, $"ai-grp-{obj.Id}".Length)],
                    ObjectId = obj.Id,
                    ParentId = sectionId,
                    HasParentId = true
                });
            }
        }

        var applied = await _coordinator.ApplyOpsAsync(boardId, new SpatialBoardOpsRequestDto
        {
            BoardId = boardId,
            ClientId = writerId,
            BaseSeq = snapshot.Seq,
            Ops = ops
        }, senderConnectionId: null, cancellationToken).ConfigureAwait(false);

        return SpatialCanvasToolResult<CanvasGroupSectionResultDto>.Ok(new CanvasGroupSectionResultDto
        {
            BoardId = boardId,
            Seq = applied.Seq,
            ProposalLayer = effectiveProposalLayer,
            Section = applied.Objects.GetValueOrDefault(sectionId),
            GroupedObjectIds = groupedIds,
            SkippedObjects = skipped
        });
    }

    public async Task<SpatialCanvasToolResult<CanvasLinkObjectsResultDto>> LinkObjectsAsync(
        CanvasLinkObjectsRequestDto request,
        CancellationToken cancellationToken = default)
    {
        if (request is null || string.IsNullOrWhiteSpace(request.BoardId))
            return SpatialCanvasToolResult<CanvasLinkObjectsResultDto>.Fail("invalid_request", "board_id is required.");
        if (string.IsNullOrWhiteSpace(request.SourceObjectId) || string.IsNullOrWhiteSpace(request.TargetObjectId))
            return SpatialCanvasToolResult<CanvasLinkObjectsResultDto>.Fail("invalid_request", "source_object_id and target_object_id are required.");

        var boardId = request.BoardId.Trim();
        var srcId = request.SourceObjectId.Trim();
        var tgtId = request.TargetObjectId.Trim();
        if (string.Equals(srcId, tgtId, StringComparison.Ordinal))
            return SpatialCanvasToolResult<CanvasLinkObjectsResultDto>.Fail("invalid_request", "Cannot link an object to itself.");

        var snapshot = await _coordinator.GetSnapshotAsync(boardId, includeDeleted: false, cancellationToken).ConfigureAwait(false);
        if (!snapshot.Objects.TryGetValue(srcId, out var srcObj))
            return SpatialCanvasToolResult<CanvasLinkObjectsResultDto>.Fail("object_not_found", $"Source object '{srcId}' was not found.");
        if (!snapshot.Objects.TryGetValue(tgtId, out var tgtObj))
            return SpatialCanvasToolResult<CanvasLinkObjectsResultDto>.Fail("object_not_found", $"Target object '{tgtId}' was not found.");

        var effectiveProposalLayer = ResolveProposalLayer(request.ProposalLayer, request.Policy);
        var writerId = ResolveAiWriterId(request.Policy);
        var connectorId = $"conn_{Guid.NewGuid():N}"[..20];

        var props = new Dictionary<string, JsonElement>(StringComparer.Ordinal)
        {
            ["source_id"] = JsonSerializer.SerializeToElement(srcId),
            ["target_id"] = JsonSerializer.SerializeToElement(tgtId),
            ["connector_kind"] = JsonSerializer.SerializeToElement(string.IsNullOrWhiteSpace(request.ConnectorKind) ? "arrow" : request.ConnectorKind.Trim())
        };
        if (!string.IsNullOrWhiteSpace(request.Label))
            props["label"] = JsonSerializer.SerializeToElement(request.Label.Trim());
        ApplyProposalProps(props, effectiveProposalLayer, request.Policy);

        var applied = await _coordinator.ApplyOpsAsync(boardId, new SpatialBoardOpsRequestDto
        {
            BoardId = boardId,
            ClientId = writerId,
            BaseSeq = snapshot.Seq,
            Ops =
            [
                new SpatialPropertyOpDto
                {
                    ClientOpId = $"ai-link-{Guid.NewGuid():N}"[..24],
                    ObjectId = connectorId,
                    Kind = "connector",
                    X = (srcObj.X + tgtObj.X) / 2.0,
                    Y = (srcObj.Y + tgtObj.Y) / 2.0,
                    Width = 120,
                    Height = 40,
                    Props = props
                }
            ]
        }, senderConnectionId: null, cancellationToken).ConfigureAwait(false);

        return SpatialCanvasToolResult<CanvasLinkObjectsResultDto>.Ok(new CanvasLinkObjectsResultDto
        {
            BoardId = boardId,
            Seq = applied.Seq,
            ProposalLayer = effectiveProposalLayer,
            Connector = applied.Objects.GetValueOrDefault(connectorId)
        });
    }

    public async Task<SpatialCanvasToolResult<CanvasReplyCommentResultDto>> ReplyCommentAsync(
        CanvasReplyCommentRequestDto request,
        CancellationToken cancellationToken = default)
    {
        if (request is null || string.IsNullOrWhiteSpace(request.BoardId) || string.IsNullOrWhiteSpace(request.PinId))
            return SpatialCanvasToolResult<CanvasReplyCommentResultDto>.Fail("invalid_request", "board_id and pin_id are required.");
        if (string.IsNullOrWhiteSpace(request.Body))
            return SpatialCanvasToolResult<CanvasReplyCommentResultDto>.Fail("invalid_request", "body is required.");

        var boardId = request.BoardId.Trim();
        var effectiveProposalLayer = ResolveProposalLayer(request.ProposalLayer, request.Policy);
        var updatedPin = await _coordinator.AddCommentReplyAsync(boardId, request.PinId.Trim(), new ReplySpatialCommentRequestDto
        {
            AuthorId = request.Policy?.AuthorAgentId ?? "ai-assistant",
            AuthorName = request.Policy?.AuthorDisplayName ?? "AI Assistant",
            AuthorKind = "ai",
            Body = request.Body.Trim(),
            Mentions = request.Mentions?.ToList()
        }, cancellationToken).ConfigureAwait(false);

        if (updatedPin is null)
            return SpatialCanvasToolResult<CanvasReplyCommentResultDto>.Fail("comment_not_found", $"Comment pin '{request.PinId}' was not found.");

        return SpatialCanvasToolResult<CanvasReplyCommentResultDto>.Ok(new CanvasReplyCommentResultDto
        {
            BoardId = boardId,
            PinId = updatedPin.PinId,
            ProposalLayer = effectiveProposalLayer,
            Reply = updatedPin.Replies.LastOrDefault()
        });
    }

    public async Task<SpatialCanvasToolResult<CanvasPromoteToWorkResultDto>> PromoteToWorkAsync(
        CanvasPromoteToWorkRequestDto request,
        CancellationToken cancellationToken = default)
    {
        if (request is null || string.IsNullOrWhiteSpace(request.BoardId))
            return SpatialCanvasToolResult<CanvasPromoteToWorkResultDto>.Fail("invalid_request", "board_id is required.");
        if (string.IsNullOrWhiteSpace(request.Title))
            return SpatialCanvasToolResult<CanvasPromoteToWorkResultDto>.Fail("invalid_request", "title is required.");

        var boardId = request.BoardId.Trim();
        var effectiveProposalLayer = ResolveProposalLayer(request.ProposalLayer, request.Policy);
        var writerId = ResolveAiWriterId(request.Policy);
        var snapshot = await _coordinator.GetSnapshotAsync(boardId, includeDeleted: false, cancellationToken).ConfigureAwait(false);

        var sourceObjects = (request.SourceObjectIds ?? [])
            .Where(id => !string.IsNullOrWhiteSpace(id))
            .Select(id => id.Trim())
            .Where(snapshot.Objects.ContainsKey)
            .Select(id => snapshot.Objects[id])
            .ToList();

        var cardX = sourceObjects.Count > 0 ? sourceObjects.Max(o => o.X + Math.Max(1, o.Width)) + 48 : 120;
        var cardY = sourceObjects.Count > 0 ? sourceObjects.Min(o => o.Y) : 120;
        var workCardId = $"work_{Guid.NewGuid():N}"[..20];
        var workItemId = effectiveProposalLayer ? null : $"wi_{Guid.NewGuid():N}"[..20];

        var props = new Dictionary<string, JsonElement>(StringComparer.Ordinal)
        {
            ["title"] = JsonSerializer.SerializeToElement(request.Title.Trim()),
            ["description"] = JsonSerializer.SerializeToElement(request.DescriptionMd ?? string.Empty),
            ["status"] = JsonSerializer.SerializeToElement(effectiveProposalLayer ? "proposed" : "promoted"),
            ["source_object_ids"] = JsonSerializer.SerializeToElement(sourceObjects.Select(o => o.Id).ToArray())
        };
        if (!string.IsNullOrWhiteSpace(request.ProjectId))
            props["project_id"] = JsonSerializer.SerializeToElement(request.ProjectId.Trim());
        if (!string.IsNullOrWhiteSpace(request.ModeSlug))
            props["mode_slug"] = JsonSerializer.SerializeToElement(request.ModeSlug.Trim());
        if (!string.IsNullOrWhiteSpace(request.TargetNodeId))
            props["target_node_id"] = JsonSerializer.SerializeToElement(request.TargetNodeId.Trim());
        if (workItemId is not null)
            props["work_item_id"] = JsonSerializer.SerializeToElement(workItemId);
        ApplyProposalProps(props, effectiveProposalLayer, request.Policy);

        var applied = await _coordinator.ApplyOpsAsync(boardId, new SpatialBoardOpsRequestDto
        {
            BoardId = boardId,
            ClientId = writerId,
            BaseSeq = snapshot.Seq,
            Ops =
            [
                new SpatialPropertyOpDto
                {
                    ClientOpId = $"ai-promote-{Guid.NewGuid():N}"[..24],
                    ObjectId = workCardId,
                    Kind = "work",
                    X = cardX,
                    Y = cardY,
                    Width = 320,
                    Height = 180,
                    Props = props
                }
            ]
        }, senderConnectionId: null, cancellationToken).ConfigureAwait(false);

        return SpatialCanvasToolResult<CanvasPromoteToWorkResultDto>.Ok(new CanvasPromoteToWorkResultDto
        {
            BoardId = boardId,
            Seq = applied.Seq,
            ProposalLayer = effectiveProposalLayer,
            WorkCardObject = applied.Objects.GetValueOrDefault(workCardId),
            WorkItemId = workItemId,
            OfficeSessionId = snapshot.SessionId != Guid.Empty ? snapshot.SessionId.ToString("D") : null
        });
    }

    private static bool ResolveProposalLayer(bool requestFlag, SpatialCanvasProposalPolicyDto? policy) =>
        policy is null ? requestFlag : (requestFlag && policy.ProposalLayer);

    private static string ResolveAiWriterId(SpatialCanvasProposalPolicyDto? policy) =>
        !string.IsNullOrWhiteSpace(policy?.AuthorAgentId) ? $"ai:{policy.AuthorAgentId.Trim()}" : "ai:canvas-tool";

    private static void ApplyProposalProps(
        Dictionary<string, JsonElement> props,
        bool proposalLayer,
        SpatialCanvasProposalPolicyDto? policy)
    {
        props["proposal"] = JsonSerializer.SerializeToElement(proposalLayer);
        props["proposal_layer"] = JsonSerializer.SerializeToElement(proposalLayer);
        props["ai_proposed"] = JsonSerializer.SerializeToElement(proposalLayer);
        if (proposalLayer)
        {
            props["layer"] = JsonSerializer.SerializeToElement("proposal");
            if (!props.ContainsKey("proposal_status"))
                props["proposal_status"] = JsonSerializer.SerializeToElement("pending");
        }
        if (!string.IsNullOrWhiteSpace(policy?.ProposalTag))
            props["proposal_tag"] = JsonSerializer.SerializeToElement(policy.ProposalTag.Trim());
        if (!string.IsNullOrWhiteSpace(policy?.AuthorAgentId))
            props["author_agent_id"] = JsonSerializer.SerializeToElement(policy.AuthorAgentId.Trim());
        if (!string.IsNullOrWhiteSpace(policy?.AuthorDisplayName))
            props["author_display_name"] = JsonSerializer.SerializeToElement(policy.AuthorDisplayName.Trim());
    }
}
