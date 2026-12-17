/**
 * Intelligent UI Dual-Compatible Streaming Parser.
 *
 * Supports:
 *  1) OpenUI Lang compact streaming DSL (```openui fences or ui.spec.delta chunks)
 *  2) A2UI declarative JSON component trees & flat adjacency lists (```a2ui fences or JSON payloads)
 *  3) Markdown segment splitting (`splitIntelligentUiSegments`)
 *
 * Security & Resilience:
 *  - Pure data tokenizer/parser: ZERO eval, ZERO new Function, ZERO raw HTML execution.
 *  - Never throws on partial streaming input or malformed specs; degrades gracefully.
 */
import { stripUnsafeKeys } from './catalog'
import type {
  IntelligentUiNode,
  IntelligentUiProtocol,
  IntelligentUiSegment,
  IntelligentUiSpec,
} from './types'

export interface ParseIntelligentUiOptions {
  specId?: string
  protocol?: IntelligentUiProtocol
  streaming?: boolean
}

export interface OpenUiStreamState {
  specId: string
  protocol: IntelligentUiProtocol
  buffer: string
  spec: IntelligentUiSpec
  done: boolean
}

// ---------------------------------------------------------------------------
// Stable deterministic IDs
// ---------------------------------------------------------------------------

function simpleHash(input: string): string {
  let h = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

// ---------------------------------------------------------------------------
// OpenUI Lang Tokenizer & Recursive-Descent Parser
// ---------------------------------------------------------------------------

type TokenKind =
  | 'ident'
  | 'string'
  | 'number'
  | 'boolean'
  | 'null'
  | 'lparen'
  | 'rparen'
  | 'lbracket'
  | 'rbracket'
  | 'lbrace'
  | 'rbrace'
  | 'comma'
  | 'colon'
  | 'equals'
  | 'semicolon'
  | 'eof'

interface Token {
  kind: TokenKind
  value: string | number | boolean | null
  pos: number
}

interface TokenizeResult {
  tokens: Token[]
  incomplete: boolean
  error?: string
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch)
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$-]/.test(ch)
}

function decodeEscape(ch: string): string {
  switch (ch) {
    case 'n':
      return '\n'
    case 'r':
      return '\r'
    case 't':
      return '\t'
    case '"':
      return '"'
    case "'":
      return "'"
    case '\\':
      return '\\'
    default:
      return ch
  }
}

function tokenizeOpenUi(input: string): TokenizeResult {
  const tokens: Token[] = []
  let i = 0
  const len = input.length

  while (i < len) {
    const ch = input[i]!

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1
      continue
    }

    // Line comments: // or #
    if ((ch === '/' && input[i + 1] === '/') || ch === '#') {
      while (i < len && input[i] !== '\n') i += 1
      continue
    }

    // Triple-quoted strings """..."""
    if (ch === '"' && input[i + 1] === '"' && input[i + 2] === '"') {
      const start = i
      i += 3
      if (input[i] === '\r' && input[i + 1] === '\n') i += 2
      else if (input[i] === '\n') i += 1
      let buf = ''
      let closed = false
      while (i < len) {
        if (input[i] === '"' && input[i + 1] === '"' && input[i + 2] === '"') {
          i += 3
          closed = true
          break
        }
        if (input[i] === '\\' && i + 1 < len) {
          buf += decodeEscape(input[i + 1]!)
          i += 2
          continue
        }
        buf += input[i]!
        i += 1
      }
      if (!closed) {
        return { tokens, incomplete: true, error: 'Unterminated triple-quoted string' }
      }
      tokens.push({ kind: 'string', value: buf, pos: start })
      continue
    }

    // Single or double quoted strings
    if (ch === '"' || ch === "'") {
      const quote = ch
      const start = i
      i += 1
      let buf = ''
      let closed = false
      while (i < len) {
        const c = input[i]!
        if (c === '\\') {
          if (i + 1 >= len) {
            return { tokens, incomplete: true, error: 'Unterminated escape sequence' }
          }
          buf += decodeEscape(input[i + 1]!)
          i += 2
          continue
        }
        if (c === quote) {
          i += 1
          closed = true
          break
        }
        buf += c
        i += 1
      }
      if (!closed) {
        return { tokens, incomplete: true, error: 'Unterminated string literal' }
      }
      tokens.push({ kind: 'string', value: buf, pos: start })
      continue
    }

    // Punctuation
    const singleMap: Record<string, TokenKind> = {
      '(': 'lparen',
      ')': 'rparen',
      '[': 'lbracket',
      ']': 'rbracket',
      '{': 'lbrace',
      '}': 'rbrace',
      ',': 'comma',
      ':': 'colon',
      '=': 'equals',
      ';': 'semicolon',
    }
    const punct = singleMap[ch]
    if (punct) {
      tokens.push({ kind: punct, value: ch, pos: i })
      i += 1
      continue
    }

    // Numbers (including negative numbers)
    if (
      (ch >= '0' && ch <= '9') ||
      (ch === '-' && i + 1 < len && input[i + 1]! >= '0' && input[i + 1]! <= '9')
    ) {
      const start = i
      if (ch === '-') i += 1
      while (i < len && input[i]! >= '0' && input[i]! <= '9') i += 1
      if (i < len && input[i] === '.' && i + 1 < len && input[i + 1]! >= '0' && input[i + 1]! <= '9') {
        i += 1
        while (i < len && input[i]! >= '0' && input[i]! <= '9') i += 1
      }
      const rawNum = input.slice(start, i)
      tokens.push({ kind: 'number', value: Number(rawNum), pos: start })
      continue
    }

    // Identifiers & keywords
    if (isIdentStart(ch)) {
      const start = i
      i += 1
      while (i < len && isIdentPart(input[i]!)) i += 1
      const word = input.slice(start, i)
      if (word === 'true') {
        tokens.push({ kind: 'boolean', value: true, pos: start })
      } else if (word === 'false') {
        tokens.push({ kind: 'boolean', value: false, pos: start })
      } else if (word === 'null') {
        tokens.push({ kind: 'null', value: null, pos: start })
      } else {
        tokens.push({ kind: 'ident', value: word, pos: start })
      }
      continue
    }

    // Unknown character
    return { tokens, incomplete: false, error: `Unexpected character "${ch}" at position ${i}` }
  }

  tokens.push({ kind: 'eof', value: null, pos: len })
  return { tokens, incomplete: false }
}

