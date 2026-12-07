import i18n from '@/i18n'
import {
  COMPANION_TOPIC_UPDATED_EVENT,
  type CompanionTopicParticipantNotice,
  type CompanionTopicUpdatedNotice,
} from '@/events/companionEventTypes'
import { ApiError, apiErrorMessage } from './apiError'
import { assertHostAccess } from './hostAccess'
import type {
  CompanionChannelKind,
  CompanionConversation,
  CompanionMessage,
  CompanionMessagePostInput,
  CompanionRun,
  CompanionSendMessageResult,
} from './companionApi'

export { COMPANION_TOPIC_UPDATED_EVENT }
export type { CompanionTopicParticipantNotice, CompanionTopicUpdatedNotice }

export interface CompanionTopicParticipantDto {
  companion_id: string
  name: string
  avatar: string | null
}

export interface CompanionTopicSummaryDto {
  topic_id: string
  parent_conversation_id?: string | null
  root_message_id?: string | null
  topic_title: string | null
  reply_count: number
  participant_companions: CompanionTopicParticipantDto[]
  last_reply_preview: string | null
  last_reply_at: string | null
}

export interface CompanionTopicMessage extends CompanionMessage {
  topic_id?: string | null
  topic_title?: string | null
  reply_count?: number
  participant_companions?: CompanionTopicParticipantDto[]
  last_reply_preview?: string | null
  last_reply_at?: string | null
  topic?: CompanionTopicSummaryDto | null
  source_topic_id?: string | null
  source_topic_title?: string | null
  source_topic_message_id?: string | null
  also_sent_to_main?: boolean
  mirrored_parent_message_id?: string | null
}

export interface CompanionTopicConversation extends Omit<CompanionConversation, 'kind'> {
  kind: 'topic' | 'private' | 'group'
  parent_conversation_id: string | null
  root_message_id: string | null
  reply_count: number
  participant_companions: CompanionTopicParticipantDto[]
  last_reply_preview: string | null
  last_reply_at: string | null
  root_message?: CompanionTopicMessage | null
}

export interface CompanionEnsureTopicInput {
  title?: string | null
}

export interface CompanionEnsureTopicResult {
  topic: CompanionTopicConversation
  root_message: CompanionTopicMessage
  created: boolean
}

export interface CompanionStartTopicInput {
  title?: string | null
  body: string
  addressed_to?: string[]
  channel_kind?: CompanionChannelKind
  idempotency_key?: string
}

export interface CompanionStartTopicResult {
  topic: CompanionTopicConversation
  root_message: CompanionTopicMessage
  runs: CompanionRun[]
  skipped_runs: Array<{ companion_id: string; reason: string }>
  duplicate: boolean
}

export interface CompanionTopicMessagePostInput extends CompanionMessagePostInput {
  also_send_to_main?: boolean
}

export interface CompanionTopicSendMessageResult extends Omit<CompanionSendMessageResult, 'message' | 'mirrored_message' | 'topic_summary'> {
  message: CompanionTopicMessage
  mirrored_message?: CompanionTopicMessage | null
  topic_summary?: CompanionTopicSummaryDto | null
}

export interface CompanionMirroredTopicSource {
  topicId: string
  title: string | null
  sourceTopicMessageId: string | null
}

const gatewayUrl = window.tinadec?.gatewayUrl?.() ?? 'http://127.0.0.1:48730'

function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  headers.set('accept', 'application/json')
  if (init?.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  await assertHostAccess(path, init?.signal ?? undefined)
  let response: Response
  try {
    response = await fetch(`${gatewayUrl}${path}`, { ...init, headers })
  } catch (error) {
    init?.signal?.throwIfAborted()
    if (error instanceof TypeError) {
      throw new ApiError(
        i18n.global.t('common.backendUnreachable', { origin: new URL(gatewayUrl).origin, reason: error.message }),
        0,
        { code: 'backend_network_unavailable', category: 'retryable', retryable: true, actions: ['retry'] },
      )
    }
    throw error
  }
  const text = await response.text()
  init?.signal?.throwIfAborted()
  let data: unknown = null
  if (text.length > 0) {
    try {
      data = JSON.parse(text)
    } catch {
      throw new Error(i18n.global.t('errors.invalidServerResponse', { text: text.substring(0, 200) }))
    }
  }
  if (!response.ok) throw new ApiError(apiErrorMessage(data, response.statusText), response.status, data)
  return data as T
}

