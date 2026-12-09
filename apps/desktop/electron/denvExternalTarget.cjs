/**
 * Dedicated main-process launcher for external TinadecDenv targets (`tinadec:open-denv-target`).
 *
 * Security boundary:
 * - Keeps `externalLinks.cjs` strictly HTTP(S)-only; never weakens generic external-link rules.
 * - Accepts ONLY structured `{ mode: 'client' | 'web', serverUrl, spaceId?, channelId? }`.
 * - Strictly validates `serverUrl` as a credential-free `http://` or `https://` base URL and
 *   encodes `tinadec-denv://channel?...` exclusively from validated structured fields.
 * - Never scans OS registries, LaunchServices, or xdg-mime. Falls back to opening `serverUrl`
 *   in the system browser ONLY when `shell.openExternal(deepLink)` explicitly rejects.
 */
const DENV_CLIENT_SCHEME = 'tinadec-denv';
const MAX_SERVER_URL_LENGTH = 1024;
const MAX_IDENTIFIER_LENGTH = 128;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SAFE_IDENTIFIER_RE = /^[A-Za-z0-9._:@-]+$/;
const BLOCKED_HOSTS = new Set(['0.0.0.0', '::', '[::]']);

function validateDenvServerUrl(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'invalid_server_url', message: 'serverUrl must be a string.' };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SERVER_URL_LENGTH) {
    return { ok: false, reason: 'invalid_server_url', message: 'serverUrl is empty or exceeds maximum length.' };
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false, reason: 'invalid_server_url', message: 'serverUrl must not contain control characters.' };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'invalid_server_url', message: 'serverUrl must be a valid URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'invalid_server_url', message: 'serverUrl must use http:// or https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'invalid_server_url', message: 'serverUrl must not contain embedded credentials.' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, reason: 'invalid_server_url', message: 'serverUrl must be a clean base URL without query or fragment.' };
  }

  const host = (parsed.hostname || '').toLowerCase();
  if (!host || BLOCKED_HOSTS.has(host) || CONTROL_CHAR_RE.test(host) || /\s/.test(host)) {
    return { ok: false, reason: 'invalid_server_url', message: 'serverUrl contains an illegal host.' };
  }

  const cleanPath = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  return {
    ok: true,
    value: `${parsed.origin}${cleanPath}`,
  };
}

function validateDenvIdentifier(raw, fieldName) {
  if (raw === undefined || raw === null) {
    return { ok: true, value: '' };
  }
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'invalid_identifier', message: `${fieldName} must be a string.` };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: '' };
  }
  if (trimmed.length > MAX_IDENTIFIER_LENGTH || CONTROL_CHAR_RE.test(trimmed) || !SAFE_IDENTIFIER_RE.test(trimmed)) {
    return { ok: false, reason: 'invalid_identifier', message: `${fieldName} contains unsupported characters or exceeds length limit.` };
  }
  return { ok: true, value: trimmed };
}

function buildDenvClientDeepLink({ serverUrl, spaceId = '', channelId = '' }) {
  const deepLink = new URL(`${DENV_CLIENT_SCHEME}://channel`);
  deepLink.searchParams.set('server', serverUrl);
  if (spaceId) deepLink.searchParams.set('space', spaceId);
  if (channelId) deepLink.searchParams.set('channel', channelId);
  return deepLink.toString();
}

function normalizeAllowedServerUrls(allowedServerUrls) {
  if (!allowedServerUrls) return null;
  const rawList = typeof allowedServerUrls === 'function' ? allowedServerUrls() : allowedServerUrls;
  if (!rawList) return null;
  const items = Array.isArray(rawList) ? rawList : [...rawList];
  if (items.length === 0) return null;
  const normalized = new Set();
  for (const item of items) {
    const valid = validateDenvServerUrl(item);
    if (valid.ok) normalized.add(valid.value);
  }
  return normalized.size > 0 ? normalized : null;
}

/**
 * Validate structured target payload and invoke `shell.openExternal`.
 * Never throws; always resolves a structured `DenvExternalTargetResult`.
 */
async function openDenvExternalTarget(payload, { shell, allowedServerUrls = null } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      ok: false,
      openedMode: null,
      targetUrl: null,
      reason: 'invalid_payload',
      message: 'Payload must be a plain object.',
    };
  }

  const mode = payload.mode;
  if (mode !== 'client' && mode !== 'web') {
    return {
      ok: false,
      openedMode: null,
      targetUrl: null,
      reason: 'invalid_mode',
      message: "mode must be 'client' or 'web'.",
    };
  }

  const serverCheck = validateDenvServerUrl(payload.serverUrl);
  if (!serverCheck.ok) {
    return {
      ok: false,
      openedMode: null,
      targetUrl: null,
      reason: serverCheck.reason,
      message: serverCheck.message,
    };
  }

  const allowedSet = normalizeAllowedServerUrls(allowedServerUrls);
  if (allowedSet && !allowedSet.has(serverCheck.value)) {
    return {
      ok: false,
      openedMode: null,
      targetUrl: null,
      reason: 'invalid_server_url',
      message: 'serverUrl is not in the bound server allowlist.',
    };
  }

  const spaceCheck = validateDenvIdentifier(payload.spaceId, 'spaceId');
  if (!spaceCheck.ok) {
    return {
      ok: false,
      openedMode: null,
      targetUrl: null,
      reason: spaceCheck.reason,
      message: spaceCheck.message,
    };
  }

  const channelCheck = validateDenvIdentifier(payload.channelId, 'channelId');
  if (!channelCheck.ok) {
    return {
      ok: false,
      openedMode: null,
      targetUrl: null,
      reason: channelCheck.reason,
      message: channelCheck.message,
    };
  }

  if (!shell || typeof shell.openExternal !== 'function') {
    return {
      ok: false,
      openedMode: null,
      targetUrl: null,
      reason: 'open_failed',
      message: 'Electron shell.openExternal is unavailable.',
    };
  }

  const webTargetUrl = serverCheck.value;
  if (mode === 'web') {
    try {
      await shell.openExternal(webTargetUrl);
      return {
        ok: true,
        openedMode: 'web',
        targetUrl: webTargetUrl,
      };
    } catch (error) {
      return {
        ok: false,
        openedMode: null,
        targetUrl: webTargetUrl,
        reason: 'open_failed',
        message: error?.message || 'Failed to open URL in browser.',
      };
    }
  }

  const deepLink = buildDenvClientDeepLink({
    serverUrl: webTargetUrl,
    spaceId: spaceCheck.value,
    channelId: channelCheck.value,
  });

  try {
    await shell.openExternal(deepLink);
    return {
      ok: true,
      openedMode: 'client',
      targetUrl: deepLink,
    };
  } catch (clientError) {
    const fallbackReason = clientError?.message || 'client_handler_unavailable';
    try {
      await shell.openExternal(webTargetUrl);
      return {
        ok: true,
        openedMode: 'web_fallback',
        targetUrl: webTargetUrl,
        fallbackReason,
      };
    } catch (fallbackError) {
      return {
        ok: false,
        openedMode: null,
        targetUrl: webTargetUrl,
        reason: 'open_failed',
        fallbackReason,
        message: fallbackError?.message || 'Failed to open browser fallback.',
      };
    }
  }
}

module.exports = {
  DENV_CLIENT_SCHEME,
  MAX_IDENTIFIER_LENGTH,
  MAX_SERVER_URL_LENGTH,
  buildDenvClientDeepLink,
  openDenvExternalTarget,
  validateDenvIdentifier,
  validateDenvServerUrl,
};
