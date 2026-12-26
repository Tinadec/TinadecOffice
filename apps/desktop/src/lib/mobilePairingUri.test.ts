import { describe, expect, it } from 'vitest'
import {
  buildMobilePairingUri,
  DEFAULT_OFFICIAL_RELAY_URL,
  encodeQrMatrix,
  qrMatrixToSvgPath,
  splitHostPort,
} from './mobilePairingUri'

const SAMPLE_FP = 'a1:b2:c3:d4:'.repeat(8) // 64 hex chars with colons

describe('mobilePairingUri', () => {
  it('builds canonical tinadec://pair URI with official relay fallback by default', () => {
    const uri = buildMobilePairingUri({
      address: '192.168.1.42:48735',
      code: '654321',
      fingerprint: SAMPLE_FP,
      displayName: 'Studio PC',
      relayMode: 'official',
    })
    expect(uri.startsWith('tinadec://pair?')).toBe(true)
    const parsed = new URL(uri)
    expect(parsed.searchParams.get('host')).toBe('192.168.1.42')
    expect(parsed.searchParams.get('port')).toBe('48735')
    expect(parsed.searchParams.get('code')).toBe('654321')
    expect(parsed.searchParams.get('fp')).toBe('a1b2c3d4'.repeat(8))
    expect(parsed.searchParams.get('name')).toBe('Studio PC')
    expect(parsed.searchParams.get('relay')).toBe(DEFAULT_OFFICIAL_RELAY_URL)
  })

  it('supports custom relay, relay-off, and bracketed IPv6 addresses', () => {
    expect(splitHostPort('[fe80::1]:48739')).toEqual({ host: 'fe80::1', port: 48739 })

    const customUri = buildMobilePairingUri({
      address: '[fd00::10]:48736',
      code: '112233',
      fingerprint: SAMPLE_FP,
      relayMode: 'custom',
      customRelayUrl: 'relay+https://relay.my-homelab.dev',
    })
    const uCustom = new URL(customUri)
    expect(uCustom.searchParams.get('host')).toBe('fd00::10')
    expect(uCustom.searchParams.get('port')).toBe('48736')
    expect(uCustom.searchParams.get('relay')).toBe('relay+https://relay.my-homelab.dev')

    const lanOnly = buildMobilePairingUri({
      address: '10.0.0.8:48735',
      code: '112233',
      fingerprint: SAMPLE_FP,
      relayMode: 'off',
    })
    expect(new URL(lanOnly).searchParams.get('relay')).toBeNull()
  })

  it('encodes valid ISO/IEC 18004 QR matrices with finder, timing, dark module, and SVG path', () => {
    const uri = buildMobilePairingUri({
      address: '192.168.1.42:48735',
      code: '998877',
      fingerprint: SAMPLE_FP,
      displayName: 'Studio-PC',
      relayMode: 'official',
    })
    const matrix = encodeQrMatrix(uri)
    const n = matrix.length
    expect(n).toBeGreaterThanOrEqual(45) // Version 7+ for ~190-byte URI
    expect((n - 17) % 4).toBe(0)

    // Verify top-left, top-right, bottom-left 7x7 finder cores
    for (const [top, left] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
      expect(matrix[top][left]).toBe(true)
      expect(matrix[top + 3][left + 3]).toBe(true)
      expect(matrix[top + 1][left + 1]).toBe(false)
    }
    // Verify dark module at (n - 8, 8)
    expect(matrix[n - 8][8]).toBe(true)
    // Verify timing row alternates
    expect(matrix[6][8]).toBe(true)
    expect(matrix[6][9]).toBe(false)
    expect(matrix[6][10]).toBe(true)

    const svg = qrMatrixToSvgPath(matrix, 2)
    expect(svg.viewBoxSize).toBe(n + 4)
    expect(svg.path.length).toBeGreaterThan(200)
  })
})
