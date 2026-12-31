export const MIN_WEB_SESSION_TTL_SECONDS = 300
export const MAX_WEB_SESSION_TTL_SECONDS = 30 * 24 * 3600
export const DEFAULT_WEB_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60

export interface WebAuthFormState {
  allowLoopbackAutoLogin: boolean
  oidcEnabled: boolean
  allowedSubjectsText: string
  allowedEmailsText: string
  cloudflareAccessEnabled: boolean
  cloudflareTeamDomain: string
  cloudflareAud: string
  sessionTtlText: string
  newPassword: string
  confirmPassword: string
}

export interface WebAuthSnapshot {
  allow_loopback_auto_login: boolean
  password_configured: boolean
  oidc_enabled: boolean
  allowed_subjects: string[]
  allowed_emails: string[]
  cloudflare_access_enabled: boolean
  cloudflare_access_team_domain: string
  cloudflare_access_aud: string
  session_ttl_seconds: number
  trust_proxy: 'false' | 'true' | 'cloudflare'
  updated_at: string
}

export function parseWebAuthList(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map(item => item.trim())
    .filter(Boolean)
}

export function webAuthFormFromDto(dto: WebAuthSnapshot): WebAuthFormState {
  return {
    allowLoopbackAutoLogin: dto.allow_loopback_auto_login,
    oidcEnabled: dto.oidc_enabled,
    allowedSubjectsText: (dto.allowed_subjects ?? []).join('\n'),
    allowedEmailsText: (dto.allowed_emails ?? []).join('\n'),
    cloudflareAccessEnabled: dto.cloudflare_access_enabled,
    cloudflareTeamDomain: dto.cloudflare_access_team_domain || '',
    cloudflareAud: dto.cloudflare_access_aud || '',
    sessionTtlText: String(dto.session_ttl_seconds ?? DEFAULT_WEB_SESSION_TTL_SECONDS),
    newPassword: '',
    confirmPassword: '',
  }
}

export function normalizeSessionTtl(raw: string, fallback = DEFAULT_WEB_SESSION_TTL_SECONDS): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return null
  return Math.max(MIN_WEB_SESSION_TTL_SECONDS, Math.min(MAX_WEB_SESSION_TTL_SECONDS, Math.floor(value)))
}

export function isWebAuthFormDirty(form: WebAuthFormState, saved: WebAuthFormState | null): boolean {
  if (!saved) return false
  return form.allowLoopbackAutoLogin !== saved.allowLoopbackAutoLogin
    || form.oidcEnabled !== saved.oidcEnabled
    || form.allowedSubjectsText !== saved.allowedSubjectsText
    || form.allowedEmailsText !== saved.allowedEmailsText
    || form.cloudflareAccessEnabled !== saved.cloudflareAccessEnabled
    || form.cloudflareTeamDomain !== saved.cloudflareTeamDomain
    || form.cloudflareAud !== saved.cloudflareAud
    || form.sessionTtlText !== saved.sessionTtlText
    || form.newPassword !== saved.newPassword
    || form.confirmPassword !== saved.confirmPassword
}

export interface BuildWebAuthBodyResult {
  body?: Record<string, unknown>
  error?: 'passwordMismatch' | 'invalidTtl'
}

/**
 * Build the PUT /api/v1/web-auth/settings body.
 * - `trust_proxy` is intentionally omitted: the Gateway PUT schema does not accept it
 *   (it comes from process/env configuration).
 * - `mode === 'revoke'` revokes active sessions WITHOUT overwriting unsaved form fields.
 * - `mode === 'save'` submits the form and only includes `revoke_existing_sessions` when requested.
 */
export function buildWebAuthSettingsBody(
  form: WebAuthFormState,
  defaultTtl: number,
  options: { mode: 'save' | 'revoke'; revokeSessions?: boolean } = { mode: 'save' },
): BuildWebAuthBodyResult {
  if (options.mode === 'revoke') {
    return { body: { revoke_existing_sessions: true } }
  }

  if (form.newPassword && form.newPassword !== form.confirmPassword) {
    return { error: 'passwordMismatch' }
  }
  const ttl = normalizeSessionTtl(form.sessionTtlText, defaultTtl)
  if (ttl === null) return { error: 'invalidTtl' }

  const body: Record<string, unknown> = {
    allow_loopback_auto_login: form.allowLoopbackAutoLogin,
    oidc_enabled: form.oidcEnabled,
    allowed_subjects: parseWebAuthList(form.allowedSubjectsText),
    allowed_emails: parseWebAuthList(form.allowedEmailsText),
    cloudflare_access_enabled: form.cloudflareAccessEnabled,
    cloudflare_access_team_domain: form.cloudflareTeamDomain.trim(),
    cloudflare_access_aud: form.cloudflareAud.trim(),
    session_ttl_seconds: ttl,
    revoke_existing_sessions: options.revokeSessions === true,
  }
  if (form.newPassword) body.new_password = form.newPassword
  return { body }
}
