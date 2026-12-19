// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import {
  buildPartnerBundle,
  fetchPartnerFromGitRepo,
  normalizeGitRepoCandidates,
  parsePartnerBundleJson,
  parsePartnerMarkdown,
  parsePartnerZip,
} from './partnerBundle'

/** Minimal stored-mode (method 0) ZIP builder for deterministic unit tests (zero external deps). */
function buildStoredZip(files: Array<{ path: string; content: string }>): ArrayBuffer {
  const enc = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const file of files) {
    const nameBytes = enc.encode(file.path)
    const dataBytes = enc.encode(file.content)

    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(8, 0, true) // stored
    lv.setUint32(18, dataBytes.length, true)
    lv.setUint32(22, dataBytes.length, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    local.set(dataBytes, 30 + nameBytes.length)
    localParts.push(local)

    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(10, 0, true)
    cv.setUint32(20, dataBytes.length, true)
    cv.setUint32(24, dataBytes.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    centralParts.push(central)

    offset += local.length
  }

  const cdStart = offset
  const cdSize = centralParts.reduce((sum, p) => sum + p.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, files.length, true)
  ev.setUint16(10, files.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, cdStart, true)

  const total = new Uint8Array(cdStart + cdSize + eocd.length)
  let cursor = 0
  for (const part of [...localParts, ...centralParts, eocd]) {
    total.set(part, cursor)
    cursor += part.length
  }
  return total.buffer
}

describe('partnerBundle', () => {
  it('round-trips a Tinadec partner bundle JSON cleanly', () => {
    const bundle = buildPartnerBundle({
      id: 'c-1',
      name: 'Tina',
      tagline: 'Default autonomous partner',
      avatar: 'vector:whale:indigo',
      role: 'autonomous',
      status: 'active',
      autonomy_paused: false,
      current_activity: 'idle',
      revision: 1,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    } as never)
    expect(bundle.schema).toBe('tinadec.partner.v1')
    const parsed = parsePartnerBundleJson(JSON.stringify(bundle), 'tina.partner.json')
    expect(parsed.name).toBe('Tina')
    expect(parsed.tagline).toBe('Default autonomous partner')
    expect(parsed.avatar).toBe('vector:whale:indigo')
    expect(parsed.autonomy_enabled).toBe(true)
  })

  it('parses SOUL.md heading and tagline from Markdown', () => {
    const parsed = parsePartnerMarkdown('# Code Reviewer\n\n> Sharp PR reviewer\n\nFocus on correctness.', 'SOUL.md')
    expect(parsed.name).toBe('Code Reviewer')
    expect(parsed.tagline).toBe('Sharp PR reviewer')
    expect(parsed.persona_document).toContain('Focus on correctness.')
  })

  it('parses a DS Bot style .zip containing .botharness/bot.json and SOUL.md', async () => {
    const zipBuffer = buildStoredZip([
      {
        path: 'my-bot/.botharness/bot.json',
        content: JSON.stringify({
          name: 'Release Owl',
          description: 'Watches CI & changelogs',
          tags: ['ci', 'release'],
          avatar: 'vector:owl:indigo',
        }),
      },
      {
        path: 'my-bot/SOUL.md',
        content: '# Release Owl\n\nAlways verify CI green before tagging.',
      },
    ])
    const parsed = await parsePartnerZip(zipBuffer, 'release-owl.zip')
    expect(parsed.sourceKind).toBe('zip')
    expect(parsed.name).toBe('Release Owl')
    expect(parsed.tagline).toBe('Watches CI & changelogs')
    expect(parsed.tags).toEqual(['ci', 'release'])
    expect(parsed.avatar).toBe('vector:owl:indigo')
    expect(parsed.persona_document).toContain('Always verify CI green')
    expect(parsed.detectedFiles.length).toBe(2)
  })

  it('normalizes GitHub shorthand and imports partner.json + SOUL.md via fetch', async () => {
    const cands = normalizeGitRepoCandidates('Tinadec/tina-partner')
    expect(cands?.label).toBe('Tinadec/tina-partner')
    expect(cands?.jsonUrls[0]).toContain('raw.githubusercontent.com/Tinadec/tina-partner/main/partner.json')

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u.endsWith('/partner.json')) {
        return new Response(JSON.stringify({ name: 'Git Tina', tagline: 'From GitHub' }), { status: 200 })
      }
      if (u.endsWith('/SOUL.md')) {
        return new Response('# Git Tina\n\nRemote persona', { status: 200 })
      }
      return new Response('Not found', { status: 404 })
    }) as unknown as typeof fetch

    const draft = await fetchPartnerFromGitRepo('https://github.com/Tinadec/tina-partner', mockFetch)
    expect(draft.name).toBe('Git Tina')
    expect(draft.tagline).toBe('From GitHub')
    expect(draft.persona_document).toContain('Remote persona')
  })
})
