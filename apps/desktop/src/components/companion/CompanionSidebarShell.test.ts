// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import AppSidebar from '@/components/AppSidebar.vue'
import CompanionContactsRail from '@/components/companion/CompanionContactsRail.vue'
import CompanionAvatar from '@/components/companion/CompanionAvatar.vue'
import CompanionCenterPage from '@/pages/CompanionCenterPage.vue'
import {
  COMPANION_SIDEBAR_COLLAPSED_KEY,
  readCompanionSidebarCollapsed,
  useCompanionSidebarState,
  writeCompanionSidebarCollapsed,
} from '@/composables/useCompanionSidebarState'
import { workspaceListStorageKey } from '@/composables/useWorkspaceList'
import {
  activity,
  companions,
  conversations,
  liveProposals,
  resetCompanionStore,
  selectedCompanionId,
  selectedConversationId,
} from '@/lib/companionStore'
import { companionApi, type CompanionConversation, type CompanionSummary } from '@/lib/companionApi'
import { pendingSettingsSection } from '@/lib/pageRequests'
import { __resetPanelStylesForTests } from '@/composables/usePanelStyles'

function makeI18n(locale: 'en' | 'zh-CN' = 'zh-CN') {
  return createI18n({
    legacy: false,
    locale,
    fallbackLocale: 'en',
    messages: { en, 'zh-CN': zhCN },
  })
}

function makeBot(overrides: Partial<CompanionSummary> = {}): CompanionSummary {
  return {
    id: overrides.id ?? 'bot-alpha',
    name: overrides.name ?? 'Alpha',
    tagline: overrides.tagline ?? 'Architecture partner',
    avatar: overrides.avatar ?? 'vector:ghost:indigo',
    role: overrides.role ?? 'autonomous',
    status: overrides.status ?? 'active',
    autonomy_enabled: overrides.autonomy_enabled ?? true,
    autonomy_paused: overrides.autonomy_paused ?? false,
    current_activity: overrides.current_activity ?? 'idle',
    created_at: overrides.created_at ?? '2026-12-01T00:00:00Z',
    updated_at: overrides.updated_at ?? '2026-12-01T00:00:00Z',
    ...overrides,
  } as CompanionSummary
}

function makeGroup(overrides: Partial<CompanionConversation> = {}): CompanionConversation {
  return {
    id: overrides.id ?? 'grp-design',
    kind: 'group',
    title: overrides.title ?? 'Design Sync',
    members: overrides.members ?? [
      { member_kind: 'companion', companion_id: 'bot-alpha', display_name: 'Alpha' },
      { member_kind: 'companion', companion_id: 'bot-beta', display_name: 'Beta' },
    ],
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  } as CompanionConversation
}

let mountedWrappers: VueWrapper[] = []

function track<T extends VueWrapper>(wrapper: T): T {
  mountedWrappers.push(wrapper)
  return wrapper
}

beforeEach(() => {
  localStorage.clear()
  resetCompanionStore()
  __resetPanelStylesForTests()
  pendingSettingsSection.value = null
  // Stub native Popover API methods not implemented in happy-dom
  if (typeof HTMLElement !== 'undefined' && !('hidePopover' in HTMLElement.prototype)) {
    Object.defineProperty(HTMLElement.prototype, 'hidePopover', {
      configurable: true,
      value: vi.fn(),
    })
  }
})

afterEach(() => {
  for (const w of mountedWrappers) {
    w.unmount()
  }
  mountedWrappers = []
  vi.restoreAllMocks()
  resetCompanionStore()
  localStorage.clear()
})

describe('useCompanionSidebarState', () => {
  it('defaults to expanded, persists toggles to localStorage, and tolerates storage errors', () => {
    expect(readCompanionSidebarCollapsed()).toBe(false)

    const state = useCompanionSidebarState()
    expect(state.collapsed.value).toBe(false)

    state.toggleCollapsed()
    expect(state.collapsed.value).toBe(true)
    expect(localStorage.getItem(COMPANION_SIDEBAR_COLLAPSED_KEY)).toBe('true')
    expect(readCompanionSidebarCollapsed()).toBe(true)

    state.setCollapsed(false)
    expect(state.collapsed.value).toBe(false)
    expect(localStorage.getItem(COMPANION_SIDEBAR_COLLAPSED_KEY)).toBe('false')

    const brokenStorage = {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('denied') },
    } as unknown as Storage
    expect(readCompanionSidebarCollapsed(brokenStorage)).toBe(false)
    expect(() => writeCompanionSidebarCollapsed(true, brokenStorage)).not.toThrow()
  })
})

