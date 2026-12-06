import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { app } from './index.js';
const projectId = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';
const viewId = '33333333-3333-4333-8333-333333333333';

function sortKeysRecursively(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysRecursively);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortKeysRecursively((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

test('Project Board OpenAPI paths, schemas, Session origin/board_task_id, and snapshot stay in sync', { concurrency: false }, async () => {
  const res = await app.handle(new Request('http://gateway.local/docs/json'));
  assert.equal(res.status, 200);
  const doc = (await res.json()) as {
    paths: Record<string, Record<string, unknown>>;
    components: { schemas: Record<string, Record<string, unknown>> };
  };

  const expectedPaths: Array<[string, string[]]> = [
    ['/api/v1/projects/{projectId}/notes', ['get', 'put']],
    ['/api/v1/projects/{projectId}/board/settings', ['get', 'put']],
    ['/api/v1/projects/{projectId}/board/sync', ['post']],
    ['/api/v1/projects/{projectId}/board/coordinator/plan', ['post']],
    ['/api/v1/projects/{projectId}/board/coordinator/apply-plan', ['post']],
    ['/api/v1/projects/{projectId}/board/coordinator/autopilot', ['get', 'put']],
    ['/api/v1/projects/{projectId}/board/tasks', ['get', 'post']],
    ['/api/v1/projects/{projectId}/board/tasks/promote-from-spatial', ['post']],
    ['/api/v1/projects/{projectId}/board/tasks/{taskId}', ['get', 'patch', 'delete']],
    ['/api/v1/projects/{projectId}/board/tasks/{taskId}/resolve-conflict', ['post']],
    ['/api/v1/projects/{projectId}/board/tasks/{taskId}/dispatch', ['post']],
    ['/api/v1/projects/{projectId}/board/tasks/{taskId}/diff', ['get']],
    ['/api/v1/projects/{projectId}/board/tasks/{taskId}/approve', ['post']],
    ['/api/v1/projects/{projectId}/board/tasks/{taskId}/request-changes', ['post']],
    ['/api/v1/projects/{projectId}/board/tasks/{taskId}/cancel', ['post']],
    ['/api/v1/projects/{projectId}/board/events', ['get']],
    ['/api/v1/board/tasks', ['get']],
    ['/api/v1/board/summary', ['get']],
    ['/api/v1/board/events', ['get']],
    ['/api/v1/board/views', ['get', 'post']],
    ['/api/v1/board/views/{viewId}', ['patch', 'delete']],
  ];

  for (const [openApiPath, methods] of expectedPaths) {
    assert.ok(doc.paths[openApiPath], `Missing OpenAPI path ${openApiPath}`);
    for (const method of methods) {
      assert.ok(doc.paths[openApiPath]?.[method], `Missing ${method.toUpperCase()} on ${openApiPath}`);
    }
  }

  for (const schemaName of [
    'ProjectBoardSettings',
    'UpdateProjectBoardSettingsRequest',
    'ProjectBoardSyncResult',
    'ProjectBoardChecklistItem',
    'ProjectBoardAssignee',
    'ProjectBoardSpatialRef',
    'ProjectBoardDiffStats',
    'ProjectBoardTaskSnapshot',
    'ProjectBoardSyncConflict',
    'ProjectBoardTask',
    'CreateProjectBoardTaskRequest',
    'UpdateProjectBoardTaskRequest',
    'ResolveProjectBoardConflictRequest',
    'DispatchProjectBoardTaskRequest',
    'ProjectBoardDiffFile',
    'ProjectBoardTaskDiff',
    'ApproveProjectBoardTaskRequest',
    'RequestTaskChangesRequest',
    'ProjectBoardViewFilters',
    'ProjectBoardViewConfig',
    'ProjectBoardView',
    'CreateProjectBoardViewRequest',
    'UpdateProjectBoardViewRequest',
    'ProjectBoardProjectSummaryItem',
    'ProjectBoardSummary',
    'ProjectBoardEvent',
    'SpatialObjectKind',
    'SpatialLwwTimestamp',
    'SpatialBoardObject',
    'SpatialPropertyOp',
    'SpatialBoardOpsRequest',
    'SpatialBoardRejectedOp',
    'SpatialBoardOpsResponse',
    'SpatialBoardSnapshot',
    'PromoteFromSpatialRequest',
    'SpatialObjectTaskLink',
    'PromoteFromSpatialResult',
    'ProjectNotes',
    'UpdateProjectNotesRequest',
    'CoordinatorTaskDraft',
    'CoordinatorPlanRequest',
    'CoordinatorPlanResult',
    'CoordinatorApplyPlanRequest',
    'CoordinatorApplyPlanResult',
    'UpdateProjectAutopilotRequest',
    'ProjectAutopilotState',
  ]) {
    assert.ok(doc.components.schemas[schemaName], `Missing OpenAPI schema ${schemaName}`);
  }

  // Verify "board" spatial object kind is exposed in SpatialObjectKind, SpatialBoardObject, and SpatialPropertyOp.
  const spatialKindEnum = doc.components.schemas.SpatialObjectKind?.enum as string[] | undefined;
  assert.ok(spatialKindEnum?.includes('board'), 'SpatialObjectKind enum must include "board"');
  const boardObjProps = doc.components.schemas.SpatialBoardObject?.properties as Record<string, Record<string, unknown>>;
  assert.ok(
    (boardObjProps?.kind?.enum as string[] | undefined)?.includes('board'),
    'SpatialBoardObject.kind enum must include "board"',
  );
  const propOpProps = doc.components.schemas.SpatialPropertyOp?.properties as Record<string, Record<string, unknown>>;
  assert.ok(
    (propOpProps?.kind?.enum as string[] | undefined)?.includes('board'),
    'SpatialPropertyOp.kind enum must include "board"',
  );

  // Verify PromoteFromSpatialRequest / SpatialObjectTaskLink / PromoteFromSpatialResult wire contracts.
  assert.deepEqual(doc.components.schemas.PromoteFromSpatialRequest?.required, ['session_id', 'object_ids']);
  assert.deepEqual(doc.components.schemas.SpatialObjectTaskLink?.required, ['object_id', 'task_id', 'task_key']);
  assert.deepEqual(doc.components.schemas.PromoteFromSpatialResult?.required, [
    'mode',
    'parent_task_id',
    'tasks',
    'updated_object_links',
    'spatial_seq',
  ]);

  // Verify Phase 3 (#56) Notes, Coordinator Planner, Autopilot, and ProjectBoardEvent wire contracts.
  assert.deepEqual(doc.components.schemas.ProjectNotes?.required, [
    'project_id',
    'content_md',
    'resolved_file_path',
    'storage_mode',
    'revision',
    'last_synced_hash',
    'updated_at_unix_ms',
  ]);
  assert.deepEqual(doc.components.schemas.UpdateProjectNotesRequest?.required, ['content_md']);
  assert.deepEqual(doc.components.schemas.CoordinatorTaskDraft?.required, [
    'draft_id',
    'title',
    'description_md',
    'checklist',
    'priority',
    'status',
    'assignee',
    'labels',
    'depends_on_draft_ids',
    'depends_on_task_ids',
  ]);
  assert.deepEqual(doc.components.schemas.CoordinatorPlanRequest?.required, ['goal']);
  assert.deepEqual(doc.components.schemas.CoordinatorPlanResult?.required, [
    'project_id',
    'goal',
    'summary',
    'planner_source',
    'auto_applied',
    'drafts',
    'created_tasks',
  ]);
  assert.deepEqual(doc.components.schemas.CoordinatorApplyPlanRequest?.required, ['drafts']);
  assert.deepEqual(doc.components.schemas.CoordinatorApplyPlanResult?.required, ['project_id', 'created_tasks']);
  assert.deepEqual(doc.components.schemas.ProjectAutopilotState?.required, [
    'project_id',
    'autopilot_enabled',
    'max_concurrency',
    'active_task_count',
    'active_task_ids',
    'queued_ready_count',
    'blocked_task_count',
    'blocked_tasks',
    'last_tick_at_unix_ms',
    'last_error',
    'updated_at_unix_ms',
  ]);

  const boardEventProps = doc.components.schemas.ProjectBoardEvent?.properties as Record<string, Record<string, unknown>>;
  assert.ok(boardEventProps?.notes, 'ProjectBoardEvent.notes must be exposed in OpenAPI');
  assert.ok(boardEventProps?.autopilot, 'ProjectBoardEvent.autopilot must be exposed in OpenAPI');
  const boardEventTypeEnum = boardEventProps?.event_type?.enum as string[] | undefined;
  assert.ok(boardEventTypeEnum?.includes('notes_updated'), 'ProjectBoardEvent.event_type must include "notes_updated"');
  assert.ok(
    boardEventTypeEnum?.includes('autopilot_updated'),
    'ProjectBoardEvent.event_type must include "autopilot_updated"',
  );

  const sessionProps = doc.components.schemas.Session?.properties as Record<string, unknown>;
  const createSessionProps = doc.components.schemas.CreateSessionRequest?.properties as Record<string, unknown>;
  assert.ok(sessionProps?.origin, 'Session.origin must be exposed in OpenAPI');
  assert.ok(sessionProps?.board_task_id, 'Session.board_task_id must be exposed in OpenAPI');
  assert.ok(createSessionProps?.origin, 'CreateSessionRequest.origin must be exposed in OpenAPI');
  assert.ok(createSessionProps?.board_task_id, 'CreateSessionRequest.board_task_id must be exposed in OpenAPI');

  const snapshotPath = resolve(import.meta.dir, '../tests/__snapshots__/openapi.external.json');
  const committedSnapshot = readFileSync(snapshotPath, 'utf8').replace(/\r\n/g, '\n');
  const liveSerialized = JSON.stringify(sortKeysRecursively(doc), null, 2) + '\n';
  assert.equal(liveSerialized, committedSnapshot, 'openapi.external.json snapshot must match sorted /docs/json');
});
