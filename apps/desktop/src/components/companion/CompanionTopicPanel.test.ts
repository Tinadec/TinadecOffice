// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CompanionTopicPanel from './CompanionTopicPanel.vue'
import { companionTopicApi, type CompanionTopicConversation, type CompanionTopicMessage } from '@/lib/companionTopicApi'
import type { CompanionSummary } from '@/lib/companionApi'
import zhCN from '@/locales/zh-CN'

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    parse: vi.fn(async () => true),
    render: vi.fn(async () => ({ svg: '<svg></svg>' })),
  },
}))

vi.mock('pele/lazy', () => ({
  renderAsync: vi.fn(async () => ({ svg: '<svg></svg>', width: 10, height: 10 })),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

const BOT_A: CompanionSummary = {
  id: 'bot-a',
  name: 'Luna',
  tagline: 'Research partner',
  avatar: 'vector:fox:indigo',
  role: 'autonomous',
  status: 'active',
  autonomy_enabled: true,
  autonomy_paused: false,
  model_purpose: 'chat',
  current_activity: 'idle',
  revision: 1,
  created_at: '2026-12-06T00:00:00Z',
  updated_at: '2026-12-06T00:00:00Z',
} as CompanionSummary

const ROOT_MSG: CompanionTopicMessage = {
  id: 'msg-root',
  conversation_id: 'conv-main',
  seq: 1,
  author_kind: 'user',
  author_companion_id: null,
  author_name: 'You',
  body: 'Let us isolate the API migration discussion here.',
  addressed_to: [],
  created_at: '2026-12-06T01:00:00.000Z',
}

const TOPIC_CONV: CompanionTopicConversation = {
  id: 'topic-1',
  kind: 'topic',
  title: 'API Migration',
  origin: 'user',
  parent_conversation_id: 'conv-main',
  root_message_id: 'msg-root',
  autonomy_paused: false,
  can_open: true,
  members: [],
  message_count: 1,
  turn_budget: 5,
  reply_count: 1,
  participant_companions: [{ companion_id: 'bot-a', name: 'Luna', avatar: 'vector:fox:indigo' }],
  last_reply_preview: 'Starting analysis in this topic.',
  last_reply_at: '2026-12-06T01:02:00.000Z',
  root_message: ROOT_MSG,
}

const TOPIC_REPLY: CompanionTopicMessage = {
  id: 'tmsg-1',
  conversation_id: 'topic-1',
  seq: 1,
  author_kind: 'companion',
  author_companion_id: 'bot-a',
  author_name: 'Luna',
  body: 'Starting analysis in this topic.',
  addressed_to: [],
  created_at: '2026-12-06T01:02:00.000Z',
}

function mountPanel(overrides: Record<string, unknown> = {}) {
  const i18n = createI18n({
    legacy: false,
    locale: 'zh-CN',
    messages: { 'zh-CN': zhCN },
  })
  return mount(CompanionTopicPanel, {
    props: {
      topic: {
        topicId: 'topic-1',
        parentConversationId: 'conv-main',
        rootMessageId: 'msg-root',
        title: 'API Migration',
        rootMessage: ROOT_MSG,
      },
      mode: 'drawer',
      layout: 'bubble',
      companion: BOT_A,
      companions: [BOT_A],
      mentionCandidates: [{ id: BOT_A.id, name: BOT_A.name, avatar: BOT_A.avatar }],
      ...overrides,
    } as never,
    global: { plugins: [i18n] },
  })
}

beforeEach(() => {
  vi.spyOn(companionTopicApi, 'getTopic').mockResolvedValue(TOPIC_CONV)
  vi.spyOn(companionTopicApi, 'listTopicMessages').mockResolvedValue([TOPIC_REPLY])
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('CompanionTopicPanel', () => {
  it('loads topic root anchor and replies, and switches controls between drawer and focus modes', async () => {
    const wrapper = mountPanel({ mode: 'drawer', layout: 'bubble' })
    await flushPromises()

    expect(wrapper.get('[data-testid="topic-panel-title"]').text()).toBe('API Migration')
    expect(wrapper.get('[data-testid="topic-root-anchor"]').text()).toContain('isolate the API migration')
    expect(wrapper.findAll('[data-testid="companion-message-row"]')).toHaveLength(2) // root anchor + 1 reply

    // Drawer header has expand-focus and close buttons
    await wrapper.get('[data-testid="topic-expand-focus-btn"]').trigger('click')
    expect(wrapper.emitted('expand-focus')).toHaveLength(1)

    await wrapper.get('[data-testid="topic-close-btn"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)

    // Switch to focus mode
    await wrapper.setProps({ mode: 'focus', layout: 'compact' })
    expect(wrapper.find('[data-testid="topic-back-main-btn"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="topic-dock-right-btn"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="topic-layout-toggle"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="companion-message-stream"]').attributes('data-chat-style')).toBe('compact')

    await wrapper.get('[data-testid="topic-dock-right-btn"]').trigger('click')
    expect(wrapper.emitted('dock-right')).toHaveLength(1)

    await wrapper.get('[data-testid="topic-layout-toggle"]').trigger('click')
    expect(wrapper.emitted('toggle-layout')).toHaveLength(1)

    wrapper.unmount()
  })

  it('sends topic reply via CompanionComposer with also_send_to_main toggle and emits summary + mirrored message', async () => {
    const mirroredMsg: CompanionTopicMessage = {
      id: 'parent-mirror-1',
      conversation_id: 'conv-main',
      seq: 5,
      author_kind: 'user',
      author_companion_id: null,
      author_name: 'You',
      body: 'Decision finalized',
      addressed_to: [],
      source_topic_id: 'topic-1',
      source_topic_title: 'API Migration',
      created_at: '2026-12-06T01:05:00.000Z',
    }
    const sendSpy = vi.spyOn(companionTopicApi, 'sendTopicMessage').mockResolvedValue({
      message: {
        id: 'tmsg-2',
        conversation_id: 'topic-1',
        seq: 2,
        author_kind: 'user',
        author_companion_id: null,
        author_name: 'You',
        body: 'Decision finalized',
        addressed_to: [],
        also_sent_to_main: true,
        mirrored_parent_message_id: 'parent-mirror-1',
        created_at: '2026-12-06T01:05:00.000Z',
      },
      runs: [],
      skipped_runs: [],
      duplicate: false,
      mirrored_message: mirroredMsg,
      topic_summary: {
        topic_id: 'topic-1',
        parent_conversation_id: 'conv-main',
        root_message_id: 'msg-root',
        topic_title: 'API Migration',
        reply_count: 2,
        participant_companions: [{ companion_id: 'bot-a', name: 'Luna', avatar: 'vector:fox:indigo' }],
        last_reply_preview: 'Decision finalized',
        last_reply_at: '2026-12-06T01:05:00.000Z',
      },
    })

    const wrapper = mountPanel()
    await flushPromises()

    const mirrorCheckbox = wrapper.get<HTMLInputElement>('[data-testid="topic-also-send-main"]')
    await mirrorCheckbox.setValue(true)

    const textarea = wrapper.get<HTMLTextAreaElement>('textarea')
    await textarea.setValue('Decision finalized')
    await textarea.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy.mock.calls[0]![0]).toBe('topic-1')
    expect(sendSpy.mock.calls[0]![1]).toMatchObject({
      body: 'Decision finalized',
      also_send_to_main: true,
    })

    // Checkbox resets after mirrored send
    expect(mirrorCheckbox.element.checked).toBe(false)
    expect(wrapper.emitted('topic-updated')?.[0]?.[0]).toMatchObject({
      topic_id: 'topic-1',
      reply_count: 2,
    })
    expect(wrapper.emitted('mirrored-message')?.[0]?.[0]).toMatchObject({
      id: 'parent-mirror-1',
      source_topic_id: 'topic-1',
    })

    wrapper.unmount()
  })

  it('allows renaming a topic inline via updateTopicTitle', async () => {
    const updateSpy = vi.spyOn(companionTopicApi, 'updateTopicTitle').mockResolvedValue({
      ...TOPIC_CONV,
      title: 'API v2 Cutover',
    })

    const wrapper = mountPanel()
    await flushPromises()

    await wrapper.get('[data-testid="topic-edit-title-btn"]').trigger('click')
    const input = wrapper.get<HTMLInputElement>('[data-testid="topic-title-input"]')
    await input.setValue('API v2 Cutover')
    await wrapper.get('.topic-title-editor').trigger('submit')
    await flushPromises()

    expect(updateSpy).toHaveBeenCalledWith('topic-1', 'API v2 Cutover')
    expect(wrapper.get('[data-testid="topic-panel-title"]').text()).toBe('API v2 Cutover')
    expect(wrapper.emitted('topic-updated')?.[0]?.[0]).toMatchObject({
      topic_id: 'topic-1',
      topic_title: 'API v2 Cutover',
    })

    wrapper.unmount()
  })
})
