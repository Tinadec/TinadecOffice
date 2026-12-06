import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { app } from './index.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test('tool catalog routes are Core-owned and do not use Gateway risk metadata', { concurrency: false }, async () => {
  let forwarded: { url: string; method: string } | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    forwarded = { url: String(input), method: init?.method ?? 'GET' };
    return new Response(JSON.stringify([{ id: 'provider.tool', risk: 'provider-owned' }]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  const response = await app.handle(new Request('http://gateway.local/api/v1/code/tools?domain=code'));

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [{ id: 'provider.tool', risk: 'provider-owned' }]);
  assert.deepEqual(forwarded, {
    url: 'http://127.0.0.1:48731/api/v1/tools?domain=code',
    method: 'GET',
  });
});
