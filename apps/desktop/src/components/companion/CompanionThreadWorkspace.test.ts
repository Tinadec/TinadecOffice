// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import { __resetNotificationsForTests } from '@/composables/useNotifications'
import { ApiError } from '@/lib/apiError'
import {
  companions,
  resetCompanionStore,
  stageCues,
  streamingTurns,
} from '@/lib/companionStore'
import {
  companionApi,
  type CompanionConversation,
  type CompanionMessage,
  type CompanionSummary,
} from '@/lib/companionApi'
import CompanionThreadWorkspace from './CompanionThreadWorkspace.vue'

vi.mock('@/components/ui', () => ({
  UiButton: defineComponent({
    name: 'UiButton',
    props: { disabled: Boolean },
    emits: ['click'],
    setup(props, { slots, attrs, emit }) {
      return () =>
        h(
          'button',
          {
            ...attrs,
            type: (attrs.type as string) || 'button',
            disabled: props.disabled,
            onClick: (e: MouseEvent) => emit('click', e),
          },
          slots.default?.(),
        )
    },
  }),
}))

const wrappers: VueWrapper[] = []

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
  id: 'bot-bob',
  name: 'Bob',
  tagline: 'QA reviewer',
  avatar: 'vector:cat:emerald',
  role: 'autonomous',
  status: 'active',
  revision: 1,
  autonomy_enabled: true,
  autonomy_paused: false,
  current_activity: 'idle',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
} as CompanionSummary

const dmConversation: CompanionConversation = {
  id: 'conv-dm-1',
  kind: 'private',
  title: null,
  origin: 'user',
  autonomy_paused: false,
  can_open: true,
  message_count: 2,
  turn_budget: 20,
  members: [
    { id: 'm1', member_kind: 'user', companion_id: null, display_name: 'User', name: 'User', status: 'active', joined_at: '2026-01-01T00:00:00Z' },
    { id: 'm2', member_kind: 'companion', companion_id: 'bot-alice', display_name: 'Alice', name: 'Alice', status: 'active', joined_at: '2026-01-01T00:00:00Z' },
  ],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const groupConversation: CompanionConversation = {
  id: 'conv-group-1',
  kind: 'group',
  title: 'Dev Squad',
  origin: 'user',
  autonomy_paused: false,
  can_open: true,
  message_count: 2,
  turn_budget: 20,
  members: [
    { id: 'gm1', member_kind: 'user', companion_id: null, display_name: 'User', name: 'User', status: 'active', joined_at: '2026-01-01T00:00:00Z' },
    { id: 'gm2', member_kind: 'companion', companion_id: 'bot-alice', display_name: 'Alice', name: 'Alice', status: 'active', joined_at: '2026-01-01T00:00:00Z' },
    { id: 'gm3', member_kind: 'companion', companion_id: 'bot-bob', display_name: 'Bob', name: 'Bob', status: 'active', joined_at: '2026-01-01T00:00:00Z' },
  ],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const sampleMessages: CompanionMessage[] = [
  {
    id: 'msg-1',
    conversation_id: 'conv-dm-1',
    seq: 1,
    author_kind: 'user',
    author_companion_id: null,
    author_name: 'You',
    body: 'Hi Alice!',
    addressed_to: [],
    created_at: '2026-01-01T09:00:00Z',
  } as CompanionMessage,
  {
    id: 'msg-2',
    conversation_id: 'conv-dm-1',
    seq: 2,
    author_kind: 'companion',
    author_companion_id: 'bot-alice',
    author_name: 'Alice',
    body: 'Hello! How can I help?',
    addressed_to: [],
    created_at: '2026-01-01T09:00:05Z',
  } as CompanionMessage,
]

function mountWorkspace(props: { companion: CompanionSummary | null; conversationId: string | null }) {
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    messages: { en, 'zh-CN': zhCN },
  })
  const wrapper = mount(CompanionThreadWorkspace, {
    attachTo: document.body,
    props,
    global: {
      plugins: [i18n],
      stubs: {
        Teleport: true,
        CompanionWorkSessionCard: true,
      },
    },
  })
  wrappers.push(wrapper)
  return wrapper
}

