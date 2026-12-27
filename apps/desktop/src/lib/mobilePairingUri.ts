export const DEFAULT_OFFICIAL_RELAY_URL = 'relay+https://relay.lincube.top'

export type MobileRelayMode = 'official' | 'custom' | 'off'

export interface MobilePairingUriInput {
  address: string
  fallbackPort?: number
  code: string
  fingerprint: string
  displayName?: string
  relayMode?: MobileRelayMode
  customRelayUrl?: string
  deviceId?: string
}

export function normalizeHexFingerprint(raw: string): string {
  return raw.replace(/[^0-9a-fA-F]/g, '').toLowerCase()
}

export function splitHostPort(address: string, fallbackPort = 48735): { host: string; port: number } {
  const trimmed = address.trim()
  if (!trimmed) return { host: '', port: fallbackPort }

  // IPv6 bracketed form: [fe80::1]:48735 or [::1]
  if (trimmed.startsWith('[')) {
    const endIdx = trimmed.indexOf(']')
    if (endIdx > 1) {
      const host = trimmed.slice(1, endIdx)
      const rest = trimmed.slice(endIdx + 1)
      if (rest.startsWith(':')) {
        const parsed = Number.parseInt(rest.slice(1), 10)
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= 65535) {
          return { host, port: parsed }
        }
      }
      return { host, port: fallbackPort }
    }
  }

  const lastColon = trimmed.lastIndexOf(':')
  const firstColon = trimmed.indexOf(':')
  if (lastColon > 0 && lastColon === firstColon) {
    const host = trimmed.slice(0, lastColon).trim()
    const parsed = Number.parseInt(trimmed.slice(lastColon + 1), 10)
    if (host && Number.isFinite(parsed) && parsed > 0 && parsed <= 65535) {
      return { host, port: parsed }
    }
  }

  return { host: trimmed, port: fallbackPort }
}

export function resolveRelayEndpoint(mode: MobileRelayMode = 'official', customRelayUrl = ''): string {
  if (mode === 'off') return ''
  if (mode === 'custom') return customRelayUrl.trim()
  return DEFAULT_OFFICIAL_RELAY_URL
}

/**
 * Builds the canonical `tinadec://pair?...` URI consumed by `apps/mobile/internal/peer/pairing.go`.
 */
export function buildMobilePairingUri(input: MobilePairingUriInput): string {
  const fp = normalizeHexFingerprint(input.fingerprint)
  const code = input.code.trim()
  const { host, port } = splitHostPort(input.address, input.fallbackPort ?? 48735)
  const relay = resolveRelayEndpoint(input.relayMode ?? 'official', input.customRelayUrl ?? '')

  if (!code || fp.length !== 64 || (!host && !relay)) {
    return ''
  }

  const params = new URLSearchParams()
  if (host) params.set('host', host)
  if (port > 0) params.set('port', String(port))
  params.set('code', code)
  params.set('fp', fp)
  if (input.displayName?.trim()) params.set('name', input.displayName.trim())
  if (relay) params.set('relay', relay)
  if (input.deviceId?.trim()) params.set('device_id', input.deviceId.trim())

  return `tinadec://pair?${params.toString()}`
}

// ============================================================================
// Pure-TypeScript ISO/IEC 18004 QR Code Encoder (Byte mode, ECC Level L, V1-V15)
// ============================================================================

interface QrVersionSpec {
  version: number
  totalCodewords: number
  ecPerBlock: number
  groups: Array<[blocks: number, dataPerBlock: number]>
  alignment: number[]
}

// Level L specifications from ISO/IEC 18004 Table 9 & Annex E (Versions 1..15, up to 520 UTF-8 bytes)
const QR_SPECS_L: QrVersionSpec[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 7, groups: [[1, 19]], alignment: [] },
  { version: 2, totalCodewords: 44, ecPerBlock: 10, groups: [[1, 34]], alignment: [6, 18] },
  { version: 3, totalCodewords: 70, ecPerBlock: 15, groups: [[1, 55]], alignment: [6, 22] },
  { version: 4, totalCodewords: 100, ecPerBlock: 20, groups: [[1, 80]], alignment: [6, 26] },
  { version: 5, totalCodewords: 134, ecPerBlock: 26, groups: [[1, 108]], alignment: [6, 30] },
  { version: 6, totalCodewords: 172, ecPerBlock: 18, groups: [[2, 68]], alignment: [6, 34] },
  { version: 7, totalCodewords: 196, ecPerBlock: 20, groups: [[2, 78]], alignment: [6, 22, 38] },
  { version: 8, totalCodewords: 242, ecPerBlock: 24, groups: [[2, 97]], alignment: [6, 24, 42] },
  { version: 9, totalCodewords: 292, ecPerBlock: 30, groups: [[2, 116]], alignment: [6, 26, 46] },
  { version: 10, totalCodewords: 346, ecPerBlock: 18, groups: [[2, 68], [2, 69]], alignment: [6, 28, 50] },
  { version: 11, totalCodewords: 404, ecPerBlock: 20, groups: [[4, 81]], alignment: [6, 30, 54] },
  { version: 12, totalCodewords: 466, ecPerBlock: 24, groups: [[2, 92], [2, 93]], alignment: [6, 32, 58] },
  { version: 13, totalCodewords: 532, ecPerBlock: 26, groups: [[4, 107]], alignment: [6, 34, 62] },
  { version: 14, totalCodewords: 581, ecPerBlock: 30, groups: [[3, 115], [1, 116]], alignment: [6, 26, 46, 66] },
  { version: 15, totalCodewords: 655, ecPerBlock: 22, groups: [[5, 87], [1, 88]], alignment: [6, 26, 48, 70] },
]

