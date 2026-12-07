// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import { api } from '@/api'
import { __resetNotificationsForTests } from '@/composables/useNotifications'
import { companionApi, type CompanionDetail } from '@/lib/companionApi'
import { companionDenvBridgeApi } from '@/lib/companionDenvBridgeApi'
import CompanionProfileStudio from './CompanionProfileStudio.vue'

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

const sampleDetail: CompanionDetail = {
  id: 'bot-luna',
  name: 'Luna',
  tagline: 'Research lead',
  avatar: 'vector:fox:indigo',
  role: 'autonomous',
  status: 'active',
  revision: 4,
  model_purpose: 'chat',
  model_provider_id: null,
  model: null,
  persona_document: 'You are Luna.',
  recruitment_mode: 'auto_notify',
  tool_scope: ['pull_companion', 'recruit_companion'],
  autonomy: {
    enabled: true,
    paused: false,
    interval_minutes: 30,
    daily_action_budget: 10,
  },
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
} as CompanionDetail

beforeEach(() => {
  vi.restoreAllMocks()
  __resetNotificationsForTests()
  vi.spyOn(api, 'listModelProviders').mockResolvedValue([])
  vi.spyOn(companionApi, 'getCompanion').mockResolvedValue(sampleDetail)
  vi.spyOn(companionApi, 'patchCompanion').mockImplementation(async (_id, rev, patch) => ({
    ...sampleDetail,
    ...patch,
    revision: rev + 1,
  }) as CompanionDetail)
  vi.spyOn(companionApi, 'createCompanion').mockResolvedValue({
    ...sampleDetail,
    id: 'bot-new',
    name: 'Nova',
    revision: 1,
  })
  vi.spyOn(companionDenvBridgeApi, 'listCompanionSyncSettings').mockResolvedValue([
    {
      binding_id: 'bind-1',
      node_id: 'node-1',
      server_url: 'http://127.0.0.1:8090',
      space_id: 'space-eng',
      space_name: 'Engineering Space',
      status: 'connected',
      sync_enabled: true,
    },
  ])
  vi.spyOn(companionDenvBridgeApi, 'setCompanionSyncEnabled').mockImplementation(async (companionId, bindingId, syncEnabled) => ({
    companion_id: companionId,
    binding_id: bindingId,
    sync_enabled: syncEnabled,
  }))
})

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  __resetNotificationsForTests()
})

describe('CompanionProfileStudio', () => {
  it('loads profile in Main-Stage Studio, toggles per-space Denv sync OFF via real API, and switches recruitment mode', async () => {
    const wrapper = mount(CompanionProfileStudio, {
      props: {
        companionId: 'bot-luna',
        initialTab: 'persona',
      },
      global: {
        plugins: [makeI18n()],
        stubs: {
          CompanionAvatarPicker: true,
          CompanionMemoryPanel: true,
          CompanionSkillPanel: true,
          CompanionConnectionPanel: true,
          CompanionAutonomyPanel: true,
        },
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.get('[data-testid="studio-title"]').text()).toBe('Luna')
    expect((wrapper.get('[data-testid="studio-edit-name"]').element as HTMLInputElement).value).toBe('Luna')

    // Switch to Denv Sync tab
    await wrapper.get('[data-testid="studio-tab-denvSync"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="studio-denv-sync-row-bind-1"]').exists()).toBe(true)
    const toggleSwitch = wrapper.get('[data-testid="studio-denv-sync-switch-bind-1"]')
    await toggleSwitch.trigger('click')
    await flushPromises()

    expect(companionDenvBridgeApi.setCompanionSyncEnabled).toHaveBeenCalledWith('bot-luna', 'bind-1', false)

    // Switch to Autonomy & Recruitment tab and change policy to require_approval
    await wrapper.get('[data-testid="studio-tab-autonomy"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="studio-recruitment-mode-require_approval"]').trigger('click')
    await flushPromises()

    expect(companionApi.patchCompanion).toHaveBeenCalledWith('bot-luna', 4, {
      recruitment_mode: 'require_approval',
    })

    // Back button emits back
    await wrapper.get('[data-testid="studio-back-btn"]').trigger('click')
    expect(wrapper.emitted('back')).toHaveLength(1)
  })

  it('supports clean Main-Stage Create mode with default auto_notify recruitment mode', async () => {
    const wrapper = mount(CompanionProfileStudio, {
      props: {
        companionId: null,
      },
      global: {
        plugins: [makeI18n()],
        stubs: {
          CompanionAvatarPicker: true,
        },
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.get('[data-testid="companion-profile-studio"]').attributes('data-mode')).toBe('create')
    expect(wrapper.get('[data-testid="studio-create-recruitment-mode-auto_notify"]').attributes('aria-pressed')).toBe('true')

    await wrapper.get('[data-testid="studio-create-name"]').setValue('Nova')
    await wrapper.get('[data-testid="studio-create-tagline"]').setValue('Design engineer')
    await wrapper.get('[data-testid="studio-create-form"]').trigger('submit')
    await flushPromises()

    expect(companionApi.createCompanion).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Nova',
      tagline: 'Design engineer',
      recruitment_mode: 'auto_notify',
    }))
    expect(wrapper.emitted('created')).toHaveLength(1)
  })
})
