import type { AnyElysia } from 'elysia';
import { proxyRaw } from './coreClient.js';

/**
 * First-class `boardId`-keyed Spatial Board proxy routes (`TinadecOffice` <-> `TinadecCore`).
 *
 * Registered with `detail.hide = true` so legacy session-scoped OpenAPI snapshot contracts stay
 * 100% stable while Desktop UI and Denv Bridge consumers can address first-class `boardId`
 * documents (project / channel / personal / session boards) and publish/sync to Denv channels.
 */

type Verb = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface SpatialBoardRoute {
  method: Verb;
  path: string;
  summary: string;
}

const spatialBoardRoutes: SpatialBoardRoute[] = [
  {
    method: 'GET',
    path: '/api/v1/spatial-boards',
    summary: 'List first-class spatial board documents (filterable by project_id / owner_kind)',
  },
  {
    method: 'POST',
    path: '/api/v1/spatial-boards',
    summary: 'Create or ensure a first-class spatial board document',
  },
  {
    method: 'GET',
    path: '/api/v1/spatial-boards/:boardId',
    summary: 'Get authoritative spatial board snapshot by boardId',
  },
  {
    method: 'POST',
    path: '/api/v1/spatial-boards/:boardId/ops',
    summary: 'Apply property-level LWW spatial board operations by boardId',
  },
  {
    method: 'POST',
    path: '/api/v1/spatial-boards/:boardId/comments',
    summary: 'Create a spatial board comment pin by boardId',
  },
  {
    method: 'POST',
    path: '/api/v1/spatial-boards/:boardId/comments/:pinId/replies',
    summary: 'Reply to a spatial board comment pin by boardId',
  },
  {
    method: 'PATCH',
    path: '/api/v1/spatial-boards/:boardId/comments/:pinId',
    summary: 'Patch or resolve a spatial board comment pin by boardId',
  },
  {
    method: 'DELETE',
    path: '/api/v1/spatial-boards/:boardId/comments/:pinId',
    summary: 'Delete a spatial board comment pin by boardId',
  },
  {
    method: 'POST',
    path: '/api/v1/spatial-boards/:boardId/proposals/:objectId/decision',
    summary: 'Accept or dismiss an AI polite proposal-layer object on a spatial board',
  },
  {
    method: 'POST',
    path: '/api/v1/spatial-boards/:boardId/publish',
    summary: 'Publish or synchronize a spatial board to a bound TinadecDenv channel',
  },
];

export function registerSpatialBoardRoutes(
  app: AnyElysia,
  forwardHeaders: (request: Request) => Record<string, string>,
) {
  for (const route of spatialBoardRoutes) {
    app.route(
      route.method,
      route.path,
      async (context) => {
        const request = context.request as Request;
        const url = new URL(request.url);
        const headers = forwardHeaders(request);
        const body: unknown = context.body;
        return proxyRaw(url.pathname + url.search, {
          method: route.method,
          headers,
          body:
            route.method === 'GET' || route.method === 'DELETE' || body === undefined
              ? undefined
              : JSON.stringify(body),
          signal: request.signal,
        });
      },
      {
        detail: {
          summary: route.summary,
          tags: ['SpatialBoard'],
          hide: true,
        } as never,
      },
    );
  }
}
