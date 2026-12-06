// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { RouterView, createMemoryHistory, createRouter } from 'vue-router'
import { __resetUieForTests, useUie } from '@tinadec/ui'
import i18n from '@/i18n'
import { resetHostAccessForTests, setHostAccessStatus } from '@/lib/hostAccess'
import { useNotifications } from '@/composables/useNotifications'
import { homeController } from '@/controllers/HomeController'
import { appRoutes } from '@/router'
import HomePage from '@/pages/HomePage.vue'
import {
  api,
  type ProjectBoardTaskDto,
  type ProjectBoardViewDto,
  type ProjectDto,
  type SessionDto,
} from '@/api'
import AppSidebar from '@/components/AppSidebar.vue'
import {
  BoardKanbanView,
  BoardListView,
  BoardSwimlaneView,
  BoardTaskCard,
  BoardTaskDrawer,
  BoardTaskInspectorPanel,
  BoardViewToolbar,
  SPATIAL_PROMOTION_PREF_STORAGE_KEY,
  boardInspectorStore,
  buildBoardSwimlanes,
  closeBoardTaskInspector,
  filterOrdinarySidebarSessions,
  groupBoardTasks,
  isBoardTaskSession,
  readSpatialPromotionPreference,
  resetBoardInspectorForTests,
  saveSpatialPromotionPreference,
  useProjectBoardView,
} from '@/components/board'

function makeTask(overrides: Partial<ProjectBoardTaskDto> = {}): ProjectBoardTaskDto {
  return {
    task_id: overrides.task_id ?? 'task-1',
    project_id: overrides.project_id ?? 'proj-alpha',
    project_name: overrides.project_name ?? 'Alpha Repo',
    task_key: overrides.task_key ?? 'TIN-1',
    title: overrides.title ?? 'Implement .tinadec/ sync service',
    description_md: overrides.description_md ?? 'Sync declarative YAML frontmatter safely.',
    checklist: overrides.checklist ?? [
      { id: 'c1', text: 'SHA-256 anti-echo', done: true },
      { id: 'c2', text: 'Conflict preservation', done: false },
    ],
    status: overrides.status ?? 'ready',
    priority: overrides.priority ?? 'high',
    blocked: overrides.blocked ?? false,
    blocked_reason: overrides.blocked_reason ?? null,
    assignee: overrides.assignee ?? { kind: 'native', display_name: 'Carbon Worker' },
    parent_task_id: overrides.parent_task_id ?? null,
    depends_on: overrides.depends_on ?? [],
    labels: overrides.labels ?? ['sync', 'core'],
    spatial_ref: overrides.spatial_ref ?? null,
    sort_key: overrides.sort_key ?? 'V',
    active_session_id: overrides.active_session_id ?? null,
    active_run_id: overrides.active_run_id ?? null,
    run_status: overrides.run_status ?? null,
    worktree_path: overrides.worktree_path ?? null,
    lease_id: overrides.lease_id ?? null,
    live_digest_summary: overrides.live_digest_summary ?? null,
    diff_stats: overrides.diff_stats ?? null,
    has_sync_conflict: overrides.has_sync_conflict ?? false,
    sync_conflict: overrides.sync_conflict ?? null,
    revision: overrides.revision ?? 1,
    created_at_unix_ms: overrides.created_at_unix_ms ?? 1_700_000_000_000,
    updated_at_unix_ms: overrides.updated_at_unix_ms ?? 1_700_000_005_000,
  }
}

  beforeEach(() => {
    window.localStorage.clear()
    __resetUieForTests()
    resetBoardInspectorForTests()
    resetHostAccessForTests()
    setHostAccessStatus({ state: 'ready', managed: true })
    const notifications = useNotifications()
    notifications.setGlobalConnectionBlocked(false)
    notifications.dismissAll()
    notifications.clearHistory()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 })),
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

