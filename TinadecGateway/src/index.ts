/**
 * TinadecGateway — 独立 Bun 包，薄代理 BFF/API 层。
 * 外部契约：全量 snake_case + RFC9457 ProblemDetails + 薄代理透传
 */

import { Elysia, t } from 'elysia';
import { createHmac } from 'node:crypto';
import { swagger } from '@elysiajs/swagger';
import { getConfig } from './config.js';
import { coreUrl, isCancellationError, proxyJson, proxyRaw, proxySse } from './coreClient.js';
import { proxyToolRuntimeJson, toolRuntimeUrl } from './toolRuntimeClient.js';
import { isPublicPath } from './auth.js';
import { buildTargetWsUrl } from './websocket.js';
import { createSseResponse, proxyStream, setStreamHeaders } from './streaming.js';
import { ensureRequestId, PRINCIPAL_VALUE } from './headers.js';
import {
  buildCorePrincipalForwardHeaders,
  createWebAuthRuntime,
  evaluateWebAdmission,
  isStrictLoopbackRequest,
  type AuthenticatedPrincipal,
  type ServerLike,
} from './webAuth.js';
import { isWebPublicApiPath, registerWebServerPlugin } from './webServerPlugin.js';
import { validateInteractionBody } from './mappers/interactionsMapper.js';
import { mapProjects } from './mappers/projectMapper.js';
import { mapSessions } from './mappers/sessionMapper.js';
import { mapMessages } from './mappers/messageMapper.js';
import { mapRuns } from './mappers/runMapper.js';
import { mapHealth } from './mappers/healthMapper.js';
import { mapReadiness, mapModelReadiness } from './mappers/readinessMapper.js';
import { mapOrchestration } from './mappers/orchestrationMapper.js';
import { mapTaskNodes } from './mappers/taskNodeMapper.js';
import { mapContextVersions } from './mappers/contextVersionMapper.js';
import { mapCoreErrorToExternal, toProblemDetails } from './mappers/errorMapper.js';
import {
  agentPackApplyHeaderParameters,
  agentPackApplyRequestBody,
  agentPackEnvelopeRequestBody,
  agentPackJsonResponse,
  agentPackOpenApiSchemas,
  agentPackProblemResponse,
} from './agentPackOpenApi.js';
import { externalDtoSchemas, externalJsonRequest, externalJsonResponse } from './externalDtoOpenApi.js';
import { registerCompanionRoutes } from './companionRoutes.js';
import { companionOpenApiSchemas } from './companionOpenApi.js';
import { registerTinaChatRoutes, tinaChatSchemas } from './tinaChatRoutes.js';
import { registerOrganizationRoutes, organizationSchemas } from './organizationRoutes.js';
import { registerToolsSettingsRoutes, toolsSettingsSchemas } from './toolsSettingsRoutes.js';
import { registerStorageRoutes, storageSchemas } from './storageRoutes.js';
import { contextMemorySchemas, registerContextMemoryRoutes } from './contextMemoryRoutes.js';
import { liveExplainerSchemas, registerLiveExplainerRoutes } from './liveExplainerRoutes.js';
import { registerProjectBoardRoutes, projectBoardSchemas } from './projectBoardRoutes.js';
import { registerSpatialBoardRoutes } from './spatialBoardRoutes.js';
import { registerTeammateControlRoutes, teammateControlSchemas } from './teammateControlRoutes.js';
import { registerPreferencesRoutes } from './preferencesRoutes.js';
import { PeerTlsServer } from './peers/peerTlsServer.js';
import { PeerClientPool } from './peers/peerClientPool.js';
import { registerPeerRoutes } from './peers/peerProxyRoutes.js';
import {
  finalizeRequestTiming,
  logRequestTiming,
  measureSegment,
  requestTimingFor,
  shouldSample,
  startRequestTiming,
} from './timing.js';
import { resolveRunSessionId } from './runSessionLookup.js';

const config = getConfig();
const requestPrincipals = new WeakMap<Request, AuthenticatedPrincipal>();
const webAuthRuntime = createWebAuthRuntime();
const peerTlsServer = new PeerTlsServer({
  coreUrl,
  bindHost: config.peerBindHost,
  listenPortOverride: config.peerListenPortOverride,
  hostControlToken: () => process.env.TINADEC_HOST_CONTROL_TOKEN?.trim() || undefined,
  unifiedControlUrl: config.unifiedControlUrl,
  unifiedAccessToken: config.unifiedAccessToken ? () => config.unifiedAccessToken! : undefined,
  enableAutoUnifiedToken: true,
  unifiedPreferredNodeId: config.unifiedPreferredNodeId,
  unifiedAllowCommunity: config.unifiedAllowCommunity,
});
const peerClientPool = new PeerClientPool({
  coreUrl,
});

interface SpatialBoardWsBridge {
  onClientMessage(raw: unknown): void;
  close(): void;
}

const activeSpatialBoardWs = new Map<unknown, SpatialBoardWsBridge>();

function resolveWsConnectionKey(ws: unknown): unknown {
  if (ws && typeof ws === 'object') {
    const candidate = ws as { raw?: unknown; id?: string };
    if (candidate.raw !== undefined) return candidate.raw;
    if (typeof candidate.id === 'string' && candidate.id.length > 0) return candidate.id;
  }
  return ws;
}

function serializeWsFrame(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString('utf8');
  if (ArrayBuffer.isView(raw)) {
    return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8');
  }
  return JSON.stringify(raw ?? {});
}

function createSpatialBoardWsBridge(options: {
  downstream: { send(data: string): unknown; close(code?: number, reason?: string): unknown };
  sessionId?: string;
  boardId?: string;
  request: Request;
}): SpatialBoardWsBridge {
  const { downstream, sessionId, boardId, request } = options;
  const reqUrl = new URL(request.url);
  const fwdHeaders = forwardHeaders(request);

  const queryStorageId = reqUrl.searchParams.get('storage_id')?.trim();
  if (queryStorageId && !fwdHeaders['x-tinadec-storage-id']) {
    fwdHeaders['x-tinadec-storage-id'] = queryStorageId;
  }

  const wsPath = boardId
    ? `/api/v1/spatial-boards/${encodeURIComponent(boardId)}/ws`
    : `/api/v1/sessions/${encodeURIComponent(sessionId ?? '')}/spatial-board/ws`;

  const targetUrl = buildTargetWsUrl(
    {
      target: 'core',
      path: wsPath,
    },
    reqUrl.searchParams,
  );

  let closed = false;
  let upstream: WebSocket | null = null;
  const pendingFrames: string[] = [];

  try {
    upstream = new WebSocket(targetUrl, { headers: fwdHeaders } as never);

    upstream.onopen = () => {
      if (closed || !upstream) return;
      while (pendingFrames.length > 0 && upstream.readyState === WebSocket.OPEN) {
        const next = pendingFrames.shift();
        if (next !== undefined) upstream.send(next);
      }
    };

    upstream.onmessage = (event) => {
      if (closed) return;
      try {
        if (typeof event.data === 'string') {
          downstream.send(event.data);
        } else if (event.data instanceof ArrayBuffer) {
          downstream.send(Buffer.from(event.data).toString('utf8'));
        } else if (ArrayBuffer.isView(event.data)) {
          downstream.send(
            Buffer.from(event.data.buffer, event.data.byteOffset, event.data.byteLength).toString('utf8'),
          );
        } else {
          downstream.send(String(event.data));
        }
      } catch {
        // Downstream socket closed.
      }
    };

    upstream.onclose = () => {
      if (closed) return;
      closed = true;
      try {
        downstream.close();
      } catch {
        // Already closed.
      }
    };

    upstream.onerror = () => {
      if (closed) return;
      try {
        downstream.send(
          JSON.stringify({
            type: 'error',
            code: 'core_ws_unreachable',
            message: 'Upstream Core spatial board WebSocket disconnected.',
          }),
        );
      } catch {
        // Ignore send failure on closing socket.
      }
    };
  } catch {
    closed = true;
    try {
      downstream.close(1011, 'Failed to connect to Core spatial board WebSocket');
    } catch {
      // Ignore close failure.
    }
  }

  return {
    onClientMessage(raw: unknown) {
      if (closed || !upstream) return;
      const frame = serializeWsFrame(raw);
      if (upstream.readyState === WebSocket.OPEN) {
        upstream.send(frame);
      } else if (upstream.readyState === WebSocket.CONNECTING && pendingFrames.length < 128) {
        pendingFrames.push(frame);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      pendingFrames.length = 0;
      if (upstream) {
        try {
          upstream.close();
        } catch {
          // Already closed.
        }
        upstream = null;
      }
    },
  };
}

function setStatus(set: { status?: number | string }, status: number) {
  set.status = status;
}

function corsHeadersFor(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {};
  if (origin && isOriginAllowed(origin)) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-credentials'] = 'true';
    headers['vary'] = 'Origin';
    // The renderer is a different origin from this gateway (app://bundle when packaged,
    // 127.0.0.1:5173 in dev), so a header missing from this list is invisible to it no
    // matter what the response carries. server-timing is what the desktop read path
    // measures; unexposed, the whole observation goes silently blank in the real app
    // while still passing in Node, where CORS is not enforced.
    headers['access-control-expose-headers'] = 'etag, x-request-id, x-tinadec-storage-id, content-disposition, server-timing';
  }
  return headers;
}

const ALLOWED_ORIGINS: (string | RegExp)[] = [
  /^http:\/\/127\.0\.0\.1:\d+$/,
  /^http:\/\/localhost:\d+$/,
  // The packaged desktop renderer loads its own bundle over this scheme, so its requests
  // carry a real origin instead of the opaque `null` a file:// page reports. `'file://'`
  // used to sit here and never matched anything: browsers send the literal string `null`
  // for a file:// document, so the entry was dead weight rather than a policy.
  'app://bundle',
  'tauri://localhost',
  'https://tauri.localhost',
  ...config.corsExtraOrigins.map((origin) => {
    if (origin.startsWith('*.')) {
      const suffix = origin.slice(1);
      return new RegExp(`https?://[^/]*${suffix.replace(/\./g, '\\.')}$`);
    }
    return origin;
  }),
];

function isOriginAllowed(origin: string): boolean {
  return ALLOWED_ORIGINS.some((pattern) => {
    if (typeof pattern === 'string') return pattern === origin;
    return pattern.test(origin);
  });
}

function forwardHeaders(request: Request): Record<string, string> {
  const requestId = ensureRequestId(request.headers.get('x-request-id') ?? request.headers.get('X-Request-Id'));
  const existing: Record<string, string> = {
    'x-request-id': requestId,
    'x-tinadec-principal': PRINCIPAL_VALUE,
  };
  const ifMatch = request.headers.get('if-match') ?? request.headers.get('If-Match');
  if (ifMatch) existing['if-match'] = ifMatch;
  const idempotencyKey = request.headers.get('idempotency-key') ?? request.headers.get('Idempotency-Key');
  if (idempotencyKey) existing['idempotency-key'] = idempotencyKey;
  const principal = requestPrincipals.get(request);
  const names = ['x-tinadec-storage-id'];
  if (principal?.authMethod === 'electron_host') names.push('x-tinadec-session', 'x-tinadec-host-control');
  if (principal?.authMethod === 'anonymous_passthrough') names.push('x-tinadec-host-control');
  for (const name of names) {
    const value = request.headers.get(name);
    if (value) existing[name] = value;
  }
  return buildCorePrincipalForwardHeaders(existing, principal);
}

function setProxyResponseHeaders(
  set: { headers: Record<string, string | number> },
  requestId: string,
  responseHeaders?: Headers,
) {
  set.headers['x-request-id'] = requestId;
  set.headers['x-tinadec-principal'] = PRINCIPAL_VALUE;
  const etag = responseHeaders?.get('etag');
  if (etag) set.headers.etag = etag;
}

/**
 * 每个响应都带 Server-Timing；分段时间只出现在路由主动测量的位置，total 始终可用。
 * 日志按采样率输出，默认 0（只出头）——观测不能靠自身带来的 IO 开销换取。
 */
function emitServerTiming(
  request: Request,
  set: { headers: Record<string, string | number>; status?: number | string },
) {
  const timing = requestTimingFor(request);
  if (!timing) return;
  const snapshot = finalizeRequestTiming(timing);
  if (!snapshot) return;
  set.headers['server-timing'] = snapshot.header;
  if (shouldSample(config.perfSampleRate)) {
    logRequestTiming(
      request.method,
      new URL(request.url).pathname,
      typeof set.status === 'number' ? set.status : 0,
      snapshot,
    );
  }
}

function setToolTransportResponseHeaders(
  set: { headers: Record<string, string | number> },
  requestId: string,
  responseHeaders?: Headers,
) {
  setProxyResponseHeaders(set, requestId, responseHeaders);
  const contentType = responseHeaders?.get('content-type');
  if (contentType) set.headers['content-type'] = contentType;
}

function isLoopbackMcpRequest(
  request: Request,
  server?: { requestIP?(req: Request): { address?: string } | null } | null,
): boolean {
  return isStrictLoopbackRequest(request, server);
}

