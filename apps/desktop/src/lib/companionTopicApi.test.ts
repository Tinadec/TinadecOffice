// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COMPANION_TOPIC_UPDATED_EVENT,
  type CompanionEventNotice,
} from '@/events/companionEventTypes'
import {
  applyTopicSummaryToMessage,
  applyTopicUpdatedNoticeToMessages,
  companionTopicApi,
  extractMirroredTopicRef,
  extractTopicSummary,
  type CompanionTopicMessage,
  type CompanionTopicUpdatedNotice,
} from './companionTopicApi'
import { applyLiveStreamNotice, liveTopicSummaries, resetCompanionStore } from './companionStore'

const fetchSpy = vi.fn()

beforeEach(() => {
  vi.stubGlobal('fetch', fetchSpy)
  fetchSpy.mockReset()
  resetCompanionStore()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('companionTopicApi', () => {
  it('calls topic endpoints with expected paths, methods, payloads, and Idempotency-Key', async () => {
    fetchSpy.mockImplementation(async () => mockJsonResponse({ ok: true }))

    await companionTopicApi.listTopics('conv-1', 20)
    expect(fetchSpy.mock.calls[0]?.[0]).toContain('/api/v1/companion-conversations/conv-1/topics?limit=20')

    await companionTopicApi.ensureTopicFromMessage('conv-1', 'msg-1', { title: 'Topic A' })
    expect(fetchSpy.mock.calls[1]?.[0]).toContain('/api/v1/companion-conversations/conv-1/messages/msg-1/topic')
    expect(fetchSpy.mock.calls[1]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ title: 'Topic A' }),
    })

    await companionTopicApi.startTopic('conv-1', { title: 'Sprint', body: 'Kickoff' }, 'idem-1')
    expect(fetchSpy.mock.calls[2]?.[0]).toContain('/api/v1/companion-conversations/conv-1/topics')
    const startInit = fetchSpy.mock.calls[2]?.[1] as RequestInit
    expect(startInit.method).toBe('POST')
    expect(new Headers(startInit.headers).get('Idempotency-Key')).toBe('idem-1')
    expect(startInit.body).toBe(JSON.stringify({ title: 'Sprint', body: 'Kickoff' }))

    await companionTopicApi.updateTopicTitle('topic-1', 'Renamed')
    expect(fetchSpy.mock.calls[3]?.[0]).toContain('/api/v1/companion-conversations/topic-1')
    expect(fetchSpy.mock.calls[3]?.[1]).toMatchObject({
      method: 'PATCH',
      body: JSON.stringify({ title: 'Renamed' }),
    })

    await companionTopicApi.sendTopicMessage('topic-1', { body: 'Mirror me', also_send_to_main: true }, 'idem-2')
    expect(fetchSpy.mock.calls[4]?.[0]).toContain('/api/v1/companion-conversations/topic-1/messages')
    const sendInit = fetchSpy.mock.calls[4]?.[1] as RequestInit
    expect(new Headers(sendInit.headers).get('Idempotency-Key')).toBe('idem-2')
    expect(sendInit.body).toBe(JSON.stringify({ body: 'Mirror me', also_send_to_main: true }))
  })

  it('extracts and applies topic summaries and mirrored refs cleanly', () => {
    const baseMsg: CompanionTopicMessage = {
      id: 'msg-1',
      conversation_id: 'conv-1',
      seq: 1,
      author_kind: 'user',
      author_companion_id: null,
      author_name: '用户',
      body: 'Original message',
      addressed_to: [],
      created_at: '2026-12-06T01:00:00Z',
    }
    expect(extractTopicSummary(baseMsg)).toBeNull()
    expect(extractMirroredTopicRef(baseMsg)).toBeNull()

    const withSummary = applyTopicSummaryToMessage(baseMsg, {
      topic_id: 'topic-1',
      topic_title: 'Auth Fix',
      reply_count: 2,
      participant_companions: [{ companion_id: 'bot-1', name: 'Nova', avatar: 'vector:fox:amber' }],
      last_reply_preview: 'Fixed!',
      last_reply_at: '2026-12-06T01:05:00Z',
    })
    expect(extractTopicSummary(withSummary)).toEqual({
      topic_id: 'topic-1',
      parent_conversation_id: 'conv-1',
      root_message_id: 'msg-1',
      topic_title: 'Auth Fix',
      reply_count: 2,
      participant_companions: [{ companion_id: 'bot-1', name: 'Nova', avatar: 'vector:fox:amber' }],
      last_reply_preview: 'Fixed!',
      last_reply_at: '2026-12-06T01:05:00Z',
    })

    const notice: CompanionTopicUpdatedNotice = {
      parentConversationId: 'conv-1',
      rootMessageId: 'msg-1',
      topicId: 'topic-1',
      topicTitle: 'Auth Fix',
      replyCount: 3,
      participantCompanions: [{ companion_id: 'bot-1', name: 'Nova', avatar: 'vector:fox:amber' }],
      lastReplyPreview: 'All green',
      lastReplyAt: '2026-12-06T01:08:00Z',
      mirroredMessageId: null,
    }
    const updatedList = applyTopicUpdatedNoticeToMessages([withSummary], notice)
    expect(updatedList[0]?.reply_count).toBe(3)
    expect(updatedList[0]?.last_reply_preview).toBe('All green')

    const mirroredMsg: CompanionTopicMessage = {
      ...baseMsg,
      id: 'msg-2',
      source_topic_id: 'topic-1',
      source_topic_title: 'Auth Fix',
      source_topic_message_id: 'tmsg-9',
    }
    expect(extractMirroredTopicRef(mirroredMsg)).toEqual({
      topicId: 'topic-1',
      title: 'Auth Fix',
      sourceTopicMessageId: 'tmsg-9',
    })
  })

  it('stores live companion.topic_updated notices in companionStore', () => {
    const notice: CompanionEventNotice = {
      type: COMPANION_TOPIC_UPDATED_EVENT,
      seq: 0,
      kind: null,
      companionId: null,
      conversationId: 'topic-1',
      runId: null,
      topicUpdated: {
        parentConversationId: 'conv-1',
        rootMessageId: 'msg-1',
        topicId: 'topic-1',
        topicTitle: 'DB Migration',
        replyCount: 4,
        participantCompanions: [{ companion_id: 'bot-1', name: 'Nova', avatar: null }],
        lastReplyPreview: 'Schema updated',
        lastReplyAt: '2026-12-06T01:12:00Z',
        mirroredMessageId: null,
      },
    }

    const inMemoryOnly = applyLiveStreamNotice(notice)
    expect(inMemoryOnly).toBe(true)
    expect(liveTopicSummaries.value['msg-1']?.replyCount).toBe(4)
    expect(liveTopicSummaries.value['msg-1']?.lastReplyPreview).toBe('Schema updated')
  })
})
