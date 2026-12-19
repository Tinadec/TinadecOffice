// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type RouteRecordRaw } from 'vue-router'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import { appRoutes } from '@/router'
import ChatHeader from '@/components/ChatHeader.vue'
import WelcomeScreen from '@/components/WelcomeScreen.vue'
import AppSidebar from '@/components/AppSidebar.vue'
import CompanionMinimalWorkspace from '@/components/companion/CompanionMinimalWorkspace.vue'
import {
  resetWelcomeIntent,
  useWelcomeIntent,
} from '@/composables/useWelcomeIntent'
import {
  getBindingForSession,
  resetSessionPartnerBindingsForTests,
} from '@/composables/useSessionPartnerBinding'
import {
  resetWorkspaceCanvasState,
  useWorkspaceCanvas,
} from '@/composables/useWorkspaceCanvas'
import {
  dispatchInlineSpatialExpand,
  formatUiActionMessage,
} from '@/lib/intelligentUiActionBridge'
import { homeController } from '@/controllers/HomeController'
import {
  companions,
  conversations,
  liveProposals,
  resetCompanionStore,
  selectedCompanionId,
  selectedConversationId,
} from '@/lib/companionStore'
import { companionApi, type CompanionConversation, type CompanionSummary } from '@/lib/companionApi'
import { companionTopicApi } from '@/lib/companionTopicApi'
import { resetDenvChannelBridgeForTests } from '@/composables/useDenvChannelBridge'
import { resetHostAccessForTests, setGatewayConnectionLiveness, setHostAccessStatus } from '@/lib/hostAccess'

function makeI18n(locale: 'en' | 'zh-CN' = 'en') {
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
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  } as CompanionSummary
}

function makeGroup(overrides: Partial<CompanionConversation> = {}): CompanionConversation {
  return {
    id: overrides.id ?? 'grp-core',
    kind: 'group',
    title: overrides.title ?? 'Core Squad',
    members: [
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
  resetWelcomeIntent()
  resetSessionPartnerBindingsForTests()
  resetWorkspaceCanvasState()
  resetCompanionStore()
  resetDenvChannelBridgeForTests()
  delete (window as unknown as { tinadec?: unknown }).tinadec
  resetHostAccessForTests()
  setHostAccessStatus({ state: 'ready', managed: true })
  setGatewayConnectionLiveness(true, true)
  homeController.projects.value = [
    {
      id: 'proj-alpha',
      name: 'Alpha Repo',
      path: 'C:/repos/alpha',
      lifecycle_status: 'active',
    } as never,
  ]
  homeController.sessions.value = [
    {
      id: 'sess-101',
      project_id: 'proj-alpha',
      title: 'Fix concurrency race',
      view_mode: 'flat',
    } as never,
  ]
  homeController.selectedProjectId.value = 'proj-alpha'
  homeController.selectedSessionId.value = 'sess-101'
})

afterEach(() => {
  for (const w of mountedWrappers) {
    w.unmount()
  }
  mountedWrappers = []
  resetWelcomeIntent()
  resetSessionPartnerBindingsForTests()
  resetWorkspaceCanvasState()
  resetCompanionStore()
  resetDenvChannelBridgeForTests()
  delete (window as unknown as { tinadec?: unknown }).tinadec
  resetHostAccessForTests()
  vi.restoreAllMocks()
})

describe('Unified Workspace Stage, Segmented [ Stream | Canvas ] & /space Redirect', () => {
  it('redirects /space to /?canvas=expanded preserving sessionId and boardId, and redirects /companion-center', async () => {
    const stubbedRoutes: RouteRecordRaw[] = appRoutes.map((route) => {
      if ('redirect' in route && route.redirect) return route
      return {
        ...route,
        component: { template: '<div />' },
        ...(route.children
          ? { children: route.children.map((child) => ({ ...child, component: { template: '<div />' } })) }
          : {}),
      } as RouteRecordRaw
    })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: stubbedRoutes,
    })

    await router.push('/space?sessionId=sess-101&boardId=prj:proj-alpha')
    await router.isReady()
    expect(router.currentRoute.value.path).toBe('/')
    expect(router.currentRoute.value.query.canvas).toBe('expanded')
    expect(router.currentRoute.value.query.sessionId).toBe('sess-101')
    expect(router.currentRoute.value.query.boardId).toBe('prj:proj-alpha')

    await router.push('/companion-center?companionId=bot-alpha')
    expect(router.currentRoute.value.path).toBe('/')
    expect(router.currentRoute.value.query.companion).toBe('drawer')
    expect(router.currentRoute.value.query.companionId).toBe('bot-alpha')

    await router.push('/buddy')
    expect(router.currentRoute.value.path).toBe('/')
    expect(router.currentRoute.value.query.companion).toBe('drawer')
  })

  it('switches cleanly between Stream and Canvas via persistent ChatHeader segmented control with zero mystery icons', async () => {
    const canvas = useWorkspaceCanvas()

    const wrapper = track(mount(ChatHeader, {
      props: { currentSession: homeController.sessions.value[0] ?? null },
      global: { plugins: [makeI18n('en')] },
    }))
    await flushPromises()

    // Mystery drawer & popout icons are completely gone from ChatHeader
    expect(wrapper.find('[data-testid="workspace-companion-drawer-btn"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="workspace-companion-popout-btn"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="workspace-stage-switcher"]').exists()).toBe(true)

    expect(canvas.expanded.value).toBe(false)
    await wrapper.get('[data-testid="workspace-canvas-toggle"]').trigger('click')
    expect(canvas.expanded.value).toBe(true)
    expect(canvas.boardId.value).toBe('prj:proj-alpha')

    await wrapper.get('[data-testid="workspace-stream-tab"]').trigger('click')
    expect(canvas.expanded.value).toBe(false)

    // Inline SpatialSlice expansion expands in-place with focusObjectId preserved
    dispatchInlineSpatialExpand({
      boardId: 'prj:proj-alpha',
      focusNodeId: 'node-arch-1',
    })
    expect(canvas.expanded.value).toBe(true)
    expect(canvas.boardId.value).toBe('prj:proj-alpha')
    expect(canvas.focusObjectId.value).toBe('node-arch-1')

    // ui.action formatting helper
    expect(formatUiActionMessage({
      type: 'ui.action',
      specId: 'spec-1',
      componentId: 'act-1',
      actionId: 'deploy_canary',
      payload: { region: 'us-east' },
      timestamp: Date.now(),
    })).toBe('[ui.action:deploy_canary] region=us-east')
  })
})

