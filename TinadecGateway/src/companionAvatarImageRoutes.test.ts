import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { app } from './index.js';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('companion custom avatar image routes forward POST, GET, and DELETE verbatim to Core', async () => {
  const imageId = '550e8400-e29b-41d4-a716-446655440000';
  const calls: Array<{ url: string; method: string; body?: string }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });

    if (method === 'POST' && url.endsWith('/api/v1/companion-avatars/images')) {
      return new Response(
        JSON.stringify({
          id: imageId,
          file_name: 'bot.png',
          content_type: 'image/png',
          size_bytes: 8,
          url: `/api/v1/companion-avatars/images/${imageId}`,
          avatar_value: `img:${imageId}`,
          created_at: '2026-01-01T00:00:00Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (method === 'GET' && url.endsWith(`/api/v1/companion-avatars/images/${imageId}`)) {
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        status: 200,
        headers: {
          'content-type': 'image/png',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    if (method === 'DELETE' && url.endsWith(`/api/v1/companion-avatars/images/${imageId}`)) {
      return new Response(null, { status: 204 });
    }

    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  const uploadRes = await app.handle(new Request('http://localhost/api/v1/companion-avatars/images', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ file_name: 'bot.png', content_base64: 'iVBORw0KGgo=' }),
  }));
  assert.equal(uploadRes.status, 200);
  const uploaded = (await uploadRes.json()) as { avatar_value: string };
  assert.equal(uploaded.avatar_value, `img:${imageId}`);

  const getRes = await app.handle(new Request(`http://localhost/api/v1/companion-avatars/images/${imageId}`));
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('content-type'), 'image/png');
  assert.equal(getRes.headers.get('x-content-type-options'), 'nosniff');

  const delRes = await app.handle(new Request(`http://localhost/api/v1/companion-avatars/images/${imageId}`, {
    method: 'DELETE',
  }));
  assert.equal(delRes.status, 204);
  assert.equal(calls.length, 3);
});
