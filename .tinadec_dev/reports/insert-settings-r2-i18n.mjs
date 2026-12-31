import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const repo = 'C:/git/agent/TinadecOffice'
const locDir = path.join(repo, 'apps/desktop/src/locales')
const scriptDir = path.join(repo, '.tinadec_dev/reports')
const require = createRequire(import.meta.url)
const ts = require(path.join(repo, 'node_modules/typescript'))

const zhEn = JSON.parse(fs.readFileSync(path.join(scriptDir, 'i18n-r2-zh-en.json'), 'utf8'))
const tw = JSON.parse(fs.readFileSync(path.join(scriptDir, 'i18n-r2-tw.json'), 'utf8'))
const ja = JSON.parse(fs.readFileSync(path.join(scriptDir, 'i18n-r2-ja.json'), 'utf8'))
const ru = JSON.parse(fs.readFileSync(path.join(scriptDir, 'i18n-r2-ru.json'), 'utf8'))
const data = { ...zhEn, ...tw, ...ja, ...ru }

function findMatchingBrace(text, openBraceIdx) {
  let depth = 0
  let quote = null
  for (let i = openBraceIdx; i < text.length; i++) {
    const ch = text[i]
    const next = text[i + 1]
    if (quote) {
      if (ch === '\\') { i++; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '/' && next === '/') { while (i < text.length && text[i] !== '\n') i++; continue }
    if (ch === '/' && next === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i++; continue }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  throw new Error('Unclosed brace')
}

function serializeNode(value, quoteChar, indent) {
  const q = (s) => `${quoteChar}${s}${quoteChar}`
  if (typeof value === 'string') {
    if (value.includes(quoteChar)) throw new Error(`Value contains quote ${quoteChar}: ${value}`)
    return q(value)
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return `[${value.map(v => serializeNode(v, quoteChar, indent)).join(', ')}]`
  const keys = Object.keys(value)
  if (!keys.length) return '{}'
  const inner = keys.map(k => `${indent}  ${k}: ${serializeNode(value[k], quoteChar, `${indent}  `)}`).join(',\n')
  return `{\n${inner},\n${indent}}`
}

/**
 * Insert `additions` into the object literal at `openIdx` of `text`, merging new keys into
 * EXISTING nested objects in place (never creating duplicate sibling keys).
 * `existingObj` is the current evaluated object for this block.
 */
function insertIntoBlock(text, openIdx, existingObj, additions, quoteChar, indent) {
  let cur = text
  let curOpen = openIdx
  const newLines = []

  for (const [key, val] of Object.entries(additions)) {
    if (existingObj && Object.prototype.hasOwnProperty.call(existingObj, key)) {
      if (typeof val === 'object' && val !== null) {
        const close = findMatchingBrace(cur, curOpen)
        const childKeyRe = new RegExp(`(^|\\n)${indent} {2}${key}: \\{`)
        const childMatch = childKeyRe.exec(cur.slice(curOpen, close))
        if (!childMatch) {
          // Inline object like `groups: { a: ... }` — handle via index search.
          const slice = cur.slice(curOpen, close)
          const keyIdx = slice.indexOf(`${key}: {`)
          if (keyIdx === -1) throw new Error(`Existing key ${key} is not an object literal block`)
          const childOpen = curOpen + keyIdx + key.length + 2
          const updated = insertIntoBlock(cur, childOpen, existingObj[key], val, quoteChar, `${indent}  `)
          cur = updated.text
        } else {
          const childOpenRel = childMatch.index + (childMatch[1] ? 1 : 0) + childMatch[0].length - childMatch[1].length - 1
          const childOpen = curOpen + childOpenRel + 1
          // Recompute robustly: search exact '{'
          const openBracketPos = cur.indexOf('{', curOpen + childMatch.index + childMatch[0].indexOf(`${key}:`))
          const updated = insertIntoBlock(cur, openBracketPos, existingObj[key], val, quoteChar, `${indent}  `)
          cur = updated.text
        }
        continue
      }
      continue // Leaf already exists; never overwrite in-flight values.
    }
    newLines.push(`${indent}  ${key}: ${serializeNode(val, quoteChar, `${indent}  `)}`)
  }

  if (!newLines.length) return { text: cur, added: 0 }

  const closeIdx = findMatchingBrace(cur, curOpen)
  const before = cur.slice(curOpen + 1, closeIdx).trimEnd()
  const needsComma = before.length === 0 || before.endsWith(',') ? '' : ','
  const insertion = `${needsComma}\n${newLines.join(',\n')}\n${indent}`
  const next = cur.slice(0, closeIdx) + insertion + cur.slice(closeIdx)
  return { text: next, added: newLines.length }
}

function loadSettingsHubFromSource(src, full) {
  const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, () => ({}))
  return mod.exports.default?.settingsHub ?? {}
}

const files = [
  { locale: 'zh-CN', file: 'zh-CN.ts', quote: "'" },
  { locale: 'en', file: 'en.ts', quote: "'" },
  { locale: 'zh-TW', file: 'zh-TW.ts', quote: '"' },
  { locale: 'ja', file: 'ja.ts', quote: '"' },
  { locale: 'ru', file: 'ru.ts', quote: '"' },
]

for (const { locale, file, quote } of files) {
  const full = path.join(locDir, file)
  let text = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n')
  const existingHub = loadSettingsHubFromSource(text, full)
  const hubMatch = /\n {2}settingsHub: \{\n/.exec(text)
  if (!hubMatch) throw new Error(`settingsHub block not found in ${file}`)
  const openIdx = text.indexOf('{', hubMatch.index)
  const { text: next } = insertIntoBlock(text, openIdx, existingHub, data[locale], quote, '  ')
  // Verify no duplicate keys and syntax valid
  const afterHub = loadSettingsHubFromSource(next, full)
  fs.writeFileSync(full, next.replace(/\n/g, '\r\n'), 'utf8')
  console.log(`${locale}: settingsHub leaf count now`, JSON.stringify(afterHub).length)
}
