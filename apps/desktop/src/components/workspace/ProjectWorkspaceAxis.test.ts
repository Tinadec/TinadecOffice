// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type RouteRecordRaw } from 'vue-router'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import { appRoutes } from '@/router'
import ChatHeader from '@/components/ChatHeader.vue'
import CompanionFastDrawer from '@/components/companion/CompanionFastDrawer.vue'
import CompanionMinimalWorkspace from '@/components/companion/CompanionMinimalWorkspace.vue'
import {
  closeCompanionDrawer,
  companionDrawerOpen,
} from '@/composables/useCompanionDrawer'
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
import { resetHostAccessForTests, setHostAccessStatus } from '@/lib/hostAccess'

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
  closeCompanionDrawer()
  resetWorkspaceCanvasState()
  resetCompanionStore()
  delete (window as unknown as { tinadec?: unknown }).tinadec
  resetHostAccessForTests()
  setHostAccessStatus({ state: 'ready', managed: true })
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
  closeCompanionDrawer()
  resetWorkspaceCanvasState()
  resetCompanionStore()
  delete (window as unknown as { tinadec?: unknown }).tinadec
  resetHostAccessForTests()
  vi.restoreAllMocks()
})

describe('Unified Workspace Stage & /space Compatibility Redirect', () => {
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

  it('toggles Spatial Canvas in-place from ChatHeader and inline SpatialSlice without leaving /', async () => {
    const canvas = useWorkspaceCanvas()
    const popoutSpy = vi.fn(async () => ({ open: true, mode: 'overview' }))
    ;(window as unknown as { tinadec?: Record<string, unknown> }).tinadec = {
      openCompanionControlWindow: popoutSpy,
    }

    const wrapper = track(mount(ChatHeader, {
      props: { currentSession: homeController.sessions.value[0] ?? null },
      global: { plugins: [makeI18n('en')] },
    }))
    await flushPromises()

    expect(canvas.expanded.value).toBe(false)
    await wrapper.get('[data-testid="workspace-canvas-toggle"]').trigger('click')
    expect(canvas.expanded.value).toBe(true)
    expect(canvas.boardId.value).toBe('prj:proj-alpha')

    await wrapper.get('[data-testid="workspace-canvas-toggle"]').trigger('click')
    expect(canvas.expanded.value).toBe(false)

    // Inline SpatialSlice expansion expands in-place with focusObjectId preserved
    dispatchInlineSpatialExpand({
      boardId: 'prj:proj-alpha',
      focusNodeId: 'node-arch-1',
    })
    expect(canvas.expanded.value).toBe(true)
    expect(canvas.boardId.value).toBe('prj:proj-alpha')
    expect(canvas.focusObjectId.value).toBe('node-arch-1')

    // Companion quick toggle & popout
    expect(companionDrawerOpen.value).toBe(false)
    await wrapper.get('[data-testid="workspace-companion-drawer-btn"]').trigger('click')
    expect(companionDrawerOpen.value).toBe(true)

    await wrapper.get('[data-testid="workspace-companion-popout-btn"]').trigger('click')
    expect(popoutSpy).toHaveBeenCalledTimes(1)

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

describe('Minimal 2-Pane Cursor + Grok Companion Window & Fast Drawer', () => {
  it('summons CompanionFastDrawer in-place, sends fast-path messages, and promotes to Codex composer', async () => {
    companions.value = [makeBot({ id: 'bot-alpha', name: 'Alpha' })]
    selectedCompanionId.value = 'bot-alpha'

    vi.spyOn(companionApi, 'listCompanions').mockResolvedValue(companions.value)
    vi.spyOn(companionApi, 'listActivity').mockResolvedValue([])
    vi.spyOn(companionApi, 'listAllConversations').mockResolvedValue([])
    vi.spyOn(companionApi, 'listConnectionsOverview').mockResolvedValue([])
    vi.spyOn(companionApi, 'getSettings').mockResolvedValue({ main_companion_id: 'bot-alpha' } as never)
    vi.spyOn(companionApi, 'ensurePrivateConversation').mockResolvedValue({ id: 'dm-alpha', kind: 'private' } as never)
    vi.spyOn(companionApi, 'listMessages').mockResolvedValue([
      { id: 'm1', author_kind: 'companion', body: 'Refactor the mutex lock into a channel.' } as never,
    ])
    const sendSpy = vi.spyOn(companionApi, 'sendMessage').mockResolvedValue({} as never)

    companionDrawerOpen.value = true
    const wrapper = track(mount(CompanionFastDrawer, {
      props: { boardId: 'prj:proj-alpha' },
      global: { plugins: [makeI18n('en')] },
    }))
    await flushPromises()

    expect(wrapper.find('[data-testid="companion-fast-drawer"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="companion-drawer-context"]').text()).toContain('Alpha Repo')

    await wrapper.get('[data-testid="companion-drawer-input"]').setValue('Quick check on locks')
    await wrapper.find('form.drawer-composer').trigger('submit')
    await flushPromises()
    expect(sendSpy).toHaveBeenCalledWith('dm-alpha', { body: 'Quick check on locks' })

    const steerEvents: string[] = []
    const onSteer = (e: Event) => {
      steerEvents.push((e as CustomEvent<{ prompt: string }>).detail.prompt)
    }
    window.addEventListener('tinadec:live-digest-fill-steer', onSteer)
    await wrapper.get('[data-testid="companion-drawer-promote-btn"]').trigger('click')
    window.removeEventListener('tinadec:live-digest-fill-steer', onSteer)

    expect(steerEvents).toEqual(['Refactor the mutex lock into a channel.'])
    expect(companionDrawerOpen.value).toBe(false)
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
    const sendSpy = vi.spyOn(companionApi, 'sendMessage').mockResolvedValue({} as never)

    const wrapper = track(mount(CompanionMinimalWorkspace, {
      props: { initialCompanionId: 'bot-alpha' },
      global: { plugins: [makeI18n('en')] },
    }))
    await flushPromises()

    // Zero legacy 5-tab admin panel
    expect(wrapper.find('[data-testid="control-overview-tabs"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="companion-minimal-workspace"]').exists()).toBe(true)

    // Left pane lists bots + group with minimal status dots
    const items = wrapper.findAll('[data-testid="companion-minimal-item"]')
    expect(items.length).toBe(3)
    const dots = wrapper.findAll('[data-testid="companion-status-dot"]')
    expect(dots[0]?.attributes('data-status')).toBe('pending')

    // Info drawer is hidden by default and opens on click
    expect(wrapper.find('[data-testid="companion-info-drawer"]').exists()).toBe(false)
    await wrapper.get('[data-testid="companion-info-drawer-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="companion-info-drawer"]').exists()).toBe(true)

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
