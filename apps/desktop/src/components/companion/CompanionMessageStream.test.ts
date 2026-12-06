// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CompanionMessageStream from './CompanionMessageStream.vue'
import type { CompanionConnectedWorkSession, CompanionSummary } from '@/lib/companionApi'
import type { CompanionTopicMessage } from '@/lib/companionTopicApi'
import type { CompanionLiveTurn } from '@/lib/companionStore'
import zhCN from '@/locales/zh-CN'

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    parse: vi.fn(async () => true),
    render: vi.fn(async () => ({ svg: '<svg data-testid="diagram"></svg>' })),
  },
}))

vi.mock('pele/lazy', () => ({
  renderAsync: vi.fn(async () => ({
    svg: '<svg data-testid="diagram"></svg>',
    width: 10,
    height: 10,
  })),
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

const BOT_B: CompanionSummary = {
  ...BOT_A,
  id: 'bot-b',
  name: 'Atlas',
  avatar: 'vector:owl:emerald',
}

function makeMessage(overrides: Partial<CompanionTopicMessage> = {}): CompanionTopicMessage {
  return {
    id: overrides.id ?? 'msg-1',
    conversation_id: overrides.conversation_id ?? 'conv-1',
    seq: overrides.seq ?? 1,
    author_kind: overrides.author_kind ?? 'companion',
    author_companion_id: overrides.author_companion_id ?? 'bot-a',
    author_name: overrides.author_name ?? 'Luna',
    body: overrides.body ?? 'Hello **world**',
    addressed_to: overrides.addressed_to ?? [],
    created_at: overrides.created_at ?? '2026-12-06T01:00:00.000Z',
    ...overrides,
  }
}

function mountStream(props: Record<string, unknown>) {
  const i18n = createI18n({
    legacy: false,
    locale: 'zh-CN',
    messages: { 'zh-CN': zhCN },
  })
  return mount(CompanionMessageStream, {
    props: {
      messages: [],
      layout: 'bubble',
      companions: [BOT_A, BOT_B],
      activeCompanion: BOT_A,
      ...props,
    } as never,
    global: { plugins: [i18n] },
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('CompanionMessageStream', () => {
  it('renders Markdown body, PersonalAvatar on user messages, CompanionAvatar on bot messages, and aligns bubble vs compact', async () => {
    const messages = [
      makeMessage({
        id: 'm1',
        seq: 1,
        author_kind: 'companion',
        author_companion_id: 'bot-a',
        body: 'Check **bold** and `inline`\n\n```ts\nconst x = 1\n```',
        created_at: '2026-12-06T01:00:00.000Z',
      }),
      makeMessage({
        id: 'm2',
        seq: 2,
        author_kind: 'companion',
        author_companion_id: 'bot-a',
        body: 'Follow-up within 1 minute',
        created_at: '2026-12-06T01:01:00.000Z',
      }),
      makeMessage({
        id: 'm3',
        seq: 3,
        author_kind: 'user',
        author_companion_id: null,
        author_name: 'You',
        body: 'Got it!',
        created_at: '2026-12-06T01:02:00.000Z',
      }),
    ]

    const wrapper = mountStream({ messages, layout: 'bubble' })

    const rows = wrapper.findAll('[data-testid="companion-message-row"]')
    expect(rows).toHaveLength(3)

    // Markdown rendered properly inside first message
    expect(rows[0]!.find('.markdown-prose strong').text()).toBe('bold')
    expect(rows[0]!.find('code.language-ts').text()).toContain('const x = 1')

    // Avatars present
    expect(rows[0]!.find('[data-testid="companion-message-bot-avatar"]').exists()).toBe(true)
    expect(rows[2]!.find('[data-testid="companion-message-user-avatar"]').exists()).toBe(true)

    // Bubble alignment & variants
    expect(rows[0]!.attributes('data-align')).toBe('start')
    expect(rows[0]!.attributes('data-grouped')).toBe('false')
    expect(rows[1]!.attributes('data-grouped')).toBe('false')
    expect(rows[2]!.attributes('data-align')).toBe('end')
    expect(rows[2]!.find('[data-testid="msg-bubble-surface"]').attributes('data-variant')).toBe('accent')

    // Switch to compact (Discord/Workbench) mode
    await wrapper.setProps({ layout: 'compact' })
    const compactRows = wrapper.findAll('[data-testid="companion-message-row"]')
    expect(compactRows[0]!.attributes('data-align')).toBe('start')
    expect(compactRows[2]!.attributes('data-align')).toBe('start')
    expect(compactRows[2]!.find('[data-testid="msg-bubble-surface"]').attributes('data-variant')).toBe('ghost')
    expect(compactRows[0]!.attributes('data-grouped')).toBe('false')
    expect(compactRows[1]!.attributes('data-grouped')).toBe('true')
    expect(compactRows[2]!.attributes('data-grouped')).toBe('false')

    wrapper.unmount()
  })

  it('renders Feishu-style topic summary bar with participant avatars, reply count, preview, and named topic card header', async () => {
    const topicMsg = makeMessage({
      id: 'm-topic',
      seq: 1,
      body: 'Let us design the Q3 roadmap here.',
      topic_id: 'topic-q3',
      topic_title: 'Q3 Roadmap',
      reply_count: 3,
      participant_companions: [
        { companion_id: 'bot-a', name: 'Luna', avatar: 'vector:fox:indigo' },
        { companion_id: 'bot-b', name: 'Atlas', avatar: 'vector:owl:emerald' },
      ],
      last_reply_preview: 'Atlas: Milestones look solid!',
      last_reply_at: '2026-12-06T01:15:00.000Z',
    })

    const mirroredMsg = makeMessage({
      id: 'm-mirror',
      seq: 2,
      author_kind: 'user',
      author_companion_id: null,
      body: 'Sharing decision back to main chat.',
      source_topic_id: 'topic-q3',
      source_topic_title: 'Q3 Roadmap',
      source_topic_message_id: 'tm-9',
    })

    const wrapper = mountStream({ messages: [topicMsg, mirroredMsg], layout: 'bubble' })

    expect(wrapper.get('[data-testid="msg-topic-title"]').text()).toContain('Q3 Roadmap')
    const bar = wrapper.get('[data-testid="companion-topic-summary-bar"]')
    expect(bar.get('[data-testid="topic-reply-count"]').text()).toContain('3')
    expect(bar.get('[data-testid="topic-last-preview"]').text()).toContain('Atlas: Milestones look solid!')
    expect(bar.findAll('.topic-avatar-slot').length).toBeGreaterThanOrEqual(2)

    await bar.trigger('click')
    const openEvents = wrapper.emitted('open-topic')
    expect(openEvents).toHaveLength(1)
    expect(openEvents![0]![0]).toMatchObject({ topicId: 'topic-q3', title: 'Q3 Roadmap', replyCount: 3 })

    // Mirrored message topic link
    const mirrorBtn = wrapper.get('[data-testid="msg-mirrored-topic-link"]')
    expect(mirrorBtn.text()).toContain('Q3 Roadmap')
    await mirrorBtn.trigger('click')
    expect(wrapper.emitted('open-mirrored-topic')?.[0]?.[0]).toMatchObject({
      topicId: 'topic-q3',
      title: 'Q3 Roadmap',
    })

    wrapper.unmount()
  })

  it('emits reply-in-topic and quote from hover quick-action toolbar', async () => {
    const msg = makeMessage({ id: 'm-act', seq: 1, body: 'Actionable message' })
    const wrapper = mountStream({ messages: [msg], layout: 'bubble' })

    await wrapper.get('[data-testid="msg-action-reply-topic"]').trigger('click')
    expect(wrapper.emitted('reply-in-topic')?.[0]?.[0]).toMatchObject({ id: 'm-act' })

    await wrapper.get('[data-testid="msg-action-quote"]').trigger('click')
    expect(wrapper.emitted('quote')?.[0]?.[0]).toMatchObject({
      authorName: 'Luna',
      message: expect.objectContaining({ id: 'm-act' }),
    })

    wrapper.unmount()
  })

  it('preserves approval proposal cards, work session cards, and collapsible tool-call blocks on live streaming turns', async () => {
    const liveTurn: CompanionLiveTurn = {
      runId: 'run-1',
      companionId: 'bot-a',
      conversationId: 'conv-1',
      body: 'Working on **analysis**...',
      toolCalls: [
        {
          callId: 'call-1',
          toolName: 'companion_dispatch',
          status: 'completed',
          argumentsPreview: '{"task":"build"}',
          resultPreview: '{"session_id":"sess-123"}',
        },
      ],
    }

    const workSession: CompanionConnectedWorkSession = {
      session_id: 'sess-123',
      title: 'Build Fix Session',
      project_id: 'proj-1',
      project_name: 'Tinadec',
      mode_name: 'Agent',
      latest_run_id: 'ws-run-1',
      latest_run_status: 'running',
      latest_run_summary: 'Running tests',
      plan_summary: null,
      plan_progress: null,
      pending_approvals: [],
    }

    const wrapper = mountStream({
      messages: [],
      liveTurns: [liveTurn],
      liveTurnWorkSessions: { 'run-1': [workSession] },
      pendingProposals: [
        {
          key: 'mandate:prop-1',
          kind: 'mandate',
          id: 'prop-1',
          companionId: 'bot-a',
          revision: 1,
          title: 'Deploy staging',
          summary: 'Deploy latest commit to staging',
        },
      ],
      layout: 'compact',
    })

    // Proposal card present and clickable
    expect(wrapper.find('[data-testid="companion-proposal-card"]').exists()).toBe(true)
    await wrapper.get('[data-testid="proposal-approve-btn"]').trigger('click')
    expect(wrapper.emitted('decide-proposal')?.[0]?.[0]).toMatchObject({
      decision: 'approved',
      item: expect.objectContaining({ id: 'prop-1' }),
    })

    // Collapsible tool call block expands on click
    const toolTrigger = wrapper.get('[data-testid="collapsible-tool-call"] button')
    expect(wrapper.find('[data-testid="tool-call-details"]').exists()).toBe(false)
    await toolTrigger.trigger('click')
    expect(wrapper.get('[data-testid="tool-call-details"]').text()).toContain('{"task":"build"}')
    expect(wrapper.get('[data-testid="tool-call-details"]').text()).toContain('{"session_id":"sess-123"}')

    // Work session card rendered
    expect(wrapper.text()).toContain('Build Fix Session')

    wrapper.unmount()
  })
})
