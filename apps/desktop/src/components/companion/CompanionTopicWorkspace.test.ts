// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import CompanionThreadWorkspace from './CompanionThreadWorkspace.vue'
import CompanionCenterPage from '@/pages/CompanionCenterPage.vue'
import { resetCompanionChatLayoutCache } from '@/composables/useCompanionChatLayout'
import {
  openCompanionTopicDrawer,
  resetCompanionTopicView,
  useCompanionTopicView,
} from '@/composables/useCompanionTopicView'
import { __resetNotificationsForTests } from '@/composables/useNotifications'
import { __resetPanelStylesForTests } from '@/composables/usePanelStyles'
import {
  companions,
  conversations,
  resetCompanionStore,
  selectedCompanionId,
  selectedConversationId,
} from '@/lib/companionStore'
import {
  companionApi,
  type CompanionConversation,
  type CompanionSummary,
} from '@/lib/companionApi'
import {
  companionTopicApi,
  type CompanionTopicConversation,
  type CompanionTopicMessage,
} from '@/lib/companionTopicApi'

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

const wrappers: VueWrapper[] = []

function track<T extends VueWrapper>(w: T): T {
  wrappers.push(w)
  return w
}

function makeI18n() {
  return createI18n({
    legacy: false,
    locale: 'zh-CN',
    fallbackLocale: 'en',
    messages: { 'zh-CN': zhCN, en },
  })
}

const botAlice: CompanionSummary = {
  id: 'bot-alice',
  name: 'Alice',
  tagline: 'Code helper',
  avatar: 'vector:fox:indigo',
  role: 'autonomous',
  status: 'active',
  revision: 1,
  autonomy_enabled: true,
  autonomy_paused: false,
  current_activity: 'idle',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
} as CompanionSummary

const botBob: CompanionSummary = {
  ...botAlice,
  id: 'bot-bob',
  name: 'Bob',
  avatar: 'vector:cat:emerald',
}

const dmConv: CompanionConversation = {
  id: 'conv-dm-1',
  kind: 'private',
  title: null,
  origin: 'user',
  autonomy_paused: false,
  can_open: true,
  message_count: 1,
  turn_budget: 20,
  members: [
    { id: 'm1', member_kind: 'user', companion_id: null, name: 'You', display_name: 'You', status: 'active', joined_at: '2026-01-01T00:00:00Z' },
    { id: 'm2', member_kind: 'companion', companion_id: 'bot-alice', name: 'Alice', display_name: 'Alice', status: 'active', joined_at: '2026-01-01T00:00:00Z' },
  ],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const groupConv: CompanionConversation = {
  ...dmConv,
  id: 'conv-grp-1',
  kind: 'group',
  title: 'Design Team',
  members: [
    { id: 'gm1', member_kind: 'user', companion_id: null, name: 'You', display_name: 'You', status: 'active', joined_at: '2026-01-01T00:00:00Z' },
    { id: 'gm2', member_kind: 'companion', companion_id: 'bot-alice', name: 'Alice', display_name: 'Alice', status: 'active', joined_at: '2026-01-01T00:00:00Z' },
    { id: 'gm3', member_kind: 'companion', companion_id: 'bot-bob', name: 'Bob', display_name: 'Bob', status: 'active', joined_at: '2026-01-01T00:00:00Z' },
  ],
}

const initialMsg: CompanionTopicMessage = {
  id: 'msg-1',
  conversation_id: 'conv-dm-1',
  seq: 1,
  author_kind: 'companion',
  author_companion_id: 'bot-alice',
  author_name: 'Alice',
  body: 'Let us discuss the release plan.',
  addressed_to: [],
  created_at: '2026-01-01T09:00:00Z',
}

beforeEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
  resetCompanionChatLayoutCache()
  resetCompanionTopicView()
  resetCompanionStore()
  __resetNotificationsForTests()
  __resetPanelStylesForTests()
  if (typeof HTMLElement !== 'undefined' && !('hidePopover' in HTMLElement.prototype)) {
    Object.defineProperty(HTMLElement.prototype, 'hidePopover', {
      configurable: true,
      value: vi.fn(),
    })
  }
  companions.value = [botAlice, botBob]
  conversations.value = [dmConv, groupConv]
  vi.spyOn(companionApi, 'ensurePrivateConversation').mockResolvedValue(dmConv)
  vi.spyOn(companionApi, 'getConversation').mockImplementation(async (id) =>
    id === 'conv-grp-1' ? groupConv : dmConv,
  )
  vi.spyOn(companionApi, 'listMessages').mockResolvedValue([initialMsg])
  vi.spyOn(companionApi, 'listMandates').mockResolvedValue([])
  vi.spyOn(companionApi, 'listRecruitments').mockResolvedValue([])
  vi.spyOn(companionApi, 'listConversationRecruitmentEvents').mockResolvedValue([])
  vi.spyOn(companionApi, 'listWorkSessions').mockResolvedValue([])
  vi.spyOn(companionApi, 'listCompanions').mockResolvedValue([botAlice, botBob])
  vi.spyOn(companionApi, 'listActivity').mockResolvedValue([])
  vi.spyOn(companionApi, 'listAllConversations').mockResolvedValue([dmConv, groupConv])
  vi.spyOn(companionApi, 'listConnectionsOverview').mockResolvedValue([])
  vi.spyOn(companionApi, 'getSettings').mockResolvedValue({
    main_companion_id: 'bot-alice',
    max_bot_hop_depth: 3,
  } as Awaited<ReturnType<typeof companionApi.getSettings>>)
  vi.spyOn(companionApi, 'listCompanionAvatars').mockResolvedValue([])
})

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  resetCompanionTopicView()
  resetCompanionChatLayoutCache()
  resetCompanionStore()
  window.localStorage.clear()
})

