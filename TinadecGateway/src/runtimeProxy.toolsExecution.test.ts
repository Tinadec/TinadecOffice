import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { app } from './index.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test('tool provider execution is a transport-only facade', { concurrency: false }, async () => {
  let forwarded: { url: string; method: string; body: string | undefined; headers: Headers } | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    forwarded = { url: String(input), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined, headers: new Headers(init?.headers) };
    return new Response(JSON.stringify({ ok: true }), { status: 202, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  const body = { session_id: 'session-1', approval_id: 'approval-1', command: 'git status', approved: false };
  const response = await app.handle(new Request('http://gateway.local/api/v1/tool-runtime/tools/command_run/execute', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-request-id': 'request-1', 'x-user-id': 'user-1' },
    body: JSON.stringify(body),
  }));

  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(forwarded?.url, 'http://127.0.0.1:48731/api/v1/tools/command_run/execute');
  assert.equal(forwarded?.method, 'POST');
  assert.deepEqual(JSON.parse(forwarded?.body ?? ''), body);
  assert.equal(forwarded?.headers.get('x-request-id'), 'request-1');
  assert.equal(forwarded?.headers.get('x-user-id'), null);
});
