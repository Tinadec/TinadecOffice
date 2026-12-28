import type { AnyElysia } from 'elysia';
import { proxyRaw, proxySse } from './coreClient.js';
import { createSseResponse } from './streaming.js';
import { externalJsonResponse } from './externalDtoOpenApi.js';
import { registerDenvBridgeRoutes } from './denvBridgeRoutes.js';
import { registerExternalImRoutes } from './externalImRoutes.js';

/**
 * Companion domain contract forwarding (spec: add-companion-mode, Task 4). Every route forwards
 * Core's bytes, status, ProblemDetails and headers verbatim; the Gateway keeps no companion
 * state, recomputes nothing and never rewrites a refusal code. `If-Match`, `ETag` and
 * `Idempotency-Key` travel through `forwardHeaders` untouched.
 *
 * Order matters: Elysia resolves matching routes in registration order, so the static
 * `/api/v1/companions/activity` must be registered before `/api/v1/companions/:companionId`,
 * otherwise the literal segment is consumed as a companion id.
 */

type Verb = 'GET' | 'POST' | 'PATCH' | 'DELETE';

interface CompanionRoute {
  method: Verb;
  path: string;
  summary: string;
  /** Response component for the success status; omitted for a bodyless 204. */
  response?: string;
  status?: 200 | 201 | 204;
  /** Server-sent events: the body must stream through instead of being buffered as JSON. */
  stream?: boolean;
}