describe('AppSidebar unified shell in Companion domain', () => {
  it('shares the exact topbar and footer with flat/spatial mode, renders #companion-body, and preserves workspace order', async () => {
    localStorage.setItem(workspaceListStorageKey, JSON.stringify({
      collapsed: false,
      collapsedKeys: [],
      allKeys: [],
      order: ['user::free', 'proj-1', 'proj-2'],
    }))

    const wrapper = track(mount(AppSidebar, {
      props: {
        companionDomain: true,
        companionCenterActive: true,
        collapsed: false,
      },
      slots: {
        'companion-body': ({ collapsed }: { collapsed: boolean }) =>
          `<div data-testid="custom-middle" data-collapsed="${collapsed}">Middle</div>`,
      },
      global: {
        plugins: [makeI18n('zh-CN')],
        stubs: {
          BrandLogo: true,
          TinadecCalligraphy: true,
          PersonalAvatar: true,
        },
      },
    }))

    // Exact shared topbar, no extra "伙伴中心" pill, no work-domain nav/workspace list
    expect(wrapper.find('.sidebar-topbar').exists()).toBe(true)
    expect(wrapper.find('.sidebar-topbar .brand').exists()).toBe(true)
    expect(wrapper.find('.companion-rail-top').exists()).toBe(false)
    expect(wrapper.find('.companion-rail-title').exists()).toBe(false)
    expect(wrapper.find('.sidebar-nav').exists()).toBe(false)
    expect(wrapper.find('.workspace-section').exists()).toBe(false)

    // Custom companion middle slot rendered
    const slotHost = wrapper.get('[data-testid="sidebar-companion-body"]')
    expect(slotHost.text()).toContain('Middle')
    expect(slotHost.html()).toContain('data-collapsed="false"')

    // Unified footer: profile entry + 4 shell actions (view switcher popover, Denv window, settings, collapse)
    expect(wrapper.find('.sidebar-footer').exists()).toBe(true)
    expect(wrapper.find('.sidebar-profile').exists()).toBe(true)
    const footerActions = wrapper.findAll('.sidebar-footer-action')
    expect(footerActions).toHaveLength(4)
    expect(wrapper.find('[data-testid="sidebar-denv-btn"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="sidebar-settings-btn"]').exists()).toBe(true)

    // 3-view workspace switcher popover exposes Chat, Spatial Canvas, and Board (no isolated Companion Center primary tab)
    const viewButtons = wrapper.findAll('.sidebar-view-menu button')
    expect(viewButtons).toHaveLength(3)
    expect(viewButtons[0]!.attributes('data-testid')).toBe('sidebar-view-chat')
    expect(viewButtons[1]!.attributes('data-testid')).toBe('sidebar-view-canvas')
    expect(viewButtons[2]!.attributes('data-testid')).toBe('sidebar-view-board')

    // Emits toggle-collapse, go-settings, and change-view cleanly
    await wrapper.get('[data-testid="sidebar-settings-btn"]').trigger('click')
    expect(wrapper.emitted('go-settings')).toHaveLength(1)
    await footerActions[3]!.trigger('click')
    expect(wrapper.emitted('toggle-collapse')).toHaveLength(1)
    await viewButtons[0]!.trigger('click')
    expect(wrapper.emitted('change-view')?.[0]).toEqual(['flat'])

    // Saved work-domain workspace order must NOT be clobbered by companionDomain mount
    const saved = JSON.parse(localStorage.getItem(workspaceListStorageKey) ?? '{}')
    expect(saved.order).toEqual(['user::free', 'proj-1', 'proj-2'])
  })

  it('propagates collapsed state to root class, footer action column, and #companion-body slot', async () => {
    const wrapper = track(mount(AppSidebar, {
      props: {
        companionDomain: true,
        companionCenterActive: true,
        collapsed: true,
      },
      slots: {
        'companion-body': ({ collapsed }: { collapsed: boolean }) =>
          `<div data-testid="custom-middle" data-collapsed="${collapsed}">Rail</div>`,
      },
      global: {
        plugins: [makeI18n('en')],
        stubs: {
          BrandLogo: true,
          TinadecCalligraphy: true,
          PersonalAvatar: true,
        },
      },
    }))

    expect(wrapper.find('aside.sidebar').classes()).toContain('sidebar-collapsed')
    expect(wrapper.find('.sidebar-footer-actions').classes()).toContain('sidebar-footer-actions-collapsed')
    expect(wrapper.get('[data-testid="sidebar-companion-body"]').html()).toContain('data-collapsed="true"')
  })
})

