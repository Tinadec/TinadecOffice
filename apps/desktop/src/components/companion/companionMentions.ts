export interface CompanionMentionCandidate {
  id: string
  name: string
  avatar?: string | null
  tagline?: string | null
}

export interface BotMentionToken {
  /** Index of the `@` character in the draft text. */
  from: number
  /** Fragment typed after `@` up to the caret. */
  query: string
}

/**
 * Parse an active `@Bot` mention token ending at `caret`.
 * Only starts a mention at index 0 or after whitespace / opening punctuation, so
 * email addresses like `user@example.com` do not open the picker.
 */
export function parseBotMentionToken(text: string, caret: number): BotMentionToken | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length))
  const prefix = text.slice(0, safeCaret)
  const at = prefix.lastIndexOf('@')
  if (at < 0) return null
  if (at > 0 && !/[\s([（【]/.test(prefix[at - 1]!)) return null
  const fragment = prefix.slice(at + 1)
  if (/\s/.test(fragment)) return null
  return { from: at, query: fragment }
}

/**
 * Filter and rank companion mention candidates by prefix match, then substring match.
 */
export function filterMentionCandidates(
  candidates: readonly CompanionMentionCandidate[],
  query: string,
  limit = 8,
): CompanionMentionCandidate[] {
  const needle = query.trim().toLowerCase()
  const scored: Array<{ candidate: CompanionMentionCandidate; rank: number; order: number }> = []
  candidates.forEach((candidate, order) => {
    const name = candidate.name.toLowerCase()
    if (!needle) {
      scored.push({ candidate, rank: 2, order })
    } else if (name.startsWith(needle)) {
      scored.push({ candidate, rank: 0, order })
    } else if (name.includes(needle)) {
      scored.push({ candidate, rank: 1, order })
    }
  })
  return scored
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .slice(0, limit)
    .map((row) => row.candidate)
}

/**
 * Replace an active `@query` token with `@<name> ` (without adding a duplicate space
 * when whitespace already follows the caret).
 */
export function completeBotMention(
  text: string,
  caret: number,
  token: BotMentionToken,
  candidate: CompanionMentionCandidate,
): { text: string; caret: number } {
  const safeCaret = Math.max(0, Math.min(caret, text.length))
  const suffix = /\s/.test(text.slice(safeCaret, safeCaret + 1)) ? '' : ' '
  const inserted = `@${candidate.name}${suffix}`
  const next = text.slice(0, token.from) + inserted + text.slice(safeCaret)
  return { text: next, caret: token.from + inserted.length }
}

/**
 * Insert `@<name> ` directly at `caret` (used when selecting a bot from the toolbar picker).
 */
export function insertBotMentionAtCaret(
  text: string,
  caret: number,
  candidate: CompanionMentionCandidate,
): { text: string; caret: number } {
  const safeCaret = Math.max(0, Math.min(caret, text.length))
  const before = text.slice(0, safeCaret)
  const after = text.slice(safeCaret)
  const needsLeadingSpace = before.length > 0 && !/[\s([（【]$/.test(before)
  const needsTrailingSpace = !after.length || !/^\s/.test(after)
  const inserted = `${needsLeadingSpace ? ' ' : ''}@${candidate.name}${needsTrailingSpace ? ' ' : ''}`
  return {
    text: before + inserted + after,
    caret: before.length + inserted.length,
  }
}

/**
 * Resolve addressed companion IDs from exact `@name` tokens in `body`.
 * Checks longest names first (matching TinadecCore's `CompanionConversationService.ResolveMentions`)
 * so `@Alpha Bot` is not split into `@Alpha`.
 */
export function extractAddressedCompanionIds(
  body: string,
  candidates: readonly CompanionMentionCandidate[],
): string[] {
  if (!body || !candidates.length) return []
  const result: string[] = []
  const seen = new Set<string>()
  let remaining = body
  const ordered = [...candidates].sort((a, b) => b.name.length - a.name.length || a.id.localeCompare(b.id))
  for (const candidate of ordered) {
    if (!candidate.name || seen.has(candidate.id)) continue
    const token = `@${candidate.name}`
    if (!remaining.includes(token)) continue
    seen.add(candidate.id)
    result.push(candidate.id)
    remaining = remaining.split(token).join('')
  }
  return result
}
