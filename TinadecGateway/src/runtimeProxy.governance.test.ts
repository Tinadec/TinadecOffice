import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { app } from './index.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test('governance control routes proxy decisions and grants without local authorization', { concurrency: false }, async () => {
  const requests: Array<{ url: string; method: string; body: string | undefined }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined });
    return new Response(JSON.stringify({ proxied: true }), { status: 202, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  const calls = [
    new Request('http://gateway.local/api/v1/governance/permission-requests?status=pending&run_id=run-1'),
    new Request('http://gateway.local/api/v1/governance/permission-requests/request-1'),
    new Request('http://gateway.local/api/v1/governance/permission-requests/request-1/decision', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ approve: true }) }),
    new Request('http://gateway.local/api/v1/governance/policy-bundles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug: 'workspace' }) }),
    new Request('http://gateway.local/api/v1/governance/policy-bundles/bundle-1/versions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rules: [] }) }),
    new Request('http://gateway.local/api/v1/governance/policy-bundles/bundle-1/archive', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'retired' }) }),
    new Request('http://gateway.local/api/v1/governance/capability-grants', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ capability: 'tool.invoke' }) }),
    new Request('http://gateway.local/api/v1/governance/capability-grants/grant-1/revoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'revoked' }) }),
    new Request('http://gateway.local/api/v1/governance/approval-delegations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ max_risk: 'low' }) }),
    new Request('http://gateway.local/api/v1/governance/approval-delegations/delegation-1/revoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'revoked' }) }),
    new Request('http://gateway.local/api/v1/governance/capability-leases/lease-1/revoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'revoked' }) }),
  ];
  for (const call of calls) {
    const response = await app.handle(call);
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { proxied: true });
  }
  assert.deepEqual(requests.map((request) => [request.method, request.url]), [
    ['GET', 'http://127.0.0.1:48731/api/v1/governance/permission-requests?status=pending&run_id=run-1'],
    ['GET', 'http://127.0.0.1:48731/api/v1/governance/permission-requests/request-1'],
    ['POST', 'http://127.0.0.1:48731/api/v1/governance/permission-requests/request-1/decision'],
    ['POST', 'http://127.0.0.1:48731/api/v1/governance/policy-bundles'],
    ['POST', 'http://127.0.0.1:48731/api/v1/governance/policy-bundles/bundle-1/versions'],
    ['POST', 'http://127.0.0.1:48731/api/v1/governance/policy-bundles/bundle-1/archive'],
    ['POST', 'http://127.0.0.1:48731/api/v1/governance/capability-grants'],
    ['POST', 'http://127.0.0.1:48731/api/v1/governance/capability-grants/grant-1/revoke'],
    ['POST', 'http://127.0.0.1:48731/api/v1/governance/approval-delegations'],
    ['POST', 'http://127.0.0.1:48731/api/v1/governance/approval-delegations/delegation-1/revoke'],
    ['POST', 'http://127.0.0.1:48731/api/v1/governance/capability-leases/lease-1/revoke'],
  ]);
  assert.deepEqual(JSON.parse(requests[2]!.body ?? ''), { approve: true });
});
