// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import { __resetNotificationsForTests } from '@/composables/useNotifications'
import { resetDenvBindingsStateForTests } from '@/composables/useDenvBindings'
import { companionDenvBridgeApi, type OfficeDenvBindingDto } from '@/lib/companionDenvBridgeApi'
import { pendingSettingsSection } from '@/lib/pageRequests'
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
  resetDenvBindingsStateForTests()
  pendingSettingsSection.value = null
  vi.spyOn(companionDenvBridgeApi, 'listBindingsWithDiagnostics').mockResolvedValue({
    items: [existingBinding],
    storeCorrupt: false,
    storeError: null,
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
  resetDenvBindingsStateForTests()
  pendingSettingsSection.value = null
})

describe('CompanionDenvBridgePanel (deduplicated lightweight companion sync view)', () => {
  it('omits duplicate pairing/node-management forms, toggles per-companion sync, and links to Settings -> peers', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/companion-center', component: { template: '<div />' } },
        { path: '/settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/companion-center')
    await router.isReady()

    const wrapper = mount(CompanionDenvBridgePanel, {
      props: {
        companions: [botAlpha],
      },
      global: { plugins: [makeI18n(), router] },
    })
    wrappers.push(wrapper)
    await flushPromises()

    // Duplicate pairing form is cleanly removed (lives exclusively in Settings -> peers)
    expect(wrapper.find('[data-testid="denv-bridge-pair-form"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="denv-binding-row-bind-1"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="denv-binding-status-bind-1"]').text()).toContain('已连接')

    // Expand quick per-companion sync overview & toggle Alpha OFF
    await wrapper.get('[data-testid="denv-binding-sync-toggle-bind-1"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="denv-binding-sync-list-bind-1"]').exists()).toBe(true)

    await wrapper.get('[data-testid="denv-overview-switch-bind-1-bot-alpha"]').trigger('click')
    await flushPromises()
    expect(companionDenvBridgeApi.setCompanionSyncEnabled).toHaveBeenCalledWith('bot-alpha', 'bind-1', false)

    // Clicking "Manage Network" navigates cleanly to Settings -> peers
    await wrapper.get('[data-testid="denv-bridge-manage-network-btn"]').trigger('click')
    await flushPromises()
    expect(pendingSettingsSection.value).toBe('peers')
    expect(router.currentRoute.value.path).toBe('/settings')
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
