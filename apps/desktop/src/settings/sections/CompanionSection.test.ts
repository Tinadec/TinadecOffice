// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import { __resetNotificationsForTests } from '@/composables/useNotifications'
import { companionApi, type CompanionSettings, type CompanionSummary } from '@/lib/companionApi'
import CompanionSection from './CompanionSection.vue'

vi.mock('@/components/ui', () => ({
  UiButton: defineComponent({
    name: 'UiButton',
    props: { disabled: Boolean },
    emits: ['click'],
    setup(props, { slots, attrs, emit }) {
      return () => h('button', { ...attrs, type: (attrs.type as string) || 'button', disabled: props.disabled, onClick: (e: MouseEvent) => emit('click', e) }, slots.default?.())
    },
  }),
  UiBadge: defineComponent({
    name: 'UiBadge',
    setup(_props, { slots, attrs }) {
      return () => h('span', attrs, slots.default?.())
    },
  }),
  UiSwitch: defineComponent({
    name: 'UiSwitch',
    props: { modelValue: Boolean, disabled: Boolean },
    emits: ['update:modelValue'],
    setup(props, { attrs, emit }) {
      return () => h('button', {
        ...attrs,
        type: 'button',
        role: 'switch',
        'aria-checked': String(props.modelValue),
        disabled: props.disabled,
        onClick: () => emit('update:modelValue', !props.modelValue),
      })
    },
  }),
}))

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
  tagline: 'Research partner',
  avatar: 'vector:fox:indigo',
  role: 'autonomous',
  status: 'active',
  revision: 1,
  autonomy_enabled: true,
  autonomy_paused: false,
  current_activity: 'idle',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
} as CompanionSummary

beforeEach(() => {
  vi.restoreAllMocks()
  __resetNotificationsForTests()
  vi.spyOn(companionApi, 'listCompanions').mockResolvedValue([botLuna])
  vi.spyOn(companionApi, 'getSettings').mockResolvedValue({
    main_companion_id: 'bot-luna',
    recruit_limit: 3,
    max_bot_hop_depth: 3,
    autonomy_paused: false,
    revision: 1,
  } as CompanionSettings)
  vi.spyOn(companionApi, 'listCompanionAvatars').mockResolvedValue([])
})

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  __resetNotificationsForTests()
})

describe('CompanionSection unified Studio flow (P2-3)', () => {
  it('mounts unified CompanionProfileStudio (zero legacy CompanionEditor) for edit, create, and Denv bridge views', async () => {
    const wrapper = mount(CompanionSection, {
      global: {
        plugins: [makeI18n()],
        stubs: {
          PetsSection: true,
          InfoTip: true,
          CompanionProfileStudio: defineComponent({
            name: 'CompanionProfileStudio',
            props: { companionId: { type: String, default: null }, initialTab: { type: String, default: 'persona' } },
            emits: ['back', 'saved', 'created', 'open-denv-bridge'],
            setup(props) {
              return () => h('div', {
                'data-testid': 'unified-profile-studio-stub',
                'data-companion-id': props.companionId ?? 'create',
                'data-initial-tab': props.initialTab,
              })
            },
          }),
          CompanionDenvBridgePanel: defineComponent({
            name: 'CompanionDenvBridgePanel',
            setup() {
              return () => h('div', { 'data-testid': 'unified-denv-bridge-stub' })
            },
          }),
        },
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    // Edit flow mounts unified CompanionProfileStudio (not legacy CompanionEditor)
    expect(wrapper.find('[data-testid="companion-editor"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="unified-profile-studio-stub"]').attributes('data-companion-id')).toBe('bot-luna')

    // Create button opens CompanionProfileStudio in create mode
    await wrapper.get('[data-testid="companion-create-open"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="unified-profile-studio-stub"]').attributes('data-companion-id')).toBe('create')

    // Denv Bridge button opens CompanionDenvBridgePanel
    await wrapper.get('[data-testid="companion-settings-denv-bridge"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="unified-denv-bridge-stub"]').exists()).toBe(true)
  })
})
