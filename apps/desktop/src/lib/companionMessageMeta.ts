import type {
  CompanionConnectedWorkSession,
  CompanionMessage,
  CompanionSummary,
} from '@/lib/companionApi'
import {
  extractMirroredTopicRef as extractApiMirroredTopicRef,
  extractTopicSummary as extractApiTopicSummary,
  type CompanionTopicMessage,
  type CompanionTopicParticipantDto,
  type CompanionTopicSummaryDto,
} from '@/lib/companionTopicApi'
import {
  getWorkSessionById,
  liveWorkSessions,
  type CompanionLiveToolCall,
} from '@/lib/companionStore'
import type {
  CompanionTopicParticipant,
  CompanionTopicSummaryView,
} from '@/composables/useCompanionTopicView'
import type { CompanionMirroredTopicRef } from '@/components/companion/CompanionMessageItem.vue'

export const WORK_SESSION_TOOL_NAMES = new Set([
  'companion_create_session',
  'companion_dispatch',
  'companion_steer_run',
  'companion_cancel_run',
  'companion_read_run',
  'companion_session_detail',
  'companion_side_question',
  'companion_list_approvals',
])

export interface ParsedWorkSessionHint {
  sessionId: string
  runId: string | null
  title: string | null
  status: string | null
}

export function extractWorkSessionHints(text: string | null | undefined): ParsedWorkSessionHint[] {
  if (!text) return []
  const hints: ParsedWorkSessionHint[] = []
  const seen = new Set<string>()
  const idPatterns = [
    /["']?\bsession_id["']?\s*[=:]\s*["']?([0-9a-fA-F-]{8,64}|[A-Za-z0-9_-]{6,64})["']?/g,
    /["']?\bsessionId["']?\s*[=:]\s*["']?([0-9a-fA-F-]{8,64}|[A-Za-z0-9_-]{6,64})["']?/g,
  ]
  const runMatch = text.match(/["']?\brun_id["']?\s*[=:]\s*["']?([0-9a-fA-F-]{8,64}|[A-Za-z0-9_-]{6,64})["']?/)
    ?? text.match(/["']?\brunId["']?\s*[=:]\s*["']?([0-9a-fA-F-]{8,64}|[A-Za-z0-9_-]{6,64})["']?/)
  const titleMatch = text.match(/会话「([^」]+)」/)
    ?? text.match(/"(?:session_title|title)"\s*:\s*"([^"]+)"/)
  let inferredStatus: string | null = null
  if (text.includes('浏览器人工接管') || text.includes('browser_handoff')) inferredStatus = 'browser_handoff'
  else if (text.includes('待审批') || text.includes('awaiting_approval')) inferredStatus = 'awaiting_approval'
  else if (text.includes('执行失败') || text.includes('回流 · 失败')) inferredStatus = 'failed'
  else if (text.includes('已完成')) inferredStatus = 'completed'

  for (const pattern of idPatterns) {
    for (const match of text.matchAll(pattern)) {
      const sessionId = match[1]?.trim()
      if (!sessionId || seen.has(sessionId)) continue
      seen.add(sessionId)
      hints.push({
        sessionId,
        runId: runMatch?.[1]?.trim() ?? null,
        title: titleMatch?.[1]?.trim() ?? null,
        status: inferredStatus,
      })
    }
  }
  return hints
}

export function resolveWorkSessionCard(
  sessionId: string,
  fallbackTitle: string,
  fallback?: {
    runId?: string | null
    title?: string | null
    status?: string | null
    projectName?: string | null
    modeName?: string | null
    summary?: string | null
  },
): CompanionConnectedWorkSession {
  const cached = liveWorkSessions.value[sessionId] ?? getWorkSessionById(sessionId)
  if (cached) return cached
  return {
    session_id: sessionId,
    title: fallback?.title || fallbackTitle,
    project_id: null,
    project_name: fallback?.projectName ?? null,
    mode_name: fallback?.modeName ?? null,
    latest_run_id: fallback?.runId ?? null,
    latest_run_status: fallback?.status ?? 'running',
    latest_run_summary: fallback?.summary ?? null,
    plan_summary: null,
    plan_progress: null,
    pending_approvals: [],
  }
}

export function extractToolCallWorkSessions(
  toolCalls: readonly CompanionLiveToolCall[],
  fallbackTitle: string,
): CompanionConnectedWorkSession[] {
  const seen = new Set<string>()
  const cards: CompanionConnectedWorkSession[] = []
  for (const call of toolCalls) {
    if (!WORK_SESSION_TOOL_NAMES.has(call.toolName)) continue
    const hints = [
      ...extractWorkSessionHints(call.resultPreview),
      ...extractWorkSessionHints(call.argumentsPreview),
    ]
    for (const hint of hints) {
      if (seen.has(hint.sessionId)) continue
      seen.add(hint.sessionId)
      cards.push(resolveWorkSessionCard(hint.sessionId, fallbackTitle, {
        runId: hint.runId,
        title: hint.title,
        status: hint.status ?? (call.status === 'failed' ? 'failed' : 'running'),
      }))
    }
  }
  return cards
}

export function buildMessageWorkSessionMap(
  messages: readonly CompanionMessage[],
  fallbackTitle: string,
): Record<string, CompanionConnectedWorkSession[]> {
  const latestMsgBySession = new Map<string, { msgId: string; hint: ParsedWorkSessionHint }>()
  for (const msg of messages) {
    if (msg.author_kind !== 'system' && msg.author_kind !== 'companion') continue
    for (const hint of extractWorkSessionHints(msg.body)) {
      latestMsgBySession.set(hint.sessionId, { msgId: msg.id, hint })
    }
  }
  const byMsg: Record<string, CompanionConnectedWorkSession[]> = {}
  for (const { msgId, hint } of latestMsgBySession.values()) {
    const card = resolveWorkSessionCard(hint.sessionId, fallbackTitle, {
      runId: hint.runId,
      title: hint.title,
      status: hint.status,
    })
    ;(byMsg[msgId] ??= []).push(card)
  }
  return byMsg
}

function mapParticipantsFromDto(
  participants: readonly CompanionTopicParticipantDto[],
  companionsById: ReadonlyMap<string, CompanionSummary>,
  rootAuthorKind?: string,
  userLabel = 'You',
): CompanionTopicParticipant[] {
  const result: CompanionTopicParticipant[] = []
  const seen = new Set<string>()
  for (const p of participants) {
    if (!p.companion_id || seen.has(`companion:${p.companion_id}`)) continue
    seen.add(`companion:${p.companion_id}`)
    const known = companionsById.get(p.companion_id)
    result.push({
      kind: 'companion',
      companionId: p.companion_id,
      name: p.name || known?.name || p.companion_id,
      avatar: p.avatar ?? known?.avatar ?? null,
    })
  }
  if (rootAuthorKind === 'user' && !seen.has('user')) {
    result.unshift({ kind: 'user', name: userLabel })
  }
  return result
}

export function topicSummaryDtoToView(
  dto: CompanionTopicSummaryDto,
  companionsById: ReadonlyMap<string, CompanionSummary>,
  options?: { parentConversationId?: string | null; rootMessageId?: string; rootAuthorKind?: string; userLabel?: string },
): CompanionTopicSummaryView {
  return {
    topicId: dto.topic_id,
    parentConversationId: dto.parent_conversation_id ?? options?.parentConversationId ?? null,
    rootMessageId: dto.root_message_id ?? options?.rootMessageId ?? '',
    title: dto.topic_title ?? null,
    replyCount: dto.reply_count ?? 0,
    participants: mapParticipantsFromDto(
      dto.participant_companions ?? [],
      companionsById,
      options?.rootAuthorKind,
      options?.userLabel,
    ),
    lastReplyPreview: dto.last_reply_preview ?? null,
    lastReplyAt: dto.last_reply_at ?? null,
  }
}

/**
 * Extracts normalized topic summary metadata attached to a parent conversation message.
 * Delegates directly to `companionTopicApi.ts`'s `extractTopicSummary` contract.
 */
export function extractMessageTopicSummary(
  msg: CompanionMessage | CompanionTopicMessage,
  companionsById: ReadonlyMap<string, CompanionSummary>,
  userLabel: string,
): CompanionTopicSummaryView | null {
  const dto = extractApiTopicSummary(msg)
  if (!dto) return null
  return topicSummaryDtoToView(dto, companionsById, {
    parentConversationId: msg.conversation_id,
    rootMessageId: msg.id,
    rootAuthorKind: msg.author_kind,
    userLabel,
  })
}

/**
 * Extracts a topic back-link when a message was mirrored to the parent main conversation
 * via `also_send_to_main`.
 */
export function extractMirroredTopicRef(
  msg: CompanionMessage | CompanionTopicMessage,
): CompanionMirroredTopicRef | null {
  const src = extractApiMirroredTopicRef(msg)
  if (!src) return null
  return {
    topicId: src.topicId,
    title: src.title,
    rootMessageId: null,
  }
}

/** Format a quoted snippet suitable for inserting into the composer. */
export function formatQuotedMessage(authorName: string, body: string): string {
  const trimmed = body.trim()
  if (!trimmed) return ''
  const firstLines = trimmed.split(/\r?\n/).slice(0, 3).map((line) => `> ${line}`).join('\n')
  return `> **${authorName}**:\n${firstLines}\n\n`
}