describe('CompanionContactsRail expanded & collapsed modes with CompanionAvatar', () => {
  it('renders DM companions and groups with CompanionAvatar, supports search/filter, and has zero duplicate topbar/footer chrome', async () => {
    companions.value = [
      makeBot({ id: 'bot-alpha', name: 'Alpha', tagline: 'Frontend architect', avatar: 'vector:fox:amber' }),
      makeBot({ id: 'bot-beta', name: 'Beta', tagline: 'Security auditor', avatar: '', autonomy_paused: true }),
    ]
    conversations.value = [
      makeGroup({ id: 'grp-design', title: 'Design Council' }),
    ]
    liveProposals.value = [
      {
        proposalId: 'prop-1',
        companionId: 'bot-alpha',
        conversationId: null,
        kind: 'mandate',
        action: 'run',
        status: 'proposed',
        summary: 'Approve deploy',
        payload: null,
      },
    ]
    selectedCompanionId.value = 'bot-alpha'
    selectedConversationId.value = null

    const wrapper = track(mount(CompanionContactsRail, {
      props: { collapsed: false, live2dSlugs: [] },
      global: { plugins: [makeI18n('en')] },
    }))

    // No duplicate topbar, no "伙伴中心" pill, no separate footer
    expect(wrapper.find('.companion-rail-top').exists()).toBe(false)
    expect(wrapper.find('.companion-rail-title').exists()).toBe(false)
    expect(wrapper.find('.companion-rail-footer').exists()).toBe(false)

    // Renders CompanionAvatar for both DM bots and group member collage
    const avatars = wrapper.findAllComponents(CompanionAvatar)
    expect(avatars.length).toBeGreaterThanOrEqual(4) // 2 DM bots + 2 group member collage avatars
    expect(wrapper.findAll('[data-testid="companion-contact-bot"]')).toHaveLength(2)
    expect(wrapper.findAll('[data-testid="companion-contact-group"]')).toHaveLength(1)

    // Search filters companions & groups
    const search = wrapper.get('[data-testid="companion-rail-search"]')
    await search.setValue('Security')
    expect(wrapper.findAll('[data-testid="companion-contact-bot"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="companion-contact-bot"]').text()).toContain('Beta')
    expect(wrapper.findAll('[data-testid="companion-contact-group"]')).toHaveLength(0)

    await search.setValue('nonexistent-xyz')
    expect(wrapper.find('[data-testid="companion-rail-empty"]').exists()).toBe(true)

    await search.setValue('')
    // Clicking edit emits edit-companion without breaking selection
    await wrapper.findAll('[data-testid="companion-contact-edit"]')[1]!.trigger('click')
    expect(wrapper.emitted('edit-companion')?.[0]).toEqual(['bot-beta'])

    // Clicking group switches selectedConversationId
    await wrapper.get('[data-testid="companion-contact-group"]').trigger('click')
    expect(selectedConversationId.value).toBe('grp-design')
    expect(selectedCompanionId.value).toBe('bot-alpha')
  })

  it('renders avatars-only collapsed rail with rich tooltips, unread badge, and clickable conversation switching', async () => {
    companions.value = [
      makeBot({ id: 'bot-alpha', name: 'Alpha', avatar: 'vector:ghost:indigo' }),
      makeBot({ id: 'bot-beta', name: 'Beta', avatar: 'vector:cat:coral' }),
    ]
    conversations.value = [
      makeGroup({ id: 'grp-sync', title: 'Core Sync' }),
    ]
    activity.value = []
    liveProposals.value = [
      {
        proposalId: 'prop-1',
        companionId: 'bot-beta',
        conversationId: null,
        kind: 'mandate',
        action: 'exec',
        status: 'proposed',
        summary: 'Needs review',
        payload: null,
      },
      {
        proposalId: 'prop-2',
        companionId: 'bot-beta',
        conversationId: null,
        kind: 'mandate',
        action: 'exec',
        status: 'proposed',
        summary: 'Needs review 2',
        payload: null,
      },
    ]
    selectedCompanionId.value = 'bot-alpha'
    selectedConversationId.value = null

    const wrapper = track(mount(CompanionContactsRail, {
      props: { collapsed: true, live2dSlugs: [] },
      global: { plugins: [makeI18n('en')] },
    }))

    // Search input and filter pills are hidden in collapsed mode
    expect(wrapper.find('[data-testid="companion-rail-search"]').exists()).toBe(false)
    expect(wrapper.find('.companion-rail-filters').exists()).toBe(false)
    expect(wrapper.find('.rail-contact-copy').exists()).toBe(false)

    // Avatars rendered for DM bots + group collage
    expect(wrapper.findAllComponents(CompanionAvatar).length).toBeGreaterThanOrEqual(4)

    const botButtons = wrapper.findAll('[data-testid="companion-contact-bot"]')
    expect(botButtons).toHaveLength(2)
    expect(botButtons[0]!.classes()).toContain('active')
    expect(botButtons[0]!.attributes('title')).toContain('Alpha')

    // Beta shows unread badge "2" and tooltip includes name + pending info
    expect(botButtons[1]!.attributes('title')).toContain('Beta')
    expect(botButtons[1]!.attributes('title')).toContain('2 pending')
    expect(botButtons[1]!.get('[data-testid="companion-rail-unread"]').text()).toBe('2')

    // Clicking collapsed bot avatar switches active DM
    await botButtons[1]!.trigger('click')
    expect(selectedCompanionId.value).toBe('bot-beta')
    expect(selectedConversationId.value).toBeNull()

    // Clicking collapsed group avatar switches active group chat
    const groupBtn = wrapper.get('[data-testid="companion-contact-group"]')
    expect(groupBtn.attributes('title')).toContain('Core Sync')
    await groupBtn.trigger('click')
    expect(selectedConversationId.value).toBe('grp-sync')
  })
})