describe('CompanionThreadWorkspace dual layout & Feishu-style topics', () => {
  it('defaults DM to bubble and Group to compact, and toggles independently', async () => {
    const wrapper = track(mount(CompanionThreadWorkspace, {
      props: { companion: botAlice, conversationId: null },
      global: {
        plugins: [makeI18n()],
        stubs: { Teleport: true, CompanionWorkSessionCard: true },
      },
    }))
    await flushPromises()

    expect(wrapper.get('[data-testid="companion-message-stream"]').attributes('data-chat-style')).toBe('bubble')
    await wrapper.get('[data-testid="companion-chat-layout-toggle"]').trigger('click')
    expect(wrapper.get('[data-testid="companion-message-stream"]').attributes('data-chat-style')).toBe('compact')

    // Switch to Group conversation (defaults to compact independently)
    await wrapper.setProps({ conversationId: 'conv-grp-1' })
    await flushPromises()
    expect(wrapper.get('[data-testid="companion-message-stream"]').attributes('data-chat-style')).toBe('compact')

    await wrapper.get('[data-testid="companion-chat-layout-toggle"]').trigger('click')
    expect(wrapper.get('[data-testid="companion-message-stream"]').attributes('data-chat-style')).toBe('bubble')
  })

  it('upgrades a message into a topic root on "Reply in topic" and opens the right topic drawer', async () => {
    const upgradedRoot: CompanionTopicMessage = {
      ...initialMsg,
      topic_id: 'topic-from-msg',
      topic_title: null,
      reply_count: 0,
      participant_companions: [{ companion_id: 'bot-alice', name: 'Alice', avatar: 'vector:fox:indigo' }],
      last_reply_preview: null,
      last_reply_at: null,
    }
    const ensureSpy = vi.spyOn(companionTopicApi, 'ensureTopicFromMessage').mockResolvedValue({
      topic: {
        id: 'topic-from-msg',
        kind: 'topic',
        title: null,
        origin: 'user',
        parent_conversation_id: 'conv-dm-1',
        root_message_id: 'msg-1',
        autonomy_paused: false,
        can_open: true,
        members: [],
        message_count: 0,
        turn_budget: 20,
        reply_count: 0,
        participant_companions: [],
        last_reply_preview: null,
        last_reply_at: null,
      },
      root_message: upgradedRoot,
      created: true,
    })

    const wrapper = track(mount(CompanionThreadWorkspace, {
      props: { companion: botAlice, conversationId: null },
      global: {
        plugins: [makeI18n()],
        stubs: { Teleport: true, CompanionWorkSessionCard: true },
      },
    }))
    await flushPromises()

    await wrapper.get('[data-testid="msg-action-reply-topic"]').trigger('click')
    await flushPromises()

    expect(ensureSpy).toHaveBeenCalledWith('conv-dm-1', 'msg-1')
    expect(wrapper.find('[data-testid="companion-topic-summary-bar"]').exists()).toBe(true)

    const topicView = useCompanionTopicView()
    expect(topicView.isDrawerOpen.value).toBe(true)
    expect(topicView.activeTopic.value?.topicId).toBe('topic-from-msg')
  })

  it('starts an explicit named topic from the composer toolbar and renders titled topic card', async () => {
    const startSpy = vi.spyOn(companionTopicApi, 'startTopic').mockResolvedValue({
      topic: {
        id: 'topic-named-1',
        kind: 'topic',
        title: 'Release Checklist',
        origin: 'user',
        parent_conversation_id: 'conv-dm-1',
        root_message_id: 'msg-root-new',
        autonomy_paused: false,
        can_open: true,
        members: [],
        message_count: 0,
        turn_budget: 20,
        reply_count: 0,
        participant_companions: [],
        last_reply_preview: null,
        last_reply_at: null,
      },
      root_message: {
        id: 'msg-root-new',
        conversation_id: 'conv-dm-1',
        seq: 2,
        author_kind: 'user',
        author_companion_id: null,
        author_name: 'You',
        body: 'Track all launch blockers here.',
        addressed_to: [],
        topic_id: 'topic-named-1',
        topic_title: 'Release Checklist',
        reply_count: 0,
        participant_companions: [],
        created_at: '2026-01-01T09:10:00Z',
      },
      runs: [],
      skipped_runs: [],
      duplicate: false,
    })

    const wrapper = track(mount(CompanionThreadWorkspace, {
      props: { companion: botAlice, conversationId: null },
      global: {
        plugins: [makeI18n()],
        stubs: { Teleport: true, CompanionWorkSessionCard: true },
      },
    }))
    await flushPromises()

    await wrapper.get('[data-testid="companion-start-topic-toggle"]').trigger('click')
    const titleInput = wrapper.get<HTMLInputElement>('[data-testid="companion-new-topic-title"]')
    await titleInput.setValue('Release Checklist')

    const textarea = wrapper.get<HTMLTextAreaElement>('[data-testid="companion-composer-input"]')
    await textarea.setValue('Track all launch blockers here.')
    await textarea.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(startSpy).toHaveBeenCalledTimes(1)
    expect(startSpy.mock.calls[0]![1]).toMatchObject({
      title: 'Release Checklist',
      body: 'Track all launch blockers here.',
    })
    expect(wrapper.get('[data-testid="msg-topic-title"]').text()).toContain('Release Checklist')
    expect(useCompanionTopicView().isDrawerOpen.value).toBe(true)
  })
})