/**
 * Split raw OpenUI Lang source into complete top-level statement strings plus
 * whether there is an incomplete trailing statement (common while streaming).
 */
function splitOpenUiStatements(source: string): { statements: string[]; hasIncompleteTail: boolean } {
  const statements: string[] = []
  let start = 0
  let parenDepth = 0
  let bracketDepth = 0
  let braceDepth = 0
  let inQuote: '"' | "'" | '"""' | null = null
  let inComment = false

  const flush = (endIndex: number) => {
    const chunk = source.slice(start, endIndex).trim()
    if (chunk) statements.push(chunk)
    start = endIndex + 1
  }

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]!
    const next = source[i + 1]

    if (inComment) {
      if (ch === '\n') inComment = false
      continue
    }

    if (inQuote) {
      if (inQuote === '"""') {
        if (ch === '\\') {
          i += 1
          continue
        }
        if (ch === '"' && next === '"' && source[i + 2] === '"') {
          inQuote = null
          i += 2
        }
      } else {
        if (ch === '\\') {
          i += 1
          continue
        }
        if (ch === inQuote) {
          inQuote = null
        }
      }
      continue
    }

    if ((ch === '/' && next === '/') || ch === '#') {
      inComment = true
      continue
    }

    if (ch === '"' && next === '"' && source[i + 2] === '"') {
      inQuote = '"""'
      i += 2
      continue
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch
      continue
    }

    if (ch === '(') parenDepth += 1
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1)
    else if (ch === '[') bracketDepth += 1
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1)
    else if (ch === '{') braceDepth += 1
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1)

    const atTopLevel = parenDepth === 0 && bracketDepth === 0 && braceDepth === 0
    if (atTopLevel && (ch === '\n' || ch === ';')) {
      // Check if the next non-space token on the next line starts a `{` block for the current call
      if (ch === '\n') {
        const chunk = source.slice(start, i).trim()
        if (chunk.endsWith('=')) {
          // Incomplete assignment continuing on next line
          continue
        }
        flush(i)
      } else {
        flush(i)
      }
    }
  }

  const tail = source.slice(start).trim()
  const unbalanced =
    inQuote !== null || parenDepth > 0 || bracketDepth > 0 || braceDepth > 0
  if (tail) {
    if (unbalanced) {
      return { statements, hasIncompleteTail: true }
    }
    statements.push(tail)
  }

  return { statements, hasIncompleteTail: unbalanced }
}

interface ParsedRef {
  __openUiRef: string
}

