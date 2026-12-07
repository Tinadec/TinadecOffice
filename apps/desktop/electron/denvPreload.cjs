/**
 * Restricted preload bridge for the standalone TinadecDenv BrowserWindow.
 *
 * Security boundary:
 * - Runs with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
 * - Exposes ONLY a minimal, frozen `window.__TINADEC_OFFICE_HOST__` object.
 * - NEVER exposes Node APIs, Electron primitives, `window.tinadec`, or Office host credentials.
 */
let electronApi = null;
try {
  electronApi = require('electron');
} catch {
  electronApi = null;
}
const contextBridge = electronApi && typeof electronApi === 'object' ? electronApi.contextBridge : null;
const ipcRenderer = electronApi && typeof electronApi === 'object' ? electronApi.ipcRenderer : null;

const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:48730';
const DEFAULT_OFFICE_VERSION = '0.0.0';
const PAIRING_AUTH_CHANNEL = 'denv-host:request-pairing-auth';
const ARG_GATEWAY_PREFIX = '--tinadec-office-gateway-url=';
const ARG_VERSION_PREFIX = '--tinadec-office-version=';

function readArgValue(argv, prefix) {
  if (!Array.isArray(argv)) return '';
  for (const entry of argv) {
    if (typeof entry === 'string' && entry.startsWith(prefix)) {
      return entry.slice(prefix.length).trim();
    }
  }
  return '';
}

function normalizeGatewayUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return DEFAULT_GATEWAY_URL;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return DEFAULT_GATEWAY_URL;
    if (parsed.username || parsed.password) return DEFAULT_GATEWAY_URL;
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return DEFAULT_GATEWAY_URL;
  }
}

function normalizeVersion(raw) {
  if (typeof raw !== 'string') return DEFAULT_OFFICE_VERSION;
  const trimmed = raw.trim();
  return trimmed && trimmed.length <= 64 ? trimmed : DEFAULT_OFFICE_VERSION;
}

function createOfficeHostBridge({
  argv = process.argv,
  env = process.env,
  invoke = (channel, payload) => ipcRenderer.invoke(channel, payload),
} = {}) {
  const gatewayRaw =
    readArgValue(argv, ARG_GATEWAY_PREFIX)
    || env?.TINADEC_RESOLVED_GATEWAY_URL
    || env?.TINADEC_GATEWAY_URL
    || DEFAULT_GATEWAY_URL;
  const versionRaw =
    readArgValue(argv, ARG_VERSION_PREFIX)
    || env?.TINADEC_OFFICE_VERSION
    || DEFAULT_OFFICE_VERSION;

  const gatewayUrl = normalizeGatewayUrl(gatewayRaw);
  const officeVersion = normalizeVersion(versionRaw);

  return Object.freeze({
    isOfficeHost: true,
    gatewayUrl,
    officeVersion,
    requestPairingAuth: (payload) => {
      const sanitized = payload && typeof payload === 'object' && !Array.isArray(payload)
        ? { ...payload }
        : (payload === undefined ? {} : payload);
      return invoke(PAIRING_AUTH_CHANNEL, sanitized);
    },
  });
}

if (contextBridge && typeof contextBridge.exposeInMainWorld === 'function') {
  const hostBridge = createOfficeHostBridge();
  contextBridge.exposeInMainWorld('__TINADEC_OFFICE_HOST__', hostBridge);
}

module.exports = {
  ARG_GATEWAY_PREFIX,
  ARG_VERSION_PREFIX,
  DEFAULT_GATEWAY_URL,
  DEFAULT_OFFICE_VERSION,
  PAIRING_AUTH_CHANNEL,
  createOfficeHostBridge,
  normalizeGatewayUrl,
  normalizeVersion,
};
