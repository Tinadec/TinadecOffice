/**
 * Zero-dependency Partner Bundle import/export & Git repository importer.
 *
 * Supports:
 * - Tinadec Partner Bundle JSON (`tinadec.partner.v1`)
 * - DeepSeekBot / DS Bot `bot.json` / `.botharness/bot.json`
 * - Markdown persona files (`SOUL.md`, `persona.md`, `*.md`)
 * - ZIP bundles (`.zip` / DS Bot `bot-zip`) parsed natively via ZIP central directory + Web `DecompressionStream('deflate-raw')`
 * - GitHub / raw Git URLs (`github.com/owner/repo`, `owner/repo`, or raw file URLs)
 */
import type { CompanionDetail, CompanionSummary } from './companionApi'

export interface PartnerBundleV1 {
  schema: 'tinadec.partner.v1'
  exported_at: string
  name: string
  tagline?: string | null
  tags?: string[]
  avatar?: string | null
  persona_document?: string | null
  autonomy?: {
    enabled?: boolean
    interval_minutes?: number
    daily_action_budget?: number
  } | null
}

export interface ParsedPartnerDraft {
  name: string
  tagline: string
  tags: string[]
  avatar: string
  persona_document: string
  autonomy_enabled: boolean
  sourceKind: 'json' | 'markdown' | 'zip' | 'git'
  sourceLabel: string
  detectedFiles: string[]
}

const MAX_PERSONA_BYTES = 64 * 1024

function truncateUtf8(text: string, maxBytes = MAX_PERSONA_BYTES): string {
  const encoder = new TextEncoder()
  if (encoder.encode(text).length <= maxBytes) return text
  let end = text.length
  while (end > 0 && encoder.encode(text.slice(0, end)).length > maxBytes) {
    end = Math.floor(end * 0.9)
  }
  return text.slice(0, end)
}

function fileStem(name: string): string {
  const base = name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '')
  return base.replace(/[-_]+/g, ' ').trim() || 'Imported Partner'
}

function normalizeTags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean).slice(0, 8)
  }
  if (typeof raw === 'string') {
    return raw.split(/[,，\s]+/).map((item) => item.trim()).filter(Boolean).slice(0, 8)
  }
  return []
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function buildPartnerBundle(
  companion: CompanionSummary | CompanionDetail,
  detail?: CompanionDetail | null,
): PartnerBundleV1 {
  const src = detail ?? companion
  const persona = 'persona_document' in src && typeof src.persona_document === 'string'
    ? src.persona_document
    : null
  const autonomy = 'autonomy' in src && src.autonomy && typeof src.autonomy === 'object'
    ? {
        enabled: Boolean((src.autonomy as { enabled?: boolean }).enabled),
        interval_minutes: (src.autonomy as { interval_minutes?: number }).interval_minutes,
        daily_action_budget: (src.autonomy as { daily_action_budget?: number }).daily_action_budget,
      }
    : { enabled: !companion.autonomy_paused }
  return {
    schema: 'tinadec.partner.v1',
    exported_at: new Date().toISOString(),
    name: src.name,
    tagline: src.tagline ?? null,
    avatar: src.avatar ?? null,
    persona_document: persona,
    autonomy,
  }
}