describe('CompanionCenterPage right-drawer & center-focus topic layout switching', () => {
  it('replaces RightDock with TopicPanel in drawer mode, expands to center focus while restoring RightDock, and closes cleanly', async () => {
    const topicConv: CompanionTopicConversation = {
      id: 'topic-99',
      kind: 'topic',
      title: 'Deep Dive',
      origin: 'user',
      parent_conversation_id: 'conv-dm-1',
      root_message_id: 'msg-1',
      autonomy_paused: false,
      can_open: true,
      members: [],
      message_count: 0,
      turn_budget: 20,
      reply_count: 0,
      participant_companions: [],
      last_reply_preview: null,
      last_reply_at: null,
      root_message: initialMsg,
    }
    vi.spyOn(companionTopicApi, 'getTopic').mockResolvedValue(topicConv)
    vi.spyOn(companionTopicApi, 'listTopicMessages').mockResolvedValue([])

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/space', component: { template: '<div />' } },
        { path: '/settings', component: { template: '<div />' } },
        { path: '/companion-center', component: { template: '<div />' } },
      ],
    })
    await router.push('/companion-center')
    await router.isReady()

    selectedCompanionId.value = 'bot-alice'
    selectedConversationId.value = 'conv-dm-1'

    const wrapper = track(mount(CompanionCenterPage, {
      attachTo: document.body,
      global: {
        plugins: [makeI18n(), router],
        stubs: {
          AppHeader: true,
          BrandLogo: true,
          TinadecCalligraphy: true,
          PersonalAvatar: true,
          CompanionThreadWorkspace: {
            template: '<div data-testid="stub-thread-workspace" />',
          },
          CompanionRightDock: {
            template: '<aside data-testid="stub-right-dock" />',
          },
          CompanionProfileStudio: true,
          CompanionDenvBridgePanel: true,
          CompanionBusinessCardPopover: true,
        },
      },
    }))
    await flushPromises()

    const body = wrapper.get('.companion-center-body')
    const mainSlot = () => wrapper.get('[data-testid="companion-main-thread-slot"]')
    const dockSlot = () => wrapper.get('[data-testid="companion-right-dock-slot"]')

    expect(body.attributes('data-topic-mode')).toBe('closed')
    expect(mainSlot().isVisible()).toBe(true)
    expect(dockSlot().isVisible()).toBe(true)
    expect(wrapper.find('[data-testid="companion-topic-panel"]').exists()).toBe(false)

    // Open topic in right drawer -> replaces RightDock (never 4 columns!)
    openCompanionTopicDrawer({
      topicId: 'topic-99',
      parentConversationId: 'conv-dm-1',
      parentConversationKind: 'private',
      rootMessageId: 'msg-1',
      title: 'Deep Dive',
      rootMessage: initialMsg,
    })
    await flushPromises()

    expect(body.attributes('data-topic-mode')).toBe('drawer')
    expect(mainSlot().isVisible()).toBe(true)
    expect(dockSlot().isVisible()).toBe(false)
    expect(wrapper.get('[data-testid="companion-topic-panel"]').attributes('data-mode')).toBe('drawer')

    // Click "放大到中间聚焦" -> center full-width focus, RightDock restored on right!
    await wrapper.get('[data-testid="topic-expand-focus-btn"]').trigger('click')
    await flushPromises()

    expect(body.attributes('data-topic-mode')).toBe('focus')
    expect(mainSlot().isVisible()).toBe(false)
    expect(dockSlot().isVisible()).toBe(true)
    expect(wrapper.get('[data-testid="companion-topic-panel"]').attributes('data-mode')).toBe('focus')

    // Click "收回到右侧" -> back to drawer mode
    await wrapper.get('[data-testid="topic-dock-right-btn"]').trigger('click')
    await flushPromises()
    expect(body.attributes('data-topic-mode')).toBe('drawer')
    expect(dockSlot().isVisible()).toBe(false)

    // Click close -> restores main workspace + RightDock
    await wrapper.get('[data-testid="topic-close-btn"]').trigger('click')
    await flushPromises()
    expect(body.attributes('data-topic-mode')).toBe('closed')
    expect(mainSlot().isVisible()).toBe(true)
    expect(dockSlot().isVisible()).toBe(true)
  })
})
