// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import {
  __resetOfficeUpdateReminderForTests,
  dismissOfficeUpdateReminder,
  hasOfficeUpdate,
  officeUpdateState,
  setOfficeUpdateReminder,
  showOfficeUpdateIsland,
} from '@/lib/updateReminderState'
import { pendingSettingsSection } from '@/lib/pageRequests'
import { __resetPanelStylesForTests } from '@/composables/usePanelStyles'

const {
  notifyInfoMock,
  notifySuccessMock,
  notifyErrorMock,
  confirmMock,
  healthProbeMock,
} = vi.hoisted(() => ({
  notifyInfoMock: vi.fn(),
  notifySuccessMock: vi.fn(),
  notifyErrorMock: vi.fn(),
  confirmMock: vi.fn(async () => true),
  healthProbeMock: vi.fn(async () => ({
    gateway: true,
    core: true,
    core_version: '0.1.0',
  })),
}))

vi.mock('@/composables/useNotifications', () => ({
  useNotifications: () => ({
    notify: {
      info: notifyInfoMock,
      success: notifySuccessMock,
      error: notifyErrorMock,
      warning: vi.fn(),
    },
    confirm: confirmMock,
  }),
}))

// VDOM test doubles for Vapor UI primitives so Vitest happy-dom mounts cleanly
vi.mock('@/components/ui', () => ({
  UiButton: defineComponent({
    name: 'UiButton',
    props: ['variant', 'size', 'disabled'],
    emits: ['click'],
    setup(props, { slots, attrs, emit }) {
      return () => h('button', {
        ...attrs,
        type: (attrs.type as string | undefined) ?? 'button',
        disabled: props.disabled,
        onClick: (e: MouseEvent) => emit('click', e),
      }, slots.default?.())
    },
  }),
  UiBadge: defineComponent({
    name: 'UiBadge',
    setup(_, { slots, attrs }) {
      return () => h('span', attrs, slots.default?.())
    },
  }),
  UiSwitch: defineComponent({
    name: 'UiSwitch',
    props: ['modelValue', 'disabled'],
    emits: ['update:modelValue'],
    setup(props, { attrs, emit }) {
      return () => h('input', {
        ...attrs,
        type: 'checkbox',
        checked: Boolean(props.modelValue),
        disabled: Boolean(props.disabled),
        onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).checked),
      })
    },
  }),
  UiCheckbox: defineComponent({
    name: 'UiCheckbox',
    props: ['modelValue'],
    emits: ['update:modelValue'],
    setup(props, { attrs, emit }) {
      return () => h('input', {
        ...attrs,
        type: 'checkbox',
        checked: Boolean(props.modelValue),
        onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).checked),
      })
    },
  }),
  UiSelectField: defineComponent({
    name: 'UiSelectField',
    props: ['modelValue', 'options'],
    emits: ['update:modelValue'],
    setup(_, { attrs }) {
      return () => h('select', attrs)
    },
  }),
}))

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      gatewayUrl: 'http://127.0.0.1:8000',
      healthProbe: () => healthProbeMock(),
      openBoardSummaryStream: () => ({ close: vi.fn() }),
      subscribeGlobalBoardEvents: () => ({ close: vi.fn() }),
      getGlobalBoardSummary: vi.fn(async () => ({ needs_action: 0, total: 0 })),
    },
  }
})

vi.mock('@/lib/storageScope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/storageScope')>()
  return {
    ...actual,
    scopedApi: (base: unknown) => base,
  }
})

import AppSidebar from '@/components/AppSidebar.vue'
import UpdateReminderIsland from '@/components/ui/UpdateReminderIsland.vue'
import AboutSection from '@/settings/sections/AboutSection.vue'

function makeI18n(locale: 'en' | 'zh-CN' = 'zh-CN') {
  return createI18n({
    legacy: false,
    locale,
    fallbackLocale: 'en',
    messages: { en, 'zh-CN': zhCN },
  })
}

let mountedWrappers: VueWrapper[] = []
function track<T extends VueWrapper>(wrapper: T): T {
  mountedWrappers.push(wrapper)
  return wrapper
}

