// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import ModeLaunchCards from './ModeLaunchCards.vue'
import { applyEvents, createFeedState } from '@/lib/conversation/reducer'
import { activeDockFocus, resetDockSyncForTests } from '@/lib/homeDockSync'
import type { EventEnvelope, SpaceOptionsDto } from '@/api'

function makeI18n() {
  return createI18n({
    legacy: false,
    locale: 'zh-CN',
    fallbackLocale: 'en',
    messages: { en, 'zh-CN': zhCN },
  })
}

function makeSpaceOptions(overrides: Partial<SpaceOptionsDto> = {}): SpaceOptionsDto {
  return {
    multi_agent: false,
    bulletin_board: false,
    plan_first: false,
    spec_enabled: false,
    worktree: false,
    workflow_mode_version_id: null,
    ...overrides,
  }
}

function makeEvent(partial: Pick<EventEnvelope, 'seq' | 'ts' | 'type' | 'session_id' | 'run_id' | 'payload'>): EventEnvelope {
  return {
    v: '1',
    request_id: `req-${partial.seq}`,
    trace_id: `trace-${partial.seq}`,
    capabilities: [],
    ...partial,
  }
}

describe('ModeLaunchCards', () => {
  beforeEach(() => {
    resetDockSyncForTests()
  })

  it('renders nothing for plain solo runs without special mode flags or events', () => {
    const state = createFeedState()
    const wrapper = mount(ModeLaunchCards, {
      props: {
        runId: 'run-solo',
        runStatus: 'completed',
        activity: state.runs.get('run-solo') ?? null,
        spaceOptions: makeSpaceOptions({ multi_agent: false }),
        isLatestTurn: true,
      },
      global: { plugins: [makeI18n()] },
    })

    expect(wrapper.find('[data-testid="mode-launch-cards"]').exists()).toBe(false)
  })

  it('opens swarm right-dock card when swarm_board is enabled', async () => {
    const state = createFeedState()
    const events: EventEnvelope[] = [
      makeEvent({
        seq: 1,
        ts: '2026-12-27T08:00:00Z',
        type: 'task.dispatched',
        session_id: 's1',
        run_id: 'run-swarm',
        payload: { task_id: 't1', task_key: 'pricing', handle: 'bee-pricing', title: 'Fix pricing' },
      }),
    ]
    applyEvents(state, events)

    const wrapper = mount(ModeLaunchCards, {
      props: {
        runId: 'run-swarm',
        runStatus: 'running',
        activity: state.runs.get('run-swarm') ?? null,
        spaceOptions: makeSpaceOptions({ swarm_board: true, max_parallel_workers: 6 }),
        isLatestTurn: true,
      },
      global: { plugins: [makeI18n()] },
    })

    const btn = wrapper.find('[data-testid="mode-launch-card-swarm"]')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toContain('×6')
    await btn.trigger('click')

    expect(activeDockFocus.value?.card).toBe('swarm')
    expect(activeDockFocus.value?.swarmTab).toBe('overview')
    expect(activeDockFocus.value?.runId).toBe('run-swarm')
  })

  it('routes orchestrator, persistent, and advisor cards to reused right-dock cards with sub-tab targets', async () => {
    const state = createFeedState()
    const events: EventEnvelope[] = [
      makeEvent({
        seq: 10,
        ts: '2026-12-27T08:01:00Z',
        type: 'advisor.consulted',
        session_id: 's1',
        run_id: 'run-combo',
        payload: {
          model: 'advisor-opus-4-6',
          source: 'advisor_route',
          question: 'Should we keep worktree leases?',
          advice_preview: 'Preserve assignment leases across wakes.',
        },
      }),
      makeEvent({
        seq: 11,
        ts: '2026-12-27T08:02:00Z',
        type: 'persistent.auto_continue',
        session_id: 's1',
        run_id: 'run-combo',
        payload: {
          continuation_count: 2,
          pending_steps: 1,
        },
      }),
    ]
    applyEvents(state, events)

    const activity = state.runs.get('run-combo') ?? null
    expect(activity?.advisorConsultations).toHaveLength(1)
    expect(activity?.persistentContinuations).toHaveLength(1)

    const wrapper = mount(ModeLaunchCards, {
      props: {
        runId: 'run-combo',
        runStatus: 'running',
        activity,
        spaceOptions: makeSpaceOptions({
          hierarchical_delegation: true,
          strict_review_gate: true,
          persistent_run: true,
          advisor_enabled: true,
        }),
        isLatestTurn: true,
      },
      global: { plugins: [makeI18n()] },
    })

    await wrapper.find('[data-testid="mode-launch-card-orchestrator"]').trigger('click')
    expect(activeDockFocus.value?.card).toBe('orchestration')
    expect(activeDockFocus.value?.orchestrationSection).toBe('review')

    await wrapper.find('[data-testid="mode-launch-card-persistent"]').trigger('click')
    expect(activeDockFocus.value?.card).toBe('live-digest')

    const advisorBtn = wrapper.find('[data-testid="mode-launch-card-advisor"]')
    expect(advisorBtn.text()).toContain('advisor-opus-4-6')
    await advisorBtn.trigger('click')
    expect(activeDockFocus.value?.card).toBe('side-chat')
    expect(activeDockFocus.value?.sideChatTab).toBe('advisor')
  })
})