describe('CompanionCenterPage unified AppSidebar integration', () => {
  it('mounts AppSidebar with CompanionContactsRail in #companion-body and toggles collapsed rail state end-to-end', async () => {
    vi.spyOn(companionApi, 'listCompanions').mockResolvedValue([
      makeBot({ id: 'bot-alpha', name: 'Alpha' }),
    ])
    vi.spyOn(companionApi, 'listActivity').mockResolvedValue([])
    vi.spyOn(companionApi, 'listAllConversations').mockResolvedValue([])
    vi.spyOn(companionApi, 'listConnectionsOverview').mockResolvedValue([])
    vi.spyOn(companionApi, 'getSettings').mockResolvedValue({
      main_companion_id: 'bot-alpha',
      max_bot_hop_depth: 3,
    } as Awaited<ReturnType<typeof companionApi.getSettings>>)
    vi.spyOn(companionApi, 'listCompanionAvatars').mockResolvedValue([])

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/space', component: { template: '<div />' } },
        { path: '/settings', component: { template: '<div />' } },
        { path: '/companion-center', component: { template: '<div />' } },
      ],
    })
    await router.push('/companion-center')
    await router.isReady()

    const wrapper = track(mount(CompanionCenterPage, {
      global: {
        plugins: [makeI18n('zh-CN'), router],
        stubs: {
          AppHeader: true,
          BrandLogo: true,
          TinadecCalligraphy: true,
          PersonalAvatar: true,
          CompanionThreadWorkspace: true,
          CompanionRightDock: true,
          CompanionProfileStudio: true,
          CompanionDenvBridgePanel: true,
          CompanionBusinessCardPopover: true,
        },
      },
    }))
    await flushPromises()

    const sidebar = wrapper.findComponent(AppSidebar)
    expect(sidebar.exists()).toBe(true)
    expect(sidebar.props('companionDomain')).toBe(true)
    expect(sidebar.props('companionCenterActive')).toBe(true)
    expect(sidebar.props('collapsed')).toBe(false)

    // Expanded initially
    const shell = wrapper.get('.companion-center-shell')
    expect(shell.classes()).not.toContain('companion-center-shell--collapsed')
    expect(wrapper.find('[data-testid="companion-rail-search"]').exists()).toBe(true)

    // Click collapse button in AppSidebar footer
    const footerActions = wrapper.findAll('.sidebar-footer-action')
    expect(footerActions).toHaveLength(4)
    await footerActions[3]!.trigger('click')
    await flushPromises()

    expect(shell.classes()).toContain('companion-center-shell--collapsed')
    expect(sidebar.props('collapsed')).toBe(true)
    expect(wrapper.find('[data-testid="companion-rail-search"]').exists()).toBe(false)
    expect(wrapper.find('.sidebar-footer-actions').classes()).toContain('sidebar-footer-actions-collapsed')
    expect(localStorage.getItem(COMPANION_SIDEBAR_COLLAPSED_KEY)).toBe('true')

    // Click Denv/Interconnect button in AppSidebar footer navigates cleanly to Settings -> peers
    await wrapper.get('[data-testid="sidebar-denv-btn"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/settings')
    expect(pendingSettingsSection.value).toBe('peers')

    // Click settings button navigates to /settings with companions section requested
    await wrapper.get('[data-testid="sidebar-settings-btn"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/settings')
    expect(pendingSettingsSection.value).toBe('companions')
  })
})
