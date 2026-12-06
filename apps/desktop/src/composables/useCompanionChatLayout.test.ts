// @vitest-environment happy-dom
import { ref } from 'vue'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  COMPACT_GROUP_WINDOW_MS,
  canGroupCompanionMessages,
  companionChatLayoutStorageKey,
  defaultCompanionChatLayout,
  isCompanionChatLayout,
  messageAlignment,
  resetCompanionChatLayoutCache,
  useCompanionChatLayout,
} from './useCompanionChatLayout'
import {
  resetCompanionTopicView,
  useCompanionTopicView,
} from './useCompanionTopicView'
import type { CompanionMessage } from '@/lib/companionApi'

function makeMsg(overrides: Partial<CompanionMessage> = {}): CompanionMessage {
  return {
    id: overrides.id ?? 'msg-1',
    conversation_id: overrides.conversation_id ?? 'conv-1',
    seq: overrides.seq ?? 1,
    author_kind: overrides.author_kind ?? 'companion',
    author_companion_id: overrides.author_companion_id ?? 'bot-a',
    author_name: overrides.author_name ?? 'Alpha',
    body: overrides.body ?? 'hello',
    addressed_to: overrides.addressed_to ?? [],
    created_at: overrides.created_at ?? '2026-12-06T01:00:00.000Z',
    ...overrides,
  }
}

beforeEach(() => {
  window.localStorage.clear()
  resetCompanionChatLayoutCache()
  resetCompanionTopicView()
})

describe('useCompanionChatLayout', () => {
  it('defaults DM (private) to bubble and Group (group) to compact', () => {
    expect(defaultCompanionChatLayout('private')).toBe('bubble')
    expect(defaultCompanionChatLayout('group')).toBe('compact')
    expect(defaultCompanionChatLayout(undefined)).toBe('bubble')

    const dm = useCompanionChatLayout('conv-dm-1', 'private')
    const grp = useCompanionChatLayout('conv-grp-1', 'group')

    expect(dm.layout.value).toBe('bubble')
    expect(dm.isBubble.value).toBe(true)
    expect(grp.layout.value).toBe('compact')
    expect(grp.isCompact.value).toBe(true)
  })

  it('persists independent overrides per conversation across cache resets', () => {
    const convId = ref('conv-dm-alpha')
    const convKind = ref<'private' | 'group'>('private')
    const state = useCompanionChatLayout(convId, convKind)

    expect(state.layout.value).toBe('bubble')
    state.toggleLayout()
    expect(state.layout.value).toBe('compact')
    expect(window.localStorage.getItem(companionChatLayoutStorageKey('conv-dm-alpha'))).toBe('compact')

    // Switch to a group chat (default compact) and override it to bubble independently.
    convId.value = 'conv-grp-beta'
    convKind.value = 'group'
    expect(state.layout.value).toBe('compact')
    state.toggleLayout()
    expect(state.layout.value).toBe('bubble')
    expect(window.localStorage.getItem(companionChatLayoutStorageKey('conv-grp-beta'))).toBe('bubble')

    // Simulate reload by clearing in-memory cache and re-creating composable.
    resetCompanionChatLayoutCache()
    const reloadedDm = useCompanionChatLayout('conv-dm-alpha', 'private')
    const reloadedGrp = useCompanionChatLayout('conv-grp-beta', 'group')
    expect(reloadedDm.layout.value).toBe('compact')
    expect(reloadedGrp.layout.value).toBe('bubble')
  })

  it('safely falls back to conversation default when persisted localStorage value is corrupted', () => {
    window.localStorage.setItem(companionChatLayoutStorageKey('conv-dm-corrupt'), 'neon_broken')
    window.localStorage.setItem(companionChatLayoutStorageKey('conv-grp-corrupt'), 'invalid_mode')

    const dm = useCompanionChatLayout('conv-dm-corrupt', 'private')
    const grp = useCompanionChatLayout('conv-grp-corrupt', 'group')

    expect(isCompanionChatLayout('neon_broken')).toBe(false)
    expect(dm.layout.value).toBe('bubble')
    expect(grp.layout.value).toBe('compact')
  })

  it('supports resetting an override back to the conversation default', () => {
    const dm = useCompanionChatLayout('conv-dm-reset', 'private')
    dm.setLayout('compact')
    expect(dm.layout.value).toBe('compact')
    expect(dm.hasOverride.value).toBe(true)

    dm.resetLayout()
    expect(dm.layout.value).toBe('bubble')
    expect(dm.hasOverride.value).toBe(false)
    expect(window.localStorage.getItem(companionChatLayoutStorageKey('conv-dm-reset'))).toBeNull()
  })
})

