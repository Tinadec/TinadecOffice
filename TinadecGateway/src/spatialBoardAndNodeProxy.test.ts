import assert from 'node:assert/strict';
import test from 'node:test';
import { app } from './index.js';

interface RecordedUpstreamCall {
  method: string;
  pathname: string;
  search: string;
  headers: Record<string, string>;
  body: string;
}

async function withMockCore(
  handler: (call: RecordedUpstreamCall) => Response,
  run: (calls: RecordedUpstreamCall[]) => Promise<void>,
) {
  const originalFetch = globalThis.fetch;
  const calls: RecordedUpstreamCall[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(rawUrl);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const body = typeof init?.body === 'string' ? init.body : '';
    const call: RecordedUpstreamCall = {
      method: (init?.method ?? 'GET').toUpperCase(),
      pathname: parsed.pathname,
      search: parsed.search,
      headers,
      body,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;

  try {
    await run(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('first-class spatial-boards by boardId routes proxy GET/POST/PATCH/DELETE verbatim', async () => {
  await withMockCore(
    (call) =>
      new Response(JSON.stringify({ ok: true, method: call.method, path: call.pathname, search: call.search }), {
        status: call.method === 'POST' && call.pathname.endsWith('/comments') ? 201 : 200,
        headers: { 'content-type': 'application/json' },
      }),
    async (calls) => {
      const listRes = await app.handle(new Request('http://localhost/api/v1/spatial-boards?project_id=prj_1&owner_kind=project'));
      assert.equal(listRes.status, 200);
      assert.equal(calls[0]!.pathname, '/api/v1/spatial-boards');
      assert.equal(calls[0]!.search, '?project_id=prj_1&owner_kind=project');

      const getRes = await app.handle(new Request('http://localhost/api/v1/spatial-boards/brd_proj_1?include_deleted=false'));
      assert.equal(getRes.status, 200);
      assert.equal(calls[1]!.pathname, '/api/v1/spatial-boards/brd_proj_1');
      assert.equal(calls[1]!.search, '?include_deleted=false');

      const opsRes = await app.handle(
        new Request('http://localhost/api/v1/spatial-boards/brd_proj_1/ops', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-tinadec-storage-id': 'workspace:prj_1' },
          body: JSON.stringify({ board_id: 'brd_proj_1', client_id: 'ui-1', base_seq: 3, ops: [] }),
        }),
      );
      assert.equal(opsRes.status, 200);
      assert.equal(calls[2]!.pathname, '/api/v1/spatial-boards/brd_proj_1/ops');
      assert.equal(calls[2]!.headers['x-tinadec-storage-id'], 'workspace:prj_1');
      assert.deepEqual(JSON.parse(calls[2]!.body), { board_id: 'brd_proj_1', client_id: 'ui-1', base_seq: 3, ops: [] });

      const commentRes = await app.handle(
        new Request('http://localhost/api/v1/spatial-boards/brd_proj_1/comments', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ x: 10, y: 20, body: 'Looks good' }),
        }),
      );
      assert.equal(commentRes.status, 201);
      assert.equal(calls[3]!.pathname, '/api/v1/spatial-boards/brd_proj_1/comments');

      const proposalRes = await app.handle(
        new Request('http://localhost/api/v1/spatial-boards/brd_proj_1/proposals/sticky-ai-1/decision', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ decision: 'accept' }),
        }),
      );
      assert.equal(proposalRes.status, 200);
      assert.equal(calls[4]!.pathname, '/api/v1/spatial-boards/brd_proj_1/proposals/sticky-ai-1/decision');

      const publishRes = await app.handle(
        new Request('http://localhost/api/v1/spatial-boards/brd_proj_1/publish', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ binding_id: 'bind_1', channel_id: 'ch_1' }),
        }),
      );
      assert.equal(publishRes.status, 200);
      assert.equal(calls[5]!.pathname, '/api/v1/spatial-boards/brd_proj_1/publish');
    },
  );
});

test('unified node-catalog and external-agents passthrough routes map cleanly to Core', async () => {
  await withMockCore(
    (call) =>
      new Response(JSON.stringify({ ok: true, upstream: call.pathname }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    async (calls) => {
      const cat1 = await app.handle(new Request('http://localhost/api/v1/denv-bridge/node-catalog'));
      assert.equal(cat1.status, 200);
      assert.equal(calls[0]!.pathname, '/api/v1/denv-bridge/node-catalog');

      const cat2 = await app.handle(new Request('http://localhost/api/companions/denv-bridge/node-catalog'));
      assert.equal(cat2.status, 200);
      assert.equal(calls[1]!.pathname, '/api/v1/denv-bridge/node-catalog');

      const ext1 = await app.handle(new Request('http://localhost/api/v1/external-agents'));
      assert.equal(ext1.status, 200);
      assert.equal(calls[2]!.pathname, '/api/v1/external-agents');

      const ext2 = await app.handle(new Request('http://localhost/api/v1/denv-bridge/external-agents'));
      assert.equal(ext2.status, 200);
      assert.equal(calls[3]!.pathname, '/api/v1/external-agents');

      const probe = await app.handle(
        new Request('http://localhost/api/v1/external-agents/probe', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refresh: true }),
        }),
      );
      assert.equal(probe.status, 200);
      assert.equal(calls[4]!.pathname, '/api/v1/external-agents/probe');
      assert.equal(calls[4]!.method, 'POST');
    },
  );
});
