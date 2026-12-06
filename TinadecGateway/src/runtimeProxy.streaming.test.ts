import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { app } from './index.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test('run SSE forwards live answer frames before the upstream completes', { concurrency: false, timeout: 5000 }, async () => {
  const first = 'id: 3\nevent: answer.delta\ndata: {"kind":"answer.delta","delta":"Hello"}\n\n';
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  globalThis.fetch = (async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) { upstream = controller; controller.enqueue(new TextEncoder().encode(first)); },
  }), { headers: { 'content-type': 'text/event-stream' } })) as typeof fetch;
  try {
    const response = await app.handle(new Request('http://gateway.local/api/v1/runs/run-1/stream?after_seq=2'));
    const reader = response.body!.getReader();
    const read = await reader.read();
    assert.equal(read.done, false);
    assert.equal(new TextDecoder().decode(read.value), first);
    upstream.close();
    assert.equal((await reader.read()).done, true);
  } finally {
    try { upstream?.close(); } catch { /* already closed */ }
  }
});

test('run SSE forwards the downstream abort signal to Core', { concurrency: false, timeout: 5000 }, async () => {
  const controller = new AbortController();
  let receivedSignal: AbortSignal | undefined;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    receivedSignal = init?.signal as AbortSignal | undefined;
    return new Response(new ReadableStream<Uint8Array>({
      start(stream) { stream.enqueue(new TextEncoder().encode(': heartbeat\n\n')); },
      cancel() {},
    }), { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  try {
    const response = await app.handle(new Request('http://gateway.local/api/v1/runs/run-1/stream', { signal: controller.signal }));
    assert.equal(receivedSignal, controller.signal);
    await response.body?.cancel();
  } finally {
    controller.abort();
  }
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('full-duplex runtime routes preserve Core paths, query names, and command bodies', { concurrency: false }, async () => {
  const requests: Array<{ url: string; method: string; body: string | undefined }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: typeof input === 'string' ? input : input.toString(),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined
    });
    return new Response(JSON.stringify({ proxied: true }), {
      status: 202,
      headers: { 'content-type': 'application/json' }
    });
  }) as typeof fetch;

  const calls = [
    // The retired six-value mode selector is gone from the contract; a stale
    // client query must not reach Core (Core would answer 200 and ignore it,
    // so the Gateway drops it and keeps the wire shape honest).
    new Request('http://gateway.local/api/v1/agent-modes?application_mode=space'),
    new Request('http://gateway.local/api/v1/agent-modes?status=published'),
    new Request('http://gateway.local/api/v1/runs/run-1/orchestration'),
    new Request('http://gateway.local/api/v1/runs/run-1/agent-lineage'),
    new Request('http://gateway.local/api/v1/sessions/session-1/context-versions?run_id=run-1&limit=12'),
    new Request('http://gateway.local/api/v1/memory-candidates?status=proposed&run_id=run-1'),
    new Request('http://gateway.local/api/v1/agent-candidates?status=proposed&run_id=run-1'),
    new Request('http://gateway.local/api/v1/runs/run-1/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ command: 'pause', expected_context_revision: 7 })
    }),
    new Request('http://gateway.local/api/v1/memory-candidates/memory-1/promote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'confirmed by reviewer' })
    }),
    new Request('http://gateway.local/api/v1/agent-candidates/agent-1/reject', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'insufficient evidence' })
    })
  ];

  const responses: Response[] = [];
  for (const request of calls) responses.push(await app.handle(request));
  for (const response of responses) {
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { proxied: true });
  }

  assert.deepEqual(requests.map((request) => [request.method, request.url]), [
    ['GET', 'http://127.0.0.1:48731/api/v1/agent-modes'],
    ['GET', 'http://127.0.0.1:48731/api/v1/agent-modes?status=published'],
    ['GET', 'http://127.0.0.1:48731/api/v1/runs/run-1/orchestration'],
    ['GET', 'http://127.0.0.1:48731/api/v1/runs/run-1/agent-lineage'],
    ['GET', 'http://127.0.0.1:48731/api/v1/sessions/session-1/context-versions?run_id=run-1&limit=12'],
    ['GET', 'http://127.0.0.1:48731/api/v1/memory-candidates?status=proposed&run_id=run-1'],
    ['GET', 'http://127.0.0.1:48731/api/v1/agent-candidates?status=proposed&run_id=run-1'],
    ['POST', 'http://127.0.0.1:48731/api/v1/runs/run-1/control'],
    ['POST', 'http://127.0.0.1:48731/api/v1/memory-candidates/memory-1/promote'],
    ['POST', 'http://127.0.0.1:48731/api/v1/agent-candidates/agent-1/reject']
  ]);
  assert.deepEqual(JSON.parse(requests[7]!.body ?? ''), { command: 'pause', expected_context_revision: 7 });
  assert.deepEqual(JSON.parse(requests[8]!.body ?? ''), { reason: 'confirmed by reviewer' });
  assert.deepEqual(JSON.parse(requests[9]!.body ?? ''), { reason: 'insufficient evidence' });
});
