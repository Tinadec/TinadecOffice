import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { app } from './index.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test('workspace governance routes stay stateless Core proxies and preserve If-Match/ETag', { concurrency: false }, async () => {
  const requests: Array<{ url: string; method: string; body: string | undefined; headers: Headers }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
      headers: new Headers(init?.headers),
    });
    return new Response(JSON.stringify({ proxied: true }), {
      status: 200,
      headers: { 'content-type': 'application/json', etag: '"7"' },
    });
  }) as typeof fetch;

  const headers = { 'content-type': 'application/json', 'if-match': '"6"' };
  const calls = [
    new Request('http://gateway.local/api/v1/projects/project-1/snapshots', { method: 'POST', headers, body: JSON.stringify({ idempotency_key: 'snap-1' }) }),
    new Request('http://gateway.local/api/v1/projects/project-1/snapshots'),
    new Request('http://gateway.local/api/v1/workspace-snapshots/snapshot-1'),
    new Request('http://gateway.local/api/v1/workspace-snapshots/snapshot-1/restore', { method: 'POST', headers, body: JSON.stringify({ allow_conflicts: true }) }),
    new Request('http://gateway.local/api/v1/workspace-defaults'),
    new Request('http://gateway.local/api/v1/workspace-defaults/draft', { method: 'PUT', headers, body: JSON.stringify({ default_agent_mode_id: 'mode-1' }) }),
    new Request('http://gateway.local/api/v1/workspace-defaults/publish', { method: 'POST', headers }),
    new Request('http://gateway.local/api/v1/workspace-defaults/archive', { method: 'POST', headers }),
    new Request('http://gateway.local/api/v1/workspace-snapshots/snapshot-1/files'),
    new Request('http://gateway.local/api/v1/workspace-snapshots/snapshot-1/files/diff?path=src%2Fnote.txt'),
    new Request('http://gateway.local/api/v1/workspace-snapshots/snapshot-1/files/restore', { method: 'POST', headers, body: JSON.stringify({ path: 'gone.txt', expected_sha256: '' }) }),
  ];

  const responses: Response[] = [];
  for (const call of calls) responses.push(await app.handle(call));
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('etag'), '"7"');
    assert.deepEqual(await response.json(), { proxied: true });
  }

  assert.deepEqual(requests.map((request) => [request.method, request.url]), [
    ['POST', 'http://127.0.0.1:48731/api/v1/projects/project-1/snapshots'],
    ['GET', 'http://127.0.0.1:48731/api/v1/projects/project-1/snapshots'],
    ['GET', 'http://127.0.0.1:48731/api/v1/workspace-snapshots/snapshot-1'],
    ['POST', 'http://127.0.0.1:48731/api/v1/workspace-snapshots/snapshot-1/restore'],
    ['GET', 'http://127.0.0.1:48731/api/v1/workspace-defaults'],
    ['PUT', 'http://127.0.0.1:48731/api/v1/workspace-defaults/draft'],
    ['POST', 'http://127.0.0.1:48731/api/v1/workspace-defaults/publish'],
    ['POST', 'http://127.0.0.1:48731/api/v1/workspace-defaults/archive'],
    ['GET', 'http://127.0.0.1:48731/api/v1/workspace-snapshots/snapshot-1/files'],
    // The path survives as a query value on the URL Core reads it from. A proxy that parsed and
    // dropped it would answer every diff with Core's "path is required" 400, so this entry is the
    // whole proof that the diff route can be used at all.
    ['GET', 'http://127.0.0.1:48731/api/v1/workspace-snapshots/snapshot-1/files/diff?path=src%2Fnote.txt'],
    ['POST', 'http://127.0.0.1:48731/api/v1/workspace-snapshots/snapshot-1/files/restore'],
  ]);
  assert.equal(requests[0]!.headers.get('if-match'), '"6"');
  assert.deepEqual(JSON.parse(requests[5]!.body ?? ''), { default_agent_mode_id: 'mode-1' });
  // `expected_sha256: ""` means "this file was absent when I looked" and must not be rewritten into
  // a missing field on the way through — that distinction is the restore guard for an undelete.
  assert.deepEqual(JSON.parse(requests[10]!.body ?? ''), { path: 'gone.txt', expected_sha256: '' });
});
