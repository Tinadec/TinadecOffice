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

describe('Project Board task scenario', () => {
  it('resolves .tinadec/ sync conflicts, dispatches runs, sends live steer, and executes diff review acceptance/changes in BoardTaskDrawer', async () => {
    vi.spyOn(api, 'listAgentModes').mockResolvedValue([])
    vi.spyOn(api, 'listModelProviders').mockResolvedValue([])
    vi.spyOn(api, 'discoverHarnesses').mockResolvedValue({ cli_runtimes: [] })
    vi.spyOn(api, 'listMessages').mockResolvedValue([
      {
        id: 'm-1',
        session_id: 'sess-live-9',
        role: 'assistant',
        content: 'Updated sync service tests.',
        created_at: '2026-11-24T03:00:00Z',
      } as never,
    ])
    vi.spyOn(api, 'getProjectBoardTaskDiff').mockResolvedValue({
      worktree_path: '/repo/.tinadec/worktrees/TIN-7',
      diff_text: '--- a/src/sync.ts\n+++ b/src/sync.ts\n@@ -1,2 +1,3 @@\n+export const sha256 = true;',
      files: [{ path: 'src/sync.ts', status: 'modified', added: 1, removed: 0 }],
    })
    const createInteractionSpy = vi.spyOn(api, 'createInteraction').mockResolvedValue({
      interaction_id: 'int-1',
      status: 'admitted',
    } as never)

    const conflictedReviewTask = makeTask({
      task_id: 'task-7',
      task_key: 'TIN-7',
      status: 'in_review',
      active_session_id: 'sess-live-9',
      active_run_id: 'run-live-9',
      run_status: 'reviewing',
      worktree_path: '/repo/.tinadec/worktrees/TIN-7',
      has_sync_conflict: true,
      sync_conflict: {
        file_rel_path: '.tinadec/board/tasks/TIN-7.md',
        detected_at_unix_ms: Date.now(),
        conflicting_fields: ['priority'],
        file_snapshot: { priority: 'urgent' },
        board_snapshot: { priority: 'high' },
      },
    })

    const drawer = mount(BoardTaskDrawer, {
      attachTo: document.body,
      global: { plugins: [i18n] },
      props: {
        open: true,
        mode: 'edit',
        task: conflictedReviewTask,
        projectTasks: [conflictedReviewTask],
      },
    })
    await flushPromises()
    await nextTick()

    const bodyText = document.body.textContent ?? ''
    expect(bodyText).toContain('.tinadec/board/tasks/TIN-7.md')
    expect(bodyText).toContain('+export const sha256 = true;')

    // 1-click Keep File & Keep Board conflict resolution
    const keepFileBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="drawer-conflict-keep-file"]',
    )!
    keepFileBtn.click()
    const keepBoardBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="drawer-conflict-keep-board"]',
    )!
    keepBoardBtn.click()
    expect(drawer.emitted('resolve-conflict')).toEqual([
      ['proj-alpha', 'task-7', 'keep_file'],
      ['proj-alpha', 'task-7', 'keep_board'],
    ])

    // Live execution Steer input
    const steerInput = document.body.querySelector<HTMLInputElement>('[data-testid="drawer-steer-input"]')!
    steerInput.value = 'Focus only on deterministic YAML keys'
    steerInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    const steerBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="drawer-steer-send"]')!
    steerBtn.click()
    await flushPromises()
    expect(document.body.querySelector('[data-testid="drawer-steer-sent"]')).not.toBeNull()

    // In-Review Approve & Request Changes
    const feedbackArea = document.body.querySelector<HTMLTextAreaElement>(
      '[data-testid="drawer-review-feedback-input"]',
    )!
    feedbackArea.value = 'Add one more cycle detection assertion'
    feedbackArea.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    const requestChangesBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="drawer-request-changes-btn"]',
    )!
    requestChangesBtn.click()
    expect(drawer.emitted('request-changes')).toEqual([
      ['proj-alpha', 'task-7', 'Add one more cycle detection assertion'],
    ])

    const approveBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="drawer-approve-btn"]')!
    approveBtn.click()
    expect(drawer.emitted('approve-task')).toEqual([
      ['proj-alpha', 'task-7', { merge_or_clean_worktree: true, note: null }],
    ])

    // Steer error routes to unified notification center without rendering inline .board-drawer-error
    createInteractionSpy.mockRejectedValueOnce(new Error('Steer channel busy'))
    steerInput.value = 'Retry steer when ready'
    steerInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    steerBtn.click()
    await flushPromises()
    expect(document.body.querySelector('.board-drawer-error')).toBeNull()
    expect(useNotifications().items.value.some((item) => item.key === 'board-task-drawer')).toBe(true)

    drawer.unmount()
  })

})