interface ParsedCall {
  __openUiCall: true
  id?: string
  type: string
  props: Record<string, unknown>
  childRefs: Array<ParsedCall | ParsedRef>
}

function isParsedRef(v: unknown): v is ParsedRef {
  return Boolean(v && typeof v === 'object' && '__openUiRef' in (v as Record<string, unknown>))
}

function isParsedCall(v: unknown): v is ParsedCall {
  return Boolean(v && typeof v === 'object' && '__openUiCall' in (v as Record<string, unknown>))
}

class OpenUiStatementParser {
  private tokens: Token[]
  private index = 0
  private autoIdCounter = 0

  constructor(tokens: Token[]) {
    this.tokens = tokens
  }

  private peek(offset = 0): Token {
    return this.tokens[this.index + offset] ?? { kind: 'eof', value: null, pos: -1 }
  }

  private consume(): Token {
    const tok = this.peek()
    if (tok.kind !== 'eof') this.index += 1
    return tok
  }

  private expect(kind: TokenKind): Token | null {
    if (this.peek().kind === kind) return this.consume()
    return null
  }

  parseStatement(): { assignedId?: string; call: ParsedCall } | null {
    const first = this.peek()
    if (first.kind === 'eof') return null

    let assignedId: string | undefined
    if (first.kind === 'ident' && this.peek(1).kind === 'equals') {
      assignedId = String(this.consume().value)
      this.consume() // '='
    }

    const call = this.parseCall(assignedId)
    if (!call) return null
    return { assignedId, call }
  }

  private parseCall(assignedId?: string): ParsedCall | null {
    const nameTok = this.peek()
    if (nameTok.kind !== 'ident') return null
    const type = String(this.consume().value)

    if (!this.expect('lparen')) {
      return null
    }

    const positional: unknown[] = []
    const props: Record<string, unknown> = {}
    const childRefs: Array<ParsedCall | ParsedRef> = []

    while (this.peek().kind !== 'rparen' && this.peek().kind !== 'eof') {
      // Check for keyword argument: ident '=' value  OR  ident ':' value
      if (
        this.peek().kind === 'ident' &&
        (this.peek(1).kind === 'equals' || this.peek(1).kind === 'colon')
      ) {
        const key = String(this.consume().value)
        this.consume() // '=' or ':'
        const val = this.parseValue()
        if (key === 'children' && Array.isArray(val)) {
          for (const item of val) {
            if (isParsedCall(item) || isParsedRef(item)) childRefs.push(item)
          }
        } else {
          props[key] = val
        }
      } else {
        const val = this.parseValue()
        positional.push(val)
      }

      if (this.peek().kind === 'comma') {
        this.consume()
      } else {
        break
      }
    }

    if (!this.expect('rparen')) {
      return null
    }

    // Apply ergonomic positional conventions
    for (const posArg of positional) {
      if (Array.isArray(posArg) && posArg.every((item) => isParsedCall(item) || isParsedRef(item))) {
        for (const item of posArg) childRefs.push(item)
      } else if (isParsedCall(posArg) || isParsedRef(posArg)) {
        childRefs.push(posArg)
      } else if (typeof posArg === 'string') {
        if (type === 'Text' && props.content === undefined) props.content = posArg
        else if (type === 'Badge' && props.label === undefined) props.label = posArg
        else if (type === 'DiagramBlock' && props.code === undefined) props.code = posArg
        else if (type === 'CodeDiffBlock' && props.diff === undefined && props.code === undefined) {
          if (/^(\+\+\+|---|@@|[+-]\s)/m.test(posArg)) props.diff = posArg
          else props.code = posArg
        } else if (props.title === undefined) {
          props.title = posArg
        }
      } else if (posArg && typeof posArg === 'object' && !Array.isArray(posArg)) {
        Object.assign(props, stripUnsafeKeys(posArg))
      }
    }

    // Optional child block: Component(...) { child1; child2 }
    if (this.peek().kind === 'lbrace') {
      this.consume()
      while (this.peek().kind !== 'rbrace' && this.peek().kind !== 'eof') {
        if (this.peek().kind === 'semicolon' || this.peek().kind === 'comma') {
          this.consume()
          continue
        }
        const child = this.parseCall()
        if (child) {
          childRefs.push(child)
        } else if (this.peek().kind === 'ident') {
          childRefs.push({ __openUiRef: String(this.consume().value) })
        } else {
          break
        }
      }
      if (!this.expect('rbrace')) return null
    }

    this.autoIdCounter += 1
    return {
      __openUiCall: true,
      id: assignedId ?? `${type.toLowerCase()}_${this.autoIdCounter}`,
      type,
      props,
      childRefs,
    }
  }