export function downloadPartnerBundle(bundle: PartnerBundleV1): void {
  const safeSlug = bundle.name
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/gi, '-')
    .replace(/^-+|-+$/g, '') || 'partner'
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${safeSlug}.partner.json`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function parsePartnerBundleJson(text: string, sourceLabel = 'partner.json'): ParsedPartnerDraft {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('Invalid JSON partner bundle.')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Partner bundle JSON must be an object.')
  }
  const obj = raw as Record<string, unknown>
  const name =
    asTrimmedString(obj.name)
    || asTrimmedString(obj.displayName)
    || asTrimmedString(obj.display_name)
    || asTrimmedString(obj.title)
    || fileStem(sourceLabel)

  const tagline =
    asTrimmedString(obj.tagline)
    || asTrimmedString(obj.description)
    || asTrimmedString(obj.bio)
    || asTrimmedString(obj.subtitle)

  const persona =
    asTrimmedString(obj.persona_document)
    || asTrimmedString(obj.personaDocument)
    || asTrimmedString(obj.soul)
    || asTrimmedString(obj.systemPrompt)
    || asTrimmedString(obj.system_prompt)
    || asTrimmedString(obj.instructions)
    || asTrimmedString(obj.prompt)

  const avatar = asTrimmedString(obj.avatar)
  const tags = normalizeTags(obj.tags)
  const autonomyObj = obj.autonomy && typeof obj.autonomy === 'object'
    ? (obj.autonomy as Record<string, unknown>)
    : null
  const autonomyEnabled = autonomyObj && typeof autonomyObj.enabled === 'boolean'
    ? autonomyObj.enabled
    : true

  return {
    name: name.slice(0, 80),
    tagline: tagline.slice(0, 160),
    tags,
    avatar,
    persona_document: truncateUtf8(persona),
    autonomy_enabled: autonomyEnabled,
    sourceKind: 'json',
    sourceLabel,
    detectedFiles: [sourceLabel],
  }
}

export function parsePartnerMarkdown(text: string, sourceLabel = 'SOUL.md'): ParsedPartnerDraft {
  const cleaned = text.replace(/^\uFEFF/, '').trim()
  if (!cleaned) {
    throw new Error('Markdown file is empty.')
  }
  const lines = cleaned.split(/\r?\n/)
  let name = ''
  let tagline = ''

  for (const line of lines) {
    const headingMatch = line.match(/^#\s+(.+)$/)
    if (!name && headingMatch) {
      name = headingMatch[1]!.replace(/[*_`]/g, '').trim()
      continue
    }
    if (name && !tagline) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('---')) continue
      tagline = trimmed.replace(/^>\s*/, '').replace(/[*_`]/g, '').trim().slice(0, 140)
      break
    }
  }

  if (!name) {
    const stem = fileStem(sourceLabel)
    name = /^(soul|readme|persona|agent|bot)$/i.test(stem) ? 'Imported Partner' : stem
  }

  return {
    name: name.slice(0, 80),
    tagline,
    tags: [],
    avatar: '',
    persona_document: truncateUtf8(cleaned),
    autonomy_enabled: true,
    sourceKind: 'markdown',
    sourceLabel,
    detectedFiles: [sourceLabel],
  }
}

interface ZipEntry {
  path: string
  compressionMethod: number
  compressedSize: number
  localHeaderOffset: number
}

function parseZipEntries(view: DataView, bytes: Uint8Array): ZipEntry[] {
  // Locate End of Central Directory record (0x06054b50) scanning backwards (max 64KB comment).
  const minPos = Math.max(0, bytes.length - 65557)
  let eocdOffset = -1
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Not a valid ZIP archive.')
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true)
  const cdOffset = view.getUint32(eocdOffset + 16, true)
  const entries: ZipEntry[] = []
  const decoder = new TextDecoder('utf-8', { fatal: false })
  let pos = cdOffset

  for (let i = 0; i < totalEntries && pos + 46 <= bytes.length; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break
    const compressionMethod = view.getUint16(pos + 10, true)
    const compressedSize = view.getUint32(pos + 20, true)
    const fileNameLen = view.getUint16(pos + 28, true)
    const extraLen = view.getUint16(pos + 30, true)
    const commentLen = view.getUint16(pos + 32, true)
    const localHeaderOffset = view.getUint32(pos + 42, true)
    const path = decoder.decode(bytes.subarray(pos + 46, pos + 46 + fileNameLen))
    entries.push({ path, compressionMethod, compressedSize, localHeaderOffset })
    pos += 46 + fileNameLen + extraLen + commentLen
  }
  return entries
}

async function readZipEntryText(view: DataView, bytes: Uint8Array, entry: ZipEntry): Promise<string> {
  const local = entry.localHeaderOffset
  if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) {
    throw new Error(`Corrupt ZIP local header for ${entry.path}`)
  }
  const fileNameLen = view.getUint16(local + 26, true)
  const extraLen = view.getUint16(local + 28, true)
  const dataStart = local + 30 + fileNameLen + extraLen
  const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize)

  if (entry.compressionMethod === 0) {
    return new TextDecoder('utf-8', { fatal: false }).decode(compressed)
  }
  if (entry.compressionMethod === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Deflate decompression is unavailable in this environment.')
    }
    const copy = new Uint8Array(compressed.byteLength)
    copy.set(compressed)
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
    const buf = await new Response(stream).arrayBuffer()
    return new TextDecoder('utf-8', { fatal: false }).decode(buf)
  }
  throw new Error(`Unsupported ZIP compression method (${entry.compressionMethod}).`)
}

export async function parsePartnerZip(buffer: ArrayBuffer, sourceLabel = 'partner.zip'): Promise<ParsedPartnerDraft> {
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  const entries = parseZipEntries(view, bytes).filter(
    (entry) => !entry.path.endsWith('/') && !entry.path.includes('__MACOSX/'),
  )
  if (entries.length === 0) {
    throw new Error('ZIP archive contains no readable files.')
  }

  const findEntry = (patterns: RegExp[]): ZipEntry | undefined => {
    for (const pattern of patterns) {
      const found = entries.find((e) => pattern.test(e.path))
      if (found) return found
    }
    return undefined
  }

  const jsonEntry = findEntry([
    /(^|\/)partner\.json$/i,
    /(^|\/)\.botharness\/bot\.json$/i,
    /(^|\/)bot\.json$/i,
    /(^|\/)manifest\.json$/i,
  ])
  const soulEntry = findEntry([
    /(^|\/)SOUL\.md$/i,
    /(^|\/)persona\.md$/i,
    /(^|\/)SYSTEM\.md$/i,
    /(^|\/)README\.md$/i,
    /\.md$/i,
  ])

  if (!jsonEntry && !soulEntry) {
    throw new Error('ZIP bundle does not contain partner.json, bot.json, or SOUL.md.')
  }

  const detectedFiles: string[] = []
  let jsonDraft: ParsedPartnerDraft | null = null
  let mdDraft: ParsedPartnerDraft | null = null

  if (jsonEntry) {
    detectedFiles.push(jsonEntry.path)
    const jsonText = await readZipEntryText(view, bytes, jsonEntry)
    jsonDraft = parsePartnerBundleJson(jsonText, jsonEntry.path)
  }
  if (soulEntry) {
    detectedFiles.push(soulEntry.path)
    const mdText = await readZipEntryText(view, bytes, soulEntry)
    mdDraft = parsePartnerMarkdown(mdText, soulEntry.path)
  }

  return {
    name: (jsonDraft?.name || mdDraft?.name || fileStem(sourceLabel)).slice(0, 80),
    tagline: (jsonDraft?.tagline || mdDraft?.tagline || '').slice(0, 160),
    tags: jsonDraft?.tags ?? [],
    avatar: jsonDraft?.avatar ?? '',
    persona_document: truncateUtf8(mdDraft?.persona_document || jsonDraft?.persona_document || ''),
    autonomy_enabled: jsonDraft?.autonomy_enabled ?? true,
    sourceKind: 'zip',
    sourceLabel,
    detectedFiles,
  }
}

export async function parsePartnerFile(file: File): Promise<ParsedPartnerDraft> {
  const lower = file.name.toLowerCase()
  if (lower.endsWith('.zip')) {
    const buffer = await file.arrayBuffer()
    return parsePartnerZip(buffer, file.name)
  }
  const text = await file.text()
  if (lower.endsWith('.json') || text.trim().startsWith('{')) {
    return parsePartnerBundleJson(text, file.name)
  }
  return parsePartnerMarkdown(text, file.name)
}

export function normalizeGitRepoCandidates(input: string): {
  label: string
  jsonUrls: string[]
  mdUrls: string[]
} | null {
  const trimmed = input.trim().replace(/\.git$/i, '').replace(/\/+$/, '')
  if (!trimmed) return null

  // Direct raw JSON or Markdown URL
  if (/^https?:\/\/.+\.(json|md)$/i.test(trimmed)) {
    const isJson = /\.json$/i.test(trimmed)
    return {
      label: trimmed,
      jsonUrls: isJson ? [trimmed] : [],
      mdUrls: isJson ? [] : [trimmed],
    }
  }

  // GitHub URL or shorthand owner/repo
  const ghMatch =
    trimmed.match(/^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)(?:\/tree\/([^/\s]+))?/i)
    ?? trimmed.match(/^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)$/)
  if (ghMatch) {
    const owner = ghMatch[1]!
    const repo = ghMatch[2]!
    const branch = ghMatch[3] || null
    const branches = branch ? [branch] : ['main', 'master']
    const jsonUrls: string[] = []
    const mdUrls: string[] = []
    for (const b of branches) {
      const base = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(b)}`
      jsonUrls.push(`${base}/partner.json`, `${base}/.botharness/bot.json`, `${base}/bot.json`)
      mdUrls.push(`${base}/SOUL.md`, `${base}/persona.md`, `${base}/README.md`)
    }
    return { label: `${owner}/${repo}`, jsonUrls, mdUrls }
  }

  // Generic HTTPS repository URL (e.g. CNB / Gitee / GitLab raw conventions)
  const genericMatch = trimmed.match(/^https?:\/\/([^/\s]+)\/(.+)$/i)
  if (genericMatch) {
    return {
      label: trimmed,
      jsonUrls: [`${trimmed}/-/raw/main/partner.json`, `${trimmed}/raw/main/partner.json`],
      mdUrls: [`${trimmed}/-/raw/main/SOUL.md`, `${trimmed}/raw/main/SOUL.md`, `${trimmed}/-/raw/main/README.md`],
    }
  }

  return null
}

