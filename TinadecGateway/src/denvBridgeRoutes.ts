import type { AnyElysia } from 'elysia';
import { proxyRaw } from './coreClient.js';

/**
 * TinadecOffice ↔ TinadecDenv Deep Office Node Bridge Gateway routes.
 *
 * Proxies `/api/companions/denv-bridge/*` (and `/api/v1/companions/denv-bridge/*` aliases) to
 * TinadecCore's `DenvBridgeConnectionManager`, and attaches permissive CORS headers on the local
 * discovery & pairing endpoints so Denv Web running on any origin (e.g. `:5174`, `:8090`, or a
 * self-hosted domain) can auto-detect local TinadecOffice on `:48730` and initiate 1-click pairing.
 */

type Verb = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface BridgeRoute {
  method: Verb;
  path: string;
  corePath?: string;
  summary: string;
  corsOpen?: boolean;
}

const denvBridgeRoutes: BridgeRoute[] = [
  {
    method: 'GET',
    path: '/api/companions/denv-bridge/discover',
    corePath: '/api/companions/denv-bridge/discover',
    summary: 'Discover local TinadecOffice node for 1-click Denv binding',
    corsOpen: true,
  },
  {
    method: 'GET',
    path: '/api/v1/companions/denv-bridge/discover',
    corePath: '/api/companions/denv-bridge/discover',
    summary: 'Discover local TinadecOffice node for 1-click Denv binding (v1 alias)',
    corsOpen: true,
  },
  {
    method: 'GET',
    path: '/api/companions/denv-bridge/bindings',
    summary: 'List bound TinadecDenv servers and live bridge connection status',
  },
  {
    method: 'GET',
    path: '/api/v1/companions/denv-bridge/bindings',
    corePath: '/api/companions/denv-bridge/bindings',
    summary: 'List bound TinadecDenv servers (v1 alias)',
  },
  {
    method: 'GET',
    path: '/api/companions/denv-bridge/networks',
    corePath: '/api/companions/denv-bridge/networks',
    summary: 'Discover Denv networks (Official Cloud + self-hosted) bound to the active Lincube account',
  },
  {
    method: 'GET',
    path: '/api/v1/companions/denv-bridge/networks',
    corePath: '/api/companions/denv-bridge/networks',
    summary: 'Discover Denv networks for active Lincube account (v1 alias)',
  },
  {
    method: 'POST',
    path: '/api/companions/denv-bridge/connect-network',
    corePath: '/api/companions/denv-bridge/connect-network',
    summary: 'Bind a Denv network (directory item or custom URL) using the active Lincube account',
  },
  {
    method: 'POST',
    path: '/api/v1/companions/denv-bridge/connect-network',
    corePath: '/api/companions/denv-bridge/connect-network',
    summary: 'Bind a Denv network using the active Lincube account (v1 alias)',
  },
  {
    method: 'POST',
    path: '/api/companions/denv-bridge/pair',
    summary: 'Redeem a TinadecDenv pairing code and establish persistent WS bridge',
    corsOpen: true,
  },
  {
    method: 'POST',
    path: '/api/v1/companions/denv-bridge/pair',
    corePath: '/api/companions/denv-bridge/pair',
    summary: 'Redeem a TinadecDenv pairing code (v1 alias)',
    corsOpen: true,
  },
  {
    method: 'POST',
    path: '/api/companions/denv-bridge/bindings/:bindingId/reconnect',
    summary: 'Manually reconnect a bound TinadecDenv bridge session',
  },
  {
    method: 'POST',
    path: '/api/v1/companions/denv-bridge/bindings/:bindingId/reconnect',
    summary: 'Manually reconnect a bound TinadecDenv bridge session (v1 alias)',
  },
  {
    method: 'DELETE',
    path: '/api/companions/denv-bridge/bindings/:bindingId',
    summary: 'Unbind a TinadecDenv server and close its persistent WS bridge',
  },
  {
    method: 'DELETE',
    path: '/api/v1/companions/denv-bridge/bindings/:bindingId',
    summary: 'Unbind a TinadecDenv server (v1 alias)',
  },
  {
    method: 'GET',
    path: '/api/companions/denv-bridge/companions/:companionId/sync',
    summary: 'Read per-binding Denv sync toggles for a companion',
  },
  {
    method: 'GET',
    path: '/api/v1/companions/denv-bridge/companions/:companionId/sync',
    summary: 'Read per-binding Denv sync toggles for a companion (v1 alias)',
  },
  {
    method: 'PUT',
    path: '/api/companions/denv-bridge/companions/:companionId/sync/:bindingId',
    summary: 'Update whether a companion syncs to a specific bound Denv space',
  },
  {
    method: 'PATCH',
    path: '/api/companions/denv-bridge/companions/:companionId/sync/:bindingId',
    summary: 'Update whether a companion syncs to a specific bound Denv space (PATCH alias)',
  },
  {
    method: 'PUT',
    path: '/api/v1/companions/denv-bridge/companions/:companionId/sync/:bindingId',
    summary: 'Update per-space companion sync toggle (v1 alias)',
  },
  {
    method: 'PATCH',
    path: '/api/v1/companions/denv-bridge/companions/:companionId/sync/:bindingId',
    summary: 'Update per-space companion sync toggle (v1 PATCH alias)',
  },
  // ---- Unified Node Bus Catalog & Local External Agent CLIs passthrough ----
  {
    method: 'GET',
    path: '/api/companions/denv-bridge/node-catalog',
    corePath: '/api/v1/denv-bridge/node-catalog',
    summary: 'Read local Office unified node catalog (ring, probe, workspaces, modes, external agents)',
  },
  {
    method: 'GET',
    path: '/api/v1/companions/denv-bridge/node-catalog',
    corePath: '/api/v1/denv-bridge/node-catalog',
    summary: 'Read local Office unified node catalog (v1 companion alias)',
  },
  {
    method: 'GET',
    path: '/api/v1/denv-bridge/node-catalog',
    corePath: '/api/v1/denv-bridge/node-catalog',
    summary: 'Read local Office unified node catalog',
  },
  {
    method: 'GET',
    path: '/api/companions/denv-bridge/external-agents',
    corePath: '/api/v1/external-agents',
    summary: 'List detected local external agent CLIs (Claude Code / Codex / OpenCode / ACP)',
  },
  {
    method: 'GET',
    path: '/api/v1/companions/denv-bridge/external-agents',
    corePath: '/api/v1/external-agents',
    summary: 'List detected local external agent CLIs (v1 companion alias)',
  },
  {
    method: 'GET',
    path: '/api/v1/denv-bridge/external-agents',
    corePath: '/api/v1/external-agents',
    summary: 'List detected local external agent CLIs (denv-bridge alias)',
  },
  {
    method: 'GET',
    path: '/api/v1/external-agents',
    corePath: '/api/v1/external-agents',
    summary: 'List detected local external agent CLIs',
  },
  {
    method: 'POST',
    path: '/api/v1/external-agents/probe',
    corePath: '/api/v1/external-agents/probe',
    summary: 'Trigger on-demand probe for local external agent CLIs',
  },
  // ---- Bidirectional Local Partner Group <-> Denv Channel Bridge & Live2D Sync ----
  {
    method: 'GET',
    path: '/api/v1/denv-bridge/channel-bridges',
    corePath: '/api/v1/denv-bridge/channel-bridges',
    summary: 'List bridged local Partner Group <-> Denv Channel records',
  },
  {
    method: 'POST',
    path: '/api/v1/denv-bridge/channel-bridges',
    corePath: '/api/v1/denv-bridge/channel-bridges',
    summary: 'Bridge a local Partner Group to a paired Denv Space channel',
  },
  {
    method: 'DELETE',
    path: '/api/v1/denv-bridge/channel-bridges/:bridgeId',
    corePath: '/api/v1/denv-bridge/channel-bridges/:bridgeId',
    summary: 'Disconnect a Denv channel bridge while retaining local conversation history',
  },
  {
    method: 'POST',
    path: '/api/v1/denv-bridge/channel-bridges/messages',
    corePath: '/api/v1/denv-bridge/channel-bridges/messages',
    summary: 'Mirror or replay a message across a bridged Denv channel',
  },
  {
    method: 'POST',
    path: '/api/v1/companions/:companionId/denv-live2d-sync',
    corePath: '/api/v1/companions/:companionId/denv-live2d-sync',
    summary: 'Toggle and trigger opt-in Live2D model bundle sync to a paired Denv space',
  },
  {
    method: 'POST',
    path: '/api/v1/denv-bridge/external-agents/probe',
    corePath: '/api/v1/external-agents/probe',
    summary: 'Trigger on-demand probe for local external agent CLIs (denv-bridge alias)',
  },
  {
    method: 'POST',
    path: '/api/v1/denv-bridge/spatial-boards/:boardId/publish',
    summary: 'Publish or sync a spatial board document to a bound Denv channel',
  },
];

