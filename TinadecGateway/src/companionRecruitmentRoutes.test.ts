import assert from 'node:assert/strict';
import test from 'node:test';
import { app } from './index.js';

test('companion recruitment routes proxy canonical and v1 alias paths, bodies and refusals verbatim', async () => {
  const originalFetch = globalThis.fetch;
  const recorded: Array<{ url: string; method: string; body: string | null }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : null;
    recorded.push({ url, method, body });

    if (url.includes('/evt-409/approve')) {
      return new Response(
        JSON.stringify({ code: 'recruitment_event_already_decided', message: 'Recruitment event is no longer pending approval.' }),
        { status: 409, headers: { 'content-type': 'application/json' } },
      );
    }

    return new Response(JSON.stringify({ ok: true, echoed_path: new URL(url).pathname }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    // Canonical GET conversation recruitment events
    const listRes = await app.handle(new Request('http://localhost/api/companions/conversations/conv-1/recruitment-events'));
    assert.equal(listRes.status, 200);
    assert.ok(recorded.at(-1)!.url.endsWith('/api/companions/conversations/conv-1/recruitment-events'));
    assert.equal(recorded.at(-1)!.method, 'GET');

    // Canonical POST approve with expected_revision
    const approveRes = await app.handle(new Request('http://localhost/api/companions/recruitment-events/evt-1/approve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expected_revision: 1 }),
    }));
    assert.equal(approveRes.status, 200);
    assert.ok(recorded.at(-1)!.url.endsWith('/api/companions/recruitment-events/evt-1/approve'));
    assert.deepEqual(JSON.parse(recorded.at(-1)!.body ?? '{}'), { expected_revision: 1 });

    // Canonical POST reject with expected_revision
    const rejectRes = await app.handle(new Request('http://localhost/api/companions/recruitment-events/evt-2/reject', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expected_revision: 1 }),
    }));
    assert.equal(rejectRes.status, 200);
    assert.ok(recorded.at(-1)!.url.endsWith('/api/companions/recruitment-events/evt-2/reject'));
    assert.deepEqual(JSON.parse(recorded.at(-1)!.body ?? '{}'), { expected_revision: 1 });

    // Canonical POST undo with archive_companion and expected_revision body
    const undoRes = await app.handle(new Request('http://localhost/api/companions/recruitment-events/evt-3/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ archive_companion: true, expected_revision: 2 }),
    }));
    assert.equal(undoRes.status, 200);
    assert.ok(recorded.at(-1)!.url.endsWith('/api/companions/recruitment-events/evt-3/undo'));
    assert.deepEqual(JSON.parse(recorded.at(-1)!.body ?? '{}'), { archive_companion: true, expected_revision: 2 });

    // v1 alias GET & POST
    const v1ListRes = await app.handle(new Request('http://localhost/api/v1/companion-conversations/conv-1/recruitment-events'));
    assert.equal(v1ListRes.status, 200);
    assert.ok(recorded.at(-1)!.url.endsWith('/api/v1/companion-conversations/conv-1/recruitment-events'));

    const v1UndoRes = await app.handle(new Request('http://localhost/api/v1/companion-recruitment-events/evt-3/undo', {
      method: 'POST',
    }));
    assert.equal(v1UndoRes.status, 200);
    assert.ok(recorded.at(-1)!.url.endsWith('/api/v1/companion-recruitment-events/evt-3/undo'));

    // Core refusal code preserved verbatim
    const refusalRes = await app.handle(new Request('http://localhost/api/companions/recruitment-events/evt-409/approve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }));
    assert.equal(refusalRes.status, 409);
    const refusalBody = (await refusalRes.json()) as { code?: string };
    assert.equal(refusalBody.code, 'recruitment_event_already_decided');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('companion recruitment OpenAPI paths and schemas are exposed in /docs/json', async () => {
  const res = await app.handle(new Request('http://localhost/docs/json'));
  assert.equal(res.status, 200);
  const doc = (await res.json()) as {
    paths: Record<string, Record<string, unknown>>;
    components: { schemas: Record<string, unknown> };
  };

  assert.ok(doc.paths['/api/companions/conversations/{conversationId}/recruitment-events']?.get);
  assert.ok(doc.paths['/api/companions/recruitment-events/{eventId}/approve']?.post);
  assert.ok(doc.paths['/api/companions/recruitment-events/{eventId}/reject']?.post);
  assert.ok(doc.paths['/api/companions/recruitment-events/{eventId}/undo']?.post);
  assert.ok(doc.components.schemas.CompanionRecruitmentEvent);
  assert.ok(doc.components.schemas.CompanionRecruitmentDraftSpec);
  const eventSchema = doc.components.schemas.CompanionRecruitmentEvent as { properties?: Record<string, unknown>; required?: string[] };
  assert.ok(eventSchema.properties?.revision);
  assert.ok(eventSchema.required?.includes('revision'));
});
