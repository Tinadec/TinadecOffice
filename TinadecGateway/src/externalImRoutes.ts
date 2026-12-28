import type { AnyElysia } from 'elysia';
import { proxyRaw } from './coreClient.js';

/**
 * Thin HTTP protocol passthrough from TinadecGateway to TinadecCore's standalone
 * `TinadecCore.ExternalIm` module (`/api/v1/external-im/*`).
 *
 * Strictly zero business logic here — Gateway remains a pure API/protocol layer.
 */

type Verb = 'GET' | 'POST' | 'PUT' | 'DELETE';

interface ExternalImRoute {
  method: Verb;
  path: string;
  summary: string;
}

const externalImRoutes: ExternalImRoute[] = [
  { method: 'GET', path: '/api/v1/external-im/platforms', summary: 'List supported local external IM platforms' },
  { method: 'GET', path: '/api/v1/external-im/connections', summary: 'List local external IM bot connections' },
  { method: 'POST', path: '/api/v1/external-im/connections', summary: 'Create a local external IM bot connection' },
  { method: 'PUT', path: '/api/v1/external-im/connections/:connectionId', summary: 'Update a local external IM bot connection' },
  { method: 'DELETE', path: '/api/v1/external-im/connections/:connectionId', summary: 'Delete a local external IM bot connection' },
  { method: 'POST', path: '/api/v1/external-im/connections/:connectionId/reconnect', summary: 'Reconnect a local external IM bot connection' },
  { method: 'POST', path: '/api/v1/external-im/connections/:connectionId/test', summary: 'Send a test message over a local external IM connection' },
  { method: 'GET', path: '/api/v1/external-im/pairing-requests', summary: 'List inbound external IM pairing approval requests' },
  { method: 'POST', path: '/api/v1/external-im/pairing-requests/:requestId/decide', summary: 'Approve or reject an external IM pairing code' },
  { method: 'POST', path: '/api/v1/external-im/weixin/qr/start', summary: 'Start a local personal WeChat iLink QR login session' },
  { method: 'GET', path: '/api/v1/external-im/weixin/qr/:loginId/status', summary: 'Poll local personal WeChat iLink QR login status' },
];

export function registerExternalImRoutes(
  app: AnyElysia,
  forwardHeaders: (headers: Headers) => HeadersInit,
): void {
  for (const route of externalImRoutes) {
    const handler = async ({ request, body }: { request: Request; body: unknown }) => {
      const url = new URL(request.url);
      const hasBody = route.method === 'POST' || route.method === 'PUT';
      return proxyRaw(url.pathname + url.search, {
        method: route.method,
        headers: forwardHeaders(request.headers),
        body: !hasBody || body === undefined ? undefined : JSON.stringify(body),
        signal: request.signal,
      });
    };
    const meta = { detail: { summary: route.summary, tags: ['ExternalIm'] } as never };
    switch (route.method) {
      case 'GET':
        app.get(route.path, handler, meta);
        break;
      case 'POST':
        app.post(route.path, handler, meta);
        break;
      case 'PUT':
        app.put(route.path, handler, meta);
        break;
      case 'DELETE':
        app.delete(route.path, handler, meta);
        break;
    }
  }
}
