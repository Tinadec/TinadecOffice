// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import CompanionRecruitmentCard from './CompanionRecruitmentCard.vue'
import type { CompanionRecruitmentEvent } from '@/lib/companionApi'

const wrappers: VueWrapper[] = []

function makeI18n() {
  return createI18n({
    legacy: false,
    locale: 'zh-CN',
    fallbackLocale: 'en',
    messages: { 'zh-CN': zhCN, en },
  })
}

function makeEvent(overrides: Partial<CompanionRecruitmentEvent> = {}): CompanionRecruitmentEvent {
  return {
    id: overrides.id ?? 'rec-1',
    kind: overrides.kind ?? 'recruit',
    status: overrides.status ?? 'applied',
    actor_companion_id: 'bot-main',
    actor_name: 'Alice',
    target_companion_id: overrides.target_companion_id ?? 'bot-spec',
    target_name: overrides.target_name ?? 'Dr. Data',
    target_avatar: 'vector:owl:emerald',
    role_summary: 'SQL and benchmark specialist',
    rationale: 'Needed for query optimization',
    conversation_id: 'conv-1',
    topic_id: null,
    message_id: 'msg-1',
    run_id: 'run-1',
    draft_spec: overrides.draft_spec ?? null,
    can_undo: overrides.can_undo ?? true,
    created_at: '2026-12-06T00:00:00Z',
    updated_at: '2026-12-06T00:00:00Z',
    decided_at: null,
    ...overrides,
  }
}

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
})

describe('CompanionRecruitmentCard', () => {
  it('renders auto_notify applied card with View Profile and Undo actions', async () => {
    const ev = makeEvent({ status: 'applied', kind: 'recruit' })
    const wrapper = mount(CompanionRecruitmentCard, {
      props: { event: ev },
      global: { plugins: [makeI18n()] },
    })
    wrappers.push(wrapper)

    expect(wrapper.get('[data-testid="recruitment-target-name"]').text()).toBe('Dr. Data')
    expect(wrapper.get('[data-testid="recruitment-status-badge"]').text()).toContain('已自动招募')
    expect(wrapper.get('[data-testid="recruitment-summary"]').text()).toContain('SQL and benchmark specialist')

    await wrapper.get('[data-testid="recruitment-view-profile-btn"]').trigger('click')
    expect(wrapper.emitted('open-profile')?.[0]).toEqual(['bot-spec'])

    await wrapper.get('[data-testid="recruitment-undo-btn"]').trigger('click')
    expect(wrapper.emitted('undo')?.[0]?.[0]).toEqual(ev)
  })

  it('renders require_approval pending card with drafted prompt and Approve / Reject buttons', async () => {
    const ev = makeEvent({
      id: 'rec-pending',
      status: 'pending_approval',
      target_companion_id: null,
      can_undo: false,
      draft_spec: {
        name: 'SecOps',
        role_summary: 'Security reviewer',
        system_prompt: 'Audit auth boundaries strictly.',
        avatar: 'vector:cat:indigo',
        model: null,
        model_purpose: 'chat',
        tool_scope: null,
      },
    })
    const wrapper = mount(CompanionRecruitmentCard, {
      props: { event: ev },
      global: { plugins: [makeI18n()] },
    })
    wrappers.push(wrapper)

    expect(wrapper.get('[data-testid="recruitment-status-badge"]').text()).toContain('待确认招募')
    expect(wrapper.get('[data-testid="recruitment-draft-prompt"]').text()).toContain('Audit auth boundaries strictly.')
    expect(wrapper.find('[data-testid="recruitment-undo-btn"]').exists()).toBe(false)

    await wrapper.get('[data-testid="recruitment-approve-btn"]').trigger('click')
    expect(wrapper.emitted('approve')?.[0]?.[0]).toEqual(ev)

    await wrapper.get('[data-testid="recruitment-reject-btn"]').trigger('click')
    expect(wrapper.emitted('reject')?.[0]?.[0]).toEqual(ev)
  })
})
