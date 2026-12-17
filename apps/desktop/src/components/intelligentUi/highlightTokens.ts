/**
 * Pure token parser over `@/lib/highlight`'s `highlightCode` output.
 *
 * Converts highlight.js `<span class="hljs-...">` fragments into plain
 * `{ text, className }` token arrays so Vue templates render syntax
 * highlighting using text interpolation (`{{ token.text }}`) with ZERO `v-html`.
 */
import { highlightCode } from '@/lib/highlight'

export interface HighlightToken {
  text: string
  className: string
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

export function tokenizeHighlightedLine(line: string, language: string | null): HighlightToken[] {
  const html = highlightCode(line, language)
  const tokens: HighlightToken[] = []
  const classStack: string[] = []
  const tagRegex = /<span\s+class="([^"]+)">|<\/span>/g

  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = tagRegex.exec(html)) !== null) {
    if (match.index > lastIndex) {
      const chunk = decodeHtmlEntities(html.slice(lastIndex, match.index))
      if (chunk) {
        tokens.push({
          text: chunk,
          className: classStack.join(' '),
        })
      }
    }
    if (match[1] !== undefined) {
      // Only permit hljs-* token classes
      const safeClasses = match[1]
        .split(/\s+/)
        .filter((cls) => /^hljs[a-z0-9_-]*$/i.test(cls))
        .join(' ')
      classStack.push(safeClasses)
    } else {
      classStack.pop()
    }
    lastIndex = tagRegex.lastIndex
  }

  if (lastIndex < html.length) {
    const tail = decodeHtmlEntities(html.slice(lastIndex))
    if (tail) {
      tokens.push({
        text: tail,
        className: classStack.join(' '),
      })
    }
  }

  if (tokens.length === 0) {
    tokens.push({ text: line || ' ', className: '' })
  }
  return tokens
}
