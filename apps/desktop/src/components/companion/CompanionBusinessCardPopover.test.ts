// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import CompanionBusinessCardPopover from './CompanionBusinessCardPopover.vue'
import type { CompanionConversation, CompanionSummary } from '@/lib/companionApi'

const wrappers: VueWrapper[] = []

function makeI18n() {
  return createI18n({
    legacy: false,
    locale: 'zh-CN',
    fallbackLocale: 'en',
    messages: { 'zh-CN': zhCN, en },
  })
}

const botLuna: CompanionSummary = {
  id: 'bot-luna',
  name: 'Luna',
  tagline: 'Architecture & research partner',
  avatar: 'vector:fox:indigo',
  role: 'autonomous',
  status: 'active',
  revision: 2,
  autonomy_enabled: true,
  autonomy_paused: false,
  current_activity: 'idle',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
} as CompanionSummary

const groupConv: CompanionConversation = {
  id: 'grp-1',
  kind: 'group',
  title: 'Core Sync',
  origin: 'user',
  autonomy_paused: false,
  can_open: true,
  message_count: 1,
  turn_budget: 20,
  members: [
    { id: 'm1', member_kind: 'companion', companion_id: 'bot-other', name: 'Atlas', display_name: 'Atlas', status: 'active', joined_at: '2026-12-01T00:00:00Z' },
  ],
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
}

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  document.body.innerHTML = ''
})

describe('CompanionBusinessCardPopover', () => {
  it('renders avatar, name, status, bio and emits DM, Group invite, and Open Profile actions', async () => {
    const wrapper = mount(CompanionBusinessCardPopover, {
      attachTo: document.body,
      props: {
        open: true,
        companion: botLuna,
        anchorRect: { top: 100, left: 80, right: 120, bottom: 140, width: 40, height: 40 },
        groups: [groupConv],
      },
      global: {
        plugins: [makeI18n()],
        stubs: { Teleport: true },
      },
    })
    wrappers.push(wrapper)

    expect(wrapper.get('[data-testid="business-card-name"]').text()).toBe('Luna')
    expect(wrapper.get('[data-testid="business-card-bio"]').text()).toContain('Architecture & research partner')
    expect(wrapper.get('[data-testid="business-card-status"]').text()).toContain('值守中')

    // Click DM
    await wrapper.get('[data-testid="business-card-dm-btn"]').trigger('click')
    expect(wrapper.emitted('start-dm')?.[0]?.[0]).toEqual(botLuna)

    // Click Open Profile
    await wrapper.get('[data-testid="business-card-profile-btn"]').trigger('click')
    expect(wrapper.emitted('open-profile')?.[0]).toEqual(['bot-luna'])

    // Click Invite to Group opens group selector when eligible groups exist
    await wrapper.get('[data-testid="business-card-group-btn"]').trigger('click')
    expect(wrapper.find('[data-testid="business-card-group-picker"]').exists()).toBe(true)

    await wrapper.get('[data-testid="business-card-group-option-grp-1"]').trigger('click')
    expect(wrapper.emitted('invite-to-group')?.[0]?.[0]).toEqual({
      companion: botLuna,
      conversationId: 'grp-1',
    })
  })

  it('closes on Escape key press', async () => {
    const wrapper = mount(CompanionBusinessCardPopover, {
      attachTo: document.body,
      props: {
        open: true,
        companion: botLuna,
      },
      global: {
        plugins: [makeI18n()],
        stubs: { Teleport: true },
      },
    })
    wrappers.push(wrapper)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})