describe('Welcome Launchpad, Sidebar Companion Live Bar & Minimal 2-Pane Companion Window', () => {
  it('provides single-column Project + Session Partner dual-picker in Project mode, and switches to Autonomous Companion mode via right toggle', async () => {
    companions.value = [makeBot({ id: 'bot-nova', name: 'Nova', tagline: 'Design & architecture' })]
    const welcomeIntent = useWelcomeIntent()
    const popoutSpy = vi.fn(async () => ({ open: true, mode: 'overview' }))
    ;(window as unknown as { tinadec?: Record<string, unknown> }).tinadec = {
      isWebShim: true,
      openCompanionControlWindow: popoutSpy,
      onHostStatusChanged: () => () => {},
    }

    const wrapper = track(mount(WelcomeScreen, {
      attachTo: document.body,
      props: {
        projects: homeController.projects.value,
        selectedProjectId: 'proj-alpha',
        sessionId: 'sess-101',
      },
      global: {
        plugins: [makeI18n('en')],
        stubs: { Teleport: true },
      },
    }))
    await flushPromises()

    expect(welcomeIntent.mode.value).toBe('project')
    expect(wrapper.get('[data-testid="welcome-target-pill"]').text()).toContain('Alpha Repo')

    // Open dual-picker popover in Project mode -> has BOTH Project picker and Session Partner Avatar picker
    await wrapper.get('[data-testid="welcome-target-pill"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="welcome-section-projects"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="welcome-section-partner-avatar"]').exists()).toBe(true)

    // Switch bound Session Partner Avatar from pixel pet -> Live2D and verify per-session persistence
    await wrapper.get('[data-testid="welcome-partner-tab-live2d"]').trigger('click')
    await wrapper.get('[data-testid="welcome-pick-partner-live2d-haru"]').trigger('click')
    expect(getBindingForSession('sess-101')).toMatchObject({
      avatarKind: 'live2d',
      slug: 'haru',
      name: 'Haru',
    })

    // Right-side toggle exclusively switches Work Session <-> Autonomous Companion mode
    await wrapper.get('[data-testid="welcome-intent-toggle"]').trigger('click')
    await flushPromises()
    expect(welcomeIntent.mode.value).toBe('companion')
    expect(wrapper.get('[data-testid="welcome-target-pill"]').text()).toContain('Nova')

    // In Companion mode, popover lists Autonomous Companions and popout window entry
    await wrapper.get('[data-testid="welcome-target-pill"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="welcome-section-companions"]').exists()).toBe(true)
    await wrapper.get('[data-testid="welcome-pick-companion-bot-nova"]').trigger('click')
    expect(selectedCompanionId.value).toBe('bot-nova')

    await wrapper.get('[data-testid="welcome-target-pill"]').trigger('click')
    await wrapper.get('[data-testid="welcome-open-companion-window"]').trigger('click')
    expect(popoutSpy).toHaveBeenCalledTimes(1)

    // Toggle flips cleanly back to project mode
    await wrapper.get('[data-testid="welcome-intent-toggle"]').trigger('click')
    expect(welcomeIntent.mode.value).toBe('project')
  })

  it('shows calm Companions live bar above AppSidebar footer with zero mystery view-switcher button', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('board/summary')) {
        return new Response(JSON.stringify({ needs_action_count: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.includes('peers') || url.includes('peer-devices')) {
        return new Response(JSON.stringify({ devices: [], mounts: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.includes('orchestration')) {
        return new Response(JSON.stringify({ nodes: [], edges: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    companions.value = [makeBot({ id: 'bot-alpha', name: 'Alpha' })]
    liveProposals.value = [
      {
        proposalId: 'prop-sidebar-1',
        companionId: 'bot-alpha',
        conversationId: null,
        kind: 'mandate',
        action: 'Check PR',
        summary: 'Ready for review',
        status: 'proposed',
        payload: null,
      },
    ]
    const popoutSpy = vi.fn(async () => ({ open: true, mode: 'overview' }))
    ;(window as unknown as { tinadec?: Record<string, unknown> }).tinadec = {
      isWebShim: true,
      openCompanionControlWindow: popoutSpy,
      onHostStatusChanged: () => () => {},
    }

    const wrapper = track(mount(AppSidebar, {
      props: {
        projects: homeController.projects.value,
        sessions: homeController.sessions.value,
        collapsed: false,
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
    await flushPromises()

    // Mystery 4th bottom-left view-switcher button & popover are completely removed
    expect(wrapper.find('.sidebar-view-menu').exists()).toBe(false)
    expect(wrapper.findAll('.sidebar-footer-action')).toHaveLength(3)
    expect(wrapper.find('[data-testid="sidebar-denv-live-dot"]').exists()).toBe(true)

    // Companions live bar sits above footer with subtle amber dot for pending proposal & launches window
    const bar = wrapper.get('[data-testid="sidebar-companion-bar"]')
    expect(bar.text()).toContain('Companions')
    expect(bar.find('[data-testid="sidebar-companion-pending-dot"]').exists()).toBe(true)
    await bar.trigger('click')
    expect(popoutSpy).toHaveBeenCalledTimes(1)
  })

  it('renders minimal 2-pane Companion workspace with zero 5-tab chrome, status dots, inline proposals, and hidden-by-default info drawer', async () => {
    companions.value = [
      makeBot({ id: 'bot-alpha', name: 'Alpha', current_activity: 'thinking' }),
      makeBot({ id: 'bot-beta', name: 'Beta', current_activity: 'idle' }),
    ]
    conversations.value = [makeGroup({ id: 'grp-core', title: 'Core Squad' })]
    liveProposals.value = [
      {
        proposalId: 'prop-1',
        companionId: 'bot-alpha',
        conversationId: 'dm-alpha',
        kind: 'mandate',
        action: 'Pin architecture diagram to board',
        summary: 'Attach latest latency diagram to the project spatial board.',
        status: 'proposed',
        payload: null,
      },
    ]
    selectedCompanionId.value = 'bot-alpha'
    selectedConversationId.value = null

    vi.spyOn(companionApi, 'listCompanions').mockResolvedValue(companions.value)
    vi.spyOn(companionApi, 'listActivity').mockResolvedValue([])
    vi.spyOn(companionApi, 'listAllConversations').mockResolvedValue(conversations.value)
    vi.spyOn(companionApi, 'listConnectionsOverview').mockResolvedValue([])
    vi.spyOn(companionApi, 'getSettings').mockResolvedValue({ main_companion_id: 'bot-alpha' } as never)
    vi.spyOn(companionApi, 'listCompanionAvatars').mockResolvedValue([])
    vi.spyOn(companionApi, 'ensurePrivateConversation').mockResolvedValue({ id: 'dm-alpha', kind: 'private' } as never)
    vi.spyOn(companionApi, 'listMessages').mockResolvedValue([
      { id: 'c1', author_kind: 'companion', body: 'Morning check complete. One proposal awaits review.' } as never,
    ])
    vi.spyOn(companionApi, 'listConversationRecruitmentEvents').mockResolvedValue([])
    vi.spyOn(companionTopicApi, 'listTopics').mockResolvedValue([
      {
        id: 'topic-release-1',
        kind: 'topic',
        title: 'CI Stabilization',
        parent_conversation_id: 'grp-core',
        root_message_id: 'm-root',
        reply_count: 3,
        participant_companions: [],
        last_reply_preview: 'All green',
        last_reply_at: '2026-12-01T01:00:00Z',
        members: [],
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T01:00:00Z',
      } as never,
    ])
    const sendSpy = vi.spyOn(companionApi, 'sendMessage').mockResolvedValue({} as never)

    const wrapper = track(mount(CompanionMinimalWorkspace, {
      props: { initialCompanionId: 'bot-alpha' },
      global: {
        plugins: [makeI18n('en')],
        stubs: {
          AppHeader: true,
          BrandLogo: true,
          CompanionDenvBridgePanel: true,
          CompanionConnectionPanel: true,
          CompanionProfileStudio: true,
          PetsSection: true,
        },
      },
    }))
    await flushPromises()

    // Zero legacy 5-tab admin panel, single unified Partner brand lockup
    expect(wrapper.find('[data-testid="control-overview-tabs"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="companion-minimal-workspace"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="partner-brand-lockup"]')).toHaveLength(1)

    // Left pane lists bots + group with minimal status dots & collapses cleanly to avatar rail
    const items = wrapper.findAll('[data-testid="companion-minimal-item"]')
    expect(items.length).toBe(3)
    const dots = wrapper.findAll('[data-testid="companion-status-dot"]')
    expect(dots[0]?.attributes('data-status')).toBe('pending')

    // Unified + menu offers New Partner (Acquire Modal), Templates, New Group, Import, and Asset Library
    await wrapper.get('[data-testid="companion-create-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="companion-create-menu"]').exists()).toBe(true)
    await wrapper.get('[data-testid="companion-create-bot-option"]').trigger('click')
    expect(wrapper.find('[data-testid="partner-acquire-modal"]').exists()).toBe(true)
    await wrapper.get('[data-testid="partner-acquire-tab-templates"]').trigger('click')
    expect(wrapper.find('[data-testid="partner-acquire-panel-templates"]').exists()).toBe(true)
    await wrapper.get('[data-testid="partner-acquire-close"]').trigger('click')
    expect(wrapper.find('[data-testid="partner-acquire-modal"]').exists()).toBe(false)

    await wrapper.get('[data-testid="companion-create-toggle"]').trigger('click')
    await wrapper.get('[data-testid="companion-create-group-option"]').trigger('click')
    expect(wrapper.find('[data-testid="companion-create-group-form"]').exists()).toBe(true)

    // Collapsible Group Sub-Topics tree expands and supports archiving
    await wrapper.get('[data-testid="companion-group-topics-toggle"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="companion-group-subtopic-tree"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="companion-subtopic-item"]')).toHaveLength(1)
    await wrapper.get('[data-testid="companion-subtopic-archive-btn"]').trigger('click')
    expect(wrapper.findAll('[data-testid="companion-subtopic-item"]')).toHaveLength(0)

    await wrapper.get('[data-testid="companion-nav-collapse"]').trigger('click')
    expect(wrapper.find('[data-testid="companion-nav-expand"]').exists()).toBe(true)
    await wrapper.get('[data-testid="companion-nav-expand"]').trigger('click')
    expect(wrapper.find('[data-testid="companion-nav-collapse"]').exists()).toBe(true)

    // Info drawer is hidden by default and opens on click with Partner Inbox dock & inline avatar customizer
    expect(wrapper.find('[data-testid="companion-info-drawer"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="companion-nav-splitter"]').exists()).toBe(true)
    await wrapper.get('[data-testid="companion-info-drawer-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="companion-info-drawer"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="companion-right-splitter"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="partner-inbox-dock"]').exists()).toBe(true)

    await wrapper.get('[data-testid="companion-edit-avatar-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="companion-inline-avatar-editor"]').exists()).toBe(true)

    // Display options popover exposes partner display size presets & sliders
    await wrapper.get('[data-testid="companion-display-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="partner-display-size-control"]').exists()).toBe(true)
    await wrapper.get('[data-testid="partner-size-preset-large"]').trigger('click')
    expect(wrapper.get('[data-testid="partner-size-value-sidebar"]').text()).toBe('44px')
    await wrapper.get('[data-testid="partner-size-preset-standard"]').trigger('click')

    // Channels & Denv tab embeds real Denv Bridge + Partner Connectors
    await wrapper.get('[data-testid="companion-nav-channels"]').trigger('click')
    expect(wrapper.find('[data-testid="companion-denv-bridge-embedded"]').exists()).toBe(true)
    await wrapper.get('[data-testid="companion-channel-tab-connectors"]').trigger('click')
    expect(wrapper.find('[data-testid="companion-connectors-embedded"]').exists()).toBe(true)

    // Inline proposal appears in the conversation stream and routes approval back
    expect(wrapper.find('[data-testid="companion-inline-proposal"]').exists()).toBe(true)
    await wrapper.get('[data-testid="companion-proposal-approve"]').trigger('click')
    await flushPromises()
    expect(sendSpy).toHaveBeenCalledWith(
      'dm-alpha',
      expect.objectContaining({
        body: expect.stringContaining('[ui.action:approve_proposal]'),
      }),
    )
  })
})
