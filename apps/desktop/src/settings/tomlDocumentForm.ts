import { parse } from 'smol-toml'
import { api } from '@/api'
import type { ConfigurationDocumentDto } from '@/settings/storage'

export type TomlScalar = string | number | boolean | string[]

export function formatTomlLiteral(value: TomlScalar): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (Array.isArray(value)) return `[${value.map(v => JSON.stringify(v)).join(', ')}]`
  if (Number.isInteger(value)) return String(value)
  return String(Number(value.toFixed(4)))
}

function readTableAt(doc: Record<string, unknown>, section: string): Record<string, unknown> | undefined {
  if (!section) return doc
  let cur: unknown = doc
  for (const part of section.split('.')) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined
    cur = (cur as Record<string, unknown>)[part]
  }
  return cur && typeof cur === 'object' && !Array.isArray(cur) ? (cur as Record<string, unknown>) : undefined
}

function readValueAt(doc: Record<string, unknown>, section: string, key: string): unknown {
  const table = readTableAt(doc, section)
  return table ? table[key] : undefined
}

export function readTomlValue(text: string, section: string, key: string): unknown {
  try {
    const parsed = parse(text || '') as unknown as Record<string, unknown>
    return readValueAt(parsed, section, key)
  } catch {
    return undefined
  }
}

export function readTomlSection(text: string, section: string): Record<string, unknown> {
  try {
    const parsed = parse(text || '') as unknown as Record<string, unknown>
    return readTableAt(parsed, section) ?? {}
  } catch {
    return {}
  }
}

/** True only when `[section]` exists as a real table header in the source text. */
export function hasTomlSection(text: string, section: string): boolean {
  if (!section) return true
  const headerRe = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/
  for (const line of (text || '').replace(/\r\n/g, '\n').split('\n')) {
    const match = headerRe.exec(line)
    if (match && match[1].trim() === section) return true
  }
  return false
}

/**
 * Edit a single scalar (or string array) line in `text` while preserving every other
 * line, comment, and table in the document.
 */