describe('canGroupCompanionMessages & messageAlignment', () => {
  const baseMs = Date.parse('2026-12-06T01:00:00.000Z')

  it('never groups messages in bubble mode', () => {
    const m1 = makeMsg({ id: 'm1', created_at: new Date(baseMs).toISOString() })
    const m2 = makeMsg({ id: 'm2', created_at: new Date(baseMs + 5_000).toISOString() })
    expect(canGroupCompanionMessages(m1, m2, 'bubble')).toBe(false)
  })

  it('enforces exact 5-minute (300,000ms) boundary for compact grouping', () => {
    const m1 = makeMsg({ id: 'm1', created_at: new Date(baseMs).toISOString() })
    const mUnder = makeMsg({ id: 'm2', created_at: new Date(baseMs + COMPACT_GROUP_WINDOW_MS - 1).toISOString() })
    const mExact = makeMsg({ id: 'm3', created_at: new Date(baseMs + COMPACT_GROUP_WINDOW_MS).toISOString() })
    const mOver = makeMsg({ id: 'm4', created_at: new Date(baseMs + COMPACT_GROUP_WINDOW_MS + 1).toISOString() })

    expect(canGroupCompanionMessages(m1, mUnder, 'compact')).toBe(true)
    expect(canGroupCompanionMessages(m1, mExact, 'compact')).toBe(true)
    expect(canGroupCompanionMessages(m1, mOver, 'compact')).toBe(false)
  })

  it('never merges different author_companion_id even with identical display name', () => {
    const bot1 = makeMsg({ id: 'm1', author_companion_id: 'bot-1', author_name: 'SameName', created_at: new Date(baseMs).toISOString() })
    const bot2 = makeMsg({ id: 'm2', author_companion_id: 'bot-2', author_name: 'SameName', created_at: new Date(baseMs + 3_000).toISOString() })
    expect(canGroupCompanionMessages(bot1, bot2, 'compact')).toBe(false)
  })

  it('breaks grouping on system messages, topic summaries, topic titles, or work session cards', () => {
    const sys = makeMsg({ id: 'sys', author_kind: 'system', author_companion_id: null, created_at: new Date(baseMs).toISOString() })
    const m1 = makeMsg({ id: 'm1', created_at: new Date(baseMs + 1_000).toISOString() })
    const m2 = makeMsg({ id: 'm2', created_at: new Date(baseMs + 2_000).toISOString() })

    expect(canGroupCompanionMessages(sys, m1, 'compact')).toBe(false)
    expect(canGroupCompanionMessages(m1, sys, 'compact')).toBe(false)
    expect(canGroupCompanionMessages(m1, m2, 'compact', { hasTopicSummary: true })).toBe(false)
    expect(canGroupCompanionMessages(m1, m2, 'compact', undefined, { hasTopicTitle: true })).toBe(false)
    expect(canGroupCompanionMessages(m1, m2, 'compact', { hasWorkSessions: true })).toBe(false)
  })

  it('computes alignment correctly for bubble vs compact layouts', () => {
    const userMsg = makeMsg({ author_kind: 'user', author_companion_id: null })
    const botMsg = makeMsg({ author_kind: 'companion', author_companion_id: 'bot-a' })
    const sysMsg = makeMsg({ author_kind: 'system', author_companion_id: null })

    expect(messageAlignment(userMsg, 'bubble')).toBe('end')
    expect(messageAlignment(botMsg, 'bubble')).toBe('start')
    expect(messageAlignment(sysMsg, 'bubble')).toBe('center')

    expect(messageAlignment(userMsg, 'compact')).toBe('start')
    expect(messageAlignment(botMsg, 'compact')).toBe('start')
    expect(messageAlignment(sysMsg, 'compact')).toBe('center')
  })
})

describe('useCompanionTopicView', () => {
  it('transitions cleanly between closed, drawer, and focus modes', () => {
    const topicView = useCompanionTopicView()
    expect(topicView.viewMode.value).toBe('closed')
    expect(topicView.isOpen.value).toBe(false)

    topicView.openDrawer({
      topicId: 'topic-1',
      parentConversationId: 'conv-1',
      rootMessageId: 'msg-1',
      title: 'Architecture Discussion',
    })
    expect(topicView.isDrawerOpen.value).toBe(true)
    expect(topicView.isFocusOpen.value).toBe(false)

    topicView.expandToFocus()
    expect(topicView.isFocusOpen.value).toBe(true)
    expect(topicView.isDrawerOpen.value).toBe(false)

    topicView.dockToRight()
    expect(topicView.isDrawerOpen.value).toBe(true)

    topicView.close()
    expect(topicView.isOpen.value).toBe(false)
    expect(topicView.activeTopic.value).toBeNull()
  })
})