  private parseValue(): unknown {
    const tok = this.peek()
    if (tok.kind === 'string' || tok.kind === 'number' || tok.kind === 'boolean' || tok.kind === 'null') {
      this.consume()
      return tok.value
    }
    if (tok.kind === 'lbracket') {
      return this.parseArray()
    }
    if (tok.kind === 'lbrace') {
      return this.parseObject()
    }
    if (tok.kind === 'ident') {
      if (this.peek(1).kind === 'lparen') {
        return this.parseCall()
      }
      this.consume()
      return { __openUiRef: String(tok.value) } satisfies ParsedRef
    }
    this.consume()
    return undefined
  }

  private parseArray(): unknown[] {
    this.expect('lbracket')
    const items: unknown[] = []
    while (this.peek().kind !== 'rbracket' && this.peek().kind !== 'eof') {
      items.push(this.parseValue())
      if (this.peek().kind === 'comma') {
        this.consume()
      } else {
        break
      }
    }
    this.expect('rbracket')
    return items
  }

  private parseObject(): Record<string, unknown> {
    this.expect('lbrace')
    const obj: Record<string, unknown> = {}
    while (this.peek().kind !== 'rbrace' && this.peek().kind !== 'eof') {
      const keyTok = this.peek()
      if (keyTok.kind !== 'ident' && keyTok.kind !== 'string') break
      const key = String(this.consume().value)
      if (this.peek().kind === 'colon' || this.peek().kind === 'equals') {
        this.consume()
      } else {
        break
      }
      const val = this.parseValue()
      // Unwrap bare ident refs used as plain string values inside object literals (e.g. { status: done })
      obj[key] = isParsedRef(val) ? val.__openUiRef : val
      if (this.peek().kind === 'comma') {
        this.consume()
      } else {
        break
      }
    }
    this.expect('rbrace')
    return stripUnsafeKeys(obj)
  }
}

function materializeOpenUiCall(
  call: ParsedCall,
  symbolTable: Map<string, ParsedCall>,
  visited: Set<string>,
  depth = 0,
): IntelligentUiNode {
  const nodeId = call.id ?? call.type.toLowerCase()
  const cleanProps: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(stripUnsafeKeys(call.props))) {
    cleanProps[k] = isParsedRef(v) ? v.__openUiRef : v
  }

  const children: IntelligentUiNode[] = []
  if (depth < 20) {
    for (const childRef of call.childRefs) {
      if (isParsedCall(childRef)) {
        children.push(materializeOpenUiCall(childRef, symbolTable, visited, depth + 1))
      } else if (isParsedRef(childRef)) {
        const refId = childRef.__openUiRef
        if (visited.has(refId)) continue
        const target = symbolTable.get(refId)
        if (!target) continue
        const nextVisited = new Set(visited)
        nextVisited.add(refId)
        children.push(materializeOpenUiCall(target, symbolTable, nextVisited, depth + 1))
      }
    }
  }

  return {
    id: nodeId,
    type: call.type,
    props: cleanProps,
    ...(children.length > 0 ? { children } : {}),
  }
}