function applyOpenCorsHeaders(request: Request, response: Response): Response {
  const origin = request.headers.get('origin');
  const headers = new Headers(response.headers);
  headers.set('access-control-allow-origin', origin || '*');
  if (origin) {
    headers.set('vary', 'Origin');
  }
  headers.set('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  headers.set('access-control-allow-headers', 'accept, content-type, authorization, x-request-id');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function mapCorePathname(pathname: string, fixedCorePath?: string): string {
  if (fixedCorePath) return fixedCorePath;
  if (pathname.startsWith('/api/v1/companions/denv-bridge')) {
    return pathname.replace('/api/v1/companions/denv-bridge', '/api/companions/denv-bridge');
  }
  return pathname;
}

export function registerDenvBridgeRoutes(
  app: AnyElysia,
  forwardHeaders: (request: Request) => Record<string, string>,
) {
  for (const route of denvBridgeRoutes) {
    app.route(
      route.method,
      route.path,
      async (context) => {
        const request = context.request as Request;
        const url = new URL(request.url);
        const headers = forwardHeaders(request);
        const targetPath = mapCorePathname(url.pathname, route.corePath) + url.search;
        const body: unknown = context.body;
        const proxied = await proxyRaw(targetPath, {
          method: route.method,
          headers,
          body:
            route.method === 'GET' || route.method === 'DELETE' || body === undefined
              ? undefined
              : JSON.stringify(body),
          signal: request.signal,
        });
        return route.corsOpen ? applyOpenCorsHeaders(request, proxied) : proxied;
      },
      {
        detail: {
          summary: route.summary,
          tags: ['Companions'],
          hide: true,
        } as never,
      },
    );
  }
}
