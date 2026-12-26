import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { app } from './index.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

function mockFetch(handler: (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => handler(input, init)) as typeof fetch;
}

test('model parameters and their provider revision survive the gateway in both directions', async () => {
  const parameters = { 'model-one': { reasoning_effort: 'high', max_output_tokens: 8192, temperature: 0 } };
  mockFetch((input, init) => {
    assert.equal(String(input), 'http://127.0.0.1:48731/api/v1/model-providers/p1');
    assert.equal(init?.method, 'PUT');
    assert.equal(new Headers(init?.headers).get('if-match'), '"7"');
    assert.deepEqual(JSON.parse(String(init?.body)).model_parameters, parameters);
    return Response.json({ id: 'p1', revision: 8, model_parameters: parameters });
  });
  const response = await app.handle(new Request('http://gateway.local/api/v1/model-providers/p1', {
    method: 'PUT', headers: { 'content-type': 'application/json', 'if-match': '"7"' }, body: JSON.stringify({ model_parameters: parameters }),
  }));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json() as Record<string, unknown>).model_parameters, parameters);
});

test('removed BFF routes return 404 (no dual-track)', async () => {
  const res1 = await app.handle(new Request('http://gateway.local/api/v1/model-center/overview'));
  assert.equal(res1.status, 404);
  const body1 = await res1.json() as Record<string, unknown>;
  assert.ok(String(body1.code ?? body1.title ?? '').includes('not_found') || String(body1.code).includes('run_not_found'));

  const res2 = await app.handle(new Request('http://gateway.local/api/v1/agent-center/overview'));
  assert.equal(res2.status, 404);

  // A running developer Core can legitimately return 404 for this fake agent;
  // isolate the upstream so route existence never depends on local services.
  mockFetch(() => Response.json({ mode: 'inherit' }));
  const res3 = await app.handle(new Request('http://gateway.local/api/v1/agents/agent-1/runtime-binding', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selection_kind: 'inherit' }) }));
  assert.equal(res3.status, 200);

  // Deleted model-center refresh alias; canonical path is POST /model-providers/{id}/models/refresh.
  const res4 = await app.handle(new Request('http://gateway.local/api/v1/model-center/provider-instances/p1/models/refresh', { method: 'POST' }));
  assert.equal(res4.status, 404);
});

