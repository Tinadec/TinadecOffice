// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import SettingRow from '@/settings/ui/SettingRow.vue'
import SettingsAdvanced from '@/settings/ui/SettingsAdvanced.vue'
import GeneralSection from '@/settings/sections/GeneralSection.vue'
import zhCN from '@/locales/zh-CN'
import en from '@/locales/en'
import { __resetUiPreferencesForTests, useUiPreferences } from '@/composables/useUiPreferences'
import { setHostAccessStatus } from '@/lib/hostAccess'

const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhCN, en } })

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      gatewayUrl: 'http://127.0.0.1:48730',
      patchUiPreferences: vi.fn(),
      putUiPreferences: vi.fn(),
      getUiPreferences: vi.fn().mockResolvedValue({}),
      uiPreferencesEventsUrl: () => '',
    },
  }
})

import { api } from '@/api'

describe('settings row kit & preference error handling', () => {
  beforeEach(() => {
    localStorage.clear()
    __resetUiPreferencesForTests()
    Object.defineProperty(window, 'tinadec', {
      configurable: true,
      value: {
        gatewayUrl: () => 'http://127.0.0.1:48730',
        getAppConfig: vi.fn().mockResolvedValue({
          gateway_url: 'http://127.0.0.1:48730',
          source: 'default',
          managed: false,
          close_to_tray: false,
          launch_at_login: false,
          companion_mode_enabled: true,
          companion_capsule_style: 'grip',
          companion_capsule_reveal: 50,
          companion_speak_replies: false,
        }),
        saveCompanionCapsuleStyle: vi.fn().mockImplementation(async (style: string) => ({ companion_capsule_style: style })),
        saveCompanionCapsuleReveal: vi.fn().mockImplementation(async (reveal: number) => ({ companion_capsule_reveal: reveal })),
        onCloseToTrayChanged: () => () => {},
        onLaunchAtLoginChanged: () => () => {},
        onCompanionSpeakRepliesChanged: () => () => {},
      },
    })
    setHostAccessStatus({ state: 'ready', managed: true })
  })

  afterEach(() => {
    __resetUiPreferencesForTests()
  })

  it('SettingRow shows reset button only when modified and emits reset', async () => {
    const wrapper = mount(SettingRow, {
      props: { label: '测试项', modified: true, resetLabel: '恢复默认' },
      slots: { default: '<input />' },
      global: { plugins: [i18n] },
    })
    const btn = wrapper.find('button.sr-reset-btn')
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')
    expect(wrapper.emitted('reset')).toHaveLength(1)

    await wrapper.setProps({ modified: false })
    expect(wrapper.find('button.sr-reset-btn').exists()).toBe(false)
  })

  it('SettingsAdvanced auto-expands when its id is opened via deep-link state', async () => {
    const { setAdvancedBlockOpen } = await import('@/settings/reveal')
    setAdvancedBlockOpen('test-adv-block', false)
    const wrapper = mount(SettingsAdvanced, {
      props: { id: 'test-adv-block', title: '高级' },
      slots: { default: '<div data-testid="inner">content</div>' },
      global: { plugins: [i18n] },
    })
    expect(wrapper.attributes('data-state')).toBe('closed')
    setAdvancedBlockOpen('test-adv-block', true)
    await nextTick()
    expect(wrapper.attributes('data-state')).toBe('open')
  })

  it('GeneralSection wires capsule style/reveal IPC and hides reveal % when style is grip', async () => {
    const wrapper = mount(GeneralSection, { global: { plugins: [i18n] } })
    await nextTick()
    await vi.waitFor(() => expect(wrapper.find('[data-testid="capsule-style-grip"]').exists()).toBe(true))

    // Grip selected from getAppConfig → reveal row is conditionally hidden.
    expect((wrapper.find('[data-testid="capsule-style-grip"]').element as HTMLButtonElement).getAttribute('aria-checked')).toBe('true')
    expect(wrapper.find('[data-testid="capsule-style-peek"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="capsule-reveal-50"]').exists()).toBe(false)

    // Switch to peek → reveal options appear; change to 100% writes via IPC.
    await wrapper.find('[data-testid="capsule-style-peek"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="capsule-reveal-100"]').exists()).toBe(true))
    expect(window.tinadec.saveCompanionCapsuleStyle).toHaveBeenCalledWith('peek')

    await wrapper.find('[data-testid="capsule-reveal-100"]').trigger('click')
    await vi.waitFor(() => expect(window.tinadec.saveCompanionCapsuleReveal).toHaveBeenCalledWith(100))
    wrapper.unmount()
  })

  it('rolls back optimistic preference updates and records lastWriteError when backend PATCH fails', async () => {
    vi.mocked(api.patchUiPreferences).mockRejectedValueOnce(new Error('network down'))
    const store = useUiPreferences()
    const before = store.interaction.workspace_drop_action
    await store.updateInteraction({ workspace_drop_action: before === 'link' ? 'copy' : 'link' })
    expect(store.interaction.workspace_drop_action).toBe(before)
    expect(store.lastWriteError.value).toBe('network down')
  })
})