const app = new Elysia()
  .use(swagger({
    path: '/docs',
    documentation: {
      info: { title: 'Tinadec Gateway External API', version: 'v1', description: 'Stateless gateway facade – all snake_case, RFC9457 ProblemDetails, full-duplex SSE. With Core storage scopes enabled, every /api/v1 request except GET health and host-challenge requires a private trusted host credential. Managed Electron first verifies endpoint HMAC identity and injects credentials only in the main-process network layer; anonymous loopback, Agent shells, and unbound web/remote clients have no API authority.' },
      security: [{ TinadecHostControl: [] }],
      tags: [
        { name: 'Projects' }, { name: 'Sessions' }, { name: 'Messages' }, { name: 'Runs' }, { name: 'Health' }, { name: 'ModelCenter' }, { name: 'AgentCenter' }, { name: 'Agents' }, { name: 'Interactions' }, { name: 'PromptPipelines' }, { name: 'Tools' }, { name: 'System' }, { name: 'Companions' }
      ],
      // TypeBox emits valid OpenAPI schemas, but its union types are not structurally
      // assignable to openapi-types' narrower SchemaObject declaration.
      components: { securitySchemes: { TinadecHostControl: { type: 'apiKey', in: 'header', name: 'X-Tinadec-Host-Control', description: 'Private trusted host credential required by scope-enabled Core. Never expose it to Agent, renderer JavaScript, TOML, or a public frontend. Gateway only forwards a supplied credential and never signs anonymous local requests.' } }, schemas: { ...agentPackOpenApiSchemas, ...externalDtoSchemas, ...companionOpenApiSchemas, ...tinaChatSchemas, ...organizationSchemas, ...toolsSettingsSchemas, ...storageSchemas, ...contextMemorySchemas, ...liveExplainerSchemas, ...projectBoardSchemas, ...teammateControlSchemas } as never },
    }
  }))
  .onError(({ code, error, set, request }) => {
    // ponytail: minimal RFC9457 catch-all — reuse toProblemDetails/CODE_MAP, keep X-Request-Id principal
    const rid = ensureRequestId(request.headers.get('x-request-id') ?? request.headers.get('X-Request-Id'));
    set.headers['x-request-id'] = rid;
    set.headers['x-tinadec-principal'] = PRINCIPAL_VALUE;
    // 抛错/未匹配的请求不会经过 onAfterHandle，而错误恰恰是最需要耗时归因的一类。
    emitServerTiming(request, set);
    const path = new URL(request.url).pathname;
    if (isCancellationError(error, request.signal)) {
      set.status = 499;
      return '';
    }
    if (code === 'NOT_FOUND') {
      set.status = 404;
      set.headers['content-type'] = 'application/problem+json';
      return toProblemDetails(404, 'NOT_FOUND', `Route ${path} not found.`, path, rid);
    }
    if (code === 'VALIDATION') {
      set.status = 400;
      set.headers['content-type'] = 'application/problem+json';
      const detail = (error as Error)?.message ?? 'Invalid request.';
      return toProblemDetails(400, 'invalid_request', detail, path, rid);
    }
    if (code === 'INTERNAL_SERVER_ERROR' || code === 'UNKNOWN' || (code as string) === 'ERROR') {
      // Elysia already clamped the route's staged status before handing control here:
      // `elysia/dist/compose.js` wraps every handler in a catch that runs
      // `if(!set.status||set.status<300)set.status=error?.status||500`, so a route that
      // staged 201 and then threw arrives as 500 — a failed upload is never reported as a
      // success. A staged 4xx/5xx does survive and is the honest answer, so this re-states
      // the same contract explicitly instead of passing `set.status` through unchecked.
      const staged = typeof set.status === 'number' ? set.status : 0;
      const status = staged >= 400 && staged <= 599 ? staged : 500;
      set.status = status;
      set.headers['content-type'] = 'application/problem+json';
      return toProblemDetails(status, status >= 500 ? 'internal_error' : 'invalid_request', (error as Error)?.message ?? 'Internal error.', path, rid);
    }
  })
  .onRequest(({ request, set }) => {
    // 计时必须在任何早退（OPTIONS / 认证失败）之前开始，否则总耗时与分段就对不上。
    startRequestTiming(request);
    const origin = request.headers.get('origin');
    const corsHeaders = corsHeadersFor(origin);
    // /auth/* serves only the trusted main process, so no browser origin gets CORS headers there
    // and a local page cannot read the response body. Defence in depth only: CORS does not stop
    // the request being sent — Core's host gate is what refuses it.
    const allowBrowserOrigin = !new URL(request.url).pathname.startsWith('/auth/');
    if (request.method === 'OPTIONS') {
      const requestMethod = request.headers.get('access-control-request-method');
      const requestHeaders = request.headers.get('access-control-request-headers');
      if (requestMethod) corsHeaders['access-control-allow-methods'] = requestMethod;
      if (requestHeaders) corsHeaders['access-control-allow-headers'] = requestHeaders;
      else corsHeaders['access-control-allow-headers'] = 'accept, content-type, authorization, x-api-key, x-tenant-id, x-user-id, x-request-id, x-tinadec-principal, x-tinadec-storage-id, x-tinadec-session, idempotency-key, if-match, last-event-id';
      corsHeaders['access-control-max-age'] = '86400';
      if (allowBrowserOrigin) set.headers = { ...set.headers, ...corsHeaders };
      set.status = 204;
      emitServerTiming(request, set);
      return '';
    }
    if (allowBrowserOrigin) Object.assign(set.headers, corsHeaders);
    // ensure correlation id on every response
    const rid = ensureRequestId(request.headers.get('x-request-id') ?? request.headers.get('X-Request-Id'));
    set.headers['x-request-id'] = rid;
    set.headers['x-tinadec-principal'] = PRINCIPAL_VALUE;
  })
  .onRequest(async ({ request, set, server }) => {
    const path = new URL(request.url).pathname;
    if (isPublicPath(path) || isWebPublicApiPath(path)) return;
    if (path === '/api/v1/mcp/tinadec' && !isLoopbackMcpRequest(request, server as ServerLike | null)) {
      setStatus(set, 403);
      set.headers['content-type'] = 'application/problem+json';
      emitServerTiming(request, set);
      return toProblemDetails(403, 'external_network_forbidden', 'The Tinadec self-configuration MCP endpoint only accepts loopback requests.', path);
    }
    const admission = await evaluateWebAdmission({
      request,
      server: server as ServerLike | null,
      runtime: webAuthRuntime,
      mode: config.mode,
      authConfig: config.auth,
      trustProxy: config.trustProxyMode,
    });
    if (!admission.admitted) {
      setStatus(set, admission.status);
      set.headers['content-type'] = 'application/problem+json';
      emitServerTiming(request, set);
      return toProblemDetails(admission.status, admission.code, admission.message, path);
    }
    if (path.startsWith('/auth/') && admission.principal.authMethod !== 'electron_host') {
      setStatus(set, 403);
      return toProblemDetails(403, 'host_authorization_required', 'This endpoint requires a trusted desktop host.', path);
    }
    requestPrincipals.set(request, admission.principal);
  })
  // 只写响应头；不等待、不缓冲 body，SSE 与流式响应走同一条路。
  .onAfterHandle(({ request, set }) => {
    emitServerTiming(request, set);
  })
  .get('/api/v1/host-challenge', ({ set, request }) => {
    set.headers['cache-control'] = 'no-store';
    const nonces = new URL(request.url).searchParams.getAll('nonce');
    const nonce = nonces[0];
    if (nonces.length !== 1 || !nonce || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) {
      set.status = 400;
      return toProblemDetails(400, 'invalid_request', 'nonce must be one 43-character base64url value.');
    }
    const key = process.env.TINADEC_HOST_CONTROL_TOKEN;
    if (!key) {
      set.status = 503;
      return toProblemDetails(503, 'host_identity_unavailable', 'The Gateway has no trusted startup credential.');
    }
    return { role: 'gateway', nonce, proof: createHmac('sha256', key).update(`tinadec-host-v1\0gateway\0${nonce}`, 'utf8').digest('hex') };
  }, { detail: { summary: 'Prove the managed Gateway endpoint identity without sending a credential', tags: ['Health'], security: [],
    parameters: [{ name: 'nonce', in: 'query', required: true, schema: { type: 'string', minLength: 43, maxLength: 43, pattern: '^[A-Za-z0-9_-]{43}$' } }],
    responses: {
      200: { description: 'Role-bound HMAC-SHA256 proof.', content: { 'application/json': { schema: {
        type: 'object', required: ['role', 'nonce', 'proof'], properties: {
          role: { type: 'string', enum: ['gateway'] }, nonce: { type: 'string' }, proof: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        },
      } } } },
      400: { description: 'Invalid nonce.' }, 503: { description: 'No trusted startup credential is configured.' },
    },
  } })
  // Logto OIDC login passthrough — Core owns the flow; the Gateway only relays
  // redirects and the X-Tinadec-Session header the Electron main process injects.
  .get('/auth/begin', ({ request }) =>
    proxyRaw('/auth/begin', { headers: forwardHeaders(request) }), {
      detail: { summary: 'Begin Logto login', tags: ['Health'], security: [] },
    })
  .get('/auth/login', ({ request }) =>
    proxyRaw('/auth/login' + new URL(request.url).search, { headers: forwardHeaders(request) }), {
      detail: { summary: 'Start Logto login', tags: ['Health'], security: [] },
    })
  .get('/auth/callback', ({ request }) =>
    proxyRaw('/auth/callback' + new URL(request.url).search, { headers: forwardHeaders(request) }), {
      detail: { summary: 'OIDC callback', tags: ['Health'], security: [] },
    })
  .get('/auth/check', ({ request }) =>
    proxyRaw('/auth/check' + new URL(request.url).search, { headers: forwardHeaders(request) }), {
      detail: { summary: 'Poll login result', tags: ['Health'], security: [] },
    })
  .get('/auth/me', ({ request }) =>
    proxyRaw('/auth/me', { headers: forwardHeaders(request) }), {
      detail: { summary: 'Current identity', tags: ['Health'], security: [] },
    })
  .post('/auth/logout', ({ request }) =>
    proxyRaw('/auth/logout', { method: 'POST', headers: forwardHeaders(request) }), {
      detail: { summary: 'Revoke a login session', tags: ['Health'], security: [] },
    })
  .patch('/auth/profile', async ({ request }) =>
    proxyRaw('/auth/profile', {
      method: 'PATCH',
      body: await request.text(),
      headers: forwardHeaders(request),
    }), {
      detail: { summary: 'Update the Logto account profile', tags: ['Health'], security: [] },
    })
  .get('/api/v1/health', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/health', { headers });
    const rid = (headers as Record<string,string>)['x-request-id'];
    const errorCode = (result.data && typeof result.data === 'object' ? (result.data as Record<string, unknown>).code : undefined);
    if (result.status >= 400 && errorCode === 'CORE_UNREACHABLE') {
      // Gateway 自身健康、上游 Core 网络不可达：降级为 503，保留可被服务发现识别的指纹
      setStatus(set, 503);
      set.headers['content-type'] = 'application/json';
      setProxyResponseHeaders(set as never, rid);
      return {
        gateway: 'ok',
        core_status: 'unreachable',
        mode: config.mode,
        core_url: coreUrl(),
        tool_runtime_url: toolRuntimeUrl()
      };
    }
    setStatus(set, result.status);
    set.headers['content-type'] = result.status >= 400 ? 'application/problem+json' : 'application/json';
    if (result.status >= 400) {
      setProxyResponseHeaders(set as never, rid);
      return mapCoreErrorToExternal(result.status, result.data, '/api/v1/health');
    }
    const core = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>;
    const mapped = mapHealth(core, { gateway: 'ok', core_status: 'ready', mode: config.mode, core_url: coreUrl(), tool_runtime_url: toolRuntimeUrl() });
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapped;
  }, {
    detail: {
      summary: 'Health probe', security: [],
      tags: ['Health'],
      responses: {
        200: externalJsonResponse('Health', 'Gateway health fingerprint with forwarded Core health fields.'),
        503: externalJsonResponse('Health', 'Gateway healthy but Core unreachable (service-discovery degraded fingerprint).'),
      },
    },
  })
  .get('/api/v1/doctor', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/doctor', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/doctor'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Doctor checks', tags: ['Health'] } })
  .get('/api/v1/readiness', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/readiness', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/readiness'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapReadiness(result.data);
  }, { detail: { summary: 'Readiness probe', tags: ['Health'] } })
  .get('/api/v1/model-readiness', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/model-readiness', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/model-readiness'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapModelReadiness(result.data);
  }, { detail: { summary: 'Model readiness', tags: ['Health'] } })
  .post('/api/v1/model-probe', async ({ set, request, query }) => {
    const headers = forwardHeaders(request);
    const q = query as Record<string, unknown>;
    const params = new URLSearchParams();
    if (q.force === true || q.force === 'true') params.set('force', 'true');
    if (typeof q.provider_instance_id === 'string' && q.provider_instance_id.trim()) {
      params.set('provider_instance_id', q.provider_instance_id.trim());
    }
    if (typeof q.model === 'string' && q.model.trim()) {
      params.set('model', q.model.trim());
    }
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    const result = await proxyJson(`/api/v1/model-probe${suffix}`, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/model-probe'); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Model connectivity probe', tags: ['Health'], description: 'One minimal real completion through the resolved chat route or an explicit provider/model target (1 token, 10s timeout, 60s result cache). ?force=true bypasses the cache.' } })
  .get('/api/v1/model-catalog-readiness', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/model-catalog-readiness', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/model-catalog-readiness'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapModelReadiness(result.data);
  }, { detail: { summary: 'Model catalog readiness', tags: ['Health'] } })
  .get('/api/v1/model-center/snapshot', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const timing = requestTimingFor(request);
    const rid = (headers as Record<string, string>)['x-request-id'];
    // 设置页冷启动的七个读彼此独立、没有数据依赖。一次往返里并行取回，任何一段失败
    // 只降级它自己那一个分区，不让整页的 Promise.all 一起拒绝。分端点一个不少地保留：
    // 这只是可选的快路径，旧路径仍是默认可用路径。
    const read = (name: string, path: string, map: (data: unknown) => unknown = (data) => data) =>
      measureSegment(timing, `snapshot.${name}`, async () => {
        const result: Awaited<ReturnType<typeof proxyJson>> = await proxyJson(path, { headers }).catch(
          (error: unknown) => ({ status: 502, data: { code: 'CORE_UNREACHABLE', message: error instanceof Error ? error.message : 'Read failed' } }),
        );
        if (result.status >= 400) {
          return { ok: false as const, status: result.status, error: mapCoreErrorToExternal(result.status, result.data, path) };
        }
        try {
          return { ok: true as const, status: result.status, data: map(result.data) };
        } catch (error) {
          // 映射抛错是网关自己的 bug，不能冒充上游不可达，也不能穿出去把整页拒掉。
          return { ok: false as const, status: 500, error: { code: 'GATEWAY_MAPPING_FAILED', message: error instanceof Error ? error.message : 'Mapping failed' } };
        }
      });
    const [providers, templates, routes, acpAdapters, modelReadiness, catalogReadiness, readiness] = await Promise.all([
      read('providers', '/api/v1/model-providers'),
      read('templates', '/api/v1/model-provider-templates'),
      read('routes', '/api/v1/model-routes'),
      read('acp-adapters', '/api/v1/acp/adapters'),
      read('model-readiness', '/api/v1/model-readiness', mapModelReadiness),
      read('catalog-readiness', '/api/v1/model-catalog-readiness', mapModelReadiness),
      read('readiness', '/api/v1/readiness', mapReadiness),
    ]);
    const parts = {
      providers,
      templates,
      routes,
      acp_adapters: acpAdapters,
      model_readiness: modelReadiness,
      catalog_readiness: catalogReadiness,
      readiness,
    };
    // 全部失败才是失败：部分失败由调用方按分区降级，与逐端点读取时的行为一致。
    if (!Object.values(parts).some((part) => part.ok)) {
      setStatus(set, 502);
      set.headers['content-type'] = 'application/problem+json';
      return toProblemDetails(502, 'core_unreachable', 'No part of the model center snapshot could be read.', '/api/v1/model-center/snapshot', rid);
    }
    setStatus(set, 200);
    setProxyResponseHeaders(set as never, rid);
    return { parts };
  }, { detail: { summary: 'Model center cold-start snapshot (optional fast path)', tags: ['ModelCenter'], description: 'Reads the seven independent settings projections in one round trip. Each part carries its own status, so a single failing upstream degrades only its own section. The per-endpoint routes remain the default path.' } })
  .get('/api/v1/tool-layer-readiness', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/tool-layer-readiness', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/tool-layer-readiness'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapReadiness(result.data);
  }, { detail: { summary: 'Tool layer readiness', tags: ['Health'] } })
  .get('/api/v1/projects', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const params = new URLSearchParams();
    if ((query as Record<string,unknown>).lifecycle_status) params.set('lifecycle_status', String((query as Record<string,unknown>).lifecycle_status));
    const suffix = params.toString() ? `?${params.toString()}` : '';
    const result = await proxyJson(`/api/v1/projects${suffix}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/projects'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapProjects(result.data);
  }, { detail: { summary: 'List projects', tags: ['Projects'], responses: { 200: externalJsonResponse('ProjectList', 'Projects in the workspace.') } } })
  .post('/api/v1/projects', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/projects', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/projects'); }
    const mapped = mapProjects([result.data]);
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapped[0] ?? result.data;
  }, { detail: { summary: 'Create project', tags: ['Projects'], responses: { 201: externalJsonResponse('Project', 'Created project.') } }, body: t.Object({ name: t.String(), path: t.String() }, { additionalProperties: true }) })
  .patch('/api/v1/projects/:projectId', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/projects/${encodeURIComponent(params.projectId)}`;
    const result = await proxyJson(path, { method: 'PATCH', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers); return mapCoreErrorToExternal(result.status, result.data, path); }
    const mapped = mapProjects([result.data]);
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return mapped[0] ?? result.data;
  }, { detail: { summary: 'Rename project', tags: ['Projects'], responses: { 200: externalJsonResponse('Project', 'Renamed project.') } }, body: t.Object({ name: t.String() }, { additionalProperties: true }) })
  .post('/api/v1/projects/:projectId/archive', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/projects/${encodeURIComponent(params.projectId)}/archive`;
    const result = await proxyJson(path, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers); return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
  }, { detail: { summary: 'Archive project', tags: ['Projects'] } })
  .post('/api/v1/projects/:projectId/trash', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/projects/${encodeURIComponent(params.projectId)}/trash`;
    const result = await proxyJson(path, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers); return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
  }, { detail: { summary: 'Move project to trash', tags: ['Projects'] } })
  .post('/api/v1/projects/:projectId/restore', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/projects/${encodeURIComponent(params.projectId)}/restore`;
    const result = await proxyJson(path, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers); return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
  }, { detail: { summary: 'Restore project', tags: ['Projects'] } })
  .delete('/api/v1/projects/:projectId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/projects/${encodeURIComponent(params.projectId)}`;
    const result = await proxyJson(path, { method: 'DELETE', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers); return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
  }, { detail: { summary: 'Permanently delete trashed project', tags: ['Projects'] } })
  .post('/api/v1/projects/:projectId/snapshots', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/projects/${encodeURIComponent(params.projectId)}/snapshots`;
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, {
    detail: { summary: 'Create workspace snapshot', tags: ['Projects'] },
    body: t.Object({
      idempotency_key: t.Optional(t.String()),
      expected_workspace_hash: t.Optional(t.String()),
      include_hidden: t.Optional(t.Boolean()),
      max_files: t.Optional(t.Number()),
      max_bytes: t.Optional(t.Number()),
    }, { additionalProperties: true }),
  })
  // The project commander's desk (todo E4): the rollup a project-level chairman reads.
  .get('/api/v1/projects/:projectId/overview', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/projects/${encodeURIComponent(params.projectId)}/overview`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Project overview rollup', tags: ['Projects'] } })
  .get('/api/v1/projects/:projectId/snapshots', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/projects/${encodeURIComponent(params.projectId)}/snapshots`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'List workspace snapshots', tags: ['Projects'] } })
  .get('/api/v1/workspace-snapshots/:snapshotId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/workspace-snapshots/${encodeURIComponent(params.snapshotId)}`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Get workspace snapshot', tags: ['Projects'] } })
  .post('/api/v1/workspace-snapshots/:snapshotId/restore', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/workspace-snapshots/${encodeURIComponent(params.snapshotId)}/restore`;
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, {
    detail: { summary: 'Restore workspace snapshot', tags: ['Projects'] },
    body: t.Object({
      idempotency_key: t.Optional(t.String()),
      expected_workspace_hash: t.Optional(t.String()),
      allow_conflicts: t.Optional(t.Boolean()),
    }, { additionalProperties: true }),
  })
  // Per-file review of one snapshot: which paths moved, what each one looked like before, and how
  // to undo exactly one of them. Core owns the comparison; these routes only forward it, so the
  // gateway cannot become a second place that decides whether a file changed.
  .get('/api/v1/workspace-snapshots/:snapshotId/files', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/workspace-snapshots/${encodeURIComponent(params.snapshotId)}/files`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'List per-file changes of a workspace snapshot', tags: ['Projects'] } })
  .get('/api/v1/workspace-snapshots/:snapshotId/files/diff', async ({ params, query, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/workspace-snapshots/${encodeURIComponent(params.snapshotId)}/files/diff?path=${encodeURIComponent(query.path)}`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, {
    detail: { summary: 'Read the two bodies behind one file change', tags: ['Projects'] },
    query: t.Object({ path: t.String() }),
  })
  .post('/api/v1/workspace-snapshots/:snapshotId/files/restore', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/workspace-snapshots/${encodeURIComponent(params.snapshotId)}/files/restore`;
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, {
    detail: { summary: 'Restore one file from a workspace snapshot', tags: ['Projects'] },
    body: t.Object({
      path: t.String(),
      // Present-and-empty asserts "the file was absent"; omitting it is refused by Core, and that
      // distinction is the whole guard, so the schema must not rewrite one into the other.
      expected_sha256: t.Nullable(t.String()),
    }, { additionalProperties: true }),
  })
  .get('/api/v1/workspace-defaults', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const path = '/api/v1/workspace-defaults';
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Get workspace defaults', tags: ['Agents'] } })
  .put('/api/v1/workspace-defaults/draft', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = '/api/v1/workspace-defaults/draft';
    const result = await proxyJson(path, { method: 'PUT', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, {
    detail: { summary: 'Update workspace defaults draft', tags: ['Agents'] },
    body: t.Object({
      default_agent_definition_id: t.Optional(t.String()),
      default_agent_mode_id: t.Optional(t.String()),
      default_prompt_pipeline_id: t.Optional(t.String()),
    }, { additionalProperties: true }),
  })
  .post('/api/v1/workspace-defaults/publish', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const path = '/api/v1/workspace-defaults/publish';
    const result = await proxyJson(path, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Publish workspace defaults', tags: ['Agents'] } })
  .post('/api/v1/workspace-defaults/archive', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const path = '/api/v1/workspace-defaults/archive';
    const result = await proxyJson(path, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Archive workspace defaults', tags: ['Agents'] } })
  .get('/api/v1/sessions', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const params = new URLSearchParams();
    if ((query as Record<string,unknown>).project_id) params.set('projectId', String((query as Record<string,unknown>).project_id));
    if ((query as Record<string,unknown>).lifecycle_status) params.set('lifecycle_status', String((query as Record<string,unknown>).lifecycle_status));
    const result = await proxyJson(`/api/v1/sessions?${params.toString()}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/sessions'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapSessions(result.data);
  }, { detail: { summary: 'List sessions', tags: ['Sessions'], responses: { 200: externalJsonResponse('SessionList', 'Sessions in the workspace.') } } })
  .post('/api/v1/sessions', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/sessions', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/sessions'); }
    const mapped = mapSessions([result.data]);
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapped[0] ?? result.data;
  // Core owns validation, including projectless sessions and spatial composition.
  }, { detail: { summary: 'Create session', tags: ['Sessions'], requestBody: externalJsonRequest('CreateSessionRequest'), responses: { 201: externalJsonResponse('Session', 'Created session.') } } })
  .patch('/api/v1/sessions/:sessionId', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/sessions/${params.sessionId}`, { method: 'PATCH', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapSessions([result.data])[0] ?? result.data;
  }, { detail: { summary: 'Update session title and run preferences', tags: ['Sessions'], requestBody: externalJsonRequest('UpdateSessionRequest'), responses: { 200: externalJsonResponse('Session', 'Updated session and settings revision.') } } })
  .post('/api/v1/sessions/:sessionId/archive', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/archive`;
    const result = await proxyJson(path, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers); return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
  }, { detail: { summary: 'Archive session', tags: ['Sessions'] } })
  .post('/api/v1/sessions/:sessionId/trash', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/trash`;
    const result = await proxyJson(path, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers); return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
  }, { detail: { summary: 'Move session to trash', tags: ['Sessions'] } })
  .post('/api/v1/sessions/:sessionId/restore', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/restore`;
    const result = await proxyJson(path, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers); return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
  }, { detail: { summary: 'Restore session', tags: ['Sessions'] } })
  .post('/api/v1/sessions/:sessionId/migrate', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/migrate`;
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown> ?? {}, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers); return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Queue a free conversation transfer to a project storage scope', tags: ['Sessions'],
    requestBody: externalJsonRequest('SessionTransferRequest'),
    responses: { 202: externalJsonResponse('SessionTransfer', 'Durable asynchronous transfer receipt; poll session-transfers until completed.') } } })
  .delete('/api/v1/sessions/:sessionId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/sessions/${encodeURIComponent(params.sessionId)}`;
    const result = await proxyJson(path, { method: 'DELETE', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers); return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
  }, { detail: { summary: 'Permanently delete trashed session', tags: ['Sessions'] } })
  .get('/api/v1/sessions/:sessionId/messages', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/sessions/${params.sessionId}/messages`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}/messages`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapMessages(result.data);
  }, { detail: { summary: 'List messages', tags: ['Messages'], responses: { 200: externalJsonResponse('MessageList', 'Session messages.') } } })
  .post('/api/v1/sessions/:sessionId/messages', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/sessions/${params.sessionId}/messages`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}/messages`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Create message (compat)', tags: ['Messages'] }, body: t.Object({ content: t.String() }) })
  // Edit-and-resend: Core reverts the session's history to one of its messages
  // (rows stay durable; they simply stop being history). Pure pass-through — the
  // active-run refusal and the tenant check are Core's, not the Gateway's.
  .post('/api/v1/sessions/:sessionId/messages/:messageId/revert', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/sessions/${params.sessionId}/messages/${params.messageId}/revert`;
    const result = await proxyJson(path, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Revert conversation history to a message', tags: ['Messages'] } })
  // POST /api/v1/sessions/:sessionId/invoke-stream retired (plan §4.3 item 4):
  // Desktop now submits via POST /sessions/{id}/interactions and follows
  // GET /runs/{runId}/stream. The Gateway proxy is removed with the Core route.
  .get('/api/v1/sessions/:sessionId/orchestration', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/sessions/${params.sessionId}/orchestration`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}/orchestration`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapOrchestration(result.data);
  }, { detail: { summary: 'Session orchestration snapshot', tags: ['Runs'], responses: { 200: externalJsonResponse('OrchestrationSnapshot', 'Replay-derived session orchestration projection.') } } })
  .get('/api/v1/runs/:runId/orchestration', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/runs/${params.runId}/orchestration`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/runs/${params.runId}/orchestration`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapOrchestration(result.data);
  }, { detail: { summary: 'Run orchestration', tags: ['Runs'], responses: { 200: externalJsonResponse('OrchestrationSnapshot', 'Replay-derived run orchestration projection.') } } })
  .get('/api/v1/runs/:runId/agent-lineage', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/runs/${params.runId}/agent-lineage`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/runs/${params.runId}/agent-lineage`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Run agent lineage', tags: ['Runs'] } })
  .get('/api/v1/runs/:runId/correction', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/runs/${params.runId}/correction`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/runs/${params.runId}/correction`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Correction trace', tags: ['Runs'] } })
  .post('/api/v1/runs/:runId/correction/questions/:questionId/answer', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/runs/${params.runId}/correction/questions/${params.questionId}/answer`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/runs/${params.runId}/correction/questions/${params.questionId}/answer`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Answer a correction question', tags: ['Runs'] } })
  .post('/api/v1/runs/:runId/correction/feedback', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/runs/${params.runId}/correction/feedback`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/runs/${params.runId}/correction/feedback`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Submit correction feedback', tags: ['Runs'] } })
  .get('/api/v1/runs/:runId/stream', async ({ params, query, set, request, server }) => {
    keepStreamOpen(server, request);
    const headers = forwardHeaders(request);
    const url = new URL(request.url);
    const cursorFromQuery = (query as Record<string,unknown>).cursor ? String((query as Record<string,unknown>).cursor) : url.searchParams.get('cursor');
    const afterSeq = (query as Record<string,unknown>).after_seq ? String((query as Record<string,unknown>).after_seq) : url.searchParams.get('after_seq');
    const headerCursor = request.headers.get('last-event-id') ?? request.headers.get('Last-Event-ID');
    const cursor = headerCursor ?? cursorFromQuery ?? afterSeq ?? null;
    const search = new URLSearchParams();
    const turnId = (query as Record<string,unknown>).turn_id ?? (query as Record<string,unknown>).turnId;
    if (turnId) search.set('turn_id', String(turnId));
    if (cursor) search.set('after_seq', String(cursor));
    const suffix = search.toString() ? `?${search.toString()}` : '';
    const responseHeaders: Record<string,string> = { ...headers };
    if (cursor) responseHeaders['last-event-id'] = String(cursor);
    const response = await proxySse(`/api/v1/runs/${params.runId}/stream${suffix}`, { headers: responseHeaders, signal: request.signal });
    if (response.status >= 400) {
      const text = await response.text();
      let data: unknown = null; try { data = JSON.parse(text); } catch { data = { message: text }; }
      setStatus(set, response.status);
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
      return mapCoreErrorToExternal(response.status, data, `/api/v1/runs/${params.runId}/stream`);
    }
    setStatus(set, response.status);
    set.headers['content-type'] = response.headers.get('content-type') ?? 'text/event-stream';
    set.headers['cache-control'] = 'no-cache, no-transform';
    set.headers['x-accel-buffering'] = 'no';
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    // Preserve the upstream Response while ensuring 15s keepalives (< Cloudflare 100s timeout).
    return createSseResponse(response, request.signal, set.headers as Record<string, string | number>);
  }, { detail: { summary: 'Run stream (SSE)', tags: ['Runs'], description: 'Durable SSE with id=seq and event=kind, Last-Event-ID / ?cursor= & ?after_seq resume. Kinds: ack/queued/assigned/steering/context_conflict/control/ephemeral_agent/delta/done/error. occurred_at is the durable journal timestamp; idle keep-alive is an SSE comment ": heartbeat" that never advances the cursor' } })
  .get('/api/v1/runs/:runId/task-nodes', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const timing = requestTimingFor(request);
    // Core stores task nodes per session; runId alone insufficient. Try run-scoped first, fallback to session-derived via orchestration.
    const direct = await measureSegment(timing, 'task-nodes.direct', () =>
      proxyJson(`/api/v1/runs/${params.runId}/task-nodes`, { headers }));
    if (direct.status < 400) {
      setStatus(set, direct.status);
      setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
      return mapTaskNodes(direct.data);
    }
    // Fallback: derive session from run orchestration if Core has no direct route.
    // The lookup is shared with /context-versions: both routes 404 first and otherwise
    // pay the same orchestration round trip twice on every panel refresh.
    if (direct.status === 404) {
      const sessionId = await measureSegment(timing, 'task-nodes.orchestration', () =>
        resolveRunSessionId(params.runId, headers));
      if (sessionId) {
        const sessNodes = await measureSegment(timing, 'task-nodes.session', () =>
          proxyJson(`/api/v1/sessions/${sessionId}/task-nodes`, { headers }));
        setStatus(set, sessNodes.status);
        if (sessNodes.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(sessNodes.status, sessNodes.data, `/api/v1/runs/${params.runId}/task-nodes`); }
        const allRaw = mapTaskNodes(sessNodes.data);
        const all = Array.isArray(allRaw) ? allRaw as Array<{ run_id: string }> : [];
        const filtered = all.filter(n => n.run_id === params.runId);
        setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
        return filtered.length ? filtered : all;
      }
    }
    setStatus(set, direct.status);
    set.headers['content-type'] = 'application/problem+json';
    return mapCoreErrorToExternal(direct.status, direct.data, `/api/v1/runs/${params.runId}/task-nodes`);
  }, { detail: { summary: 'Run task nodes', tags: ['Runs'] } })
  .get('/api/v1/runs/:runId/context-versions', async ({ params, query, set, request }) => {
    const headers = forwardHeaders(request);
    const timing = requestTimingFor(request);
    const direct = await measureSegment(timing, 'context-versions.direct', () =>
      proxyJson(`/api/v1/runs/${params.runId}/context-versions${(() => { const s = new URLSearchParams(); if ((query as Record<string,unknown>).limit) s.set('limit', String((query as Record<string,unknown>).limit)); return s.toString() ? `?${s.toString()}` : ''; })()}`, { headers }));
    if (direct.status < 400) {
      setStatus(set, direct.status);
      setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
      return mapContextVersions(direct.data);
    }
    if (direct.status === 404) {
      const sessionId = await measureSegment(timing, 'context-versions.orchestration', () =>
        resolveRunSessionId(params.runId, headers));
      if (sessionId) {
        const search = new URLSearchParams();
        search.set('run_id', params.runId);
        if ((query as Record<string,unknown>).limit) search.set('limit', String((query as Record<string,unknown>).limit));
        const sess = await measureSegment(timing, 'context-versions.session', () =>
          proxyJson(`/api/v1/sessions/${sessionId}/context-versions?${search.toString()}`, { headers }));
        setStatus(set, sess.status);
        if (sess.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(sess.status, sess.data, `/api/v1/runs/${params.runId}/context-versions`); }
        setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
        return mapContextVersions(sess.data);
      }
    }
    setStatus(set, direct.status);
    set.headers['content-type'] = 'application/problem+json';
    return mapCoreErrorToExternal(direct.status, direct.data, `/api/v1/runs/${params.runId}/context-versions`);
  }, { detail: { summary: 'Run context versions', tags: ['Runs'] } })
  .post('/api/v1/runs/:runId/control', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/runs/${params.runId}/control`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/runs/${params.runId}/control`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Run control (pause/resume/cancel)', tags: ['Runs'] }, body: t.Object({ command: t.Optional(t.String()), action: t.Optional(t.String()), expected_context_revision: t.Optional(t.Number()), expectedContextRevision: t.Optional(t.Number()), client_control_id: t.Optional(t.String()) }, { additionalProperties: true }) })
  // ── Terminal sessions (agent terminal transport) ──────────────────────────────
  // Thin proxies: Core owns session identity, run binding, and audit events.
  // Live output travels over the already-proxied run SSE stream.
  .get('/api/v1/terminals', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URLSearchParams();
    if ((query as Record<string,unknown>).run_id) search.set('run_id', String((query as Record<string,unknown>).run_id));
    const suffix = search.toString() ? `?${search.toString()}` : '';
    const result = await proxyJson(`/api/v1/terminals${suffix}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/terminals'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Terminal sessions for a run', tags: ['Terminal'] } })
  .post('/api/v1/terminals/:terminalSessionId/stdin', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/terminals/${params.terminalSessionId}/stdin`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/terminals/${params.terminalSessionId}/stdin`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Send user input to an agent terminal session', tags: ['Terminal'] }, body: t.Object({ data: t.Optional(t.String()) }, { additionalProperties: true }) })
  .post('/api/v1/terminals/:terminalSessionId/kill', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/terminals/${params.terminalSessionId}/kill`, { method: 'POST', body: (body ?? {}) as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/terminals/${params.terminalSessionId}/kill`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Terminate an agent terminal session', tags: ['Terminal'] } })
  .get('/api/v1/sessions/:sessionId/tool-executions', async ({ params, query, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URLSearchParams();
    if ((query as Record<string,unknown>).run_id) search.set('run_id', String((query as Record<string,unknown>).run_id));
    if ((query as Record<string,unknown>).limit) search.set('limit', String((query as Record<string,unknown>).limit));
    const suffix = search.toString() ? `?${search.toString()}` : '';
    const result = await proxyJson(`/api/v1/sessions/${params.sessionId}/tool-executions${suffix}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}/tool-executions`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Session tool executions', tags: ['Runs'] } })
  // Pure passthrough: Core owns scoping, redaction and the byte budget. Never cached here —
  // a preview may contain workspace content, and Core marks it no-store.
  .get('/api/v1/tool-executions/:executionId/preview', async ({ params, query, set, request }) => {
    const headers = forwardHeaders(request);
    const maxBytes = (query as Record<string, unknown>).max_bytes;
    const suffix = maxBytes === undefined || maxBytes === '' ? '' : `?${new URLSearchParams({ max_bytes: String(maxBytes) })}`;
    const path = `/api/v1/tool-executions/${encodeURIComponent(params.executionId)}/preview`;
    const result = await proxyJson(`${path}${suffix}`, { headers });
    setStatus(set, result.status);
    set.headers['cache-control'] = 'no-store';
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Bounded result preview of one tool execution', tags: ['Runs'], responses: { 200: externalJsonResponse('ToolExecutionPreview', 'Redacted arguments and a bounded preview of what the call returned.') } } })
  .get('/api/v1/sessions/:sessionId/runs', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/sessions/${params.sessionId}/runs`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}/runs`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapRuns(result.data);
  }, { detail: { summary: 'List session runs', tags: ['Runs'], responses: { 200: externalJsonResponse('RunList', 'Durable runs for the session.') } } })
  .get('/api/v1/sessions/:sessionId/task-nodes', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/sessions/${params.sessionId}/task-nodes`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}/task-nodes`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapTaskNodes(result.data);
  }, { detail: { summary: 'Session task nodes', tags: ['Runs'], responses: { 200: externalJsonResponse('TaskNodeList', 'Task nodes across the session runs.') } } })
  .get('/api/v1/sessions/:sessionId/plan', ({ params, request }) =>
    proxyRaw(`/api/v1/sessions/${params.sessionId}/plan`, { headers: forwardHeaders(request), signal: request.signal }),
    { detail: { summary: 'Get session structured plan', tags: ['Sessions'], responses: { 200: externalJsonResponse('SessionPlan', 'Persistent session-scoped phased plan.') } } })
  .put('/api/v1/sessions/:sessionId/plan', ({ params, body, request }) =>
    proxyRaw(`/api/v1/sessions/${params.sessionId}/plan`, { method: 'PUT', body: body === undefined ? undefined : JSON.stringify(body), headers: forwardHeaders(request), signal: request.signal }),
    { detail: { summary: 'Replace session structured plan', tags: ['Sessions'], responses: { 200: externalJsonResponse('SessionPlan', 'Saved session plan with updated revision.') } } })
  .patch('/api/v1/sessions/:sessionId/plan', ({ params, body, request }) =>
    proxyRaw(`/api/v1/sessions/${params.sessionId}/plan`, { method: 'PATCH', body: body === undefined ? undefined : JSON.stringify(body), headers: forwardHeaders(request), signal: request.signal }),
    { detail: { summary: 'Patch session structured plan', tags: ['Sessions'], responses: { 200: externalJsonResponse('SessionPlan', 'Updated session plan.') } } })
  .post('/api/v1/sessions/:sessionId/plan/approve', ({ params, body, request }) =>
    proxyRaw(`/api/v1/sessions/${params.sessionId}/plan/approve`, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), headers: forwardHeaders(request), signal: request.signal }),
    { detail: { summary: 'Approve session structured plan', tags: ['Sessions'], responses: { 200: externalJsonResponse('SessionPlan', 'Approved session plan.') } } })
  .get('/api/v1/sessions/:sessionId/context-packs', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/sessions/${params.sessionId}/context-packs`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}/context-packs`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Session context packs', tags: ['Runs'] } })
  .get('/api/v1/sessions/:sessionId/context-versions', async ({ params, query, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URLSearchParams();
    if ((query as Record<string,unknown>).run_id) search.set('run_id', String((query as Record<string,unknown>).run_id));
    if ((query as Record<string,unknown>).limit) search.set('limit', String((query as Record<string,unknown>).limit));
    const suffix = search.toString() ? `?${search.toString()}` : '';
    const result = await proxyJson(`/api/v1/sessions/${params.sessionId}/context-versions${suffix}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}/context-versions`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return mapContextVersions(result.data);
  }, { detail: { summary: 'Session context versions', tags: ['Runs'], responses: { 200: externalJsonResponse('ContextVersionList', 'Context revision/patch history for the session, optionally filtered by run.') } } })
  .get('/api/v1/sessions/:sessionId/supervision-findings', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/sessions/${params.sessionId}/supervision-findings`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}/supervision-findings`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Supervision findings', tags: ['Runs'], responses: { 200: externalJsonResponse('SupervisionFindingList', 'Supervision findings for the session.') } } })
  .get('/api/v1/events', async ({ query, set, request, server }) => {
    keepStreamOpen(server, request);
    const headers = forwardHeaders(request);
    const params = new URLSearchParams();
    const q = query as Record<string,unknown>;
    if (q.session_id) params.set('sessionId', String(q.session_id));
    const cursor = (q.cursor as string) ?? (q.after_seq as string) ?? request.headers.get('last-event-id') ?? request.headers.get('Last-Event-ID');
    if (cursor) params.set('cursor', String(cursor));
    const response = await proxySse(`/api/v1/events?${params.toString()}`, { headers: { ...headers, ...(cursor ? { 'last-event-id': String(cursor) } : {}) }, signal: request.signal });
    if (response.status >= 400) {
      const text = await response.text();
      let data: unknown = null; try { data = JSON.parse(text); } catch { data = { message: text }; }
      setStatus(set, response.status);
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
      return mapCoreErrorToExternal(response.status, data, '/api/v1/events');
    }
    set.headers['content-type'] = 'text/event-stream';
    set.headers['cache-control'] = 'no-cache, no-transform';
    set.headers['x-accel-buffering'] = 'no';
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return createSseResponse(response, request.signal, set.headers as Record<string, string | number>);
  }, { detail: { summary: 'Session events SSE', tags: ['System'], description: 'Durable event journal feed (EventEnvelope): event: {EventType}, fields event_id/event_type/timestamp/session_id/run_id/payload; 15s heartbeat SSE comment; Last-Event-ID / ?cursor resume' } })
  .get('/api/v1/approvals', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const params = new URLSearchParams();
    const q = query as Record<string,unknown>;
    if (q.status) params.set('status', String(q.status));
    if (q.session_id) params.set('session_id', String(q.session_id));
    if (q.run_id) params.set('run_id', String(q.run_id));
    const suffix = params.toString() ? `?${params.toString()}` : '';
    const result = await proxyJson(`/api/v1/approvals${suffix}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/approvals'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List approvals', tags: ['System'] } })
  .get('/api/v1/approvals/policy', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const path = '/api/v1/approvals/policy';
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, {
    detail: {
      summary: 'Get effective approval policy summary',
      tags: ['System'],
      responses: { 200: externalJsonResponse('ApprovalPolicySummary', 'Effective read-only approval policy summary.') },
    },
  })
  .post('/api/v1/approvals/batch-decision', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = '/api/v1/approvals/batch-decision';
    const result = await proxyJson(path, { method: 'POST', body: (body as Record<string, unknown> | undefined) ?? {}, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, {
    detail: {
      summary: 'Decide multiple approvals in a batch',
      tags: ['System'],
      requestBody: externalJsonRequest('BatchApprovalDecisionRequest'),
      responses: { 200: externalJsonResponse('BatchApprovalDecisionResponse', 'Per-approval batch decision outcomes.') },
    },
  })
  .get('/api/v1/approval-rules', async ({ request }) => {
    const url = new URL(request.url);
    return proxyRaw(url.pathname + url.search, { headers: forwardHeaders(request) });
  }, { detail: { summary: 'List active approval rules', tags: ['System'] } })
  .post('/api/v1/approval-rules', async ({ body, set, request }) => {
    const result = await proxyJson('/api/v1/approval-rules', { method: 'POST', body: body as Record<string, unknown>, headers: forwardHeaders(request) });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/approval-rules'); }
    return result.data;
  }, { detail: { summary: 'Create approval rule', tags: ['System'] } })
  .delete('/api/v1/approval-rules/:ruleId', async ({ params, request }) =>
    proxyRaw(`/api/v1/approval-rules/${encodeURIComponent(params.ruleId)}`, {
      method: 'DELETE', headers: forwardHeaders(request),
    }), { detail: { summary: 'Revoke approval rule', tags: ['System'] } })
  .post('/api/v1/approvals/:approvalId/decision', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/approvals/${encodeURIComponent(params.approvalId)}/decision`;
    const result = await proxyJson(path, { method: 'POST', body: (body as Record<string, unknown> | undefined) ?? {}, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    return result.data;
  }, {
    detail: {
      summary: 'Decide approval',
      tags: ['System'],
      requestBody: externalJsonRequest('ApprovalDecisionRequest'),
      responses: {
        200: externalJsonResponse('ApprovalDecisionResponse', 'Approval decision outcome.'),
        202: externalJsonResponse('ApprovalDecisionResponse', 'Pending user tool action decision accepted.'),
      },
    },
  })
  .post('/api/v1/approvals/pre-authorizations', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/approvals/pre-authorizations', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/approvals/pre-authorizations'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Create pre-authorization', tags: ['System'], responses: { 201: externalJsonResponse('PreAuthorization', 'Created pre-authorization grant.') } } })
  .get('/api/v1/governance/permission-requests', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URLSearchParams();
    const q = query as Record<string, unknown>;
    for (const key of ['status', 'run_id', 'task_id']) {
      if (q[key] !== undefined && q[key] !== '') search.set(key, String(q[key]));
    }
    const suffix = search.toString() ? `?${search.toString()}` : '';
    const path = `/api/v1/governance/permission-requests${suffix}`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/governance/permission-requests'); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'List permission requests', tags: ['System'] } })
  .get('/api/v1/governance/permission-requests/:requestId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/governance/permission-requests/${encodeURIComponent(params.requestId)}`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Get permission request', tags: ['System'] } })
  .post('/api/v1/governance/permission-requests/:requestId/decision', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/governance/permission-requests/${encodeURIComponent(params.requestId)}/decision`;
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Decide permission request', tags: ['System'] } })
  .post('/api/v1/governance/policy-bundles', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = '/api/v1/governance/policy-bundles';
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Create policy bundle', tags: ['System'] } })
  .post('/api/v1/governance/policy-bundles/:bundleId/versions', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/governance/policy-bundles/${encodeURIComponent(params.bundleId)}/versions`;
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Publish policy version', tags: ['System'] } })
  .post('/api/v1/governance/policy-bundles/:bundleId/archive', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/governance/policy-bundles/${encodeURIComponent(params.bundleId)}/archive`;
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Archive policy bundle', tags: ['System'] } })
  .post('/api/v1/governance/capability-grants', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = '/api/v1/governance/capability-grants';
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Create capability grant', tags: ['System'] } })
  .post('/api/v1/governance/capability-grants/:grantId/revoke', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/governance/capability-grants/${encodeURIComponent(params.grantId)}/revoke`;
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Revoke capability grant', tags: ['System'] } })
  .post('/api/v1/governance/approval-delegations', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = '/api/v1/governance/approval-delegations';
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Create approval delegation', tags: ['System'] } })
  .post('/api/v1/governance/approval-delegations/:delegationId/revoke', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/governance/approval-delegations/${encodeURIComponent(params.delegationId)}/revoke`;
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Revoke approval delegation', tags: ['System'] } })
  .post('/api/v1/governance/capability-leases/:leaseId/revoke', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/governance/capability-leases/${encodeURIComponent(params.leaseId)}/revoke`;
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Revoke capability lease', tags: ['System'] } })
  // User tool actions are Core-owned durable records. Gateway only forwards
  // the request and response; authorization, approval, leases, snapshots,
  // idempotency, and execution state remain in Core.
  .get('/api/v1/user/tool-actions', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/user/tool-actions${new URL(request.url).search}`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      return mapCoreErrorToExternal(result.status, result.data, '/api/v1/user/tool-actions');
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'List user tool actions', tags: ['Tools'] } })
  .post('/api/v1/user/tool-actions', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = '/api/v1/user/tool-actions';
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Create user tool action', tags: ['Tools'] } })
  .get('/api/v1/user/tool-actions/:actionId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/user/tool-actions/${encodeURIComponent(params.actionId)}`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Get user tool action', tags: ['Tools'] } })
  .post('/api/v1/user/tool-actions/:actionId/resume', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/user/tool-actions/${encodeURIComponent(params.actionId)}/resume`;
    const result = await proxyJson(path, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Resume user tool action', tags: ['Tools'] } })
  .post('/api/v1/user/tool-actions/:actionId/snapshot-override', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/user/tool-actions/${encodeURIComponent(params.actionId)}/snapshot-override`;
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Override failed user action snapshot', tags: ['Tools'] } })
  .post('/api/v1/user/tool-actions/:actionId/recovery-decision', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/user/tool-actions/${encodeURIComponent(params.actionId)}/recovery-decision`;
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Decide unknown user tool action outcome', tags: ['Tools'] } })
  .get('/api/v1/memory-candidates', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URLSearchParams();
    // Only filters Core answers. A candidate has no session (it names the run that
    // proposed it), so session_id is not forwarded: a knob the wire advertises but
    // Core ignores is worse than no knob, because the caller cannot tell a filtered
    // empty queue from an unfiltered one.
    for (const key of ['status', 'scope', 'kind', 'run_id', 'project_id', 'limit']) {
      const value = (query as Record<string,unknown>)[key];
      if (value !== undefined && value !== '') search.set(key, String(value));
    }
    const suffix = search.toString() ? `?${search.toString()}` : '';
    const result = await proxyJson(`/api/v1/memory-candidates${suffix}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/memory-candidates'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List memory candidates', tags: ['System'] } })
  .post('/api/v1/memory-candidates/:candidateId/promote', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/memory-candidates/${params.candidateId}/promote`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/memory-candidates/${params.candidateId}/promote`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Promote memory candidate', tags: ['System'] } })
  .post('/api/v1/memory-candidates/:candidateId/reject', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/memory-candidates/${params.candidateId}/reject`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/memory-candidates/${params.candidateId}/reject`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Reject memory candidate', tags: ['System'] } })
  .get('/api/v1/memory-items', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URLSearchParams();
    for (const key of ['status', 'scope', 'kind', 'project_id', 'limit']) {
      const value = (query as Record<string,unknown>)[key];
      if (value !== undefined && value !== '') search.set(key, String(value));
    }
    const suffix = search.toString() ? `?${search.toString()}` : '';
    const result = await proxyJson(`/api/v1/memory-items${suffix}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/memory-items'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List promoted memory items', tags: ['System'] } })
  .post('/api/v1/memory-items/:itemId/revoke', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/memory-items/${params.itemId}/revoke`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/memory-items/${params.itemId}/revoke`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Revoke a memory item', tags: ['System'] } })
  .post('/api/v1/tools/shell', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/tools/shell', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/tools/shell'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Shell tool (blocked until implemented)', tags: ['Tools'] } })
  .post('/api/v1/runs/:runId/tools/:toolId/execute', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/runs/${params.runId}/tools/${params.toolId}/execute`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/runs/${params.runId}/tools/${params.toolId}/execute`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Run-scoped tool execution (Core-owned)', tags: ['Tools'] } })
  .get('/api/v1/code/tools', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/tools${new URL(request.url).search}`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      return mapCoreErrorToExternal(result.status, result.data, '/api/v1/code/tools');
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Code tool catalog (Core registry)', tags: ['Tools'], description: 'Core/Tool Provider-owned catalog. Gateway does not maintain tool risk or approval facts.' } })
  .get('/api/v1/tools/search', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const params = new URLSearchParams();
    const q = query as Record<string,unknown>;
    if (q.query) params.set('query', String(q.query));
    if (q.domain) params.set('domain', String(q.domain));
    if (q.source) params.set('source', String(q.source));
    if (q.risk) params.set('risk', String(q.risk));
    if (q.limit) params.set('limit', String(q.limit));
    const suffix = params.toString() ? `?${params.toString()}` : '';
    const result = await proxyJson(`/api/v1/tools/search${suffix}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/tools/search'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Search tools (Core registry)', tags: ['Tools'] } })
  .get('/api/v1/tools', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/tools', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/tools'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List tools (Core registry)', tags: ['Tools'] } })
  .get('/api/v1/harness/manifest', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/harness/manifest', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/harness/manifest'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Harness manifest (Core-owned)', tags: ['System'] } })
  // Current v1 user tool transport is Core-owned. Gateway preserves the
  // raw request and response bytes without consulting the old runtime URL.
  .post('/api/v1/code/tools/:toolId/execute', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyRaw(`/api/v1/tools/${encodeURIComponent(params.toolId)}/execute`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
      headers,
      signal: request.signal,
    });
    setStatus(set, result.status);
    setToolTransportResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result;
  }, { detail: { summary: 'Execute user tool (Core-owned)', tags: ['Tools'], description: 'Core resolves the registered workspace root and invokes the Tool Provider.' } })
  .get('/api/v1/prompt-fragments', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const params = new URLSearchParams();
    const q = query as Record<string,unknown>;
    if (q.scope) params.set('scope', String(q.scope));
    if (q.target_agent_id) params.set('targetAgentId', String(q.target_agent_id));
    if (q.category) params.set('category', String(q.category));
    if (q.enabled !== undefined) params.set('enabled', String(q.enabled));
    const suffix = params.toString() ? `?${params.toString()}` : '';
    const result = await proxyJson(`/api/v1/prompt-fragments${suffix}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/prompt-fragments'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List prompt fragments', tags: ['System'] } })
  .post('/api/v1/prompt-fragments', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/prompt-fragments', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/prompt-fragments'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Create prompt fragment', tags: ['System'] } })
  .put('/api/v1/prompt-fragments/:fragmentId', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/prompt-fragments/${params.fragmentId}`, { method: 'PUT', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-fragments/${params.fragmentId}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Update prompt fragment', tags: ['System'] } })
  .delete('/api/v1/prompt-fragments/:fragmentId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/prompt-fragments/${params.fragmentId}`, { method: 'DELETE', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-fragments/${params.fragmentId}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Delete prompt fragment', tags: ['System'] } })
  .post('/api/v1/prompt-fragments/:fragmentId/clone', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/prompt-fragments/${params.fragmentId}/clone`, {
      method: 'POST',
      ...(body !== undefined ? { body: body as Record<string, unknown> } : {}),
      headers,
    });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-fragments/${params.fragmentId}/clone`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Clone prompt fragment', tags: ['System'] } })
  .post('/api/v1/prompt-context/preview', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/prompt-context/preview', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/prompt-context/preview'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Preview prompt context', tags: ['System'] } })
  .get('/api/v1/model-provider-templates', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/model-provider-templates', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/model-provider-templates'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List provider templates (incl. protocol)', tags: ['ModelCenter'] } })
  .get('/api/v1/model-providers', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/model-providers', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/model-providers'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List model providers', tags: ['ModelCenter'] } })
  .get('/api/v1/model-providers/harnesses/discover', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/model-providers/harnesses/discover', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/model-providers/harnesses/discover'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Discover CLI runtimes', tags: ['ModelCenter'] } })
  .post('/api/v1/model-providers/harnesses/connect', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/model-providers/harnesses/connect', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/model-providers/harnesses/connect'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Connect a discovered CLI runtime as a provider', tags: ['ModelCenter'] } })
  .post('/api/v1/model-providers', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/model-providers', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/model-providers'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Create model provider', tags: ['ModelCenter'] } })
  .put('/api/v1/model-providers/:providerInstanceId', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URL(request.url).search;
    const result = await proxyJson(`/api/v1/model-providers/${params.providerInstanceId}${search}`, { method: 'PUT', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/model-providers/${params.providerInstanceId}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Update model provider', tags: ['ModelCenter'] } })
  .delete('/api/v1/model-providers/:providerInstanceId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URL(request.url).search;
    const result = await proxyJson(`/api/v1/model-providers/${params.providerInstanceId}${search}`, { method: 'DELETE', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/model-providers/${params.providerInstanceId}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Delete model provider', tags: ['ModelCenter'] } })
  .post('/api/v1/model-providers/:providerInstanceId/models/refresh', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/model-providers/${params.providerInstanceId}/models/refresh`, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/model-providers/${params.providerInstanceId}/models/refresh`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Refresh (discover) models from a provider', tags: ['ModelCenter'] } })
  .get('/api/v1/model-routes', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/model-routes', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/model-routes'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List model routes', tags: ['ModelCenter'] } })
  .put('/api/v1/model-routes/:purpose', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/model-routes/${params.purpose}`, { method: 'PUT', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/model-routes/${params.purpose}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Upsert model route', tags: ['ModelCenter'] } })
  .post('/api/v1/model-resolution/preview', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = '/api/v1/model-resolution/preview';
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Preview model resolution without invoking a provider', tags: ['ModelCenter'] } })
  .get('/api/v1/model-references', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/model-references${new URL(request.url).search}`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/model-references'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List reverse references for a provider/model', tags: ['ModelCenter'] } })
  .get('/api/v1/model-invocations', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/model-invocations${new URL(request.url).search}`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/model-invocations'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Page model invocation audit records', tags: ['ModelCenter'], responses: { 200: externalJsonResponse('ModelInvocationPage', 'Page of Core model invocation audit records; the query string is forwarded to Core untouched.') } } })
  .get('/api/v1/model-settings', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/model-settings', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/model-settings'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Get model settings', tags: ['ModelCenter'] } })
  .put('/api/v1/model-settings', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/model-settings', { method: 'PUT', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/model-settings'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Update model settings', tags: ['ModelCenter'] } })
  .get('/api/v1/lifecycle-hooks', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URL(request.url).search;
    const result = await proxyJson(`/api/v1/lifecycle-hooks${search}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/lifecycle-hooks'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Get workspace or global lifecycle hooks', tags: ['System'], responses: { 200: externalJsonResponse('LifecycleHooksDocument', 'Lifecycle hook definitions and optimistic revision.') } } })
  .put('/api/v1/lifecycle-hooks', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URL(request.url).search;
    const result = await proxyJson(`/api/v1/lifecycle-hooks${search}`, { method: 'PUT', body: (body as Record<string, unknown> | undefined) ?? {}, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/lifecycle-hooks'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Save workspace or global lifecycle hooks', tags: ['System'], requestBody: externalJsonRequest('LifecycleHooksWriteRequest'), responses: { 200: externalJsonResponse('LifecycleHooksDocument', 'Saved lifecycle hook definitions and updated revision.') } } })
  .post('/api/v1/extensions/install-preview', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/extensions/install-preview', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/extensions/install-preview'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Preview extension install', tags: ['System'] } })
  .post('/api/v1/extensions/install', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/extensions/install', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/extensions/install'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Install extension', tags: ['System'] } })
  .get('/api/v1/extensions/installed', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/extensions/installed', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/extensions/installed'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List installed extensions', tags: ['System'] } })
  .post('/api/v1/extensions/:extensionId/enable', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/extensions/${params.extensionId}/enable`, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/extensions/${params.extensionId}/enable`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Enable extension', tags: ['System'] } })
  .post('/api/v1/extensions/:extensionId/disable', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/extensions/${params.extensionId}/disable`, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/extensions/${params.extensionId}/disable`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Disable extension', tags: ['System'] } })
  .post('/api/v1/extensions/:extensionId/update', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/extensions/${params.extensionId}/update`, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/extensions/${params.extensionId}/update`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Update extension', tags: ['System'] } })
  .delete('/api/v1/extensions/:extensionId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/extensions/${params.extensionId}`, { method: 'DELETE', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/extensions/${params.extensionId}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Delete extension', tags: ['System'] } })
  .get('/api/v1/mcp/servers/configured', ({ request }) => {
    const url = new URL(request.url);
    return proxyRaw(`/api/v1/mcp/servers/configured${url.search}`, { headers: forwardHeaders(request), signal: request.signal });
  }, { detail: { summary: 'List configured MCP server resources (secrets masked)', tags: ['Tools'], responses: { 200: externalJsonResponse('ToolMcpResourceList', 'Configured MCP server registrations with masked secrets.') } } })
  .post('/api/v1/mcp/servers/import-json', ({ body, request }) =>
    proxyRaw('/api/v1/mcp/servers/import-json', { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), headers: forwardHeaders(request), signal: request.signal }),
    { detail: { summary: 'Import MCP servers from .mcp.json / Codex / Claude JSON', tags: ['Tools'], requestBody: externalJsonRequest('McpImportJsonRequest'), responses: { 200: externalJsonResponse('McpImportJsonResult', 'Imported and skipped MCP server registrations.') } } })
  .get('/api/v1/mcp/servers', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const url = new URL(request.url);
    const result = await proxyJson(`/api/v1/mcp/servers${url.search}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/mcp/servers'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List MCP servers (Core-owned)', tags: ['System'], responses: { 200: externalJsonResponse('McpInventory', 'Inventory read through the Tool Provider; `source` says whether the empty list means "nothing configured" or "could not look".') } } })
  .post('/api/v1/mcp/servers', ({ body, request }) =>
    proxyRaw('/api/v1/mcp/servers', { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), headers: forwardHeaders(request), signal: request.signal }),
    { detail: { summary: 'Create MCP server configuration', tags: ['Tools'], responses: { 200: externalJsonResponse('ToolMcpResource', 'Created MCP server configuration with masked secrets.') } } })
  .put('/api/v1/mcp/servers/:serverId', ({ params, body, request }) =>
    proxyRaw(`/api/v1/mcp/servers/${params.serverId}`, { method: 'PUT', body: body === undefined ? undefined : JSON.stringify(body), headers: forwardHeaders(request), signal: request.signal }),
    { detail: { summary: 'Update MCP server configuration', tags: ['Tools'], responses: { 200: externalJsonResponse('ToolMcpResource', 'Updated MCP server configuration with masked secrets.') } } })
  .patch('/api/v1/mcp/servers/:serverId/enabled', ({ params, body, request }) =>
    proxyRaw(`/api/v1/mcp/servers/${params.serverId}/enabled`, { method: 'PATCH', body: body === undefined ? undefined : JSON.stringify(body), headers: forwardHeaders(request), signal: request.signal }),
    { detail: { summary: 'Toggle MCP server enabled state', tags: ['Tools'], requestBody: externalJsonRequest('McpServerEnabledRequest'), responses: { 200: externalJsonResponse('ToolMcpResource', 'Updated MCP server configuration.') } } })
  .post('/api/v1/mcp/servers/:serverId/test', ({ params, request }) => {
    const url = new URL(request.url);
    return proxyRaw(`/api/v1/mcp/servers/${params.serverId}/test${url.search}`, { method: 'POST', headers: forwardHeaders(request), signal: request.signal });
  }, { detail: { summary: 'Test MCP server connectivity and list discovered tools', tags: ['Tools'], responses: { 200: externalJsonResponse('McpServerTestResult', 'Live handshake probe outcome and discovered tools.') } } })
  .delete('/api/v1/mcp/servers/:serverId', ({ params, request }) => {
    const url = new URL(request.url);
    return proxyRaw(`/api/v1/mcp/servers/${params.serverId}${url.search}`, { method: 'DELETE', headers: forwardHeaders(request), signal: request.signal });
  }, { detail: { summary: 'Delete MCP server configuration', tags: ['Tools'], responses: { 204: { description: 'Deleted; Core returned no content.' } } } })
  .get('/api/v1/mcp/servers/:serverId/tools', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/mcp/servers/${params.serverId}/tools`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/mcp/servers/${params.serverId}/tools`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List MCP server tools', tags: ['System'], responses: { 200: externalJsonResponse('McpServerTools', 'One named server with its tools and schemas; 404 mcp_server_not_found only after Core actually read the inventory.') } } })
  .get('/api/v1/fs/browse', ({ request }) => {
    const url = new URL(request.url);
    return proxyRaw(`/api/v1/fs/browse${url.search}`, { headers: forwardHeaders(request), signal: request.signal });
  }, { detail: { summary: 'Browse host filesystem directories (authenticated Web/Electron picker)', tags: ['System'] } })
  .post('/api/v1/fs/mkdir', async ({ request }) => {
    const body = await request.text();
    const headers = forwardHeaders(request);
    if (!headers['content-type']) headers['content-type'] = 'application/json';
    return proxyRaw('/api/v1/fs/mkdir', { method: 'POST', headers, body, signal: request.signal });
  }, { detail: { summary: 'Create a directory on the host filesystem (authenticated Web/Electron picker)', tags: ['System'] } })
  .get('/api/v1/fs/media', ({ request }) => {
    const url = new URL(request.url);
    const headers = forwardHeaders(request);
    const range = request.headers.get('range');
    if (range) headers['range'] = range;
    const ifRange = request.headers.get('if-range');
    if (ifRange) headers['if-range'] = ifRange;
    return proxyRaw(`/api/v1/fs/media${url.search}`, { headers, signal: request.signal });
  }, { detail: { summary: 'Stream user-selected background image/video media safely', tags: ['System'] } })
  .post('/api/v1/mcp/tinadec', async ({ body, set, request, server }) => {
    if (!isLoopbackMcpRequest(request, server)) {
      setStatus(set, 403);
      set.headers['content-type'] = 'application/problem+json';
      return toProblemDetails(403, 'external_network_forbidden', 'The Tinadec self-configuration MCP endpoint only accepts loopback requests.', '/api/v1/mcp/tinadec');
    }
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/mcp/tinadec', { method: 'POST', body: (body as Record<string, unknown> | undefined) ?? {}, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/mcp/tinadec'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    if (result.status === 202 || result.status === 204) return '';
    return result.data;
  }, {
    detail: {
      summary: 'Loopback MCP JSON-RPC 2.0 server for Tinadec self-configuration',
      tags: ['System'],
      responses: {
        200: {
          description: 'JSON-RPC 2.0 response from the loopback Tinadec self-configuration MCP server.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['jsonrpc'],
                properties: {
                  jsonrpc: { type: 'string' },
                  id: {},
                  result: {},
                  error: { type: 'object' },
                },
              },
            },
          },
        },
      },
    },
  })
  .get('/api/v1/acp/adapters', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/acp/adapters', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/acp/adapters'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List ACP adapters', tags: ['System'] } })
  .post('/api/v1/acp/adapters/:adapterId/probe', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/acp/adapters/${params.adapterId}/probe`, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/acp/adapters/${params.adapterId}/probe`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Probe ACP adapter', tags: ['System'] } })
  .get('/api/v1/agent-packs', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/agent-packs', { headers });
    setStatus(set, result.status);
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/agent-packs'); }
    return result.data;
  }, {
    detail: {
      summary: 'List installed agent packs',
      tags: ['AgentCenter'],
      responses: {
        200: agentPackJsonResponse('AgentPackInstallationList', 'Installed agent packs in the current workspace.'),
        401: agentPackProblemResponse('Authentication is required.'),
        502: agentPackProblemResponse('Core is unavailable or returned an invalid response.'),
      },
    },
  })
  .get('/api/v1/agent-packs/:packId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const packId = encodeURIComponent((params as { packId: string }).packId);
    const path = `/api/v1/agent-packs/${packId}`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    return result.data;
  }, {
    detail: {
      summary: 'Get installed agent pack',
      tags: ['AgentCenter'],
      responses: {
        200: agentPackJsonResponse('AgentPackInstallationDetail', 'Installed agent pack detail.', true),
        401: agentPackProblemResponse('Authentication is required.'),
        404: agentPackProblemResponse('agent_pack_not_found'),
        502: agentPackProblemResponse('Core is unavailable or returned an invalid response.'),
      },
    },
  })
  .post('/api/v1/agent-packs/install-preview', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = '/api/v1/agent-packs/install-preview';
    const result = await proxyJson(path, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    return result.data;
  }, {
    detail: {
      summary: 'Preview agent pack installation',
      tags: ['AgentCenter'],
      requestBody: agentPackEnvelopeRequestBody,
      responses: {
        200: agentPackJsonResponse('AgentPackInstallPreview', 'Install or upgrade preview valid for 15 minutes.', true),
        400: agentPackProblemResponse('invalid_agent_pack_manifest'),
        401: agentPackProblemResponse('Authentication is required.'),
        403: agentPackProblemResponse('agent_pack_management_forbidden'),
        409: agentPackProblemResponse('agent_pack_version_hash_conflict, agent_pack_resource_conflict, or agent_pack_owner_conflict'),
        422: agentPackProblemResponse('agent_pack_incompatible'),
        502: agentPackProblemResponse('Core is unavailable or returned an invalid response.'),
      },
    },
  })
  .put('/api/v1/agent-packs/:packId', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const packId = encodeURIComponent((params as { packId: string }).packId);
    const path = `/api/v1/agent-packs/${packId}`;
    const result = await proxyJson(path, { method: 'PUT', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    return result.data;
  }, {
    detail: {
      summary: 'Install or upgrade agent pack',
      tags: ['AgentCenter'],
      parameters: agentPackApplyHeaderParameters(),
      requestBody: agentPackApplyRequestBody,
      responses: {
        200: agentPackJsonResponse('AgentPackApplyResult', 'Pack updated, already current, or newer than the bundled version.', true),
        201: agentPackJsonResponse('AgentPackApplyResult', 'Pack installed.', true),
        400: agentPackProblemResponse('invalid_agent_pack_manifest'),
        401: agentPackProblemResponse('Authentication is required.'),
        403: agentPackProblemResponse('agent_pack_management_forbidden'),
        409: agentPackProblemResponse('agent_pack_version_hash_conflict, agent_pack_resource_conflict, or agent_pack_owner_conflict'),
        412: agentPackProblemResponse('agent_pack_revision_conflict or agent_pack_preview_stale'),
        422: agentPackProblemResponse('agent_pack_incompatible'),
        502: agentPackProblemResponse('Core is unavailable or returned an invalid response.'),
      },
    },
  })
  .delete('/api/v1/agent-packs/:packId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const packId = encodeURIComponent((params as { packId: string }).packId);
    const path = `/api/v1/agent-packs/${packId}`;
    // The destructive route is revision-guarded: Core answers 428 without an
    // If-Match, so the header must survive the proxy hop.
    const result = await proxyJson(path, { method: 'DELETE', headers });
    setStatus(set, result.status);
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    return result.data;
  }, {
    detail: {
      summary: 'Permanently delete an installed agent pack',
      tags: ['AgentCenter'],
      responses: {
        200: agentPackJsonResponse('AgentPackPurgeResult', 'Per-table delete counts for the purged pack.'),
        401: agentPackProblemResponse('Authentication is required.'),
        403: agentPackProblemResponse('agent_pack_management_forbidden'),
        404: agentPackProblemResponse('agent_pack_not_found'),
        412: agentPackProblemResponse('agent_pack_revision_conflict'),
        428: agentPackProblemResponse('if_match_required'),
        502: agentPackProblemResponse('Core is unavailable or returned an invalid response.'),
      },
    },
  })
  .post('/api/v1/agent-packs/:packId/enable', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const packId = encodeURIComponent((params as { packId: string }).packId);
    const path = `/api/v1/agent-packs/${packId}/enable`;
    const result = await proxyJson(path, { method: 'POST', headers });
    setStatus(set, result.status);
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    return result.data;
  }, {
    detail: {
      summary: 'Enable an installed agent pack',
      tags: ['AgentCenter'],
      responses: {
        200: agentPackJsonResponse('AgentPackInstallationDetail', 'The pack is selectable again.', true),
        401: agentPackProblemResponse('Authentication is required.'),
        403: agentPackProblemResponse('agent_pack_management_forbidden'),
        404: agentPackProblemResponse('agent_pack_not_found'),
        502: agentPackProblemResponse('Core is unavailable or returned an invalid response.'),
      },
    },
  })
  .post('/api/v1/agent-packs/:packId/disable', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const packId = encodeURIComponent((params as { packId: string }).packId);
    const path = `/api/v1/agent-packs/${packId}/disable`;
    const result = await proxyJson(path, { method: 'POST', headers });
    setStatus(set, result.status);
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    return result.data;
  }, {
    detail: {
      summary: 'Disable an installed agent pack without deleting it',
      tags: ['AgentCenter'],
      responses: {
        200: agentPackJsonResponse('AgentPackInstallationDetail', 'The pack is hidden from the selectable lists but keeps its read-only resources.', true),
        401: agentPackProblemResponse('Authentication is required.'),
        403: agentPackProblemResponse('agent_pack_management_forbidden'),
        404: agentPackProblemResponse('agent_pack_not_found'),
        502: agentPackProblemResponse('Core is unavailable or returned an invalid response.'),
      },
    },
  })
  .post('/api/v1/agent-packs/:packId/adopt-defaults', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const packId = encodeURIComponent((params as { packId: string }).packId);
    const path = `/api/v1/agent-packs/${packId}/adopt-defaults`;
    const result = await proxyJson(path, { method: 'POST', headers });
    setStatus(set, result.status);
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, path); }
    return result.data;
  }, {
    detail: {
      summary: 'Make an agent pack the workspace default',
      tags: ['AgentCenter'],
      responses: {
        200: agentPackJsonResponse('AgentPackInstallationDetail', 'The workspace defaults now point at this pack.', true),
        401: agentPackProblemResponse('Authentication is required.'),
        403: agentPackProblemResponse('agent_pack_management_forbidden'),
        404: agentPackProblemResponse('agent_pack_not_found'),
        409: agentPackProblemResponse('agent_pack_not_active'),
        502: agentPackProblemResponse('Core is unavailable or returned an invalid response.'),
      },
    },
  })
  .get('/api/v1/agent-modes', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URLSearchParams();
    const q = query as Record<string,unknown>;
    // The retired six-value application_mode selector is not forwarded: mode
    // identity is the published ModeVersion only. `status` remains Core-supported.
    if (q.status) search.set('status', String(q.status));
    const suffix = search.toString() ? `?${search.toString()}` : '';
    const result = await proxyJson(`/api/v1/agent-modes${suffix}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/agent-modes'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List agent modes for application mode', tags: ['AgentCenter'] } })
  .get('/api/v1/agent-mode-runtime-policies', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/agent-mode-runtime-policies', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/agent-mode-runtime-policies'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List supported mode runtime policy definitions', tags: ['AgentCenter'] } })
  .get('/api/v1/agents', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URL(request.url).search;
    const result = await proxyJson(`/api/v1/agents${search}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/agents'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List agents', tags: ['Agents'] } })
  // PUT /api/v1/agents/:agentId removed — Core only has /draft + /publish;
  // the phantom route always answered 404 (plan 配置体验改造 A).
  // --- Thin proxy: agents CRUD + draft/publish/archive/versions (snake_case passthrough) ---
  .post('/api/v1/agents', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/agents', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/agents'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Create agent', tags: ['Agents'] } })
  .get('/api/v1/agents/:agentId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URL(request.url).search;
    const result = await proxyJson(`/api/v1/agents/${params.agentId}${search}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agents/${params.agentId}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Get agent', tags: ['Agents'] } })
  // 用户级运行时绑定（plan 配置体验改造 A）：pack 管理的智能体也可写。
  .put('/api/v1/agents/:agentId/runtime-binding', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agents/${params.agentId}/runtime-binding`, { method: 'PUT', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agents/${params.agentId}/runtime-binding`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Set agent runtime binding', tags: ['Agents'], description: 'User-level model/tool override for one agent (inherit or fixed provider+model). Works for pack-managed agents; survives pack reinstalls.' } })
  .put('/api/v1/agents/:agentId/draft', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agents/${params.agentId}/draft`, { method: 'PUT', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agents/${params.agentId}/draft`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Update agent draft', tags: ['Agents'] } })
  .post('/api/v1/agents/:agentId/publish', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agents/${params.agentId}/publish`, { method: 'POST', body: body as Record<string, unknown> ?? {}, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agents/${params.agentId}/publish`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Publish agent', tags: ['Agents'] } })
  .post('/api/v1/agents/:agentId/archive', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agents/${params.agentId}/archive`, { method: 'POST', body: body as Record<string, unknown> ?? {}, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agents/${params.agentId}/archive`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Archive agent', tags: ['Agents'] } })
  .get('/api/v1/agents/:agentId/versions', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URL(request.url).search;
    const result = await proxyJson(`/api/v1/agents/${params.agentId}/versions${search}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agents/${params.agentId}/versions`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List agent versions', tags: ['Agents'] } })
  .get('/api/v1/agents/:agentId/versions/:versionId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agents/${params.agentId}/versions/${params.versionId}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agents/${params.agentId}/versions/${params.versionId}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Get agent version', tags: ['Agents'] } })
  // --- agent-modes thin proxy ---
  .post('/api/v1/agent-modes', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/agent-modes', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/agent-modes'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Create agent mode', tags: ['AgentCenter'] } })
  .get('/api/v1/agent-modes/:id', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URL(request.url).search;
    const result = await proxyJson(`/api/v1/agent-modes/${params.id}${search}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agent-modes/${params.id}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Get agent mode', tags: ['AgentCenter'] } })
  .put('/api/v1/agent-modes/:id/draft', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agent-modes/${params.id}/draft`, { method: 'PUT', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agent-modes/${params.id}/draft`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Update agent mode draft (nodes/edges/layout in body)', tags: ['AgentCenter'] } })
  .post('/api/v1/agent-modes/:id/clone', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agent-modes/${encodeURIComponent(params.id)}/clone`, {
      method: 'POST',
      body: (body as Record<string, unknown> | undefined) ?? {},
      headers,
    });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agent-modes/${params.id}/clone`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Clone agent mode', tags: ['AgentCenter'] } })
  .delete('/api/v1/agent-modes/:id', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agent-modes/${encodeURIComponent(params.id)}`, { method: 'DELETE', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agent-modes/${params.id}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id'], result.headers);
    if (result.status === 204) return '';
    return result.data;
  }, { detail: { summary: 'Delete custom agent mode', tags: ['AgentCenter'] } })
  .post('/api/v1/agent-modes/:id/publish', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agent-modes/${params.id}/publish`, { method: 'POST', body: body as Record<string, unknown> ?? {}, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agent-modes/${params.id}/publish`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Publish agent mode', tags: ['AgentCenter'] } })
  .post('/api/v1/agent-modes/:id/archive', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agent-modes/${params.id}/archive`, { method: 'POST', body: body as Record<string, unknown> ?? {}, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agent-modes/${params.id}/archive`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Archive agent mode', tags: ['AgentCenter'] } })
  .get('/api/v1/agent-modes/:id/versions', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URL(request.url).search;
    const result = await proxyJson(`/api/v1/agent-modes/${params.id}/versions${search}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agent-modes/${params.id}/versions`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List agent mode versions', tags: ['AgentCenter'] } })
  .get('/api/v1/agent-modes/:id/versions/:versionId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agent-modes/${params.id}/versions/${params.versionId}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agent-modes/${params.id}/versions/${params.versionId}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Get agent mode version', tags: ['AgentCenter'] } })
  // --- prompt-pipelines thin proxy ---
  .get('/api/v1/prompt-pipelines', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URL(request.url).search;
    const result = await proxyJson(`/api/v1/prompt-pipelines${search}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/prompt-pipelines'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List prompt pipelines', tags: ['PromptPipelines'] } })
  .post('/api/v1/prompt-pipelines', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/prompt-pipelines', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/prompt-pipelines'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Create prompt pipeline', tags: ['PromptPipelines'] } })
  .get('/api/v1/prompt-pipelines/:id', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URL(request.url).search;
    const result = await proxyJson(`/api/v1/prompt-pipelines/${params.id}${search}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-pipelines/${params.id}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Get prompt pipeline', tags: ['PromptPipelines'] } })
  .put('/api/v1/prompt-pipelines/:id/draft', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/prompt-pipelines/${params.id}/draft`, { method: 'PUT', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-pipelines/${params.id}/draft`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Update prompt pipeline draft', tags: ['PromptPipelines'] } })
  .post('/api/v1/prompt-pipelines/:id/publish', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/prompt-pipelines/${params.id}/publish`, { method: 'POST', body: body as Record<string, unknown> ?? {}, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-pipelines/${params.id}/publish`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Publish prompt pipeline', tags: ['PromptPipelines'] } })
  .post('/api/v1/prompt-pipelines/:id/archive', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/prompt-pipelines/${params.id}/archive`, { method: 'POST', body: body as Record<string, unknown> ?? {}, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-pipelines/${params.id}/archive`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Archive prompt pipeline', tags: ['PromptPipelines'] } })
  .get('/api/v1/prompt-pipelines/:id/versions', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URL(request.url).search;
    const result = await proxyJson(`/api/v1/prompt-pipelines/${params.id}/versions${search}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-pipelines/${params.id}/versions`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List prompt pipeline versions', tags: ['PromptPipelines'] } })
  .get('/api/v1/prompt-pipelines/:id/versions/:versionId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/prompt-pipelines/${params.id}/versions/${params.versionId}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-pipelines/${params.id}/versions/${params.versionId}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Get prompt pipeline version', tags: ['PromptPipelines'] } })
  .get('/api/v1/agent-runtime-instances', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URL(request.url).search;
    const result = await proxyJson(`/api/v1/agent-runtime-instances${search}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/agent-runtime-instances'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List agent runtime instances', tags: ['Agents'] } })
  // The policy ceilings that can stop a legitimate run were only readable inside runtime.toml.
  // Read-only: the document stays the editing authority.
  .get('/api/v1/agent-runtime-policy', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/agent-runtime-policy', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/agent-runtime-policy'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Get effective runtime policy ceilings', tags: ['Agents'] } })
  // --- interactions thin proxy (dispatch_mode queued|insert|parallel, insert requires target_run_id) ---
  .post('/api/v1/sessions/:sessionId/interactions', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const validation = validateInteractionBody(body);
    if (!validation.ok) {
      setStatus(set, 400);
      set.headers['content-type'] = 'application/problem+json';
      setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
      const rid = (headers as Record<string,string>)['x-request-id'];
      return toProblemDetails(400, 'invalid_request', validation.errors.join('; '), `/api/v1/sessions/${params.sessionId}/interactions`, rid);
    }
    const result = await proxyJson(`/api/v1/sessions/${params.sessionId}/interactions`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}/interactions`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Create session interaction', tags: ['Interactions'], requestBody: externalJsonRequest('SessionInteractionRequest') } })
  .post('/api/v1/sessions/:sessionId/interactions/:interactionId/reassign', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/sessions/${params.sessionId}/interactions/${params.interactionId}/reassign`, { method: 'POST', body: body as Record<string, unknown> ?? {}, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}/interactions/${params.interactionId}/reassign`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Reassign interaction', tags: ['Interactions'] } })
  .post('/api/v1/sessions/:sessionId/interactions/:interactionId/cancel', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/sessions/${params.sessionId}/interactions/${params.interactionId}/cancel`, { method: 'POST', body: body as Record<string, unknown> ?? {}, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}/interactions/${params.interactionId}/cancel`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Cancel interaction', tags: ['Interactions'] } })
  // The legacy per-interaction stream proxy was removed: Core never implemented
  // GET /api/v1/sessions/{id}/interactions/{id}/stream, so this route could only
  // ever answer 404. Interaction results stream from GET /api/v1/runs/{runId}/stream.
  .get('/api/v1/agent-candidates', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const search = new URLSearchParams();
    const q = query as Record<string,unknown>;
    for (const key of ['status', 'run_id', 'project_id', 'parent_candidate_id', 'limit']) {
      const value = q[key];
      if (value !== undefined && value !== '') search.set(key, String(value));
    }
    const suffix = search.toString() ? `?${search.toString()}` : '';
    const result = await proxyJson(`/api/v1/agent-candidates${suffix}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/agent-candidates'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List agent candidates', tags: ['AgentCenter'] } })
  .post('/api/v1/agent-candidates/:candidateId/promote', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agent-candidates/${params.candidateId}/promote`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agent-candidates/${params.candidateId}/promote`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Promote agent candidate', tags: ['AgentCenter'] } })
  .post('/api/v1/agent-candidates/:candidateId/reject', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agent-candidates/${params.candidateId}/reject`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agent-candidates/${params.candidateId}/reject`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Reject agent candidate', tags: ['AgentCenter'] } })
  .get('/api/v1/agent-evolution/proposals', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/agent-evolution/proposals', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/agent-evolution/proposals'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List evolution proposals', tags: ['AgentCenter'] } })
  .post('/api/v1/agent-evolution/generate', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const params = new URLSearchParams();
    const q = query as Record<string,unknown>;
    if (q.session_id) params.set('sessionId', String(q.session_id));
    if (q.lookback_event_count) params.set('lookbackEventCount', String(q.lookback_event_count));
    const suffix = params.toString() ? `?${params.toString()}` : '';
    const result = await proxyJson(`/api/v1/agent-evolution/generate${suffix}`, { method: 'POST', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/agent-evolution/generate'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Generate evolution proposals', tags: ['AgentCenter'] } })
  .post('/api/v1/agent-evolution/proposals/:candidateId/promote', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agent-evolution/proposals/${params.candidateId}/promote`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agent-evolution/proposals/${params.candidateId}/promote`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Promote evolution proposal', tags: ['AgentCenter'] } })
  .post('/api/v1/agent-evolution/proposals/:candidateId/reject', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/agent-evolution/proposals/${params.candidateId}/reject`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/agent-evolution/proposals/${params.candidateId}/reject`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Reject evolution proposal', tags: ['AgentCenter'] } })
  .get('/api/v1/prompt-fragments/:fragmentId/versions', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/prompt-fragments/${params.fragmentId}/versions`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-fragments/${params.fragmentId}/versions`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List prompt versions', tags: ['System'] } })
  .post('/api/v1/prompt-fragments/:fragmentId/versions', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/prompt-fragments/${params.fragmentId}/versions`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-fragments/${params.fragmentId}/versions`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Create prompt version', tags: ['System'] } })
  .post('/api/v1/prompt-fragments/:fragmentId/rollback', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/prompt-fragments/${params.fragmentId}/rollback`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-fragments/${params.fragmentId}/rollback`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Rollback prompt fragment', tags: ['System'] } })
  .get('/api/v1/prompt-fragments/:fragmentId/effectiveness', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/prompt-fragments/${params.fragmentId}/effectiveness`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-fragments/${params.fragmentId}/effectiveness`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Get prompt effectiveness', tags: ['System'] } })
  .get('/api/v1/prompt-fragments/effectiveness', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/prompt-fragments/effectiveness', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/prompt-fragments/effectiveness'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List prompt effectiveness', tags: ['System'] } })
  .post('/api/v1/prompt-fragments/:fragmentId/signals', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/prompt-fragments/${params.fragmentId}/signals`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-fragments/${params.fragmentId}/signals`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Record prompt signal', tags: ['System'] } })
  .post('/api/v1/prompt-fragments/:fragmentId/compare', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/prompt-fragments/${params.fragmentId}/compare`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/prompt-fragments/${params.fragmentId}/compare`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Compare prompt versions', tags: ['System'] } })
  .get('/api/v1/debug/traces', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const params = new URLSearchParams();
    const q = query as Record<string,unknown>;
    if (q.session_id) params.set('sessionId', String(q.session_id));
    if (q.run_id) params.set('runId', String(q.run_id));
    if (q.name) params.set('name', String(q.name));
    if (q.status) params.set('status', String(q.status));
    if (q.min_duration_ms) params.set('minDurationMs', String(q.min_duration_ms));
    if (q.limit) params.set('limit', String(q.limit));
    if (q.offset) params.set('offset', String(q.offset));
    const result = await proxyJson(`/api/v1/debug/traces?${params.toString()}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/debug/traces'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List debug traces', tags: ['System'] } })
  .get('/api/v1/debug/traces/:traceId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/debug/traces/${params.traceId}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/debug/traces/${params.traceId}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Get trace', tags: ['System'] } })
  .get('/api/v1/debug/spans', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const params = new URLSearchParams();
    const q = query as Record<string,unknown>;
    if (q.name) params.set('name', String(q.name));
    if (q.status) params.set('status', String(q.status));
    if (q.min_duration_ms) params.set('minDurationMs', String(q.min_duration_ms));
    if (q.limit) params.set('limit', String(q.limit));
    const result = await proxyJson(`/api/v1/debug/spans?${params.toString()}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/debug/spans'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List spans', tags: ['System'] } })
  .get('/api/v1/debug/metrics', async ({ query, set, request }) => {
    const headers = forwardHeaders(request);
    const params = new URLSearchParams();
    const q = query as Record<string,unknown>;
    params.set('metricName', String(q.metric_name ?? ''));
    if (q.window_ms) params.set('windowMs', String(q.window_ms));
    if (q.bucket_ms) params.set('bucketMs', String(q.bucket_ms));
    const result = await proxyJson(`/api/v1/debug/metrics?${params.toString()}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/debug/metrics'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Get metrics', tags: ['System'] } })
  .get('/api/v1/debug/snapshot/:sessionId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/debug/snapshot/${params.sessionId}`, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/debug/snapshot/${params.sessionId}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Get debug snapshot', tags: ['System'] } })
  .get('/api/v1/debug/diagnostics', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/debug/diagnostics', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/debug/diagnostics'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Get diagnostics', tags: ['System'] } })
  .get('/api/v1/debug/processes', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/debug/processes', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/debug/processes'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List processes', tags: ['System'] } })
  .post('/api/v1/debug/simulate/message', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/debug/simulate/message', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/debug/simulate/message'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Simulate message', tags: ['System'] } })
  .post('/api/v1/debug/simulate/model-response', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/debug/simulate/model-response', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/debug/simulate/model-response'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Simulate model response', tags: ['System'] } })
  .post('/api/v1/debug/simulate/tool-result', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/debug/simulate/tool-result', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/debug/simulate/tool-result'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Simulate tool result', tags: ['System'] } })
  .post('/api/v1/debug/simulate/approval-decision', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/debug/simulate/approval-decision', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/debug/simulate/approval-decision'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Simulate approval decision', tags: ['System'] } })
  .post('/api/v1/debug/simulate/state-patch', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/debug/simulate/state-patch', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/debug/simulate/state-patch'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Simulate state patch', tags: ['System'] } })
  .get('/api/v1/debug/breakpoints', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/debug/breakpoints', { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/debug/breakpoints'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'List breakpoints', tags: ['System'] } })
  .post('/api/v1/debug/breakpoints', async ({ body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson('/api/v1/debug/breakpoints', { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, '/api/v1/debug/breakpoints'); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Create breakpoint', tags: ['System'] } })
  .delete('/api/v1/debug/breakpoints/:id', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/debug/breakpoints/${params.id}`, { method: 'DELETE', headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/debug/breakpoints/${params.id}`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Delete breakpoint', tags: ['System'] } })
  .post('/api/v1/runs/:runId/agents/spawn', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyJson(`/api/v1/runs/${(params as {runId:string}).runId}/agents/spawn`, { method: 'POST', body: body as Record<string, unknown>, headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(result.status, result.data, `/api/v1/runs/${(params as {runId:string}).runId}/agents/spawn`); }
    setProxyResponseHeaders(set as never, (headers as Record<string,string>)['x-request-id']);
    return result.data;
  }, { detail: { summary: 'Spawn run agent (temporary/persistent/profile)', tags: ['Agents'] } })
  .get('/api/v1/sessions/:sessionId/spatial-board', async ({ params, query, set, request }) => {
    const headers = forwardHeaders(request);
    const q = query as Record<string, unknown>;
    const search = new URLSearchParams();
    if (q.include_deleted !== undefined) search.set('include_deleted', String(q.include_deleted));
    const suffix = search.toString() ? `?${search.toString()}` : '';
    const path = `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/spatial-board${suffix}`;
    const result = await proxyJson(path, { headers, signal: request.signal });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      return mapCoreErrorToExternal(result.status, result.data, `/api/v1/sessions/${params.sessionId}/spatial-board`);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Get multiplayer spatial board snapshot', tags: ['Sessions'], responses: { 200: externalJsonResponse('SpatialBoardSnapshot', 'Multiplayer spatial board snapshot.') } } })
  .post('/api/v1/sessions/:sessionId/spatial-board/ops', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/spatial-board/ops`;
    const result = await proxyJson(path, {
      method: 'POST',
      body: (body as Record<string, unknown> | undefined) ?? {},
      headers,
      signal: request.signal,
    });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Apply property-level LWW spatial board operations', tags: ['Sessions'], requestBody: externalJsonRequest('SpatialBoardOpsRequest'), responses: { 200: externalJsonResponse('SpatialBoardOpsResponse', 'Applied property-level LWW spatial board operations.') } } })
  .post('/api/v1/sessions/:sessionId/spatial-board/comments', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/spatial-board/comments`;
    const result = await proxyJson(path, {
      method: 'POST',
      body: (body as Record<string, unknown> | undefined) ?? {},
      headers,
      signal: request.signal,
    });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Create spatial board comment pin', tags: ['Sessions'] } })
  .post('/api/v1/sessions/:sessionId/spatial-board/comments/:pinId/replies', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/spatial-board/comments/${encodeURIComponent(params.pinId)}/replies`;
    const result = await proxyJson(path, {
      method: 'POST',
      body: (body as Record<string, unknown> | undefined) ?? {},
      headers,
      signal: request.signal,
    });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Reply to a spatial board comment pin', tags: ['Sessions'] } })
  .patch('/api/v1/sessions/:sessionId/spatial-board/comments/:pinId', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/spatial-board/comments/${encodeURIComponent(params.pinId)}`;
    const result = await proxyJson(path, {
      method: 'PATCH',
      body: (body as Record<string, unknown> | undefined) ?? {},
      headers,
      signal: request.signal,
    });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Update or resolve a spatial board comment pin', tags: ['Sessions'] } })
  .delete('/api/v1/sessions/:sessionId/spatial-board/comments/:pinId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/spatial-board/comments/${encodeURIComponent(params.pinId)}`;
    const result = await proxyJson(path, {
      method: 'DELETE',
      headers,
      signal: request.signal,
    });
    setStatus(set, result.status);
    if (result.status >= 400) {
      set.headers['content-type'] = 'application/problem+json';
      return mapCoreErrorToExternal(result.status, result.data, path);
    }
    setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Delete a spatial board comment pin', tags: ['Sessions'] } })
  .ws('/api/v1/sessions/:sessionId/spatial-board/ws', {
    async beforeHandle({ request, set, server }) {
      if (!requestPrincipals.has(request)) {
        const admission = await evaluateWebAdmission({
          request,
          server: server as ServerLike | null,
          runtime: webAuthRuntime,
          mode: config.mode,
          authConfig: config.auth,
          trustProxy: config.trustProxyMode,
        });
        if (!admission.admitted) {
          setStatus(set, admission.status);
          set.headers['content-type'] = 'application/problem+json';
          return toProblemDetails(
            admission.status,
            admission.code,
            admission.message,
            new URL(request.url).pathname,
          );
        }
        requestPrincipals.set(request, admission.principal);
      }
    },
    open(ws) {
      const wsCtx = ws as unknown as {
        data: { request: Request; params?: { sessionId?: string } };
        send(data: string): unknown;
        close(code?: number, reason?: string): unknown;
      };
      const sessionId = wsCtx.data?.params?.sessionId ?? '';
      const key = resolveWsConnectionKey(ws);
      const bridge = createSpatialBoardWsBridge({
        downstream: {
          send: (data) => wsCtx.send(data),
          close: (code, reason) => wsCtx.close(code, reason),
        },
        sessionId,
        request: wsCtx.data.request,
      });
      activeSpatialBoardWs.set(key, bridge);
    },
    message(ws, message) {
      activeSpatialBoardWs.get(resolveWsConnectionKey(ws))?.onClientMessage(message);
    },
    close(ws) {
      const key = resolveWsConnectionKey(ws);
      const bridge = activeSpatialBoardWs.get(key);
      if (bridge) {
        bridge.close();
        activeSpatialBoardWs.delete(key);
      }
    },
  })
  .ws('/api/v1/spatial-boards/:boardId/ws', {
    detail: { hide: true } as never,
    async beforeHandle({ request, set, server }) {
      if (!requestPrincipals.has(request)) {
        const admission = await evaluateWebAdmission({
          request,
          server: server as ServerLike | null,
          runtime: webAuthRuntime,
          mode: config.mode,
          authConfig: config.auth,
          trustProxy: config.trustProxyMode,
        });
        if (!admission.admitted) {
          setStatus(set, admission.status);
          set.headers['content-type'] = 'application/problem+json';
          return toProblemDetails(
            admission.status,
            admission.code,
            admission.message,
            new URL(request.url).pathname,
          );
        }
        requestPrincipals.set(request, admission.principal);
      }
    },
    open(ws) {
      const wsCtx = ws as unknown as {
        data: { request: Request; params?: { boardId?: string } };
        send(data: string): unknown;
        close(code?: number, reason?: string): unknown;
      };
      const boardId = wsCtx.data?.params?.boardId ?? '';
      const key = resolveWsConnectionKey(ws);
      const bridge = createSpatialBoardWsBridge({
        downstream: {
          send: (data) => wsCtx.send(data),
          close: (code, reason) => wsCtx.close(code, reason),
        },
        boardId,
        request: wsCtx.data.request,
      });
      activeSpatialBoardWs.set(key, bridge);
    },
    message(ws, message) {
      activeSpatialBoardWs.get(resolveWsConnectionKey(ws))?.onClientMessage(message);
    },
    close(ws) {
      const key = resolveWsConnectionKey(ws);
      const bridge = activeSpatialBoardWs.get(key);
      if (bridge) {
        bridge.close();
        activeSpatialBoardWs.delete(key);
      }
    },
  })
  /**
   * Session attachments. This block used to be a single
   * `GET /api/v1/files/:sessionId/*` that forwarded to a Core path which has never
   * existed, so every request to it round-tripped as a 404 from Core while looking like
   * a working feature in this file.
   *
   * The upload forwards `request.body` unread rather than buffering it. That is both the
   * point of a thin proxy and what makes Core's per-request size ceiling meaningful: if
   * the Gateway buffered first, the ceiling would only ever be hit after an unbounded
   * amount of data had already been accepted from the client.
   */
  .post('/api/v1/sessions/:sessionId/attachments', async ({ params, query, request, set, server }) => {
    keepStreamOpen(server, request);
    const headers = forwardHeaders(request);
    const search = new URLSearchParams();
    const rawQuery = query as Record<string, unknown>;
    if (rawQuery.filename) search.set('filename', String(rawQuery.filename));
    if (rawQuery.media_type) search.set('media_type', String(rawQuery.media_type));
    if (rawQuery.origin) search.set('origin', String(rawQuery.origin));
    if (rawQuery.project_id) search.set('project_id', String(rawQuery.project_id));
    if (rawQuery.source_path) search.set('source_path', String(rawQuery.source_path));
    const suffix = search.toString() ? `?${search.toString()}` : '';
    const path = `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/attachments${suffix}`;
    const response = await proxyStream({
      target: 'core',
      path,
      method: 'POST',
      headers: { ...Object.fromEntries(new Headers(headers).entries()), 'content-type': 'application/octet-stream' },
      signal: request.signal,
      body: request.body,
    });
    setStatus(set, response.status);
    set.headers['content-type'] = 'application/json';
    return await response.json();
  }, {
    detail: {
      summary: 'Upload a session attachment',
      tags: ['Attachments'],
      description: 'Raw request body is the file; filename and media type travel as query parameters. The stored bytes are user-supplied and are served back from the origin the renderer trusts, so Core decides inline vs attachment per type and this route forwards that decision rather than re-deciding it.',
      responses: { 201: externalJsonResponse('MessageAttachment', 'Stored attachment metadata, without any storage path.') },
    },
  })
  .get('/api/v1/sessions/:sessionId/attachments', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/attachments`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/json'; return result.data; }
    return result.data;
  }, { detail: { summary: 'List session attachments', tags: ['Attachments'], responses: { 200: externalJsonResponse('MessageAttachmentList', 'Attachments parked on the session.') } } })
  .get('/api/v1/projects/:projectId/exposures', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/projects/${encodeURIComponent(params.projectId)}/exposures`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    if (result.status >= 400) { set.headers['content-type'] = 'application/json'; return result.data; }
    return result.data;
  }, { detail: { summary: 'List project attachment exposures', tags: ['Attachments'], responses: { 200: externalJsonResponse('MessageAttachmentList', 'Conversation attachments associated with the project.') } } })
  .get('/api/v1/attachments/:attachmentId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/attachments/${encodeURIComponent(params.attachmentId)}`;
    const result = await proxyJson(path, { headers });
    setStatus(set, result.status);
    return result.data;
  }, { detail: { summary: 'Read attachment metadata', tags: ['Attachments'], responses: { 200: externalJsonResponse('MessageAttachment', 'Attachment metadata.') } } })
  .get('/api/v1/attachments/:attachmentId/content', async ({ params, set, request, server }) => {
    keepStreamOpen(server, request);
    const headers = forwardHeaders(request);
    const path = `/api/v1/attachments/${encodeURIComponent(params.attachmentId)}/content`;
    const response = await proxyStream({
      target: 'core',
      path,
      headers: Object.fromEntries(new Headers(headers).entries()),
      signal: request.signal,
    });
    setStreamHeaders(set, response);
    setStatus(set, response.status);
    // setStreamHeaders copies content-type only. Without forwarding the disposition too,
    // Core's "this type is not safe to render inline" decision would be dropped here, and
    // the security boundary would exist in Core but not on the path clients actually use.
    const disposition = response.headers.get('content-disposition');
    if (disposition) set.headers['content-disposition'] = disposition;
    return response.body;
  }, { detail: { summary: 'Download attachment bytes', tags: ['Attachments'] } })
  .delete('/api/v1/attachments/:attachmentId', async ({ params, set, request }) => {
    const headers = forwardHeaders(request);
    const path = `/api/v1/attachments/${encodeURIComponent(params.attachmentId)}`;
    const result = await proxyJson(path, { method: 'DELETE', headers });
    setStatus(set, result.status);
    if (result.status >= 400) return result.data;
  }, { detail: { summary: 'Discard an attachment row', tags: ['Attachments'] } })
  .get('/api/v1/sessions/:sessionId/logs', async ({ params, set, request, server }) => {
    keepStreamOpen(server, request);
    const headers = forwardHeaders(request);
    const response = await proxyStream({
      target: 'core',
      path: `/api/v1/sessions/${params.sessionId}/logs`,
      headers: Object.fromEntries(new Headers(headers).entries()),
      signal: request.signal,
    });
    setStreamHeaders(set, response);
    setStatus(set, response.status);
    set.headers['x-request-id'] = (headers as Record<string,string>)['x-request-id'];
    set.headers['x-tinadec-principal'] = PRINCIPAL_VALUE;
    return response.body;
  }, { detail: { summary: 'Session logs', tags: ['System'] } })
  .get('/api/v1/sessions/:sessionId/logs/stream', async ({ params, set, request, server }) => {
    keepStreamOpen(server, request);
    const headers = forwardHeaders(request);
    const response = await proxyStream({
      target: 'core',
      path: `/api/v1/sessions/${params.sessionId}/logs/stream`,
      headers: Object.fromEntries(new Headers(headers).entries()),
      signal: request.signal,
    });
    setStreamHeaders(set, response);
    setStatus(set, response.status);
    set.headers['x-request-id'] = (headers as Record<string,string>)['x-request-id'];
    set.headers['x-tinadec-principal'] = PRINCIPAL_VALUE;
    return response.body;
  }, { detail: { summary: 'Stream session logs', tags: ['System'] } })
  .get('/api/v1/tool-runtime/health', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    // No standalone Tool Runtime configured: Core's tool provider is the
    // authority and its tool-layer readiness probe is the health fact.
    if (!toolRuntimeUrl()) {
      const core = await proxyJson('/api/v1/tool-layer-readiness', { headers });
      setStatus(set, core.status);
      if (core.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(core.status, core.data, '/api/v1/tool-runtime/health'); }
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], core.headers);
      return core.data;
    }
    const result = await proxyToolRuntimeJson('/api/v1/health', { headers } as never);
    setStatus(set, result.status);
    setToolTransportResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Tool provider health', tags: ['System'] } })
  .get('/api/v1/tool-runtime/manifest', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    if (!toolRuntimeUrl()) {
      // Explicit refusal instead of a silent empty manifest: Core owns the
      // manifest facts via tool-layer-readiness (hash + unresolved tools).
      setStatus(set, 501);
      set.headers['content-type'] = 'application/problem+json';
      return {
        code: 'tool_runtime_not_configured',
        message: 'No standalone Tool Runtime is configured. The Core tool provider owns the manifest: use /api/v1/tool-layer-readiness or /api/v1/tools.',
      };
    }
    const result = await proxyToolRuntimeJson('/api/v1/manifest', { headers } as never);
    setStatus(set, result.status);
    setToolTransportResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Tool provider manifest', tags: ['System'] } })
  .get('/api/v1/tool-runtime/tools', async ({ set, request }) => {
    const headers = forwardHeaders(request);
    if (!toolRuntimeUrl()) {
      const core = await proxyJson('/api/v1/tools', { headers });
      setStatus(set, core.status);
      if (core.status >= 400) { set.headers['content-type'] = 'application/problem+json'; return mapCoreErrorToExternal(core.status, core.data, '/api/v1/tool-runtime/tools'); }
      setProxyResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], core.headers);
      return core.data;
    }
    const result = await proxyToolRuntimeJson('/api/v1/tools', { headers } as never);
    setStatus(set, result.status);
    setToolTransportResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result.data;
  }, { detail: { summary: 'Tool provider tools', tags: ['System'] } })
  .post('/api/v1/tool-runtime/tools/:toolId/execute', async ({ params, body, set, request }) => {
    const headers = forwardHeaders(request);
    const result = await proxyRaw(`/api/v1/tools/${encodeURIComponent(params.toolId)}/execute`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
      headers,
      signal: request.signal,
    });
    setStatus(set, result.status);
    setToolTransportResponseHeaders(set as never, (headers as Record<string, string>)['x-request-id'], result.headers);
    return result;
  }, { detail: { summary: 'Execute user tool (Core-owned)', tags: ['Tools'], description: 'Core resolves the registered workspace root and invokes the Tool Provider.' } });

registerCompanionRoutes(app, forwardHeaders);
registerTinaChatRoutes(app, forwardHeaders);
registerOrganizationRoutes(app, forwardHeaders);
registerToolsSettingsRoutes(app, forwardHeaders);
registerStorageRoutes(app, forwardHeaders);
registerContextMemoryRoutes(app, forwardHeaders);
registerLiveExplainerRoutes(app, forwardHeaders);
registerProjectBoardRoutes(app, forwardHeaders);
registerSpatialBoardRoutes(app, forwardHeaders);
registerTeammateControlRoutes(app, forwardHeaders);
registerPreferencesRoutes(app, forwardHeaders);
registerPeerRoutes(app, {
  peerTlsServer,
  peerClientPool,
  forwardHeaders,
  keepStreamOpen,
  webAuthRuntime,
  mode: config.mode,
  authConfig: config.auth,
  trustProxy: config.trustProxyMode,
});
registerWebServerPlugin(app, {
  runtime: webAuthRuntime,
  getPrincipal: (request) => requestPrincipals.get(request),
  forwardHeaders,
  mode: config.mode,
  authConfig: config.auth,
  trustProxy: config.trustProxyMode,
});

/** A long-lived stream: no idle cut-off for this request (see GATEWAY_IDLE_TIMEOUT_SECONDS). */
function keepStreamOpen(server: { timeout(request: Request, seconds: number): void } | null | undefined, request: Request) {
  try { server?.timeout(request, 0); } catch { /* app.handle() in tests has no server */ }
}

export { app, peerTlsServer, peerClientPool };

/**
 * Bun closes a connection that sends or receives nothing for `idleTimeout` seconds, 10 by
 * default — shorter than Core's 15s SSE heartbeat. Every quiet session stream was cut about
 * every 12s (ECONNRESET, reconnect, a fresh Core subscription each time), a run stream died
 * while the model thought, and any Core call slower than 10s failed. Streams opt out per
 * request (Core heartbeats keep them honest and the client drops a silent one); everything
 * else gets Bun's maximum.
 */
export const GATEWAY_IDLE_TIMEOUT_SECONDS = 255;

if (import.meta.main) {
  app.listen({ port: config.port, hostname: config.hostname, idleTimeout: GATEWAY_IDLE_TIMEOUT_SECONDS });
  console.log(`TinadecGateway listening on http://${config.hostname}:${config.port} (${config.mode} mode)`);
  console.log(`  Core:         ${coreUrl()}`);
  console.log(`  Tool Runtime: ${toolRuntimeUrl() || '(not configured; Core tool provider is authoritative)'}`);

  void (async () => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const status = await peerTlsServer.start().catch(() => null);
      if (status && status.localDeviceId) {
        await peerClientPool.start().catch(() => undefined);
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  })();
}
