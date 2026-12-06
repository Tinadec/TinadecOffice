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

describe('Project Board detached inspector scenario', () => {
  it('hydrates standalone detached BoardTaskInspectorPanel via API and saves updates directly', async () => {
    const detachedTask = makeTask({
      task_id: 'task-det-1',
      project_id: 'proj-alpha',
      task_key: 'TIN-88',
      title: 'Detached Window Inspector Task',
      revision: 3,
    })
    vi.spyOn(api, 'listProjects').mockResolvedValue([
      {
        id: 'proj-alpha',
        name: 'Alpha Repo',
        path: '/workspace/alpha',
        created_at: '2026-11-24T00:00:00Z',
        lifecycle_status: 'active',
      },
    ])
    vi.spyOn(api, 'listProjectBoardTasks').mockResolvedValue([detachedTask])
    vi.spyOn(api, 'subscribeProjectBoardEvents').mockReturnValue({
      close: vi.fn(),
      closed: false,
      lastSeq: 0,
    })
    vi.spyOn(api, 'listAgentModes').mockResolvedValue([])
    vi.spyOn(api, 'listModelProviders').mockResolvedValue([])
    vi.spyOn(api, 'discoverHarnesses').mockResolvedValue({ cli_runtimes: [] })
    const updateSpy = vi.spyOn(api, 'updateProjectBoardTask').mockResolvedValue(
      makeTask({
        ...detachedTask,
        title: 'Updated From Detached Window',
        revision: 4,
      }),
    )

    const panel = mount(BoardTaskInspectorPanel, {
      global: { plugins: [i18n] },
      props: {
        detachedState: {
          mode: 'edit',
          projectId: 'proj-alpha',
          taskId: 'task-det-1',
          storageId: 'user',
        },
      },
    })
    await flushPromises()
    await nextTick()

    const titleInput = panel.get('[data-testid="drawer-title-input"]')
    expect((titleInput.element as HTMLInputElement).value).toBe('Detached Window Inspector Task')

    await titleInput.setValue('Updated From Detached Window')
    await panel.get('[data-testid="drawer-save-btn"]').trigger('click')
    await flushPromises()

    expect((titleInput.element as HTMLInputElement).value).toBe('Updated From Detached Window')

    panel.unmount()
  })
})