export function parseOpenUiLang(
  source: string,
  options: ParseIntelligentUiOptions = {},
): IntelligentUiSpec {
  const streaming = Boolean(options.streaming)
  const specId = options.specId ?? `openui-${simpleHash(source.slice(0, 128))}`
  const trimmed = source.trim()
  if (!trimmed) {
    return { id: specId, protocol: 'openui', root: null, streaming }
  }

  const { statements, hasIncompleteTail } = splitOpenUiStatements(source)
  const symbolTable = new Map<string, ParsedCall>()
  const orderedStatements: Array<{ assignedId?: string; call: ParsedCall }> = []
  const referencedIds = new Set<string>()
  const errors: string[] = []

  const collectRefs = (call: ParsedCall) => {
    for (const ref of call.childRefs) {
      if (isParsedRef(ref)) referencedIds.add(ref.__openUiRef)
      else if (isParsedCall(ref)) collectRefs(ref)
    }
  }

  for (let idx = 0; idx < statements.length; idx += 1) {
    const stmt = statements[idx]!
    // Strip pure comment statements
    const nonComment = stmt
      .split('\n')
      .filter((line) => {
        const t = line.trim()
        return t.length > 0 && !t.startsWith('//') && !t.startsWith('#')
      })
      .join('\n')
      .trim()
    if (!nonComment) continue

    const lex = tokenizeOpenUi(nonComment)
    if (lex.incomplete) {
      if (!streaming) errors.push(lex.error ?? 'Incomplete OpenUI statement')
      continue
    }
    if (lex.error) {
      if (!streaming || idx < statements.length - 1) {
        errors.push(lex.error)
      }
      continue
    }

    const parser = new OpenUiStatementParser(lex.tokens)
    const parsed = parser.parseStatement()
    if (!parsed) {
      if (!streaming || idx < statements.length - 1) {
        errors.push(`Unable to parse OpenUI statement: "${nonComment.slice(0, 60)}"`)
      }
      continue
    }

    if (parsed.assignedId) {
      parsed.call.id = parsed.assignedId
      symbolTable.set(parsed.assignedId, parsed.call)
    } else {
      parsed.call.id = `node_${idx + 1}`
    }
    collectRefs(parsed.call)
    orderedStatements.push(parsed)
  }

  let root: IntelligentUiNode | null = null
  const rootSymbol = symbolTable.get('root')
  if (rootSymbol) {
    root = materializeOpenUiCall(rootSymbol, symbolTable, new Set(['root']))
  } else if (orderedStatements.length > 0) {
    const unreferenced = orderedStatements.filter(
      (entry) => !entry.assignedId || !referencedIds.has(entry.assignedId),
    )
    const candidates = unreferenced.length > 0 ? unreferenced : [orderedStatements[0]!]
    if (candidates.length === 1) {
      const only = candidates[0]!
      const visited = new Set<string>(only.assignedId ? [only.assignedId] : [])
      root = materializeOpenUiCall(only.call, symbolTable, visited)
    } else {
      const children = candidates.map((entry) => {
        const visited = new Set<string>(entry.assignedId ? [entry.assignedId] : [])
        return materializeOpenUiCall(entry.call, symbolTable, visited)
      })
      root = {
        id: 'root',
        type: 'Stack',
        props: { direction: 'vertical', gap: 'md' },
        children,
      }
    }
  }

  if (!streaming && hasIncompleteTail && !root) {
    errors.push('Incomplete OpenUI Lang block')
  }

  return {
    id: specId,
    protocol: 'openui',
    root,
    streaming: streaming || hasIncompleteTail,
    ...(errors.length > 0 && (!streaming || !root) ? { errors } : {}),
  }
}

// ---------------------------------------------------------------------------
// A2UI Declarative JSON Parser (Tree + Flat Surface Adjacency Formats)
// ---------------------------------------------------------------------------