beforeEach(() => {
  vi.restoreAllMocks()
  __resetNotificationsForTests()
  resetCompanionStore()
  companions.value = [botAlice, botBob]
  vi.spyOn(companionApi, 'ensurePrivateConversation').mockResolvedValue(dmConversation)
  vi.spyOn(companionApi, 'getConversation').mockImplementation(async (id) =>
    id === 'conv-dm-1' ? dmConversation : groupConversation,
  )
  vi.spyOn(companionApi, 'listMessages').mockResolvedValue(sampleMessages)
  vi.spyOn(companionApi, 'listMandates').mockResolvedValue([])
  vi.spyOn(companionApi, 'listRecruitments').mockResolvedValue([])
  vi.spyOn(companionApi, 'listConversationRecruitmentEvents').mockResolvedValue([])
  vi.spyOn(companionApi, 'listWorkSessions').mockResolvedValue([])
})

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  resetCompanionStore()
  __resetNotificationsForTests()
  document.body.innerHTML = ''
})

describe('CompanionThreadWorkspace avatars & composer integration', () => {
  it('renders CompanionAvatar in header & bot messages and PersonalAvatar on user messages', async () => {
    const wrapper = mountWorkspace({ companion: botAlice, conversationId: null })
    await flushPromises()

    expect(wrapper.find('[data-testid="thread-header-avatar"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="companion-message-user-avatar"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="companion-message-bot-avatar"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="companion-composer"]').exists()).toBe(true)
    // DM does not show group @Bot trigger
    expect(wrapper.find('[data-testid="companion-mention-trigger"]').exists()).toBe(false)
  })

  it('shows stacked header avatars, @Bot mention picker, and sends addressed_to in group chat', async () => {
    const sendSpy = vi.spyOn(companionApi, 'sendMessage').mockResolvedValue({
      message: {
        id: 'msg-3',
        conversation_id: 'conv-group-1',
        seq: 3,
        author_kind: 'user',
        author_companion_id: null,
        author_name: 'You',
        body: '@Bob please check',
        addressed_to: ['bot-bob'],
        created_at: '2026-01-01T09:05:00Z',
      } as CompanionMessage,
      runs: [],
      skipped_runs: [],
      duplicate: false,
    })

    const wrapper = mountWorkspace({ companion: botAlice, conversationId: 'conv-group-1' })
    await flushPromises()

    expect(wrapper.find('[data-testid="thread-header-avatar-cluster"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="thread-header-avatar"]')).toHaveLength(2)

    // Open @Bot picker from toolbar and pick Bob
    await wrapper.get('[data-testid="companion-mention-trigger"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="companion-mention-option-bot-bob"]').trigger('mousedown')
    await flushPromises()

    const textarea = wrapper.get('[data-testid="companion-composer-input"]')
    const el = textarea.element as HTMLTextAreaElement
    el.value = '@Bob please check'
    await textarea.trigger('input')
    await textarea.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy.mock.calls[0]?.[0]).toBe('conv-group-1')
    expect(sendSpy.mock.calls[0]?.[1]).toEqual({
      body: '@Bob please check',
      addressed_to: ['bot-bob'],
      channel_kind: 'desktop_chat',
    })
  })

  it('shows stop button while streaming turn is active and clears stream when stopped', async () => {
    const wrapper = mountWorkspace({ companion: botAlice, conversationId: null })
    await flushPromises()

    streamingTurns.value = {
      'run-1': {
        runId: 'run-1',
        companionId: 'bot-alice',
        conversationId: 'conv-dm-1',
        body: 'Working on it...',
        toolCalls: [],
      },
    }
    stageCues.value = {
      'bot-alice': { emotion: null, speaking: true, intensity: 1, gesture: null, updatedAt: Date.now() },
    }
    await flushPromises()

    expect(wrapper.find('[data-testid="companion-streaming-bubble"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="companion-streaming-bot-avatar"]').exists()).toBe(true)
    const stopBtn = wrapper.get('[data-testid="companion-composer-stop"]')

    await stopBtn.trigger('click')
    await flushPromises()

    expect(Object.keys(streamingTurns.value)).toHaveLength(0)
    expect(stageCues.value['bot-alice']?.speaking).toBe(false)
    expect(wrapper.emitted('stop')).toEqual([['conv-dm-1']])
  })

  it('renders autonomous recruitment cards (auto_notify + require_approval) wired to real undo/approve/reject endpoints and emits open-avatar on click', async () => {
    const appliedEvent = {
      id: 'rec-applied',
      kind: 'recruit' as const,
      status: 'applied' as const,
      actor_companion_id: 'bot-alice',
      actor_name: 'Alice',
      target_companion_id: 'bot-bob',
      target_name: 'Bob',
      target_avatar: 'vector:cat:emerald',
      role_summary: 'QA reviewer',
      rationale: 'Verify regressions',
      conversation_id: 'conv-dm-1',
      topic_id: null,
      message_id: null,
      run_id: null,
      draft_spec: null,
      can_undo: true,
      revision: 1,
      created_at: '2026-01-01T09:01:00Z',
      updated_at: '2026-01-01T09:01:00Z',
      decided_at: null,
    }
    const pendingEvent = {
      ...appliedEvent,
      id: 'rec-pending',
      status: 'pending_approval' as const,
      target_companion_id: null,
      target_name: 'SecOps',
      can_undo: false,
      revision: 2,
      created_at: '2026-01-01T09:02:00Z',
    }
    const listSpy = vi.spyOn(companionApi, 'listConversationRecruitmentEvents').mockResolvedValue([appliedEvent, pendingEvent])
    const undoSpy = vi.spyOn(companionApi, 'undoRecruitmentEvent').mockResolvedValue({
      ...appliedEvent,
      status: 'undone',
      can_undo: false,
      revision: 2,
    })
    const approveSpy = vi.spyOn(companionApi, 'approveRecruitmentEvent')
      .mockRejectedValueOnce(new ApiError('Revision conflict', 409, { code: 'recruitment_event_revision_conflict' }))
      .mockResolvedValueOnce({
        ...pendingEvent,
        status: 'approved',
        target_companion_id: 'bot-secops',
        can_undo: true,
        revision: 3,
      })

    const wrapper = mountWorkspace({ companion: botAlice, conversationId: null })
    await flushPromises()

    const appliedCard = wrapper.get('[data-testid="companion-recruitment-card-rec-applied"]')
    await appliedCard.get('[data-testid="recruitment-view-profile-btn"]').trigger('click')
    expect(wrapper.emitted('open-profile')?.[0]).toEqual(['bot-bob'])

    await appliedCard.get('[data-testid="recruitment-undo-btn"]').trigger('click')
    await flushPromises()
    expect(undoSpy).toHaveBeenCalledWith('rec-applied', { expected_revision: 1 })
    expect(wrapper.get('[data-testid="companion-recruitment-card-rec-applied"]').attributes('data-status')).toBe('undone')

    const pendingCard = wrapper.get('[data-testid="companion-recruitment-card-rec-pending"]')
    // First approve hits 409 -> automatically refreshes conversation recruitment events
    const callsBeforeConflict = listSpy.mock.calls.length
    await pendingCard.get('[data-testid="recruitment-approve-btn"]').trigger('click')
    await flushPromises()
    expect(approveSpy).toHaveBeenCalledWith('rec-pending', 2)
    expect(listSpy.mock.calls.length).toBeGreaterThan(callsBeforeConflict)

    // Retry approve succeeds and updates card live
    await wrapper.get('[data-testid="companion-recruitment-card-rec-pending"]').get('[data-testid="recruitment-approve-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="companion-recruitment-card-rec-pending"]').attributes('data-status')).toBe('approved')

    await wrapper.get('[data-testid="companion-message-bot-avatar-btn"]').trigger('click')
    expect(wrapper.emitted('open-avatar')?.[0]?.[0]).toMatchObject({ companionId: 'bot-alice' })
  })
})