// The complete surface Core actually serves (`AspNetCore/Endpoints/CompanionEndpoints.cs` and
// `CompanionConversationEndpoints.cs`). Keep this list exhaustive and ordered: `companionRoutes.test.ts`
// pins the set so a contract entry cannot silently disappear or turn into a ghost route.
const companionRoutes: CompanionRoute[] = [
  { method: 'GET', path: '/api/v1/companion-settings', summary: 'Read companion settings (main companion and global autonomy pause)', response: 'CompanionSettings' },
  { method: 'PATCH', path: '/api/v1/companion-settings', summary: 'Update companion settings', response: 'CompanionSettings' },
  { method: 'GET', path: '/api/v1/companion-connections', summary: 'List every companion connection binding with its owner name', response: 'CompanionConnectionOverviewList' },
  // BYO Live2D registry. `companion-avatars` is its own static prefix, so it is grouped with the
  // other static companion paths and before any `/companions/:companionId` route. `import` is
  // listed before the id route even though the methods differ, so a future GET id route cannot
  // shadow it by registration order.
  { method: 'GET', path: '/api/v1/companion-avatars/sdk', summary: 'Read BYO Cubism Core SDK status', response: 'CompanionLive2dSdkStatus' },
  { method: 'POST', path: '/api/v1/companion-avatars/sdk', summary: 'Import BYO Cubism Core SDK', response: 'CompanionLive2dSdkStatus' },
  { method: 'POST', path: '/api/v1/companion-avatars/sdk/import', summary: 'Import BYO Cubism Core SDK (alias)', response: 'CompanionLive2dSdkStatus' },
  { method: 'DELETE', path: '/api/v1/companion-avatars/sdk', summary: 'Delete BYO Cubism Core SDK', status: 204 },
  { method: 'GET', path: '/api/v1/companion-avatars/sdk/:asset', summary: 'Serve BYO Cubism Core SDK script or wasm binary' },
  { method: 'POST', path: '/api/v1/companion-avatars/images', summary: 'Upload a custom raster avatar image for a companion', response: 'CompanionAvatarImage' },
  { method: 'GET', path: '/api/v1/companion-avatars/images/:imageId', summary: 'Serve a custom companion avatar image' },
  { method: 'DELETE', path: '/api/v1/companion-avatars/images/:imageId', summary: 'Delete a custom companion avatar image', status: 204 },
  { method: 'GET', path: '/api/v1/companion-avatars', summary: 'List imported Live2D models', response: 'CompanionAvatarList' },
  { method: 'POST', path: '/api/v1/companion-avatars/import', summary: 'Import a model directory (Core copies it into its own storage root)', response: 'CompanionAvatar' },
  { method: 'GET', path: '/api/v1/companion-avatars/:avatarId/assets/*', summary: 'Serve non-script Live2D model asset bytes' },
  { method: 'DELETE', path: '/api/v1/companion-avatars/:avatarId', summary: 'Delete an imported model and its copied directory', status: 204 },
  // Static companion paths first — see the ordering note above.
  { method: 'GET', path: '/api/v1/companions/activity', summary: 'Companion activity feed', response: 'CompanionActivityList' },
  { method: 'GET', path: '/api/v1/companions', summary: 'List companions (optionally including archived)', response: 'CompanionList' },
  { method: 'POST', path: '/api/v1/companions', summary: 'Create a companion', response: 'CompanionDetail' },
  { method: 'GET', path: '/api/v1/companions/:companionId', summary: 'Read a companion profile and autonomy rules', response: 'CompanionDetail' },
  { method: 'PATCH', path: '/api/v1/companions/:companionId', summary: 'Update a companion profile (If-Match revision)', response: 'CompanionDetail' },
  { method: 'POST', path: '/api/v1/companions/:companionId/archive', summary: 'Archive a companion (If-Match revision)', response: 'CompanionDetail' },
  { method: 'POST', path: '/api/v1/companions/:companionId/autonomy/tick', summary: 'Run one bounded autonomy tick for a companion', response: 'CompanionAutonomyTickResult' },
  { method: 'POST', path: '/api/v1/companions/:companionId/emote', summary: 'Record a gesture at the companion (activity only, never a message)', response: 'CompanionActivity' },
  { method: 'GET', path: '/api/v1/companions/:companionId/mandates', summary: 'List standing autonomy authorizations', response: 'CompanionMandateList' },
  { method: 'POST', path: '/api/v1/companions/:companionId/mandates/:mandateId/decision', summary: 'Approve or deny one standing authorization (If-Match revision)', response: 'CompanionMandate' },
  { method: 'GET', path: '/api/v1/companion-recruitments', summary: 'Recruit proposals raised by companions', response: 'CompanionRecruitmentList' },
  { method: 'POST', path: '/api/v1/companion-recruitments/:recruitmentId/decision', summary: 'Approve (creates the companion) or deny a recruit proposal (If-Match revision)', response: 'CompanionRecruitment' },
  { method: 'GET', path: '/api/companions/conversations/:conversationId/recruitment-events', summary: 'List autonomous companion recruitment & pull-in events for a conversation', response: 'CompanionRecruitmentEventList' },
  { method: 'POST', path: '/api/companions/recruitment-events/:eventId/approve', summary: 'Approve a pending autonomous recruitment or pull-in event', response: 'CompanionRecruitmentEvent' },
  { method: 'POST', path: '/api/companions/recruitment-events/:eventId/reject', summary: 'Reject a pending autonomous recruitment or pull-in event', response: 'CompanionRecruitmentEvent' },
  { method: 'POST', path: '/api/companions/recruitment-events/:eventId/undo', summary: 'Undo an applied or approved recruitment/pull-in event', response: 'CompanionRecruitmentEvent' },
  { method: 'GET', path: '/api/v1/companion-conversations/:conversationId/recruitment-events', summary: 'List autonomous companion recruitment & pull-in events for a conversation (v1 alias)', response: 'CompanionRecruitmentEventList' },
  { method: 'POST', path: '/api/v1/companion-recruitment-events/:eventId/approve', summary: 'Approve a pending autonomous recruitment or pull-in event (v1 alias)', response: 'CompanionRecruitmentEvent' },
  { method: 'POST', path: '/api/v1/companion-recruitment-events/:eventId/reject', summary: 'Reject a pending autonomous recruitment or pull-in event (v1 alias)', response: 'CompanionRecruitmentEvent' },
  { method: 'POST', path: '/api/v1/companion-recruitment-events/:eventId/undo', summary: 'Undo an applied or approved recruitment/pull-in event (v1 alias)', response: 'CompanionRecruitmentEvent' },
  { method: 'GET', path: '/api/v1/companions/:companionId/memories', summary: 'List or search private memories (q, limit)', response: 'CompanionMemoryList' },
  { method: 'POST', path: '/api/v1/companions/:companionId/memories', summary: 'Write a private memory', response: 'CompanionMemory' },
  { method: 'PATCH', path: '/api/v1/companions/:companionId/memories/:memoryId', summary: 'Edit a private memory (If-Match revision)', response: 'CompanionMemory' },
  { method: 'DELETE', path: '/api/v1/companions/:companionId/memories/:memoryId', summary: 'Delete a private memory (If-Match revision)', status: 204 },
  { method: 'GET', path: '/api/v1/companions/:companionId/skills', summary: 'List companion skill bindings', response: 'CompanionSkillList' },
  { method: 'POST', path: '/api/v1/companions/:companionId/skills', summary: 'Bind a skill to a companion', response: 'CompanionSkill' },
  { method: 'PATCH', path: '/api/v1/companions/:companionId/skills/:bindingId', summary: 'Update a skill binding (If-Match revision)', response: 'CompanionSkill' },
  { method: 'DELETE', path: '/api/v1/companions/:companionId/skills/:bindingId', summary: 'Delete a skill binding (If-Match revision)', status: 204 },
  { method: 'GET', path: '/api/v1/companions/:companionId/connections', summary: 'List companion connection bindings', response: 'CompanionConnectionList' },
  { method: 'POST', path: '/api/v1/companions/:companionId/connections', summary: 'Bind a connection to a companion', response: 'CompanionConnection' },
  { method: 'PATCH', path: '/api/v1/companions/:companionId/connections/:bindingId', summary: 'Update a connection binding (If-Match revision)', response: 'CompanionConnection' },
  { method: 'DELETE', path: '/api/v1/companions/:companionId/connections/:bindingId', summary: 'Delete a connection binding (If-Match revision)', status: 204 },
  { method: 'GET', path: '/api/v1/companions/:companionId/schedules', summary: 'List companion schedules', response: 'CompanionScheduleList' },
  { method: 'POST', path: '/api/v1/companions/:companionId/schedules', summary: 'Create companion schedule', response: 'CompanionSchedule' },
  { method: 'PATCH', path: '/api/v1/companions/:companionId/schedules/:scheduleId', summary: 'Update companion schedule', response: 'CompanionSchedule' },
  { method: 'DELETE', path: '/api/v1/companions/:companionId/schedules/:scheduleId', summary: 'Delete companion schedule', status: 204 },
  { method: 'POST', path: '/api/v1/companions/:companionId/schedules/:scheduleId/trigger', summary: 'Trigger a companion schedule immediately', response: 'CompanionScheduleTriggerResult' },
  { method: 'GET', path: '/api/v1/companions/:companionId/plans', summary: 'List companion plans', response: 'CompanionPlanList' },
  { method: 'POST', path: '/api/v1/companions/:companionId/plans', summary: 'Create companion plan', response: 'CompanionPlan' },
  { method: 'PATCH', path: '/api/v1/companions/:companionId/plans/:planId', summary: 'Update companion plan', response: 'CompanionPlan' },
  { method: 'DELETE', path: '/api/v1/companions/:companionId/plans/:planId', summary: 'Delete companion plan', status: 204 },
  { method: 'GET', path: '/api/v1/companions/:companionId/todos', summary: 'List companion todos', response: 'CompanionTodoList' },
  { method: 'POST', path: '/api/v1/companions/:companionId/todos', summary: 'Create companion todo', response: 'CompanionTodo' },
  { method: 'PATCH', path: '/api/v1/companions/:companionId/todos/:todoId', summary: 'Update companion todo', response: 'CompanionTodo' },
  { method: 'DELETE', path: '/api/v1/companions/:companionId/todos/:todoId', summary: 'Delete companion todo', status: 204 },
  { method: 'GET', path: '/api/v1/companions/:companionId/conversations', summary: 'List conversations for a companion', response: 'CompanionConversationList' },
  { method: 'POST', path: '/api/v1/companions/:companionId/conversations', summary: 'Ensure a private chat or create a group', response: 'CompanionConversation' },
  { method: 'GET', path: '/api/v1/companion-conversations/:conversationId', summary: 'Read one companion conversation with members', response: 'CompanionConversation' },
  { method: 'PATCH', path: '/api/v1/companion-conversations/:conversationId', summary: 'Update a companion conversation or topic title', response: 'CompanionConversation' },
  { method: 'GET', path: '/api/v1/companion-conversations', summary: 'List every conversation across companions (companion_id, kind, origin, limit)', response: 'CompanionConversationList' },
  { method: 'POST', path: '/api/v1/companion-conversations/:conversationId/members', summary: 'Invite a companion (creates a linked group from a private chat)', response: 'CompanionConversation' },
  { method: 'DELETE', path: '/api/v1/companion-conversations/:conversationId/members/:companionId', summary: 'Remove a companion from a conversation', response: 'CompanionConversation' },
  { method: 'GET', path: '/api/v1/companion-conversations/:conversationId/messages', summary: 'List messages after a seq cursor (after_seq, limit)', response: 'CompanionMessageList' },
  { method: 'POST', path: '/api/v1/companion-conversations/:conversationId/messages', summary: 'Post a user message and create the runs it owes (Idempotency-Key)', response: 'CompanionSendMessageResult' },
  { method: 'POST', path: '/api/v1/companion-conversations/:conversationId/messages/:messageId/topic', summary: 'Idempotently create or enter a context-isolated topic anchored to an existing message', response: 'CompanionEnsureTopicResult' },
  { method: 'GET', path: '/api/v1/companion-conversations/:conversationId/topics', summary: 'List context-isolated child topics under a parent conversation', response: 'CompanionConversationList' },
  { method: 'POST', path: '/api/v1/companion-conversations/:conversationId/topics', summary: 'Start a new context-isolated topic directly in a parent conversation (Idempotency-Key)', response: 'CompanionStartTopicResult' },
  { method: 'POST', path: '/api/v1/companion-conversations/:conversationId/pause', summary: 'Pause or resume a conversation', response: 'CompanionConversation' },
  { method: 'GET', path: '/api/v1/companion-runs/:runId', summary: 'Poll one companion run', response: 'CompanionRun' },
  // The live feed is the one companion route that is not JSON. It is listed here so the contract
  // pin covers it, and the handler below streams instead of buffering.
  { method: 'GET', path: '/api/v1/companion-events', summary: 'Companion activity SSE (companion.activity | companion.run | companion.settings, 15s heartbeat)', stream: true },
];

