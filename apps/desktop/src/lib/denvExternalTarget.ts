/**
 * Renderer helper for opening a bound TinadecDenv server in either the standalone
 * Denv desktop client (`tinadec-denv://`) or the system web browser (`http(s)://`).
 *
 * In Electron, delegates strictly to the dedicated `window.tinadec.openDenvTarget`
 * main-process IPC (`tinadec:open-denv-target`). In browser/non-Electron mode,
 * validates the HTTP(S) URL locally and opens it in a new tab with `noopener,noreferrer`.
 */

function sanitizeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 1024) return null
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password) return null
    if (!parsed.hostname || parsed.hostname === '0.0.0.0') return null
    return parsed.toString()
  } catch {
    return null
  }
}

export async function openDenvExternalTarget(
  payload: DenvExternalTargetRequest,
): Promise<DenvExternalTargetResult> {
  const ipcFn = typeof window !== 'undefined' ? window.tinadec?.openDenvTarget : undefined
  if (typeof ipcFn === 'function') {
    try {
      return await ipcFn(payload)
    } catch (error) {
      return {
        ok: false,
        openedMode: null,
        targetUrl: null,
        reason: 'open_failed',
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  // Pure web/browser fallback (no Electron preload): open validated HTTP(S) server URL directly.
  const safeUrl = sanitizeHttpUrl(payload.serverUrl)
  if (!safeUrl) {
    return {
      ok: false,
      openedMode: null,
      targetUrl: null,
      reason: 'invalid_server_url',
    }
  }
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(safeUrl, '_blank', 'noopener,noreferrer')
    return {
      ok: true,
      openedMode: payload.mode === 'client' ? 'web_fallback' : 'web',
      targetUrl: safeUrl,
      ...(payload.mode === 'client' ? { fallbackReason: 'web_runtime' } : {}),
    }
  }
  return {
    ok: false,
    openedMode: null,
    targetUrl: null,
    reason: 'open_failed',
  }
}
