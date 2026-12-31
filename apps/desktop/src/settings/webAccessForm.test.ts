import { describe, expect, it } from 'vitest'
import {
  DEFAULT_WEB_SESSION_TTL_SECONDS,
  buildWebAuthSettingsBody,
  isWebAuthFormDirty,
  normalizeSessionTtl,
  webAuthFormFromDto,
  type WebAuthSnapshot,
} from './webAccessForm'

const dto: WebAuthSnapshot = {
  allow_loopback_auto_login: true,
  password_configured: true,
  oidc_enabled: false,
  allowed_subjects: [],
  allowed_emails: [],
  cloudflare_access_enabled: false,
  cloudflare_access_team_domain: '',
  cloudflare_access_aud: '',
  session_ttl_seconds: DEFAULT_WEB_SESSION_TTL_SECONDS,
  trust_proxy: 'false',
  updated_at: '2026-12-31T00:00:00Z',
}

describe('webAccess form contracts', () => {
  it('never submits trust_proxy because Gateway PUT schema rejects it', () => {
    const form = webAuthFormFromDto(dto)
    const { body, error } = buildWebAuthSettingsBody(form, DEFAULT_WEB_SESSION_TTL_SECONDS, { mode: 'save' })
    expect(error).toBeUndefined()
    expect(body).toBeDefined()
    expect('trust_proxy' in body!).toBe(false)
    expect(body!.session_ttl_seconds).toBe(DEFAULT_WEB_SESSION_TTL_SECONDS)
    expect('new_password' in body!).toBe(false)
  })

  it('revoke mode submits ONLY revoke_existing_sessions and never overwrites unsaved form edits', () => {
    const form = { ...webAuthFormFromDto(dto), cloudflareTeamDomain: 'unsaved-edit.example', newPassword: 'draft-pass-123' }
    const { body } = buildWebAuthSettingsBody(form, DEFAULT_WEB_SESSION_TTL_SECONDS, { mode: 'revoke' })
    expect(body).toEqual({ revoke_existing_sessions: true })
  })

  it('detects dirty state including password drafts and resets cleanly after snapshot', () => {
    const saved = webAuthFormFromDto(dto)
    const draft = { ...saved, allowLoopbackAutoLogin: false }
    expect(isWebAuthFormDirty(draft, saved)).toBe(true)
    expect(isWebAuthFormDirty({ ...saved }, saved)).toBe(false)
  })

  it('rejects mismatched passwords and non-numeric TTL, clamps numeric TTL to Gateway bounds', () => {
    const form = { ...webAuthFormFromDto(dto), newPassword: 'one-pass', confirmPassword: 'other-pass' }
    expect(buildWebAuthSettingsBody(form, DEFAULT_WEB_SESSION_TTL_SECONDS, { mode: 'save' }).error).toBe('passwordMismatch')

    expect(normalizeSessionTtl('100')).toBe(300)
    expect(normalizeSessionTtl('99999999')).toBe(30 * 24 * 3600)
    expect(normalizeSessionTtl('not-a-number')).toBeNull()
  })

  it('submits matching new_password only when non-empty', () => {
    const form = { ...webAuthFormFromDto(dto), newPassword: 'new-strong-pass', confirmPassword: 'new-strong-pass' }
    const { body } = buildWebAuthSettingsBody(form, DEFAULT_WEB_SESSION_TTL_SECONDS, { mode: 'save' })
    expect(body!.new_password).toBe('new-strong-pass')
    expect(body!.revoke_existing_sessions).toBe(false)
  })
})