// GF(256) tables for QR Reed-Solomon (primitive polynomial 0x11D)
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  return poly
}

function rsComputeEcc(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen)
  const rem = new Uint8Array(ecLen)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0]
    rem.copyWithin(0, 1)
    rem[ecLen - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor)
      }
    }
  }
  return rem
}

function capacityBytes(spec: QrVersionSpec): number {
  let total = 0
  for (const [blocks, dataPerBlock] of spec.groups) {
    total += blocks * dataPerBlock
  }
  return total
}

function encodeDataCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const cap = capacityBytes(spec)
  const bits: number[] = []
  const pushBits = (value: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((value >>> i) & 1)
    }
  }

  // Mode 0100 (Byte), character count indicator (8 bits for V1-9, 16 bits for V10+)
  pushBits(0b0100, 4)
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16)
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8)
  }

  const maxBits = cap * 8
  // Terminator (up to 4 zero bits)
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0)
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0)

  const out = new Uint8Array(cap)
  const byteCount = bits.length / 8
  for (let i = 0; i < byteCount; i++) {
    let b = 0
    for (let j = 0; j < 8; j++) {
      b = (b << 1) | bits[i * 8 + j]
    }
    out[i] = b
  }
  // Pad codewords 0xEC, 0x11 alternating
  for (let i = byteCount, pad = 0; i < cap; i++, pad++) {
    out[i] = pad % 2 === 0 ? 0xec : 0x11
  }
  return out
}

function interleaveBlocks(data: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  let maxDataLen = 0

  for (const [count, dataLen] of spec.groups) {
    if (dataLen > maxDataLen) maxDataLen = dataLen
    for (let b = 0; b < count; b++) {
      const slice = data.slice(offset, offset + dataLen)
      offset += dataLen
      dataBlocks.push(slice)
      ecBlocks.push(rsComputeEcc(slice, spec.ecPerBlock))
    }
  }

  const out = new Uint8Array(spec.totalCodewords)
  let pos = 0
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) out[pos++] = block[i]
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) {
      out[pos++] = block[i]
    }
  }
  return out
}

function computeFormatBits(mask: number): number {
  // ECC Level L = 01 (2 bits) + 3-bit mask
  const data = (0b01 << 3) | (mask & 0b111)
  let rem = data << 10
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0b10100110111 << (i - 10)
  }
  return ((data << 10) | rem) ^ 0b101010000010010
}

function computeVersionBits(version: number): number {
  let rem = version << 12
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0b1111100100101 << (i - 12)
  }
  return (version << 12) | rem
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0
    case 1: return r % 2 === 0
    case 2: return c % 3 === 0
    case 3: return (r + c) % 3 === 0
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
    default: return false
  }
}

function scorePenalty(grid: boolean[][]): number {
  const n = grid.length
  let penalty = 0

  // Rule 1: runs of 5+ same-color modules in rows & cols
  for (let r = 0; r < n; r++) {
    let runLen = 1
    for (let c = 1; c < n; c++) {
      if (grid[r][c] === grid[r][c - 1]) {
        runLen++
        if (runLen === 5) penalty += 3
        else if (runLen > 5) penalty += 1
      } else {
        runLen = 1
      }
    }
  }
  for (let c = 0; c < n; c++) {
    let runLen = 1
    for (let r = 1; r < n; r++) {
      if (grid[r][c] === grid[r - 1][c]) {
        runLen++
        if (runLen === 5) penalty += 3
        else if (runLen > 5) penalty += 1
      } else {
        runLen = 1
      }
    }
  }

  // Rule 2: 2x2 same-color blocks
  let dark = 0
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (grid[r][c]) dark++
      if (r + 1 < n && c + 1 < n) {
        const v = grid[r][c]
        if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
          penalty += 3
        }
      }
    }
  }

  // Rule 4: dark ratio deviation from 50%
  const ratioPct = (dark * 100) / (n * n)
  const k = Math.floor(Math.abs(ratioPct - 50) / 5)
  penalty += k * 10

  return penalty
}