beforeEach(() => {
  localStorage.clear()
  notifyInfoMock.mockClear()
  notifySuccessMock.mockClear()
  notifyErrorMock.mockClear()
  healthProbeMock.mockClear()
  __resetOfficeUpdateReminderForTests()
  __resetPanelStylesForTests()
  pendingSettingsSection.value = null
})

afterEach(() => {
  for (const w of mountedWrappers) {
    w.unmount()
  }
  mountedWrappers = []
  __resetOfficeUpdateReminderForTests()
  pendingSettingsSection.value = null
  vi.restoreAllMocks()
})

describe('Permanent Sidebar Interconnect & Denv Icon -> Settings -> peers across ALL modes', () => {
  it('routes cleanly to Settings -> peers in Companion mode (expanded & collapsed) without any popup window', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/companion-center', component: { template: '<div />' } },
        { path: '/settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/companion-center')
    await router.isReady()

    const wrapper = track(mount(AppSidebar, {
      props: {
        companionDomain: true,
        companionCenterActive: true,
        collapsed: false,
      },
      global: {
        plugins: [makeI18n('zh-CN'), router],
        stubs: {
          BrandLogo: true,
          TinadecCalligraphy: true,
          PersonalAvatar: true,
        },
      },
    }))
    await flushPromises()

    const denvBtn = wrapper.get('[data-testid="sidebar-denv-btn"]')
    expect(denvBtn.attributes('title')).toBe('互联与协作网络')

    await denvBtn.trigger('click')
    await flushPromises()
    expect(pendingSettingsSection.value).toBe('peers')
    expect(wrapper.emitted('go-peers')).toHaveLength(1)
    expect(router.currentRoute.value.path).toBe('/settings')

    // Still present in collapsed mode
    await wrapper.setProps({ collapsed: true })
    await flushPromises()
    expect(wrapper.find('[data-testid="sidebar-denv-btn"]').exists()).toBe(true)
  })

  it('routes cleanly to Settings -> peers from flat/spatial workspace', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()

    const wrapper = track(mount(AppSidebar, {
      props: {
        companionDomain: false,
        collapsed: false,
      },
      global: {
        plugins: [makeI18n('en'), router],
        stubs: {
          BrandLogo: true,
          TinadecCalligraphy: true,
          PersonalAvatar: true,
        },
      },
    }))
    await flushPromises()

    await wrapper.get('[data-testid="sidebar-denv-btn"]').trigger('click')
    await flushPromises()

    expect(pendingSettingsSection.value).toBe('peers')
    expect(wrapper.emitted('go-peers')).toHaveLength(1)
    expect(router.currentRoute.value.path).toBe('/settings')
  })
})