function normalizeA2UiTreeNode(raw: unknown, fallbackId: string, depth = 0): IntelligentUiNode | null {
  if (depth > 20 || !raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>

  // Support Google A2UI component wrapper: { id, component: { Card: { title: ... } } }
  if (rec.component && typeof rec.component === 'object' && !Array.isArray(rec.component)) {
    const entries = Object.entries(rec.component as Record<string, unknown>)
    if (entries.length > 0) {
      const [typeName, compProps] = entries[0]!
      const propObj =
        compProps && typeof compProps === 'object' && !Array.isArray(compProps)
          ? stripUnsafeKeys(compProps)
          : {}
      const rawChildren = Array.isArray(propObj.children) ? propObj.children : undefined
      if (rawChildren) delete propObj.children
      const children = rawChildren
        ?.map((child, i) => normalizeA2UiTreeNode(child, `${fallbackId}_${i}`, depth + 1))
        .filter((n): n is IntelligentUiNode => n !== null)
      return {
        id: typeof rec.id === 'string' && rec.id.trim() ? rec.id : fallbackId,
        type: typeName,
        props: propObj,
        ...(children && children.length > 0 ? { children } : {}),
      }
    }
  }

  const type =
    typeof rec.type === 'string'
      ? rec.type
      : typeof rec.component === 'string'
        ? rec.component
        : null
  if (!type) return null

  const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id : fallbackId
  let props: Record<string, unknown> = {}
  if (rec.props && typeof rec.props === 'object' && !Array.isArray(rec.props)) {
    props = stripUnsafeKeys(rec.props)
  } else {
    const rest = stripUnsafeKeys(rec)
    delete rest.id
    delete rest.type
    delete rest.component
    delete rest.children
    props = rest
  }

  const children = Array.isArray(rec.children)
    ? rec.children
        .map((child, idx) => normalizeA2UiTreeNode(child, `${id}_${idx}`, depth + 1))
        .filter((n): n is IntelligentUiNode => n !== null)
    : undefined

  return {
    id,
    type,
    props,
    ...(children && children.length > 0 ? { children } : {}),
  }
}

function normalizeA2UiAdjacencyList(
  components: unknown[],
  explicitRootId?: string,
): IntelligentUiNode | null {
  interface FlatEntry {
    id: string
    type: string
    props: Record<string, unknown>
    childIds: string[]
  }

  const table = new Map<string, FlatEntry>()
  const order: string[] = []
  const referenced = new Set<string>()

  components.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const rec = raw as Record<string, unknown>
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id : `comp_${idx + 1}`

    let type = ''
    let props: Record<string, unknown> = {}
    let childIds: string[] = []

    if (rec.component && typeof rec.component === 'object' && !Array.isArray(rec.component)) {
      const entries = Object.entries(rec.component as Record<string, unknown>)
      if (entries.length === 0) return
      const [compType, compBody] = entries[0]!
      type = compType
      const bodyObj =
        compBody && typeof compBody === 'object' && !Array.isArray(compBody)
          ? stripUnsafeKeys(compBody)
          : {}
      const cField = bodyObj.children
      if (Array.isArray(cField)) {
        childIds = cField.filter((x): x is string => typeof x === 'string')
        delete bodyObj.children
      } else if (cField && typeof cField === 'object' && Array.isArray((cField as Record<string, unknown>).explicitList)) {
        childIds = ((cField as Record<string, unknown>).explicitList as unknown[]).filter(
          (x): x is string => typeof x === 'string',
        )
        delete bodyObj.children
      }
      props = bodyObj
    } else if (typeof rec.type === 'string') {
      type = rec.type
      props =
        rec.props && typeof rec.props === 'object' && !Array.isArray(rec.props)
          ? stripUnsafeKeys(rec.props)
          : stripUnsafeKeys(rec)
      delete props.id
      delete props.type
      delete props.children
      if (Array.isArray(rec.children)) {
        childIds = rec.children.filter((x): x is string => typeof x === 'string')
      }
    }

    if (!type) return
    childIds.forEach((cid) => referenced.add(cid))
    table.set(id, { id, type, props, childIds })
    order.push(id)
  })

  if (order.length === 0) return null

  const rootId =
    (explicitRootId && table.has(explicitRootId) ? explicitRootId : undefined) ??
    (table.has('root') ? 'root' : undefined) ??
    order.find((id) => !referenced.has(id)) ??
    order[0]!

  const build = (id: string, visited: Set<string>, depth: number): IntelligentUiNode | null => {
    if (depth > 20 || visited.has(id)) return null
    const entry = table.get(id)
    if (!entry) return null
    const nextVisited = new Set(visited)
    nextVisited.add(id)
    const children = entry.childIds
      .map((cid) => build(cid, nextVisited, depth + 1))
      .filter((n): n is IntelligentUiNode => n !== null)
    return {
      id: entry.id,
      type: entry.type,
      props: entry.props,
      ...(children.length > 0 ? { children } : {}),
    }
  }

  return build(rootId, new Set(), 0)
}

