import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { app } from './index.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test('invoke-stream proxy is retired and never reaches Core', { concurrency: false }, async () => {
  let forwarded: { url: string; method: string; body: string | undefined } | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    forwarded = {
      url: typeof input === 'string' ? input : input.toString(),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined
    };
    return new Response('data: {"kind":"ack","seq":1}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' }
    });
  }) as typeof fetch;

  const envelope = {
    content: 'Implement the approved change.',
    client_message_id: 'client-message-1',
    application_mode: 'space',
    agent_mode: 'agent',
    permission_mode: 'ask',
    target_run_id: 'run-1',
    expected_context_revision: 7
  };
  const response = await app.handle(new Request('http://gateway.local/api/v1/sessions/session-1/invoke-stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(envelope)
  }));

  // The legacy wire is gone end to end (plan §4.3 item 4): Core deleted the
  // route, the Gateway proxy is removed with it. Submissions go through
  // POST /sessions/{id}/interactions + GET /runs/{runId}/stream.
  assert.notEqual(response.status, 200);
  assert.equal(forwarded, undefined);
});
