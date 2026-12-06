import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { app } from './index.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test('code tools remain the current v1 direct user transport and preserve provider errors', { concurrency: false }, async () => {
  let forwarded: { url: string; method: string; body: string | undefined; headers: Headers } | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    forwarded = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
      headers: new Headers(init?.headers),
    };
    return new Response('provider-denied: raw body', {
      status: 422,
      headers: { 'content-type': 'text/plain; charset=utf-8', etag: '"provider-4"' },
    });
  }) as typeof fetch;

  const body = {
    cwd: 'C:/workspace',
    source: 'human',
    approval: true,
    arguments: { path: 'README.md' },
  };
  const response = await app.handle(new Request('http://gateway.local/api/v1/code/tools/read_file/execute', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-request-id': 'request-direct-1', 'x-tenant-id': 'tenant-1' },
    body: JSON.stringify(body),
  }));

  assert.equal(response.status, 422);
  assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(response.headers.get('etag'), '"provider-4"');
  assert.equal(await response.text(), 'provider-denied: raw body');
  assert.equal(forwarded?.url, 'http://127.0.0.1:48731/api/v1/tools/read_file/execute');
  assert.equal(forwarded?.method, 'POST');
  assert.deepEqual(JSON.parse(forwarded?.body ?? ''), body);
  assert.equal(forwarded?.headers.get('x-request-id'), 'request-direct-1');
  assert.equal(forwarded?.headers.get('x-tenant-id'), null);
});