export function parseA2UiJson(
  input: string | Record<string, unknown>,
  options: ParseIntelligentUiOptions = {},
): IntelligentUiSpec {
  const streaming = Boolean(options.streaming)
  const rawString = typeof input === 'string' ? input : JSON.stringify(input)
  const fallbackSpecId = options.specId ?? `a2ui-${simpleHash(rawString.slice(0, 128))}`

  let parsed: unknown
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (!trimmed) {
      return { id: fallbackSpecId, protocol: 'a2ui', root: null, streaming }
    }
    try {
      parsed = JSON.parse(trimmed)
    } catch (err) {
      if (streaming) {
        return { id: fallbackSpecId, protocol: 'a2ui', root: null, streaming: true }
      }
      return {
        id: fallbackSpecId,
        protocol: 'a2ui',
        root: null,
        streaming: false,
        errors: [err instanceof Error ? `Invalid A2UI JSON: ${err.message}` : 'Invalid A2UI JSON'],
      }
    }
  } else {
    parsed = input
  }

  if (Array.isArray(parsed)) {
    const children = parsed
      .map((item, idx) => normalizeA2UiTreeNode(item, `node_${idx + 1}`))
      .filter((n): n is IntelligentUiNode => n !== null)
    if (children.length === 0) {
      return {
        id: fallbackSpecId,
        protocol: 'a2ui',
        root: null,
        streaming,
        errors: streaming ? undefined : ['A2UI array contained no valid component nodes'],
      }
    }
    const root: IntelligentUiNode =
      children.length === 1
        ? children[0]!
        : { id: 'root', type: 'Stack', props: { direction: 'vertical', gap: 'md' }, children }
    return { id: fallbackSpecId, protocol: 'a2ui', root, streaming }
  }

  if (!parsed || typeof parsed !== 'object') {
    return {
      id: fallbackSpecId,
      protocol: 'a2ui',
      root: null,
      streaming,
      errors: streaming ? undefined : ['A2UI payload must be a JSON object or array'],
    }
  }

  const obj = parsed as Record<string, unknown>
  const specId =
    (typeof obj.specId === 'string' && obj.specId.trim()) ||
    (typeof obj.id === 'string' && obj.id.trim() && !obj.type && !obj.component ? obj.id : '') ||
    fallbackSpecId
  const version = typeof obj.version === 'string' ? obj.version : undefined

  // Case 1: Google A2UI surfaceUpdate envelope
  if (obj.surfaceUpdate && typeof obj.surfaceUpdate === 'object' && !Array.isArray(obj.surfaceUpdate)) {
    const surface = obj.surfaceUpdate as Record<string, unknown>
    const components = Array.isArray(surface.components) ? surface.components : []
    const rootId = typeof surface.rootId === 'string' ? surface.rootId : undefined
    const root = normalizeA2UiAdjacencyList(components, rootId)
    return {
      id: (typeof surface.surfaceId === 'string' && surface.surfaceId.trim()) || specId,
      protocol: 'a2ui',
      version,
      root,
      streaming,
      ...(root || streaming ? {} : { errors: ['A2UI surfaceUpdate contained no valid components'] }),
    }
  }

  // Case 2: Flat adjacency list { components: [...] }
  if (Array.isArray(obj.components)) {
    const rootId = typeof obj.rootId === 'string' ? obj.rootId : undefined
    const root = normalizeA2UiAdjacencyList(obj.components, rootId)
    return {
      id: specId,
      protocol: 'a2ui',
      version,
      root,
      streaming,
      ...(root || streaming ? {} : { errors: ['A2UI components array contained no valid nodes'] }),
    }
  }

  // Case 3: Envelope with { root: {...} }
  if (obj.root && typeof obj.root === 'object') {
    const root = normalizeA2UiTreeNode(obj.root, 'root')
    return {
      id: specId,
      protocol: 'a2ui',
      version,
      root,
      streaming,
      ...(root || streaming ? {} : { errors: ['A2UI root node is invalid'] }),
    }
  }

  // Case 4: Envelope with { nodes: [...] }
  if (Array.isArray(obj.nodes) && !obj.type && !obj.component && !obj.boardId) {
    const children = obj.nodes
      .map((item, idx) => normalizeA2UiTreeNode(item, `node_${idx + 1}`))
      .filter((n): n is IntelligentUiNode => n !== null)
    const root: IntelligentUiNode | null =
      children.length === 0
        ? null
        : children.length === 1
          ? children[0]!
          : { id: 'root', type: 'Stack', props: { direction: 'vertical', gap: 'md' }, children }
    return {
      id: specId,
      protocol: 'a2ui',
      version,
      root,
      streaming,
      ...(root || streaming ? {} : { errors: ['A2UI nodes array contained no valid components'] }),
    }
  }

  // Case 5: Direct component node
  const root = normalizeA2UiTreeNode(obj, 'root')
  return {
    id: specId,
    protocol: 'a2ui',
    version,
    root,
    streaming,
    ...(root || streaming ? {} : { errors: ['Unrecognized A2UI component structure'] }),
  }
}

// ---------------------------------------------------------------------------
// Auto-detecting Dual Parser & Incremental Stream Accumulator
// ---------------------------------------------------------------------------

export function parseIntelligentUi(
  input: string | Record<string, unknown>,
  options: ParseIntelligentUiOptions = {},
): IntelligentUiSpec {
  if (typeof input !== 'string') {
    return parseA2UiJson(input, options)
  }
  const trimmed = input.trim()
  const protocol: IntelligentUiProtocol =
    options.protocol ?? (trimmed.startsWith('{') || trimmed.startsWith('[') ? 'a2ui' : 'openui')
  return protocol === 'a2ui'
    ? parseA2UiJson(input, options)
    : parseOpenUiLang(input, options)
}

