// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type RouteRecordRaw } from 'vue-router'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import { appRoutes } from '@/router'
import ProjectWorkspaceViewBar from '@/components/workspace/ProjectWorkspaceViewBar.vue'
import CompanionFastDrawer from '@/components/companion/CompanionFastDrawer.vue'
import CompanionControlWindowOverview from '@/components/companion/CompanionControlWindowOverview.vue'
import {
  closeCompanionDrawer,
  companionDrawerOpen,
} from '@/composables/useCompanionDrawer'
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
  resetCompanionStore()
  delete (window as unknown as { tinadec?: unknown }).tinadec
  resetHostAccessForTests()
  vi.restoreAllMocks()
})

describe('Project Workspace single main axis & legacy /companion-center redirect', () => {
  it('redirects legacy /companion-center and /buddy cleanly into workspace with companion drawer query preserved', async () => {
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

    await router.push('/companion-center?companionId=bot-alpha')
    await router.isReady()
    expect(router.currentRoute.value.path).toBe('/')
    expect(router.currentRoute.value.query.companion).toBe('drawer')
    expect(router.currentRoute.value.query.companionId).toBe('bot-alpha')

    await router.push('/buddy')
    expect(router.currentRoute.value.path).toBe('/')
    expect(router.currentRoute.value.query.companion).toBe('drawer')
  })

  it('switches seamlessly across [Chat | Spatial Canvas | Board] sharing the same Project & Session context', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/space', component: { template: '<div />' } },
        { path: '/board', component: { template: '<div />' } },
        { path: '/projects/:projectId', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()

    const popoutSpy = vi.fn(async () => ({ open: true, mode: 'overview' }))
    ;(window as unknown as { tinadec?: Record<string, unknown> }).tinadec = {
      openCompanionControlWindow: popoutSpy,
    }

    const wrapper = track(mount(ProjectWorkspaceViewBar, {
      props: { activeView: 'chat' },
      global: { plugins: [makeI18n('en'), router] },
    }))
    await flushPromises()

    expect(wrapper.get('[data-testid="workspace-axis-context"]').text()).toContain('Alpha Repo')
    expect(wrapper.get('[data-testid="workspace-axis-context"]').text()).toContain('Fix concurrency race')

    // Switch to Spatial Canvas preserving boardId + projectId + sessionId
    await wrapper.get('[data-testid="workspace-view-canvas"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/space')
    expect(router.currentRoute.value.query.boardId).toBe('prj:proj-alpha')
    expect(router.currentRoute.value.query.projectId).toBe('proj-alpha')
    expect(router.currentRoute.value.query.sessionId).toBe('sess-101')

    // Switch to Project Board keeping the same project context
    await wrapper.get('[data-testid="workspace-view-board"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/projects/proj-alpha')

    // Switch back to Chat
    await wrapper.get('[data-testid="workspace-view-chat"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')

    // Toggle quick-summon Grok Companion drawer without leaving context
    expect(companionDrawerOpen.value).toBe(false)
    await wrapper.get('[data-testid="workspace-companion-drawer-btn"]').trigger('click')
    expect(companionDrawerOpen.value).toBe(true)

    // Pop-out Companion Control Window triggers Electron IPC helper
    await wrapper.get('[data-testid="workspace-companion-popout-btn"]').trigger('click')
    expect(popoutSpy).toHaveBeenCalledTimes(1)
  })
})

describe('Grok-style Companion Fast Drawer & Pop-out Companion Control Window Overview', () => {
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

  it('renders full multi-companion Pop-out Control Window across all 5 overview tabs sharing live state', async () => {
    companions.value = [
      makeBot({ id: 'bot-alpha', name: 'Alpha', autonomy_paused: false }),
      makeBot({ id: 'bot-beta', name: 'Beta', autonomy_paused: true }),
    ]
    conversations.value = [makeGroup({ id: 'grp-core', title: 'Core Squad' })]
    liveProposals.value = [
      {
        proposalId: 'prop-1',
        companionId: 'bot-alpha',
        conversationId: 'sess-101',
        kind: 'mandate',
        action: 'run_tests',
        status: 'proposed',
        summary: 'Run regression suite',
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

    const wrapper = track(mount(CompanionControlWindowOverview, {
      props: { initialTab: 'roster' },
      global: {
        plugins: [makeI18n('en')],
        stubs: {
          CompanionContactsRail: true,
          CompanionThreadWorkspace: true,
          CompanionSchedulePlanTodoPanel: true,
          CompanionStage: true,
        },
      },
    }))
    await flushPromises()

    expect(wrapper.find('[data-testid="companion-control-overview"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="control-pane-roster"]').exists()).toBe(true)

    await wrapper.get('[data-testid="control-tab-groups"]').trigger('click')
    expect(wrapper.find('[data-testid="control-pane-groups"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Core Squad')

    await wrapper.get('[data-testid="control-tab-plans"]').trigger('click')
    expect(wrapper.find('[data-testid="control-pane-plans"]').exists()).toBe(true)

    await wrapper.get('[data-testid="control-tab-autonomy"]').trigger('click')
    expect(wrapper.find('[data-testid="control-pane-autonomy"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="control-autonomy-proposals"]').text()).toContain('Run regression suite')

    await wrapper.get('[data-testid="control-tab-stage"]').trigger('click')
    expect(wrapper.find('[data-testid="control-pane-stage"]').exists()).toBe(true)
  })
})