export const companionTopicApi = {
  /** List all child topics belonging to a parent private or group conversation. */
  listTopics: (parentConversationId: string, limit?: number) =>
    request<CompanionTopicConversation[]>(
      `/api/v1/companion-conversations/${encodeURIComponent(parentConversationId)}/topics${query({ limit })}`,
    ),

  /** Read a single topic conversation (includes `root_message` and aggregated reply metadata). */
  getTopic: (topicId: string) =>
    request<CompanionTopicConversation>(
      `/api/v1/companion-conversations/${encodeURIComponent(topicId)}`,
    ),

  /** Flow (a): Idempotently create or open a topic anchored to an existing parent message. */
  ensureTopicFromMessage: (
    parentConversationId: string,
    rootMessageId: string,
    input?: CompanionEnsureTopicInput,
  ) =>
    request<CompanionEnsureTopicResult>(
      `/api/v1/companion-conversations/${encodeURIComponent(parentConversationId)}/messages/${encodeURIComponent(rootMessageId)}/topic`,
      {
        method: 'POST',
        body: JSON.stringify(input ?? {}),
      },
    ),

  /** Flow (b): Explicitly start a new topic directly in a parent conversation (creates root message + child topic + enqueues topic-scoped runs). */
  startTopic: (
    parentConversationId: string,
    input: CompanionStartTopicInput,
    idempotencyKey?: string,
  ) =>
    request<CompanionStartTopicResult>(
      `/api/v1/companion-conversations/${encodeURIComponent(parentConversationId)}/topics`,
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
        body: JSON.stringify(input),
      },
    ),

  /** Rename or clear the title of a topic conversation. */
  updateTopicTitle: (topicId: string, title: string | null) =>
    request<CompanionTopicConversation>(
      `/api/v1/companion-conversations/${encodeURIComponent(topicId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ title }),
      },
    ),

  /** List internal messages inside a topic conversation (strictly scoped to the topic). */
  listTopicMessages: (topicId: string, afterSeq?: number, limit?: number) =>
    request<CompanionTopicMessage[]>(
      `/api/v1/companion-conversations/${encodeURIComponent(topicId)}/messages${query({ after_seq: afterSeq, limit })}`,
    ),

  /** Flow (c): Send a message inside a topic conversation, optionally mirroring to the parent main stream via `also_send_to_main`. */
  sendTopicMessage: (
    topicId: string,
    input: CompanionTopicMessagePostInput,
    idempotencyKey?: string,
  ) =>
    request<CompanionTopicSendMessageResult>(
      `/api/v1/companion-conversations/${encodeURIComponent(topicId)}/messages`,
      {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
        body: JSON.stringify(input),
      },
    ),
}

export function extractTopicSummary(
  message: CompanionMessage | CompanionTopicMessage | null | undefined,
): CompanionTopicSummaryDto | null {
  if (!message) return null
  const candidate = message as CompanionTopicMessage
  if (candidate.topic && typeof candidate.topic.topic_id === 'string' && candidate.topic.topic_id.length > 0) {
    return {
      topic_id: candidate.topic.topic_id,
      parent_conversation_id: candidate.topic.parent_conversation_id ?? candidate.conversation_id,
      root_message_id: candidate.topic.root_message_id ?? candidate.id,
      topic_title: candidate.topic.topic_title ?? null,
      reply_count: typeof candidate.topic.reply_count === 'number' ? candidate.topic.reply_count : 0,
      participant_companions: Array.isArray(candidate.topic.participant_companions)
        ? candidate.topic.participant_companions
        : [],
      last_reply_preview: candidate.topic.last_reply_preview ?? null,
      last_reply_at: candidate.topic.last_reply_at ?? null,
    }
  }
  if (typeof candidate.topic_id === 'string' && candidate.topic_id.length > 0) {
    return {
      topic_id: candidate.topic_id,
      parent_conversation_id: candidate.conversation_id,
      root_message_id: candidate.id,
      topic_title: candidate.topic_title ?? null,
      reply_count: typeof candidate.reply_count === 'number' ? candidate.reply_count : 0,
      participant_companions: Array.isArray(candidate.participant_companions)
        ? candidate.participant_companions
        : [],
      last_reply_preview: candidate.last_reply_preview ?? null,
      last_reply_at: candidate.last_reply_at ?? null,
    }
  }
  return null
}

export function extractMirroredTopicRef(
  message: CompanionMessage | CompanionTopicMessage | null | undefined,
): CompanionMirroredTopicSource | null {
  if (!message) return null
  const candidate = message as CompanionTopicMessage
  if (typeof candidate.source_topic_id !== 'string' || candidate.source_topic_id.length === 0) {
    return null
  }
  return {
    topicId: candidate.source_topic_id,
    title: candidate.source_topic_title ?? null,
    sourceTopicMessageId: candidate.source_topic_message_id ?? null,
  }
}

export function applyTopicSummaryToMessage(
  message: CompanionTopicMessage,
  summary: CompanionTopicSummaryDto,
): CompanionTopicMessage {
  return {
    ...message,
    topic_id: summary.topic_id,
    topic_title: summary.topic_title,
    reply_count: summary.reply_count,
    participant_companions: summary.participant_companions,
    last_reply_preview: summary.last_reply_preview,
    last_reply_at: summary.last_reply_at,
    topic: {
      ...summary,
      parent_conversation_id: summary.parent_conversation_id ?? message.conversation_id,
      root_message_id: summary.root_message_id ?? message.id,
    },
  }
}

export function topicSummaryFromNotice(notice: CompanionTopicUpdatedNotice): CompanionTopicSummaryDto {
  return {
    topic_id: notice.topicId,
    parent_conversation_id: notice.parentConversationId,
    root_message_id: notice.rootMessageId,
    topic_title: notice.topicTitle,
    reply_count: notice.replyCount,
    participant_companions: notice.participantCompanions.map((p) => ({
      companion_id: p.companion_id,
      name: p.name,
      avatar: p.avatar,
    })),
    last_reply_preview: notice.lastReplyPreview,
    last_reply_at: notice.lastReplyAt,
  }
}

export function applyTopicUpdatedNoticeToMessages(
  messages: readonly CompanionTopicMessage[],
  notice: CompanionTopicUpdatedNotice,
): CompanionTopicMessage[] {
  const summary = topicSummaryFromNotice(notice)
  let changed = false
  const next = messages.map((msg) => {
    if (msg.id !== notice.rootMessageId) return msg
    changed = true
    return applyTopicSummaryToMessage(msg, summary)
  })
  return changed ? next : [...messages]
}