export function createOpenUiStreamAccumulator(
  specId = 'stream-ui',
  protocol: IntelligentUiProtocol = 'openui',
): OpenUiStreamState {
  return {
    specId,
    protocol,
    buffer: '',
    spec: { id: specId, protocol, root: null, streaming: true },
    done: false,
  }
}

export function applyUiSpecDelta(
  state: OpenUiStreamState,
  delta: string,
  options: { done?: boolean; protocol?: IntelligentUiProtocol } = {},
): OpenUiStreamState {
  const protocol = options.protocol ?? state.protocol
  const done = Boolean(options.done)
  const buffer = state.buffer + delta
  const spec = parseIntelligentUi(buffer, {
    specId: state.specId,
    protocol,
    streaming: !done,
  })
  return {
    specId: state.specId,
    protocol,
    buffer,
    spec,
    done,
  }
}

// ---------------------------------------------------------------------------
// Markdown Segment Extractor (`splitIntelligentUiSegments`)
// ---------------------------------------------------------------------------

const UI_FENCE_LANGUAGES: Record<string, IntelligentUiProtocol> = {
  openui: 'openui',
  'openui-lang': 'openui',
  a2ui: 'a2ui',
  'a2ui+json': 'a2ui',
}

export interface SplitIntelligentUiOptions {
  streaming?: boolean
  specIdPrefix?: string
}

/**
 * Split assistant/companion markdown into alternating markdown prose and
 * Intelligent UI segments (`openui` / `a2ui` fenced blocks).
 *
 * Normal code fences (ts, json, mermaid, diff, etc.) remain untouched in
 * markdown segments so `MarkdownRender.vue` handles them identically to before.
 */
export function splitIntelligentUiSegments(
  markdown: string,
  options: SplitIntelligentUiOptions = {},
): IntelligentUiSegment[] {
  if (!markdown) return []
  const isStreamActive = Boolean(options.streaming)
  const prefix = options.specIdPrefix ?? 'iui'

  const lines = markdown.split(/\r?\n/)
  const segments: IntelligentUiSegment[] = []
  let mdBuffer: string[] = []
  let segIndex = 0

  const flushMarkdown = () => {
    if (mdBuffer.length === 0) return
    const content = mdBuffer.join('\n')
    mdBuffer = []
    if (content.trim().length === 0 && segments.length === 0) return
    if (content.length > 0) {
      segIndex += 1
      segments.push({
        kind: 'markdown',
        id: `${prefix}-md-${segIndex}`,
        content,
      })
    }
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const openMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line)

    if (!openMatch) {
      mdBuffer.push(line)
      i += 1
      continue
    }

    const fenceMarker = openMatch[1]!
    const fenceChar = fenceMarker[0]!
    const fenceLen = fenceMarker.length
    const infoToken = (openMatch[2] ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? ''
    const uiProtocol = UI_FENCE_LANGUAGES[infoToken]

    if (!uiProtocol) {
      // Non-UI code fence: copy verbatim into markdown buffer until matching close fence
      mdBuffer.push(line)
      i += 1
      while (i < lines.length) {
        const inner = lines[i]!
        mdBuffer.push(inner)
        i += 1
        const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(inner)
        if (closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLen) {
          break
        }
      }
      continue
    }

    // Found an Intelligent UI fence (```openui or ```a2ui)
    flushMarkdown()
    const bodyLines: string[] = []
    let closed = false
    i += 1
    while (i < lines.length) {
      const inner = lines[i]!
      const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(inner)
      if (closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLen) {
        closed = true
        i += 1
        break
      }
      bodyLines.push(inner)
      i += 1
    }

    const raw = bodyLines.join('\n')
    segIndex += 1
    const segId = `${prefix}-ui-${segIndex}`
    const blockStreaming = !closed && isStreamActive
    const spec = parseIntelligentUi(raw, {
      specId: segId,
      protocol: uiProtocol,
      streaming: blockStreaming,
    })

    const error =
      !blockStreaming && spec.errors && spec.errors.length > 0 ? spec.errors[0] : undefined

    segments.push({
      kind: 'ui',
      id: segId,
      protocol: uiProtocol,
      spec,
      raw,
      streaming: blockStreaming,
      ...(error ? { error } : {}),
    })
  }

  flushMarkdown()
  return segments
}