/** Core owns companion identity, visibility, revisions, budgets and refusals. */
export function registerCompanionRoutes(app: AnyElysia, forwardHeaders: (request: Request) => Record<string, string>) {
  for (const route of companionRoutes) {
    app.route(route.method, route.path, async context => {
      const request = context.request as Request;
      const url = new URL(request.url);
      const headers = forwardHeaders(request);
      if (route.stream) {
        // A long-lived stream: no idle cut-off, no buffering, and client abort propagated so the
        // upstream subscription ends with the downstream one.
        keepStreamOpen(context.server, request);
        const cursor = url.searchParams.get('after_seq') ?? request.headers.get('last-event-id') ?? request.headers.get('Last-Event-ID');
        const search = new URLSearchParams(url.searchParams);
        if (cursor) search.set('after_seq', cursor);
        const suffix = search.toString() ? `?${search.toString()}` : '';
        const response = await proxySse(`${url.pathname}${suffix}`, {
          headers: { ...headers, ...(cursor ? { 'last-event-id': cursor } : {}) },
          signal: request.signal,
        });
        const set = context.set as { headers: Record<string, string | number> };
        set.headers['content-type'] = response.headers.get('content-type') ?? 'text/event-stream';
        set.headers['cache-control'] = 'no-cache, no-transform';
        set.headers['x-accel-buffering'] = 'no';
        return createSseResponse(response, request.signal, set.headers);
      }
      const body: unknown = context.body;
      return proxyRaw(url.pathname + url.search, {
        method: route.method,
        headers,
        // GET/DELETE never carry a body; every write forwards the parsed JSON verbatim.
        body: route.method === 'GET' || route.method === 'DELETE' || body === undefined
          ? undefined
          : JSON.stringify(body),
        signal: request.signal,
      });
    }, { detail: {
      summary: route.summary,
      tags: ['Companions'],
      responses: route.stream
        ? { 200: { description: route.summary, content: { 'text/event-stream': { schema: { type: 'string' } } } } }
        : route.response
          ? { [route.status ?? 200]: externalJsonResponse(route.response, route.summary) }
          : { 204: { description: 'Deleted; Core returned no content.' } },
    } as never });
  }
  registerDenvBridgeRoutes(app, forwardHeaders);
  registerExternalImRoutes(app, forwardHeaders);
}

/** Bun's idle timeout is shorter than Core's heartbeat; the stream must opt out per request. */
function keepStreamOpen(server: { timeout(request: Request, seconds: number): void } | null | undefined, request: Request) {
  try { server?.timeout(request, 0); } catch { /* app.handle() in tests has no server */ }
}