export function setTomlTextValue(text: string, section: string, key: string, value: TomlScalar): string {
  const literal = formatTomlLiteral(value)
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = (text || '').replace(/\r\n/g, '\n').split('\n')

  let sectionStart = -1
  let sectionEnd = lines.length
  const headerRe = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/

  for (let i = 0; i < lines.length; i++) {
    const match = headerRe.exec(lines[i])
    if (!match) continue
    const name = match[1].trim()
    if (name === section) {
      sectionStart = i
      sectionEnd = lines.length
    } else if (sectionStart !== -1 && i > sectionStart) {
      sectionEnd = i
      break
    }
  }

  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const keyRe = new RegExp(`^(\\s*)(?:${escapedKey}|"${escapedKey}"|'${escapedKey}')\\s*=\\s*.*$`)

  if (section === '') {
    let rootEnd = lines.length
    for (let i = 0; i < lines.length; i++) {
      if (headerRe.test(lines[i])) { rootEnd = i; break }
    }
    for (let i = 0; i < rootEnd; i++) {
      if (keyRe.test(lines[i])) {
        lines[i] = `${lines[i].match(/^\s*/)?.[0] ?? ''}${key} = ${literal}`
        return lines.join(eol)
      }
    }
    lines.splice(rootEnd, 0, `${key} = ${literal}`)
    return lines.join(eol)
  }

  if (sectionStart !== -1) {
    for (let i = sectionStart + 1; i < sectionEnd; i++) {
      if (keyRe.test(lines[i])) {
        // Keep a trailing inline comment if present on the existing key line.
        const trailingComment = lines[i].match(/\s+(#.*)$/)?.[1]
        lines[i] = `${lines[i].match(/^\s*/)?.[0] ?? ''}${key} = ${literal}${trailingComment ? ` ${trailingComment}` : ''}`
        return lines.join(eol)
      }
    }
    let insertAt = sectionStart + 1
    for (let i = sectionStart + 1; i < sectionEnd; i++) {
      if (/^\s*[^\s#]+\s*=/.test(lines[i])) insertAt = i + 1
    }
    lines.splice(insertAt, 0, `${key} = ${literal}`)
    return lines.join(eol)
  }

  const suffix = `[${section}]${eol}${key} = ${literal}${eol}`
  const base = text.length === 0 || text.endsWith('\n') ? text : `${text}${eol}`
  const next = `${base}${base.trim() ? eol : ''}${suffix}`
  parse(next)
  return next
}

export function setMultipleTomlValues(text: string, entries: { section: string; key: string; value: TomlScalar }[]): string {
  let next = text
  for (const entry of entries) {
    next = setTomlTextValue(next, entry.section, entry.key, entry.value)
  }
  return next
}

/**
 * Minimal-diff TOML document builder used by policy form sections.
 *
 * Why this is careful:
 * - When a table already exists, only keys whose value actually changed (or were
 *   missing and intentionally set) are written; every other key, comment, and
 *   custom array (like `human_only_tools`) stays byte-for-byte intact.
 * - When an optional table (e.g. `[approval]`, `[triggers]`, `[orchestration]`) is
 *   missing, Core switches from the table's per-key defaults to a whole-table
 *   fallback (e.g. TriggersPolicy.Disabled, or host AutoApproveOptions). Creating
 *   the table with only one key would silently flip all sibling fields, so a newly
 *   created table writes all its fields atomically with the caller-supplied draft values.
 */
export function buildMinimalTomlDocument(
  baselineText: string,
  fields: readonly { section: string; key: string }[],
  draftValues: Record<string, TomlScalar | undefined>,
  originalValues: Record<string, TomlScalar | undefined>,
): string {
  const sections = [...new Set(fields.map(f => f.section))]
  const entries: { section: string; key: string; value: TomlScalar }[] = []

  for (const section of sections) {
    const tableFields = fields.filter(f => f.section === section)
    const tableExists = hasTomlSection(baselineText, section)
    for (const field of tableFields) {
      const anchor = `${field.section}.${field.key}`
      const value = draftValues[anchor]
      if (value === undefined) continue
      const rawInDoc = readTomlValue(baselineText, field.section, field.key)
      const changed = JSON.stringify(value) !== JSON.stringify(originalValues[anchor])
      void rawInDoc
      if (!tableExists || changed) {
        entries.push({ section: field.section, key: field.key, value })
      }
      // Core combines candidate_only OR evolution_mode === 'candidate_only'; keep them coherent.
      // Only touch legacy `candidate_only` when evolution_mode was explicitly changed by the user
      // (or the table is being created), so unmodified unrelated edits never clear a legacy flag.
      if (field.section === 'memory' && field.key === 'evolution_mode' && typeof value === 'string' && (changed || !tableExists)) {
        const candidateFlag = value === 'candidate_only'
        if (!tableExists || readTomlValue(baselineText, 'memory', 'candidate_only') !== candidateFlag) {
          entries.push({ section: 'memory', key: 'candidate_only', value: candidateFlag })
        }
      }
    }
  }

  return entries.length ? setMultipleTomlValues(baselineText, entries) : baselineText
}

/** Read a configuration document scoped to user (`'user'` storage scope by default). */
export async function readConfigDocument(documentId: string, scopeId = 'user'): Promise<ConfigurationDocumentDto> {
  return api.getConfigurationDocument(scopeId, documentId)
}

/** Validate via Core's document validator, then save with If-Match content-hash CAS. */
export async function saveConfigDocument(
  documentId: string,
  nextText: string,
  expectedHash: string,
  scopeId = 'user',
): Promise<{ ok: boolean; document?: ConfigurationDocumentDto; error?: string; issues?: string[] }> {
  try {
    const validation = await api.validateConfigurationDocument(scopeId, documentId, nextText)
    const issues = (validation.diagnostics ?? [])
      .filter(d => String(d.severity ?? 'error') === 'error')
      .map(d => String(d.message ?? d.code ?? JSON.stringify(d)))
    if (!validation.valid || issues.length) {
      return { ok: false, issues: issues.length ? issues : [String(validation.diagnostics?.[0]?.message ?? 'Validation failed')] }
    }
    const saved = await api.saveConfigurationDocument(scopeId, documentId, nextText, expectedHash)
    return { ok: true, document: saved }
  } catch (error) {
    const status = (error as { status?: number } | null)?.status
    const msg = error instanceof Error ? error.message : String(error)
    return { ok: false, error: status === 409 || status === 412 || status === 428 ? 'conflict' : msg }
  }
}