/**
 * Encodes UTF-8 text into a standards-compliant ISO/IEC 18004 QR Code matrix (ECC Level L).
 */
export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text)
  const spec = QR_SPECS_L.find((s) => {
    const headerBits = 4 + (s.version <= 9 ? 8 : 16)
    return headerBits + bytes.length * 8 <= capacityBytes(s) * 8
  })
  if (!spec) {
    throw new Error(`QR payload too long (${bytes.length} bytes, max 520)`)
  }

  const size = 17 + 4 * spec.version
  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const isFunc: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    modules[r][c] = dark
    isFunc[r][c] = true
  }

  // 1. Finder patterns + separators (top-left, top-right, bottom-left)
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inBorder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const dark =
          inBorder &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
        setFunc(r, c, dark)
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // 2. Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0)
    setFunc(i, 6, i % 2 === 0)
  }

  // 3. Alignment patterns
  const alignCoords = spec.alignment
  for (const ar of alignCoords) {
    for (const ac of alignCoords) {
      if (isFunc[ar][ac]) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          setFunc(ar + dr, ac + dc, dark)
        }
      }
    }
  }

  // 4. Reserve format information + dark module
  for (let i = 0; i <= 8; i++) {
    if (!isFunc[8][i]) setFunc(8, i, false)
    if (!isFunc[i][8]) setFunc(i, 8, false)
  }
  for (let i = size - 8; i < size; i++) {
    if (!isFunc[8][i]) setFunc(8, i, false)
    if (!isFunc[i][8]) setFunc(i, 8, false)
  }
  setFunc(size - 8, 8, true)

  // 5. Version info blocks (versions >= 7)
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      setFunc(a, b, bit)
      setFunc(b, a, bit)
    }
  }

  // 6. Place interleaved codewords in upward/downward 2-col zigzag
  const dataCW = encodeDataCodewords(bytes, spec)
  const codewords = interleaveBlocks(dataCW, spec)
  const totalBits = codewords.length * 8
  let bitIdx = 0
  let upward = true

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx
        if (isFunc[r][c]) continue
        let bit = false
        if (bitIdx < totalBits) {
          bit = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1
        }
        modules[r][c] = bit
        bitIdx++
      }
    }
    upward = !upward
  }

  // 7. Evaluate all 8 masks and pick the lowest penalty score
  let bestMask = 0
  let bestScore = Number.POSITIVE_INFINITY
  let bestGrid = modules

  const writeFormat = (grid: boolean[][], mask: number) => {
    const fmt = computeFormatBits(mask)
    // Copy 1: around top-left finder
    for (let i = 0; i <= 5; i++) grid[8][i] = ((fmt >>> (14 - i)) & 1) === 1
    grid[8][7] = ((fmt >>> 8) & 1) === 1
    grid[8][8] = ((fmt >>> 7) & 1) === 1
    grid[7][8] = ((fmt >>> 6) & 1) === 1
    for (let i = 9; i < 15; i++) grid[14 - i][8] = ((fmt >>> (14 - i)) & 1) === 1
    // Copy 2: bottom-left + top-right
    for (let i = 0; i < 8; i++) grid[size - 1 - i][8] = ((fmt >>> (14 - i)) & 1) === 1
    for (let i = 8; i < 15; i++) grid[8][size - 15 + i] = ((fmt >>> (14 - i)) & 1) === 1
  }

  for (let mask = 0; mask < 8; mask++) {
    const candidate = modules.map((row, r) =>
      row.map((val, c) => (isFunc[r][c] ? val : maskBit(mask, r, c) ? !val : val)),
    )
    writeFormat(candidate, mask)
    const score = scorePenalty(candidate)
    if (score < bestScore) {
      bestScore = score
      bestMask = mask
      bestGrid = candidate
    }
  }

  void bestMask
  return bestGrid
}

/**
 * Converts a QR boolean matrix into a compact SVG `<path d="...">` string with quiet zone.
 */
export function qrMatrixToSvgPath(matrix: boolean[][], quietZone = 2): { viewBoxSize: number; path: string } {
  const n = matrix.length
  const parts: string[] = []
  for (let r = 0; r < n; r++) {
    const row = matrix[r]
    for (let c = 0; c < n; c++) {
      if (row[c]) {
        parts.push(`M${c + quietZone} ${r + quietZone}h1v1h-1z`)
      }
    }
  }
  return {
    viewBoxSize: n + quietZone * 2,
    path: parts.join(''),
  }
}
