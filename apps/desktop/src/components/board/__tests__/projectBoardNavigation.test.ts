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

describe('Project Board navigation', () => {
  it('enforces AppSidebar hygiene: hides origin==="board_task" sessions, navigates to /projects/:projectId on project click, and toggles sessions via chevron', async () => {
    vi.spyOn(api, 'getGlobalBoardSummary').mockResolvedValue({
      total_tasks: 12,
      backlog_count: 2,
      ready_count: 3,
      in_progress_count: 4,
      in_review_count: 2,
      done_count: 1,
      blocked_count: 1,
      conflict_count: 1,
      active_run_count: 4,
      needs_action_count: 4,
      projects: [],
      updated_at_unix_ms: Date.now(),
    })
    vi.spyOn(api, 'subscribeGlobalBoardEvents').mockReturnValue({
      close: vi.fn(),
      closed: false,
      lastSeq: 0,
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/board', component: { template: '<div />' } },
        { path: '/projects/:projectId', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()

    const projects: ProjectDto[] = [
      {
        id: 'proj-clean',
        name: 'Clean Workspace',
        path: '/workspace/clean',
        created_at: '2026-11-24T00:00:00Z',
        lifecycle_status: 'active',
      },
    ]

    const ordinarySession: SessionDto = {
      id: 'sess-chat-1',
      project_id: 'proj-clean',
      title: 'User Architecture Discussion',
      status: 'active',
      permission_mode: 'default',
      space_options: null,
      settings_revision: 1,
      created_at: '2026-11-24T01:00:00Z',
      updated_at: '2026-11-24T01:05:00Z',
      origin: null,
    }

    const backgroundBoardSessions: SessionDto[] = Array.from({ length: 10 }, (_, idx) => ({
      id: `sess-board-${idx + 1}`,
      project_id: 'proj-clean',
      title: `Background Board Task TIN-${idx + 1}`,
      status: 'active',
      permission_mode: 'default',
      space_options: null,
      settings_revision: 1,
      created_at: '2026-11-24T02:00:00Z',
      updated_at: '2026-11-24T02:05:00Z',
      origin: 'board_task',
      board_task_id: `task-${idx + 1}`,
    }))

    const allSessions = [ordinarySession, ...backgroundBoardSessions]
    expect(isBoardTaskSession(backgroundBoardSessions[0])).toBe(true)
    expect(filterOrdinarySidebarSessions(allSessions)).toEqual([ordinarySession])

    const sidebar = mount(AppSidebar, {
      global: {
        plugins: [i18n, router],
        stubs: {
          BrandLogo: true,
          TinadecCalligraphy: true,
          PersonalAvatar: true,
          SidebarActivityCard: true,
        },
      },
      props: {
        projects,
        sessions: allSessions,
        selectedProjectId: 'proj-clean',
        selectedSessionId: 'sess-chat-1',
        busy: false,
      },
    })
    await flushPromises()

    // Ordinary session is shown; all 10 background `board_task` sessions are hidden!
    expect(sidebar.text()).toContain('User Architecture Discussion')
    expect(sidebar.text()).not.toContain('Background Board Task TIN-1')

    // Pending action count pill is displayed on the top Global Board entry
    expect(sidebar.get('[data-testid="sidebar-board-needs-action"]').text()).toBe('4')

    // Clicking chevron collapses/expands ordinary session list WITHOUT navigating away from '/'
    const chevron = sidebar.get('[data-testid="project-expand-chevron"]')
    await chevron.trigger('click')
    expect(router.currentRoute.value.fullPath).toBe('/')
    expect(sidebar.text()).not.toContain('User Architecture Discussion')

    await chevron.trigger('click')
    expect(sidebar.text()).toContain('User Architecture Discussion')

    // Clicking project row main navigates to `/projects/proj-clean`
    await sidebar.get('[data-testid="project-row-main"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/projects/proj-clean')

    // Clicking Global Board nav item navigates to `/board`
    await sidebar.get('[data-testid="sidebar-global-board"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/board')

    sidebar.unmount()
  })

})
