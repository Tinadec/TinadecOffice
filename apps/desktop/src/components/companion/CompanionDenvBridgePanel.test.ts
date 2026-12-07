// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import { __resetNotificationsForTests } from '@/composables/useNotifications'
import { companionDenvBridgeApi, type OfficeDenvBindingDto } from '@/lib/companionDenvBridgeApi'
import type { CompanionSummary } from '@/lib/companionApi'
import CompanionDenvBridgePanel from './CompanionDenvBridgePanel.vue'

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

const botAlpha: CompanionSummary = {
  id: 'bot-alpha',
  name: 'Alpha',
  tagline: 'Core assistant',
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

const existingBinding: OfficeDenvBindingDto = {
  id: 'bind-1',
  node_id: 'node-1',
  server_url: 'http://127.0.0.1:8090',
  space_id: 'space-main',
  space_name: 'Main Workspace',
  status: 'connected',
  paused: false,
  synced_companion_count: 1,
  total_companion_count: 1,
  created_at: '2026-12-06T00:00:00Z',
}

beforeEach(() => {
  vi.restoreAllMocks()
  __resetNotificationsForTests()
  vi.spyOn(companionDenvBridgeApi, 'listBindingsWithDiagnostics').mockResolvedValue({
    items: [existingBinding],
    storeCorrupt: false,
    storeError: null,
  })
  vi.spyOn(companionDenvBridgeApi, 'pair').mockResolvedValue({
    ...existingBinding,
    id: 'bind-2',
    node_id: 'node-2',
    space_name: 'Design Space',
    server_url: 'http://127.0.0.1:8091',
  })
  vi.spyOn(companionDenvBridgeApi, 'reconnectBinding').mockResolvedValue({
    ...existingBinding,
    status: 'connected',
  })
  vi.spyOn(companionDenvBridgeApi, 'unbindBinding').mockResolvedValue({
    ok: true,
    binding_id: 'bind-1',
  })
  vi.spyOn(companionDenvBridgeApi, 'listCompanionSyncSettings').mockResolvedValue([
    {
      binding_id: 'bind-1',
      node_id: 'node-1',
      server_url: 'http://127.0.0.1:8090',
      space_id: 'space-main',
      space_name: 'Main Workspace',
      status: 'connected',
      sync_enabled: true,
    },
  ])
  vi.spyOn(companionDenvBridgeApi, 'setCompanionSyncEnabled').mockResolvedValue({
    companion_id: 'bot-alpha',
    binding_id: 'bind-1',
    sync_enabled: false,
  })
})

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  __resetNotificationsForTests()
})

describe('CompanionDenvBridgePanel', () => {
  it('pairs a Denv server with code + URL, reconnects, and toggles per-companion sync overview', async () => {
    const wrapper = mount(CompanionDenvBridgePanel, {
      props: {
        companions: [botAlpha],
      },
      global: { plugins: [makeI18n()] },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.find('[data-testid="denv-binding-row-bind-1"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="denv-binding-status-bind-1"]').text()).toContain('已连接')

    // Pair a new Denv server
    await wrapper.get('[data-testid="denv-pair-server-url"]').setValue('http://127.0.0.1:8091')
    await wrapper.get('[data-testid="denv-pair-code"]').setValue('PAIR-998877')
    await wrapper.get('[data-testid="denv-bridge-pair-form"]').trigger('submit')
    await flushPromises()

    expect(companionDenvBridgeApi.pair).toHaveBeenCalledWith({
      server_url: 'http://127.0.0.1:8091',
      code: 'PAIR-998877',
      node_name: null,
    })
    expect(wrapper.find('[data-testid="denv-binding-row-bind-2"]').exists()).toBe(true)

    // Manual reconnect
    await wrapper.get('[data-testid="denv-binding-reconnect-bind-1"]').trigger('click')
    await flushPromises()
    expect(companionDenvBridgeApi.reconnectBinding).toHaveBeenCalledWith('bind-1')

    // Expand quick per-companion sync overview & toggle Alpha OFF
    await wrapper.get('[data-testid="denv-binding-sync-toggle-bind-1"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="denv-binding-sync-list-bind-1"]').exists()).toBe(true)

    await wrapper.get('[data-testid="denv-overview-switch-bind-1-bot-alpha"]').trigger('click')
    await flushPromises()
    expect(companionDenvBridgeApi.setCompanionSyncEnabled).toHaveBeenCalledWith('bot-alpha', 'bind-1', false)
  })

  it('renders credential_error and binding_store_corrupt diagnostics cleanly', async () => {
    vi.spyOn(companionDenvBridgeApi, 'listBindingsWithDiagnostics').mockResolvedValue({
      items: [
        {
          ...existingBinding,
          id: 'bind-cred',
          status: 'credential_error',
          last_error: null,
        },
      ],
      storeCorrupt: true,
      storeError: 'Malformed bindings.json',
    })

    const wrapper = mount(CompanionDenvBridgePanel, {
      props: { companions: [botAlpha] },
      global: { plugins: [makeI18n()] },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.get('[data-testid="denv-store-corrupt-alert"]').text()).toContain('Malformed bindings.json')
    expect(wrapper.get('[data-testid="denv-binding-status-bind-cred"]').text()).toContain('凭据异常')
    expect(wrapper.find('[data-testid="denv-binding-credential-error-bind-cred"]').exists()).toBe(true)
  })
})
