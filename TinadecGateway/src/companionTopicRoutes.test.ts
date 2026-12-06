import assert from 'node:assert/strict';
import test from 'node:test';
import { app } from './index.js';

test('companion topic routes proxy paths, bodies, query strings, Idempotency-Key and Core refusals verbatim', async () => {
  const originalFetch = globalThis.fetch;
  const recorded: Array<{ url: string; method: string; body: string | null; idempotencyKey: string | null }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : null;
    recorded.push({
      url,
      method,
      body,
      idempotencyKey: headers.get('idempotency-key'),
    });

    if (url.includes('/messages/msg-404/topic')) {
      return new Response(JSON.stringify({ code: 'companion_message_not_found', message: 'Root message not found.' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ ok: true, echoed_path: new URL(url).pathname }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    // 1. GET /api/v1/companion-conversations/:id/topics?limit=25
    const listRes = await app.handle(new Request('http://localhost/api/v1/companion-conversations/conv-1/topics?limit=25'));
    assert.equal(listRes.status, 200);
    assert.ok(recorded.at(-1)!.url.endsWith('/api/v1/companion-conversations/conv-1/topics?limit=25'));
    assert.equal(recorded.at(-1)!.method, 'GET');

    // 2. POST /api/v1/companion-conversations/:id/messages/:messageId/topic (Flow a)
    const ensureRes = await app.handle(new Request('http://localhost/api/v1/companion-conversations/conv-1/messages/msg-1/topic', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Auth Refresh' }),
    }));
    assert.equal(ensureRes.status, 200);
    assert.ok(recorded.at(-1)!.url.endsWith('/api/v1/companion-conversations/conv-1/messages/msg-1/topic'));
    assert.deepEqual(JSON.parse(recorded.at(-1)!.body ?? '{}'), { title: 'Auth Refresh' });

    // 3. POST /api/v1/companion-conversations/:id/topics (Flow b with Idempotency-Key)
    const startRes = await app.handle(new Request('http://localhost/api/v1/companion-conversations/conv-1/topics', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'Idempotency-Key': 'topic-idem-123',
      },
      body: JSON.stringify({ title: 'Release Checklist', body: 'Check DB migrations' }),
    }));
    assert.equal(startRes.status, 200);
    assert.ok(recorded.at(-1)!.url.endsWith('/api/v1/companion-conversations/conv-1/topics'));
    assert.equal(recorded.at(-1)!.idempotencyKey, 'topic-idem-123');
    assert.deepEqual(JSON.parse(recorded.at(-1)!.body ?? '{}'), {
      title: 'Release Checklist',
      body: 'Check DB migrations',
    });

    // 4. PATCH /api/v1/companion-conversations/:topicId
    const patchRes = await app.handle(new Request('http://localhost/api/v1/companion-conversations/topic-1', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Renamed Topic' }),
    }));
    assert.equal(patchRes.status, 200);
    assert.equal(recorded.at(-1)!.method, 'PATCH');
    assert.deepEqual(JSON.parse(recorded.at(-1)!.body ?? '{}'), { title: 'Renamed Topic' });

    // 5. POST /api/v1/companion-conversations/:topicId/messages with also_send_to_main (Flow c)
    const mirrorRes = await app.handle(new Request('http://localhost/api/v1/companion-conversations/topic-1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: 'Summary for main stream', also_send_to_main: true }),
    }));
    assert.equal(mirrorRes.status, 200);
    assert.deepEqual(JSON.parse(recorded.at(-1)!.body ?? '{}'), {
      body: 'Summary for main stream',
      also_send_to_main: true,
    });

    // 6. Core refusal code preserved verbatim
    const refusalRes = await app.handle(new Request('http://localhost/api/v1/companion-conversations/conv-1/messages/msg-404/topic', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }));
    assert.equal(refusalRes.status, 404);
    const refusalBody = (await refusalRes.json()) as { code?: string };
    assert.equal(refusalBody.code, 'companion_message_not_found');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('companion topic OpenAPI paths and schemas are exposed in /docs/json', async () => {
  const res = await app.handle(new Request('http://localhost/docs/json'));
  assert.equal(res.status, 200);
  const doc = (await res.json()) as {
    paths: Record<string, Record<string, unknown>>;
    components: { schemas: Record<string, unknown> };
  };

  assert.ok(doc.paths['/api/v1/companion-conversations/{conversationId}/topics']?.get);
  assert.ok(doc.paths['/api/v1/companion-conversations/{conversationId}/topics']?.post);
  assert.ok(doc.paths['/api/v1/companion-conversations/{conversationId}/messages/{messageId}/topic']?.post);
  assert.ok(doc.paths['/api/v1/companion-conversations/{conversationId}']?.patch);
  assert.ok(doc.components.schemas.CompanionTopicParticipant);
  assert.ok(doc.components.schemas.CompanionTopicSummary);
  assert.ok(doc.components.schemas.CompanionEnsureTopicResult);
  assert.ok(doc.components.schemas.CompanionStartTopicResult);
});