describe('Reserved Office Update Reminder UI Slots (default null vs populated)', () => {
  it('keeps all 3 slots completely clean/hidden when updateState is null (default) with zero network checks', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    expect(officeUpdateState.value).toBeNull()
    expect(hasOfficeUpdate.value).toBe(false)
    expect(showOfficeUpdateIsland.value).toBe(false)

    // Slot 1: Settings gear badge dot in AppSidebar
    const sidebar = track(mount(AppSidebar, {
      props: { companionDomain: true, collapsed: false },
      global: {
        plugins: [makeI18n('zh-CN')],
        stubs: { BrandLogo: true, TinadecCalligraphy: true, PersonalAvatar: true },
      },
    }))
    expect(sidebar.find('[data-testid="settings-update-dot"]').exists()).toBe(false)

    // Slot 2: Bottom-right floating island
    const island = track(mount(UpdateReminderIsland, {
      global: { plugins: [makeI18n('zh-CN')] },
    }))
    expect(island.find('[data-testid="update-reminder-island"]').exists()).toBe(false)

    // Slot 3: Settings -> About structured version card
    const about = track(mount(AboutSection, {
      global: {
        plugins: [makeI18n('zh-CN')],
        stubs: { AboutHero: true },
      },
    }))
    await flushPromises()
    expect(about.find('[data-testid="about-update-card"]').exists()).toBe(true)
    expect(about.find('[data-testid="about-update-calm"]').exists()).toBe(true)
    expect(about.find('[data-testid="about-update-available"]').exists()).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('renders all 3 slots cleanly when updateState is populated and supports dismiss + navigation + install CTA', async () => {
    const onInstall = vi.fn()
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()

    setOfficeUpdateReminder({
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      releaseTitle: 'Denv & Companion Update',
      highlights: ['Unified Interconnect Network', 'Reserved update reminder slots'],
      releaseUrl: 'https://github.com/Tinadec/TinadecOffice/releases/tag/v0.2.0',
      onInstall,
    })

    // Slot 1: Settings gear dot appears
    const sidebar = track(mount(AppSidebar, {
      props: { companionDomain: true, collapsed: false },
      global: {
        plugins: [makeI18n('zh-CN')],
        stubs: { BrandLogo: true, TinadecCalligraphy: true, PersonalAvatar: true },
      },
    }))
    expect(sidebar.find('[data-testid="settings-update-dot"]').exists()).toBe(true)

    // Slot 2: Bottom-right island appears with version, highlights, and actions
    const island = track(mount(UpdateReminderIsland, {
      global: { plugins: [makeI18n('zh-CN'), router] },
    }))
    expect(island.find('[data-testid="update-reminder-island"]').exists()).toBe(true)
    expect(island.get('[data-testid="update-reminder-version"]').text()).toBe('v0.2.0')
    expect(island.get('[data-testid="update-reminder-highlights"]').text()).toContain('Unified Interconnect Network')

    await island.get('[data-testid="update-reminder-install"]').trigger('click')
    expect(onInstall).toHaveBeenCalledTimes(1)

    await island.get('[data-testid="update-reminder-details"]').trigger('click')
    await flushPromises()
    expect(pendingSettingsSection.value).toBe('about')
    expect(router.currentRoute.value.path).toBe('/settings')

    // Remind later dismisses the floating island without clearing the About card or Settings dot
    await island.get('[data-testid="update-reminder-later"]').trigger('click')
    await flushPromises()
    expect(island.find('[data-testid="update-reminder-island"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="settings-update-dot"]').exists()).toBe(true)

    // Slot 3: Settings -> About renders version delta, highlights, and install CTA
    const about = track(mount(AboutSection, {
      global: {
        plugins: [makeI18n('zh-CN')],
        stubs: { AboutHero: true },
      },
    }))
    await flushPromises()
    expect(about.find('[data-testid="about-update-calm"]').exists()).toBe(false)
    expect(about.find('[data-testid="about-update-available"]').exists()).toBe(true)
    expect(about.get('[data-testid="about-update-delta"]').text()).toContain('v0.1.0 → v0.2.0')
    expect(about.get('[data-testid="about-update-highlights"]').text()).toContain('Reserved update reminder slots')

    await about.get('[data-testid="about-update-install-btn"]').trigger('click')
    expect(onInstall).toHaveBeenCalledTimes(2)

    // Clearing updateState hides all update UI again
    setOfficeUpdateReminder(null)
    await flushPromises()
    expect(sidebar.find('[data-testid="settings-update-dot"]').exists()).toBe(false)
    expect(about.find('[data-testid="about-update-available"]').exists()).toBe(false)
    expect(about.find('[data-testid="about-update-calm"]').exists()).toBe(true)
  })

  it('re-shows island if a newer version arrives after dismissing an older version', () => {
    setOfficeUpdateReminder({
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      highlights: ['First'],
    })
    expect(showOfficeUpdateIsland.value).toBe(true)
    dismissOfficeUpdateReminder()
    expect(showOfficeUpdateIsland.value).toBe(false)

    setOfficeUpdateReminder({
      currentVersion: '0.1.0',
      latestVersion: '0.3.0',
      highlights: ['Second'],
    })
    expect(showOfficeUpdateIsland.value).toBe(true)
  })
})