async function fetchTextOrNull(url: string, fetchImpl: typeof fetch): Promise<string | null> {
  try {
    const res = await fetchImpl(url, { headers: { Accept: 'text/plain, application/json' } })
    if (!res.ok) return null
    const text = await res.text()
    if (!text.trim() || /^\s*<!doctype html/i.test(text)) return null
    return text
  } catch {
    return null
  }
}

export async function fetchPartnerFromGitRepo(
  input: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ParsedPartnerDraft> {
  const candidates = normalizeGitRepoCandidates(input)
  if (!candidates) {
    throw new Error('Please enter a valid Git repository URL (e.g. https://github.com/owner/repo) or owner/repo.')
  }

  let jsonDraft: ParsedPartnerDraft | null = null
  let mdDraft: ParsedPartnerDraft | null = null
  const detectedFiles: string[] = []

  for (const url of candidates.jsonUrls) {
    const text = await fetchTextOrNull(url, fetchImpl)
    if (text) {
      try {
        jsonDraft = parsePartnerBundleJson(text, url)
        detectedFiles.push(url.split('/').slice(-1)[0] || 'partner.json')
        break
      } catch {
        // Try next candidate
      }
    }
  }

  for (const url of candidates.mdUrls) {
    const text = await fetchTextOrNull(url, fetchImpl)
    if (text) {
      try {
        mdDraft = parsePartnerMarkdown(text, url)
        detectedFiles.push(url.split('/').slice(-1)[0] || 'SOUL.md')
        break
      } catch {
        // Try next candidate
      }
    }
  }

  if (!jsonDraft && !mdDraft) {
    throw new Error('Could not find partner.json, bot.json, SOUL.md, or README.md in this repository (or the repository is private/unreachable).')
  }

  return {
    name: (jsonDraft?.name || mdDraft?.name || fileStem(candidates.label)).slice(0, 80),
    tagline: (jsonDraft?.tagline || mdDraft?.tagline || '').slice(0, 160),
    tags: jsonDraft?.tags ?? [],
    avatar: jsonDraft?.avatar ?? '',
    persona_document: truncateUtf8(mdDraft?.persona_document || jsonDraft?.persona_document || ''),
    autonomy_enabled: jsonDraft?.autonomy_enabled ?? true,
    sourceKind: 'git',
    sourceLabel: candidates.label,
    detectedFiles,
  }
}