describe('Project Board UIE navigation scenario', () => {
  it('switches UIE pages across /, /board, and /projects/:projectId with persistent NavCard/scrollTop, 0px empty right column, and 460px docked BoardTaskInspector', async () => {
    // Provide non-zero `.uie-canvas` bounds & Web Animations stub for happy-dom layout measurement
    const origGetAnimations = HTMLElement.prototype.getAnimations
    HTMLElement.prototype.getAnimations = () => []
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList?.contains('uie-canvas')) {
        return new DOMRect(0, 0, 1360, 860)
      }
      return new DOMRect(0, 0, 0, 0)
    })

    vi.spyOn(homeController, 'start').mockImplementation(() => undefined)
    homeController.projects.value = [
      {
        id: 'proj-alpha',
        name: 'Alpha Repo',
        path: '/workspace/alpha',
        created_at: '2026-11-24T00:00:00Z',
        lifecycle_status: 'active',
      },
      {
        id: 'proj-beta',
        name: 'Beta Repo',
        path: '/workspace/beta',
        created_at: '2026-11-24T00:05:00Z',
        lifecycle_status: 'active',
      },
    ]
    homeController.sessions.value = [
      {
        id: 'sess-alpha-1',
        project_id: 'proj-alpha',
        title: 'Alpha Main Thread',
        status: 'active',
        permission_mode: 'default',
        space_options: null,
        settings_revision: 1,
        created_at: '2026-11-24T01:00:00Z',
        updated_at: '2026-11-24T01:05:00Z',
        origin: null,
      },
    ]
    homeController.selectedProjectId.value = 'proj-alpha'
    homeController.selectedSessionId.value = 'sess-alpha-1'

    vi.spyOn(api, 'listAgentModes').mockResolvedValue([])
    vi.spyOn(api, 'listModelProviders').mockResolvedValue([])
    vi.spyOn(api, 'discoverHarnesses').mockResolvedValue({ cli_runtimes: [] })
    vi.spyOn(api, 'listGlobalBoardTasks').mockResolvedValue([
      makeTask({ task_id: 't-global-1', task_key: 'TIN-1', title: 'Global Board Card One' }),
      makeTask({ task_id: 't-global-2', task_key: 'TIN-2', title: 'Global Board Card Two' }),
    ])
    vi.spyOn(api, 'getGlobalBoardSummary').mockResolvedValue({
      total_tasks: 2,
      backlog_count: 0,
      ready_count: 2,
      in_progress_count: 0,
      in_review_count: 0,
      done_count: 0,
      blocked_count: 0,
      conflict_count: 0,
      active_run_count: 0,
      needs_action_count: 1,
      projects: [],
      updated_at_unix_ms: Date.now(),
    })
    vi.spyOn(api, 'listBoardViews').mockResolvedValue([])
    vi.spyOn(api, 'subscribeGlobalBoardEvents').mockReturnValue({
      close: vi.fn(),
      closed: false,
      lastSeq: 0,
    })
    vi.spyOn(api, 'subscribeProjectBoardEvents').mockReturnValue({
      close: vi.fn(),
      closed: false,
      lastSeq: 0,
    })
    const listProjectTasksSpy = vi.spyOn(api, 'listProjectBoardTasks').mockImplementation(async (pid) => [
      makeTask({
        task_id: `task-${pid}`,
        project_id: pid,
        project_name: pid === 'proj-beta' ? 'Beta Repo' : 'Alpha Repo',
        task_key: pid === 'proj-beta' ? 'BET-1' : 'ALP-1',
        title: `Task for ${pid}`,
      }),
    ])
    vi.spyOn(api, 'getProjectBoardSettings').mockImplementation(async (pid) => ({
      project_id: pid,
      key_prefix: pid === 'proj-beta' ? 'BET' : 'ALP',
      next_sequence: 2,
      storage_mode: 'repo_tinadec',
      resolved_board_dir: `/workspace/${pid}/.tinadec/board`,
      project_instructions: '',
      default_assignee_kind: 'native',
      max_concurrency: 2,
      autopilot_enabled: false,
      updated_at_unix_ms: Date.now(),
    }))
    vi.spyOn(api, 'getProjectNotes').mockResolvedValue(null as never)
    vi.spyOn(api, 'getProjectAutopilot').mockResolvedValue(null as never)
    const overviewSpy = vi.spyOn(api, 'getProjectOverview').mockImplementation(async (pid) => ({
      project_id: pid,
      name: pid === 'proj-beta' ? 'Beta Repo' : 'Alpha Repo',
      path: `/workspace/${pid}`,
      board_summary: {
        total_tasks: 1,
        backlog_count: 0,
        ready_count: 1,
        in_progress_count: 0,
        in_review_count: 0,
        done_count: 0,
        blocked_count: 0,
        conflict_count: 0,
        active_run_count: 0,
        needs_action_count: 0,
      },
      resolved_board_dir: `/workspace/${pid}/.tinadec/board`,
      resolved_notes_path: `/workspace/${pid}/.tinadec/project/notes.md`,
      storage_mode: 'repo_tinadec',
      ordinary_session_count: 1,
    } as never))
    vi.spyOn(api, 'syncProjectBoard').mockResolvedValue({
      imported_count: 2,
      exported_count: 1,
      conflict_count: 0,
    } as never)

    const router = createRouter({
      history: createMemoryHistory(),
      routes: appRoutes,
    })
    // Cold-boot directly on `/board` first to verify HomePage entrance `ready` event works on child board routes
    await router.push('/board')
    await router.isReady()

    let homeReadyCount = 0
    const ShellHost = defineComponent({
      name: 'PersistentShellTestHost',
      setup() {
        return () =>
          h(RouterView, null, {
            default: ({ Component }: { Component?: unknown }) =>
              Component ? h(Component as never, { onReady: () => { homeReadyCount += 1 } }) : null,
          })
      },
    })

    const shell = mount(ShellHost, {
      attachTo: document.body,
      global: {
        plugins: [i18n, router],
        stubs: {
          ChatPanel: { template: '<div data-testid="chat-panel-stub">Chat Stream</div>' },
          LiveDigestHeartbeatStrip: { template: '<div data-testid="live-digest-strip-stub" />' },
          BrandLogo: true,
          TinadecCalligraphy: true,
          PersonalAvatar: true,
          SidebarActivityCard: true,
          CoordinatorPlanModal: true,
        },
      },
    })

    await flushPromises()
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await flushPromises()

    expect(homeReadyCount).toBe(1)
    const uie = useUie()
    uie.setContainerSize({ width: 1360, height: 860 })
    await nextTick()

    const homeEl = shell.findComponent(HomePage).element
    const homeUid = (shell.findComponent(HomePage).vm as unknown as { $: { uid: number } }).$.uid
    const sidebarEl = shell.get('.sidebar').element
    const initialNavId = uie.snapshot.value.columns.left.primary.tabIds[0]
    const workspacesEl = shell.get('#sidebar-workspaces').element as HTMLElement
    workspacesEl.scrollTop = 148
    await shell.get('#sidebar-workspaces').trigger('scroll')

    // 1. On `/board`: UIE page is `'board'`, zero chat right-column tools (`homePicker` / `git`), right column starts at 0px
    expect(uie.pageId.value).toBe('board')
    expect(Object.values(uie.snapshot.value.cards).some((c) => c.descriptorId === 'homePicker')).toBe(false)
    expect(Object.values(uie.snapshot.value.cards).some((c) => c.descriptorId === 'git')).toBe(false)
    expect(uie.geometry.value.columns.right.width).toBe(0)
    expect(shell.find('[data-testid="global-board-page"]').exists()).toBe(true)
    expect(shell.find('[data-testid="chat-panel-stub"]').exists()).toBe(false)
    expect(document.body.querySelector('[data-slot="sheet-backdrop"]')).toBeNull()

    // 2. Clicking Task A docks `'boardTaskInspector'` in `right` (`460px`) with zero modal sheet backdrop
    await shell.get('[data-testid="board-task-card-t-global-1"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(uie.geometry.value.columns.right.width).toBe(460)
    expect(boardInspectorStore.open).toBe(true)
    expect(boardInspectorStore.taskId).toBe('t-global-1')
    expect(document.body.querySelector('[data-slot="sheet-backdrop"]')).toBeNull()
    expect(shell.find('[data-testid="board-task-inspector-panel"]').exists()).toBe(true)
    expect(shell.find('[data-testid="board-task-inspector-embedded"]').exists()).toBe(true)
    expect((shell.get('[data-testid="drawer-title-input"]').element as HTMLInputElement).value).toBe(
      'Global Board Card One',
    )
    const inspectorInstanceId = Object.values(uie.snapshot.value.cards).find(
      (c) => c.descriptorId === 'boardTaskInspector',
    )?.id
    expect(inspectorInstanceId).toBeTruthy()

    // 3. Clicking Task B switches the docked inspector in-place (reusing the same card instance)
    await shell.get('[data-testid="board-task-card-t-global-2"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(uie.geometry.value.columns.right.width).toBe(460)
    expect(boardInspectorStore.taskId).toBe('t-global-2')
    expect(
      Object.values(uie.snapshot.value.cards).find((c) => c.descriptorId === 'boardTaskInspector')?.id,
    ).toBe(inspectorInstanceId)
    expect((shell.get('[data-testid="drawer-title-input"]').element as HTMLInputElement).value).toBe(
      'Global Board Card Two',
    )

    // 4. Closing the docked inspector via header X button shrinks `right` back to 0px and clears selection
    await shell.get('[data-testid="drawer-embedded-close-btn"]').trigger('click')
    await nextTick()
    expect(uie.geometry.value.columns.right.width).toBe(0)
    expect(boardInspectorStore.open).toBe(false)
    expect(boardInspectorStore.taskId).toBeNull()

    // 5. Navigate `/board` -> `/projects/proj-alpha`: switches `uie.pageId` to `'projectHub'`, preserves NavCard & scrollTop
    await router.push('/projects/proj-alpha')
    await flushPromises()
    expect(uie.pageId.value).toBe('projectHub')
    expect(uie.snapshot.value.columns.left.primary.tabIds[0]).toBe(initialNavId)
    expect(shell.findComponent(HomePage).element).toBe(homeEl)
    expect((shell.findComponent(HomePage).vm as unknown as { $: { uid: number } }).$.uid).toBe(homeUid)
    expect(shell.get('.sidebar').element).toBe(sidebarEl)
    expect(workspacesEl.scrollTop).toBe(148)
    expect(uie.geometry.value.columns.right.width).toBe(0)
    expect(Object.values(uie.snapshot.value.cards).some((c) => c.descriptorId === 'homePicker')).toBe(false)
    expect(shell.find('[data-testid="project-hub-page"]').exists()).toBe(true)
    expect(shell.get('[data-testid="project-hub-page"]').text()).toContain('Alpha Repo')

    // 6. Clicking `+ New Task` on ProjectHubPage docks `'boardTaskInspector'` in create mode (`460px`), and UIE closeCard syncs store closed
    await shell.get('[data-testid="hub-new-task-btn"]').trigger('click')
    await nextTick()
    expect(uie.geometry.value.columns.right.width).toBe(460)
    expect(boardInspectorStore.open).toBe(true)
    expect(boardInspectorStore.mode).toBe('create')
    const hubInspectorCard = Object.values(uie.snapshot.value.cards).find(
      (c) => c.descriptorId === 'boardTaskInspector',
    )!
    uie.dispatch({
      command: { type: 'closeCard', scope: uie.scope.value, instanceId: hubInspectorCard.id },
      source: 'user',
      expectedRevision: uie.snapshot.value.revision,
    })
    await nextTick()
    expect(uie.geometry.value.columns.right.width).toBe(0)
    expect(boardInspectorStore.open).toBe(false)
    expect(boardInspectorStore.taskId).toBeNull()

    // Trigger `.tinadec/` sync -> transient notification via useNotifications, zero inline `.hub-sync-banner`
    await shell.get('[data-testid="hub-sync-tinadec-btn"]').trigger('click')
    await flushPromises()
    expect(shell.find('.hub-sync-banner').exists()).toBe(false)
    expect(
      useNotifications().items.value.some(
        (item) => item.key === 'board-tinadec-sync' && item.level === 'success',
      ),
    ).toBe(true)

    // 7. Navigate `/projects/proj-alpha` -> `/projects/proj-beta` -> `/` -> `/board`: NavCard & scrollTop stay 148
    await router.push('/projects/proj-beta')
    await flushPromises()
    expect(uie.pageId.value).toBe('projectHub')
    expect(uie.snapshot.value.columns.left.primary.tabIds[0]).toBe(initialNavId)
    expect(shell.findComponent(HomePage).element).toBe(homeEl)
    expect((shell.findComponent(HomePage).vm as unknown as { $: { uid: number } }).$.uid).toBe(homeUid)
    const betaSidebarEl = shell.get('.sidebar').element
    expect(betaSidebarEl).toBe(sidebarEl)
    expect((shell.get('#sidebar-workspaces').element as HTMLElement).scrollTop).toBe(148)
    expect(shell.get('[data-testid="project-hub-page"]').text()).toContain('Beta Repo')

    await router.push('/')
    await flushPromises()
    expect(uie.pageId.value).toBe('home')
    expect(uie.snapshot.value.columns.left.primary.tabIds[0]).toBe(initialNavId)
    expect(shell.findComponent(HomePage).element).toBe(homeEl)
    expect((shell.findComponent(HomePage).vm as unknown as { $: { uid: number } }).$.uid).toBe(homeUid)
    expect(shell.get('.sidebar').element).toBe(sidebarEl)
    expect((shell.get('#sidebar-workspaces').element as HTMLElement).scrollTop).toBe(148)
    expect(shell.find('[data-testid="chat-panel-stub"]').exists()).toBe(true)
    expect(shell.find('[data-testid="project-hub-page"]').exists()).toBe(false)

    await router.push('/board')
    await flushPromises()
    expect(uie.pageId.value).toBe('board')
    expect(uie.snapshot.value.columns.left.primary.tabIds[0]).toBe(initialNavId)
    expect(shell.findComponent(HomePage).element).toBe(homeEl)
    expect(shell.get('.sidebar').element).toBe(sidebarEl)
    expect((shell.get('#sidebar-workspaces').element as HTMLElement).scrollTop).toBe(148)
    expect(shell.find('[data-testid="global-board-page"]').exists()).toBe(true)

    closeBoardTaskInspector()
    shell.unmount()
    HTMLElement.prototype.getAnimations = origGetAnimations
  })

})
