const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildDenvClientDeepLink,
  openDenvExternalTarget,
  validateDenvIdentifier,
  validateDenvServerUrl,
} = require('./denvExternalTarget.cjs');
const { isSafeExternalUrl } = require('./externalLinks.cjs');

test('externalLinks.cjs remains strictly HTTP(S)-only and rejects tinadec-denv://', () => {
  assert.equal(isSafeExternalUrl('https://denv.example.com'), true);
  assert.equal(isSafeExternalUrl('http://127.0.0.1:4190'), true);
  assert.equal(isSafeExternalUrl('tinadec-denv://channel?server=https%3A%2F%2Fdenv.example.com'), false);
  assert.equal(isSafeExternalUrl('file:///etc/passwd'), false);
  assert.equal(isSafeExternalUrl('javascript:alert(1)'), false);
});

test('validateDenvServerUrl accepts clean HTTP(S) base URLs and rejects credentials, control chars, illegal hosts, and non-HTTP schemes', () => {
  assert.deepEqual(validateDenvServerUrl(' https://denv.example.com/ '), {
    ok: true,
    value: 'https://denv.example.com',
  });
  assert.deepEqual(validateDenvServerUrl('http://127.0.0.1:4190/sub/'), {
    ok: true,
    value: 'http://127.0.0.1:4190/sub',
  });

  const invalidUrls = [
    '',
    '   ',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'tinadec-denv://channel',
    'https://user:pass@denv.example.com',
    'https://user@denv.example.com',
    'https://denv.example.com?token=secret',
    'https://denv.example.com#hash',
    'https://0.0.0.0:4190',
    'http://[::]:4190',
    'https://denv.example.com/\r\nInjected',
    `https://denv.example.com/${'a'.repeat(1050)}`,
  ];
  for (const candidate of invalidUrls) {
    const result = validateDenvServerUrl(candidate);
    assert.equal(result.ok, false, `expected invalid serverUrl: ${candidate}`);
    assert.equal(result.reason, 'invalid_server_url');
  }
});

test('validateDenvIdentifier accepts safe IDs and rejects traversal, spaces, control chars, and oversized params', () => {
  assert.deepEqual(validateDenvIdentifier(undefined, 'spaceId'), { ok: true, value: '' });
  assert.deepEqual(validateDenvIdentifier('sp_main-01:alpha', 'spaceId'), { ok: true, value: 'sp_main-01:alpha' });

  for (const bad of ['../escape', 'space id', 'a?b=1', 'a#b', 'a\nb', 'x'.repeat(129)]) {
    const res = validateDenvIdentifier(bad, 'spaceId');
    assert.equal(res.ok, false, `expected invalid identifier: ${bad}`);
    assert.equal(res.reason, 'invalid_identifier');
  }
});

test('openDenvExternalTarget client mode builds structured tinadec-denv:// deep link and opens directly without fallback when shell succeeds', async () => {
  const opened = [];
  const shell = {
    openExternal: async (url) => {
      opened.push(url);
    },
  };

  const result = await openDenvExternalTarget(
    {
      mode: 'client',
      serverUrl: 'https://denv.example.com/',
      spaceId: 'sp_1',
      channelId: 'ch_general',
    },
    { shell },
  );

  assert.equal(result.ok, true);
  assert.equal(result.openedMode, 'client');
  assert.equal(
    result.targetUrl,
    buildDenvClientDeepLink({
      serverUrl: 'https://denv.example.com',
      spaceId: 'sp_1',
      channelId: 'ch_general',
    }),
  );
  assert.deepEqual(opened, [
    'tinadec-denv://channel?server=https%3A%2F%2Fdenv.example.com&space=sp_1&channel=ch_general',
  ]);
});

test('openDenvExternalTarget client mode falls back to validated web URL ONLY when shell.openExternal explicitly rejects', async () => {
  const opened = [];
  const shell = {
    openExternal: async (url) => {
      opened.push(url);
      if (url.startsWith('tinadec-denv://')) {
        throw new Error('No application registered for protocol tinadec-denv');
      }
    },
  };

  const result = await openDenvExternalTarget(
    {
      mode: 'client',
      serverUrl: 'https://denv.example.com/',
      spaceId: 'sp_1',
    },
    { shell },
  );

  assert.equal(result.ok, true);
  assert.equal(result.openedMode, 'web_fallback');
  assert.equal(result.targetUrl, 'https://denv.example.com');
  assert.match(result.fallbackReason || '', /No application registered/);
  assert.deepEqual(opened, [
    'tinadec-denv://channel?server=https%3A%2F%2Fdenv.example.com&space=sp_1',
    'https://denv.example.com',
  ]);
});

test('openDenvExternalTarget web mode opens validated HTTP(S) serverUrl directly and returns structured errors on invalid inputs', async () => {
  const opened = [];
  const shell = {
    openExternal: async (url) => {
      opened.push(url);
    },
  };

  const okWeb = await openDenvExternalTarget(
    { mode: 'web', serverUrl: 'http://127.0.0.1:4190/' },
    { shell },
  );
  assert.deepEqual(okWeb, {
    ok: true,
    openedMode: 'web',
    targetUrl: 'http://127.0.0.1:4190',
  });
  assert.deepEqual(opened, ['http://127.0.0.1:4190']);

  const badMode = await openDenvExternalTarget(
    { mode: 'shell', serverUrl: 'https://denv.example.com' },
    { shell },
  );
  assert.equal(badMode.ok, false);
  assert.equal(badMode.reason, 'invalid_mode');

  const notAllowed = await openDenvExternalTarget(
    { mode: 'web', serverUrl: 'https://evil.example.com' },
    { shell, allowedServerUrls: ['https://bound.example.com'] },
  );
  assert.equal(notAllowed.ok, false);
  assert.equal(notAllowed.reason, 'invalid_server_url');
  assert.equal(opened.length, 1);
});