test('agents thin proxy: CRUD + draft/publish/archive/versions forward path/method/body/query and error mapping', async () => {
  const requests: Array<{ url: string; method: string; body: string | undefined; headers: Record<string,string> }> = [];
  mockFetch((input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers: Record<string,string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers as HeadersInit);
      h.forEach((v,k) => headers[k]=v);
    }
    requests.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined, headers });
    if (url.includes('/agents/agent-1/draft') || url.includes('/agents/agent-1/publish')) {
      return new Response(JSON.stringify({ id: 'agent-1', status: 'draft' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/agents/agent-1/versions/ver-1')) {
      return new Response(JSON.stringify({ id: 'ver-1', version: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/agents/agent-1/versions')) {
      return new Response(JSON.stringify([{ id: 'ver-1' }]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/agents/agent-1')) {
      return new Response(JSON.stringify({ id: 'agent-1', name: 'Agent One' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/agents') && (init?.method === 'POST')) {
      return new Response(JSON.stringify({ id: 'new-agent' }), { status: 201, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/agents')) {
      return new Response(JSON.stringify([{ id: 'agent-1' }]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  const rList = await app.handle(new Request('http://gateway.local/api/v1/agents?workspace_id=ws-1'));
  assert.equal(rList.status, 200);
  const rCreate = await app.handle(new Request('http://gateway.local/api/v1/agents', { method: 'POST', headers: { 'content-type': 'application/json', 'x-request-id': 'req-1', 'if-match': 'etag-1' }, body: JSON.stringify({ name: 'New Agent', description: 'test' }) }));
  assert.equal(rCreate.status, 201);
  const rGet = await app.handle(new Request('http://gateway.local/api/v1/agents/agent-1'));
  assert.equal(rGet.status, 200);
  const rDraft = await app.handle(new Request('http://gateway.local/api/v1/agents/agent-1/draft', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Draft' }) }));
  assert.equal(rDraft.status, 200);
  const rPublish = await app.handle(new Request('http://gateway.local/api/v1/agents/agent-1/publish', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) }));
  assert.equal(rPublish.status, 200);
  const rArchive = await app.handle(new Request('http://gateway.local/api/v1/agents/agent-1/archive', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) }));
  assert.equal(rArchive.status, 200);
  const rVersions = await app.handle(new Request('http://gateway.local/api/v1/agents/agent-1/versions'));
  assert.equal(rVersions.status, 200);
  const rVersion = await app.handle(new Request('http://gateway.local/api/v1/agents/agent-1/versions/ver-1'));
  assert.equal(rVersion.status, 200);

  // verify proxy paths
  const urls = requests.map(r => [r.method, r.url]);
  assert.ok(urls.some(([m,u]) => m==='GET' && u==='http://127.0.0.1:48731/api/v1/agents?workspace_id=ws-1'));
  assert.ok(urls.some(([m,u]) => m==='POST' && u==='http://127.0.0.1:48731/api/v1/agents'));
  assert.ok(urls.some(([m,u]) => m==='GET' && u==='http://127.0.0.1:48731/api/v1/agents/agent-1'));
  assert.ok(urls.some(([m,u]) => m==='PUT' && u==='http://127.0.0.1:48731/api/v1/agents/agent-1/draft'));
  assert.ok(urls.some(([m,u]) => m==='POST' && u==='http://127.0.0.1:48731/api/v1/agents/agent-1/publish'));
  assert.ok(urls.some(([m,u]) => m==='GET' && u.includes('/agents/agent-1/versions')));
  // forwardHeaders: x-request-id and if-match preserved
  const createReq = requests.find(r => r.url.endsWith('/api/v1/agents') && r.method==='POST')!;
  assert.equal(createReq.headers['x-request-id'], 'req-1');
  assert.equal(createReq.headers['if-match'], 'etag-1');
  assert.equal(createReq.headers['x-tinadec-principal'], 'dev@local');
});

test('agent-modes thin proxy forwards draft/publish/archive and query', async () => {
  const requests: string[] = [];
  mockFetch((input, init) => {
    requests.push(typeof input === 'string' ? input : input.toString());
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const r = await app.handle(new Request('http://gateway.local/api/v1/agent-modes/mode-1/draft', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nodes: [], edges: [], layout: {} }) }));
  assert.equal(r.status, 200);
  assert.ok(requests.includes('http://127.0.0.1:48731/api/v1/agent-modes/mode-1/draft'));
  const rPub = await app.handle(new Request('http://gateway.local/api/v1/agent-modes/mode-1/publish', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) }));
  assert.equal(rPub.status, 200);
  const rGet = await app.handle(new Request('http://gateway.local/api/v1/agent-modes/mode-1'));
  assert.equal(rGet.status, 200);
});

test('prompt-pipelines thin proxy forwards CRUD and versions', async () => {
  const urls: string[] = [];
  mockFetch((input) => {
    urls.push(typeof input === 'string' ? input : input.toString());
    return new Response(JSON.stringify([{ id: 'pipe-1' }]), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const rList = await app.handle(new Request('http://gateway.local/api/v1/prompt-pipelines'));
  assert.equal(rList.status, 200);
  assert.ok(urls.includes('http://127.0.0.1:48731/api/v1/prompt-pipelines'));
  const rVer = await app.handle(new Request('http://gateway.local/api/v1/prompt-pipelines/pipe-1/versions/ver-2'));
  assert.equal(rVer.status, 200);
  assert.ok(urls.includes('http://127.0.0.1:48731/api/v1/prompt-pipelines/pipe-1/versions/ver-2'));
});

test('agent-runtime-instances thin proxy forwards run_id query', async () => {
  let captured = '';
  mockFetch((input) => {
    captured = typeof input === 'string' ? input : input.toString();
    return new Response(JSON.stringify([{ id: 'inst-1' }]), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const r = await app.handle(new Request('http://gateway.local/api/v1/agent-runtime-instances?run_id=run-1'));
  assert.equal(r.status, 200);
  assert.equal(captured, 'http://127.0.0.1:48731/api/v1/agent-runtime-instances?run_id=run-1');
});

test('model-invocations thin proxy forwards the filters and the cursor walk', async () => {
  let captured = '';
  mockFetch((input) => {
    captured = typeof input === 'string' ? input : input.toString();
    return new Response(JSON.stringify({ items: [{ id: 'inv-1', input_tokens: 5 }], next_cursor: 'Y3Vyc29yLTI' }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const r = await app.handle(new Request('http://gateway.local/api/v1/model-invocations?run_id=run-1&limit=200&cursor=Y3Vyc29yLTE'));
  assert.equal(r.status, 200);
  // The desktop rolls these pages into one run total, so a limit or cursor dropped on the way
  // through would surface as a confidently wrong number rather than an error.
  assert.equal(captured, 'http://127.0.0.1:48731/api/v1/model-invocations?run_id=run-1&limit=200&cursor=Y3Vyc29yLTE');
});

test('a rejected model-invocations filter is not rewritten into a retryable conflict', async () => {
  mockFetch(() => new Response(JSON.stringify({
    type: 'https://tinadec.dev/errors/invalid_query', title: 'invalid_query', status: 400, code: 'invalid_query', detail: 'run_id must be a UUID.',
  }), { status: 400, headers: { 'content-type': 'application/problem+json' } }));
  const mapped = await app.handle(new Request('http://gateway.local/api/v1/model-invocations?run_id=not-a-uuid'));
  assert.equal(mapped.status, 400);
  assert.equal((await mapped.json() as { code: string }).code, 'invalid_query');
});

test('interactions thin proxy validates dispatch_mode and insert target_run_id before proxy', async () => {
  let proxied = 0;
  mockFetch(() => {
    proxied++;
    return new Response(JSON.stringify({ id: 'inter-1' }), { status: 201, headers: { 'content-type': 'application/json' } });
  });
  const badMissing = await app.handle(new Request('http://gateway.local/api/v1/sessions/sess-1/interactions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'hi' }) }));
  assert.equal(badMissing.status, 400);
  const badInsert = await app.handle(new Request('http://gateway.local/api/v1/sessions/sess-1/interactions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dispatch_mode: 'insert', content: 'hi' }) }));
  assert.equal(badInsert.status, 400);
  assert.equal(proxied, 0);
  const okQueued = await app.handle(new Request('http://gateway.local/api/v1/sessions/sess-1/interactions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dispatch_mode: 'queued', content: 'hi' }) }));
  assert.equal(okQueued.status, 201);
  assert.equal(proxied, 1);
  const okInsert = await app.handle(new Request('http://gateway.local/api/v1/sessions/sess-1/interactions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dispatch_mode: 'insert', target_run_id: 'run-1', content: 'hi' }) }));
  assert.equal(okInsert.status, 201);
  assert.equal(proxied, 2);
});

test('interactions thin proxy preserves TinaChat input-lock ProblemDetails', async () => {
  const problem = {
    type: 'https://tinadec.dev/errors/tina_chat_input_locked',
    title: 'tina_chat_input_locked',
    status: 403,
    detail: 'Use the TinaChat intent execution endpoint for this isolated handoff.',
    code: 'tina_chat_input_locked',
    instance: '/api/v1/sessions/session-1/interactions',
    trace_id: 'trace-tina-chat-lock',
    category: 'user_action_required', retryable: false, actions: [],
  };
  mockFetch(() => new Response(JSON.stringify(problem), {
    status: 403,
    headers: { 'content-type': 'application/problem+json' },
  }));

  const response = await app.handle(new Request('http://gateway.local/api/v1/sessions/session-1/interactions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dispatch_mode: 'queued', content: 'raw insertion attempt' }),
  }));

  assert.equal(response.status, 403);
  assert.equal(response.headers.get('content-type'), 'application/problem+json');
  assert.deepEqual(await response.json(), problem);
});

test('interactions reassign/cancel thin proxy; per-interaction stream route removed', async () => {
  const requests: Array<{ url: string; headers: Record<string,string> }> = [];
  mockFetch((input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers: Record<string,string> = {};
    if (init?.headers) new Headers(init.headers as HeadersInit).forEach((v,k)=>headers[k]=v);
    requests.push({ url, headers });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const rReassign = await app.handle(new Request('http://gateway.local/api/v1/sessions/sess-1/interactions/inter-1/reassign', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: 'agent-1' }) }));
  assert.equal(rReassign.status, 200);
  assert.ok(requests.some(r => r.url === 'http://127.0.0.1:48731/api/v1/sessions/sess-1/interactions/inter-1/reassign'));
  const rCancel = await app.handle(new Request('http://gateway.local/api/v1/sessions/sess-1/interactions/inter-1/cancel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) }));
  assert.equal(rCancel.status, 200);
  // The dangling per-interaction stream proxy was removed: Core never implemented
  // GET /api/v1/sessions/{id}/interactions/{id}/stream. Results stream from
  // GET /api/v1/runs/{runId}/stream instead, so this path must 404 locally and
  // never reach Core.
  const rStream = await app.handle(new Request('http://gateway.local/api/v1/sessions/sess-1/interactions/inter-1/stream', { headers: { 'last-event-id': '42' } }));
  assert.equal(rStream.status, 404);
  assert.ok(!requests.some(r => r.url.includes('/stream')));
});

test('model-providers models/refresh thin proxy forwards POST and maps discovery errors', async () => {
  const requests: Array<{ url: string; method: string; headers: Record<string,string> }> = [];
  let refreshCalls = 0;
  mockFetch((input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers: Record<string,string> = {};
    if (init?.headers) new Headers(init.headers as HeadersInit).forEach((v,k)=>headers[k]=v);
    requests.push({ url, method: init?.method ?? 'GET', headers });
    if (url.includes('/models/refresh')) {
      refreshCalls++;
      if (refreshCalls === 1) {
        return new Response(JSON.stringify({ models: [{ id: 'gpt-4o', display_name: 'gpt-4o' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      // Core's MODEL_DISCOVERY_FAILED shape: { code, message, status }
      return new Response(JSON.stringify({ code: 'MODEL_DISCOVERY_FAILED', message: 'Provider returned HTTP 404 for GET /models.', status: 404 }), { status: 502, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  const ok = await app.handle(new Request('http://gateway.local/api/v1/model-providers/p1/models/refresh', { method: 'POST', headers: { 'x-request-id': 'req-refresh-1' } }));
  assert.equal(ok.status, 200);
  const body = await ok.json() as { models?: Array<{ id: string }> };
  assert.equal(body.models?.[0]?.id, 'gpt-4o');
  const fwd = requests.find(r => r.url === 'http://127.0.0.1:48731/api/v1/model-providers/p1/models/refresh')!;
  assert.equal(fwd.method, 'POST');
  assert.equal(fwd.headers['x-request-id'], 'req-refresh-1');

  const fail = await app.handle(new Request('http://gateway.local/api/v1/model-providers/p1/models/refresh', { method: 'POST' }));
  assert.equal(fail.status, 502);
  assert.ok(String(fail.headers.get('content-type') ?? '').includes('application/problem+json'));
  const problem = await fail.json() as Record<string, unknown>;
  assert.ok(String(problem.detail ?? '').includes('Provider returned HTTP 404'));
});

test('agent-modes clone/delete and prompt-fragments/prompts rollback/clone proxy routes work cleanly', async () => {
  const calls: Array<{ url: string; method: string; body: unknown; headers: Record<string, string> }> = [];
  mockFetch(async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers: Record<string, string> = {};
    if (init?.headers) new Headers(init.headers as HeadersInit).forEach((v, k) => { headers[k] = v; });
    const parsedBody = typeof init?.body === 'string' && init.body.length > 0 ? JSON.parse(init.body) : null;
    calls.push({ url, method: init?.method ?? 'GET', body: parsedBody, headers });
    if (url.endsWith('/agent-modes/mode-1/clone')) {
      return new Response(JSON.stringify({ id: 'mode-2', slug: 'mode-2' }), {
        status: 201,
        headers: { 'content-type': 'application/json', etag: '"1"' },
      });
    }
    if (url.endsWith('/agent-modes/mode-2') && init?.method === 'DELETE') {
      return Response.json({ id: 'mode-2', deleted: true });
    }
    return Response.json({ id: 'frag-1', ok: true });
  });

  const cloneModeRes = await app.handle(new Request('http://gateway.local/api/v1/agent-modes/mode-1/clone', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ display_name: 'Cloned Team' }),
  }));
  assert.equal(cloneModeRes.status, 201);
  assert.equal(cloneModeRes.headers.get('etag'), '"1"');
  assert.deepEqual(calls.at(-1)?.body, { display_name: 'Cloned Team' });
  assert.equal(calls.at(-1)?.url, 'http://127.0.0.1:48731/api/v1/agent-modes/mode-1/clone');

  const deleteModeRes = await app.handle(new Request('http://gateway.local/api/v1/agent-modes/mode-2', {
    method: 'DELETE',
  }));
  assert.equal(deleteModeRes.status, 200);
  assert.equal(calls.at(-1)?.method, 'DELETE');
  assert.equal(calls.at(-1)?.url, 'http://127.0.0.1:48731/api/v1/agent-modes/mode-2');

  const fragCloneRes = await app.handle(new Request('http://gateway.local/api/v1/prompt-fragments/frag-1/clone', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'frag-1-copy', title: 'Copy' }),
  }));
  assert.equal(fragCloneRes.status, 200);
  assert.deepEqual(calls.at(-1)?.body, { key: 'frag-1-copy', title: 'Copy' });

  const fragCloneEmptyRes = await app.handle(new Request('http://gateway.local/api/v1/prompt-fragments/frag-1/clone', {
    method: 'POST',
  }));
  assert.equal(fragCloneEmptyRes.status, 200);
  assert.equal(calls.at(-1)?.url, 'http://127.0.0.1:48731/api/v1/prompt-fragments/frag-1/clone');
});

test('POST /api/v1/mcp/tinadec blocks non-loopback forwarding headers and proxies loopback JSON-RPC', async () => {
  const upstreamCalls: Array<{ url: string; body: unknown }> = [];
  mockFetch((input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const parsedBody = typeof init?.body === 'string' && init.body.length > 0 ? JSON.parse(init.body) : null;
    upstreamCalls.push({ url, body: parsedBody });
    if (parsedBody?.method === 'notifications/initialized') {
      return new Response(null, { status: 202 });
    }
    return Response.json({ jsonrpc: '2.0', id: parsedBody?.id ?? 1, result: { tools: [] } });
  });

  const blockedForwarded = await app.handle(new Request('http://gateway.local/api/v1/mcp/tinadec', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.5' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }));
  assert.equal(blockedForwarded.status, 403);
  const blockedBody = await blockedForwarded.json() as Record<string, unknown>;
  assert.equal(blockedBody.code, 'external_network_forbidden');
  assert.equal(upstreamCalls.length, 0);

  const blockedMixed = await app.handle(new Request('http://gateway.local/api/v1/mcp/tinadec', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1, 10.0.0.4' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  }));
  assert.equal(blockedMixed.status, 403);
  assert.equal(upstreamCalls.length, 0);

  const blockedRealIp = await app.handle(new Request('http://gateway.local/api/v1/mcp/tinadec', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': '198.51.100.8' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
  }));
  assert.equal(blockedRealIp.status, 403);
  assert.equal(upstreamCalls.length, 0);

  const blockedProxyLoopback = await app.handle(new Request('http://gateway.local/api/v1/mcp/tinadec', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1, ::1', 'x-real-ip': '::ffff:127.0.0.1' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
  }));
  assert.equal(blockedProxyLoopback.status, 403);
  assert.equal(upstreamCalls.length, 0);

  const okLoopback = await app.handle(new Request('http://127.0.0.1:48730/api/v1/mcp/tinadec', {
    method: 'POST',
    headers: { 'content-type': 'application/json', host: '127.0.0.1:48730' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
  }));
  assert.equal(okLoopback.status, 200);
  assert.equal(upstreamCalls.length, 1);
  assert.equal(upstreamCalls[0].url, 'http://127.0.0.1:48731/api/v1/mcp/tinadec');

  const okNotify = await app.handle(new Request('http://gateway.local/api/v1/mcp/tinadec', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  }));
  assert.equal(okNotify.status, 202);
  assert.equal(upstreamCalls.length, 2);
});

test('GET and PUT /api/v1/lifecycle-hooks thin proxy preserves query, If-Match, and ETag', async () => {
  const calls: Array<{ url: string; method: string; ifMatch: string | null; body: unknown }> = [];
  mockFetch((input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    const body = typeof init?.body === 'string' && init.body.length > 0 ? JSON.parse(init.body) : null;
    calls.push({ url, method: init?.method ?? 'GET', ifMatch: headers.get('if-match'), body });
    return new Response(JSON.stringify({ scope: 'workspace', hooks: [], revision: 2 }), {
      status: 200,
      headers: { 'content-type': 'application/json', etag: '"2"' },
    });
  });

  const getRes = await app.handle(new Request('http://gateway.local/api/v1/lifecycle-hooks?scope=workspace&workspace_root=C%3A%2Frepo'));
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('etag'), '"2"');
  assert.equal(calls[0].url, 'http://127.0.0.1:48731/api/v1/lifecycle-hooks?scope=workspace&workspace_root=C%3A%2Frepo');

  const putRes = await app.handle(new Request('http://gateway.local/api/v1/lifecycle-hooks', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'if-match': '"1"' },
    body: JSON.stringify({ scope: 'global', hooks: [{ id: 'h1', event: 'PreToolUse', command: 'echo ok', timeout_ms: 2000, blocking: true, enabled: true }] }),
  }));
  assert.equal(putRes.status, 200);
  assert.equal(calls[1].method, 'PUT');
  assert.equal(calls[1].ifMatch, '"1"');
});

test('model-providers PUT/DELETE preserve query string (force=true), If-Match, and ETag', async () => {
  const calls: Array<{ url: string; method: string; ifMatch: string | null }> = [];
  mockFetch((input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    calls.push({ url, method: init?.method ?? 'GET', ifMatch: headers.get('if-match') });
    if (init?.method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ id: 'p1', enabled: false, revision: 3 }), {
      status: 200,
      headers: { 'content-type': 'application/json', etag: '"3"' },
    });
  });

  const putRes = await app.handle(new Request('http://gateway.local/api/v1/model-providers/p1?force=true', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'if-match': '"2"' },
    body: JSON.stringify({ enabled: false }),
  }));
  assert.equal(putRes.status, 200);
  assert.equal(putRes.headers.get('etag'), '"3"');
  assert.equal(calls[0].url, 'http://127.0.0.1:48731/api/v1/model-providers/p1?force=true');
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].ifMatch, '"2"');

  const delRes = await app.handle(new Request('http://gateway.local/api/v1/model-providers/p1?force=true', {
    method: 'DELETE',
    headers: { 'if-match': '"3"' },
  }));
  assert.equal(delRes.status, 204);
  assert.equal(calls[1].url, 'http://127.0.0.1:48731/api/v1/model-providers/p1?force=true');
  assert.equal(calls[1].method, 'DELETE');
  assert.equal(calls[1].ifMatch, '"3"');
});

test('POST /api/v1/model-probe forwards force, provider_instance_id, and model query parameters', async () => {
  let captured = '';
  mockFetch((input) => {
    captured = typeof input === 'string' ? input : input.toString();
    return Response.json({ id: 'model_probe', status: 'ready' });
  });

  const res = await app.handle(new Request(
    'http://gateway.local/api/v1/model-probe?force=true&provider_instance_id=prov-123&model=deepseek-chat',
    { method: 'POST' },
  ));
  assert.equal(res.status, 200);
  assert.equal(
    captured,
    'http://127.0.0.1:48731/api/v1/model-probe?force=true&provider_instance_id=prov-123&model=deepseek-chat',
  );
});
