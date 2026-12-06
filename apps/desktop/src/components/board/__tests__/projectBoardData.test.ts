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

describe('Project Board data and views', () => {
  it('manages Saved Views CRUD, SSE incremental updates, offline cache resilience, and Phase 2 spatial promotion preference', async () => {
    const initialTasks = [
      makeTask({ task_id: 't-1', task_key: 'TIN-1', status: 'ready', sort_key: 'G' }),
      makeTask({ task_id: 't-2', task_key: 'TIN-2', status: 'in_review', sort_key: 'T' }),
    ]
    const savedViewMock: ProjectBoardViewDto = {
      view_id: 'view-review',
      scope: 'project',
      project_id: 'proj-alpha',
      name: 'Review Queue',
      config: {
        layout: 'list',
        group_by: 'priority',
        swimlane_by: 'assignee',
        sort_by: 'priority',
        filters: { statuses: ['in_review'], needs_my_action: true },
        visible_fields: ['live_digest', 'diff_stats'],
      },
      sort_order: 0,
      created_at_unix_ms: 1_700_000_000_000,
      updated_at_unix_ms: 1_700_000_000_000,
    }

    vi.spyOn(api, 'listProjectBoardTasks').mockResolvedValueOnce(initialTasks)
    vi.spyOn(api, 'getProjectBoardSettings').mockResolvedValueOnce({
      project_id: 'proj-alpha',
      key_prefix: 'TIN',
      next_sequence: 3,
      storage_mode: 'repo_tinadec',
      resolved_board_dir: '/repo/.tinadec/board',
      project_instructions: 'Keep monochrome minimal.',
      default_assignee_kind: 'native',
      max_concurrency: 2,
      autopilot_enabled: false,
      updated_at_unix_ms: 1_700_000_000_000,
    })
    vi.spyOn(api, 'listBoardViews').mockResolvedValueOnce([])
    vi.spyOn(api, 'createBoardView').mockResolvedValueOnce(savedViewMock)
    vi.spyOn(api, 'deleteBoardView').mockResolvedValueOnce(undefined)
    vi.spyOn(api, 'subscribeProjectBoardEvents').mockReturnValue({
      close: vi.fn(),
      closed: false,
      lastSeq: 0,
    })

    const board = useProjectBoardView({
      scope: 'project',
      projectId: 'proj-alpha',
    })
    await flushPromises()

    expect(board.tasks.value).toHaveLength(2)
    expect(board.stale.value).toBe(false)

    // Save custom view & switch between default and saved view
    board.layout.value = 'list'
    board.groupBy.value = 'priority'
    board.filters.value = { ...board.filters.value, statuses: ['in_review'], needs_my_action: true }
    const createdView = await board.saveCurrentAsView('Review Queue')
    expect(createdView.view_id).toBe('view-review')
    expect(board.activeViewId.value).toBe('view-review')
    expect(board.filteredTasks.value.map((t) => t.task_id)).toEqual(['t-2'])

    board.selectSavedView(null)
    expect(board.layout.value).toBe('kanban')
    expect(board.filteredTasks.value).toHaveLength(2)

    board.selectSavedView('view-review')
    expect(board.layout.value).toBe('list')
    expect(board.groupBy.value).toBe('priority')

    await board.deleteSavedView('view-review')
    expect(board.savedViews.value).toHaveLength(0)
    expect(board.activeViewId.value).toBeNull()

    // Live SSE incremental upsert & delete
    board.applySseEvent({
      seq: 11,
      event_type: 'task_upserted',
      project_id: 'proj-alpha',
      task_id: 't-3',
      task: makeTask({ task_id: 't-3', task_key: 'TIN-3', title: 'Streamed via SSE', revision: 1 }),
      occurred_at_unix_ms: Date.now(),
    })
    expect(board.tasks.value.some((t) => t.task_id === 't-3')).toBe(true)

    board.applySseEvent({
      seq: 12,
      event_type: 'task_deleted',
      project_id: 'proj-alpha',
      task_id: 't-1',
      occurred_at_unix_ms: Date.now(),
    })
    expect(board.tasks.value.some((t) => t.task_id === 't-1')).toBe(false)

    // Offline cache fallback: transient network failure keeps cached tasks & marks stale=true
    vi.spyOn(api, 'listProjectBoardTasks').mockRejectedValueOnce(new Error('Network offline'))
    await board.refresh()
    expect(board.stale.value).toBe(true)
    expect(board.tasks.value.map((t) => t.task_id)).toEqual(['t-2', 't-3'])

    // Phase 2 Spatial promotion preference persistence
    saveSpatialPromotionPreference({ mode: 'parent_with_children', target_status: 'backlog' })
    expect(window.localStorage.getItem(SPATIAL_PROMOTION_PREF_STORAGE_KEY)).toContain('parent_with_children')
    expect(readSpatialPromotionPreference()).toEqual({
      mode: 'parent_with_children',
      target_status: 'backlog',
    })

    board.disconnectStream()
  })

  it('switches cleanly across Kanban, List, and Swimlane view components and emits toolbar layout changes', async () => {
    const tasks = [
      makeTask({
        task_id: 't-k1',
        task_key: 'TIN-10',
        status: 'in_progress',
        live_digest_summary: 'Editing router & sidebar',
        diff_stats: { added: 48, removed: 6, files: 2 },
        spatial_ref: { session_id: 'sess-space-1', object_id: 'sticky-9' },
      }),
    ]
    const groups = groupBoardTasks(tasks, 'status', 'manual')
    const lanes = buildBoardSwimlanes(tasks, 'project', 'manual', new Map([['proj-alpha', 'Alpha Repo']]))

    const toolbar = mount(BoardViewToolbar, {
      global: { plugins: [i18n] },
      props: {
        scope: 'global',
        layout: 'kanban',
        groupBy: 'status',
        swimlaneBy: 'project',
        sortBy: 'manual',
        filters: {},
        visibleFields: ['project_badge', 'live_digest', 'diff_stats', 'spatial_ref'],
        savedViews: [],
        activeViewId: null,
        activeFilterCount: 0,
        availableLabels: ['sync'],
      },
    })

    await toolbar.get('[data-testid="board-layout-list"]').trigger('click')
    await toolbar.get('[data-testid="board-layout-swimlane"]').trigger('click')
    expect(toolbar.emitted('update:layout')).toEqual([['list'], ['swimlane']])

    const kanban = mount(BoardKanbanView, {
      global: { plugins: [i18n] },
      props: {
        groups,
        visibleFields: ['project_badge', 'live_digest', 'diff_stats', 'spatial_ref'],
      },
    })
    expect(kanban.find('[data-testid="board-task-card-t-k1"]').exists()).toBe(true)
    expect(kanban.find('[data-testid="board-card-diff-pill"]').text()).toContain('+48')
    await kanban.get('[data-testid="board-card-spatial-chip"]').trigger('click')
    expect(kanban.emitted('jump-spatial')?.[0]?.[0]).toMatchObject({ task_id: 't-k1' })

    const listView = mount(BoardListView, {
      global: { plugins: [i18n] },
      props: {
        groups,
        visibleFields: ['project_badge', 'live_digest', 'diff_stats'],
      },
    })
    expect(listView.find('[data-testid="board-list-row-t-k1"]').exists()).toBe(true)
    await listView.get('[data-testid="board-list-status-t-k1"]').trigger('click')
    expect(listView.emitted('quick-update')?.[0]?.[1]).toMatchObject({ status: 'in_review' })

    const swimlaneView = mount(BoardSwimlaneView, {
      global: { plugins: [i18n] },
      props: {
        swimlanes: lanes,
        visibleFields: ['live_digest'],
      },
    })
    expect(swimlaneView.find('[data-testid="board-swimlane-cell-proj-alpha-in_progress"]').exists()).toBe(
      true,
    )
    expect(swimlaneView.findComponent(BoardTaskCard).exists()).toBe(true)
  })

})
