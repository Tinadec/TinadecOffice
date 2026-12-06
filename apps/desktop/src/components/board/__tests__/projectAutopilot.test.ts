// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { __resetUieForTests } from '@tinadec/ui'
import i18n from '@/i18n'
import { ApiError } from '@/lib/apiError'
import { resetHostAccessForTests, setHostAccessStatus } from '@/lib/hostAccess'
import { useNotifications } from '@/composables/useNotifications'
import {
  api,
  type CoordinatorPlanResultDto,
  type ProjectAutopilotStateDto,
  type ProjectBoardTaskDto,
  type ProjectNotesDto,
} from '@/api'
import {
  BoardAutopilotBar,
  CoordinatorPlanModal,
  ProjectNotesPanel,
  boardInspectorStore,
  resetBoardInspectorForTests,
  useProjectBoardView,
} from '@/components/board'
import GlobalBoardPage from '@/pages/GlobalBoardPage.vue'
import { homeController } from '@/controllers/HomeController'

function makeTask(overrides: Partial<ProjectBoardTaskDto> = {}): ProjectBoardTaskDto {
  return {
    task_id: overrides.task_id ?? 'task-1',
    project_id: overrides.project_id ?? 'proj-alpha',
    project_name: overrides.project_name ?? 'Alpha Repo',
    task_key: overrides.task_key ?? 'TIN-1',
    title: overrides.title ?? 'Implement Autopilot scheduler',
    description_md: overrides.description_md ?? 'Respect max_concurrency and DAG dependencies.',
    checklist: overrides.checklist ?? [],
    status: overrides.status ?? 'ready',
    priority: overrides.priority ?? 'high',
    blocked: overrides.blocked ?? false,
    blocked_reason: overrides.blocked_reason ?? null,
    assignee: overrides.assignee ?? { kind: 'native' },
    parent_task_id: overrides.parent_task_id ?? null,
    depends_on: overrides.depends_on ?? [],
    labels: overrides.labels ?? [],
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

function makeNotes(overrides: Partial<ProjectNotesDto> = {}): ProjectNotesDto {
  return {
    project_id: overrides.project_id ?? 'proj-alpha',
    content_md: overrides.content_md ?? '# Alpha Project\n\n## 项目目标\n- Ship Phase 3 cleanly',
    resolved_file_path: overrides.resolved_file_path ?? '/workspace/alpha/.tinadec/project/notes.md',
    storage_mode: overrides.storage_mode ?? 'repo_tinadec',
    revision: overrides.revision ?? 2,
    last_synced_hash: overrides.last_synced_hash ?? 'sha256-initial',
    updated_at_unix_ms: overrides.updated_at_unix_ms ?? 1_700_000_010_000,
  }
}

function makeAutopilot(overrides: Partial<ProjectAutopilotStateDto> = {}): ProjectAutopilotStateDto {
  return {
    project_id: overrides.project_id ?? 'proj-alpha',
    autopilot_enabled: overrides.autopilot_enabled ?? false,
    max_concurrency: overrides.max_concurrency ?? 2,
    active_task_count: overrides.active_task_count ?? 0,
    active_task_ids: overrides.active_task_ids ?? [],
    queued_ready_count: overrides.queued_ready_count ?? 3,
    blocked_task_count: overrides.blocked_task_count ?? 0,
    blocked_tasks: overrides.blocked_tasks ?? [],
    last_tick_at_unix_ms: overrides.last_tick_at_unix_ms ?? null,
    last_error: overrides.last_error ?? null,
    updated_at_unix_ms: overrides.updated_at_unix_ms ?? 1_700_000_020_000,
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

describe('Autopilot controls scenario', () => {
  it('controls BoardAutopilotBar start, instant pause, max_concurrency stepper, Blocked human intervention banner, drawer open, and unblock', async () => {
    const blockedTask = makeTask({
      task_id: 't-blocked-9',
      task_key: 'TIN-9',
      title: 'Migrate auth token schema',
      status: 'ready',
      blocked: true,
      blocked_reason: 'Merge conflict in auth.ts; needs human confirmation',
      revision: 4,
    })

    const updateAutopilotSpy = vi
      .spyOn(api, 'updateProjectAutopilot')
      .mockResolvedValueOnce(
        makeAutopilot({
          autopilot_enabled: true,
          max_concurrency: 2,
          active_task_count: 2,
          active_task_ids: ['t-1', 't-2'],
          queued_ready_count: 1,
        }),
      )
      .mockResolvedValueOnce(
        makeAutopilot({
          autopilot_enabled: true,
          max_concurrency: 3,
          active_task_count: 2,
          active_task_ids: ['t-1', 't-2'],
          queued_ready_count: 1,
        }),
      )
      .mockResolvedValueOnce(
        makeAutopilot({
          autopilot_enabled: false,
          max_concurrency: 3,
          active_task_count: 0,
          active_task_ids: [],
          queued_ready_count: 3,
          blocked_task_count: 1,
          blocked_tasks: [blockedTask],
        }),
      )

    const updateTaskSpy = vi.spyOn(api, 'updateProjectBoardTask').mockResolvedValueOnce(
      makeTask({
        ...blockedTask,
        blocked: false,
        blocked_reason: null,
        status: 'ready',
        revision: 5,
      }),
    )
    vi.spyOn(api, 'getProjectAutopilot').mockResolvedValue(makeAutopilot())

    const bar = mount(BoardAutopilotBar, {
      global: { plugins: [i18n] },
      props: {
        projectId: 'proj-alpha',
        autopilot: makeAutopilot({
          autopilot_enabled: false,
          max_concurrency: 2,
          active_task_count: 0,
          queued_ready_count: 3,
        }),
        tasks: [],
      },
    })

    // 1. Toggle switch ON -> starts Autopilot
    await bar.get('[data-testid="autopilot-toggle-switch"]').trigger('click')
    await flushPromises()
    expect(updateAutopilotSpy).toHaveBeenNthCalledWith(1, 'proj-alpha', { autopilot_enabled: true })
    expect(bar.get('[data-testid="autopilot-live-counters"]').text()).toContain('2')

    // 2. Increment max_concurrency stepper (2 -> 3)
    await bar.get('[data-testid="autopilot-concurrency-inc"]').trigger('click')
    await flushPromises()
    expect(updateAutopilotSpy).toHaveBeenNthCalledWith(2, 'proj-alpha', { max_concurrency: 3 })
    expect(bar.get('[data-testid="autopilot-concurrency-value"]').text()).toBe('3')

    // 3. Instant Pause & Cancel Active when active runs exist
    expect(bar.find('[data-testid="autopilot-pause-cancel-btn"]').exists()).toBe(true)
    await bar.get('[data-testid="autopilot-pause-cancel-btn"]').trigger('click')
    await flushPromises()
    expect(updateAutopilotSpy).toHaveBeenNthCalledWith(3, 'proj-alpha', {
      autopilot_enabled: false,
      cancel_active: true,
    })

    // 4. Blocked task banner renders key + reason, emits `open-task` for BoardTaskDrawer, and supports 1-click Unblock & Resume
    expect(bar.find('[data-testid="autopilot-blocked-banner"]').exists()).toBe(true)
    expect(bar.get('[data-testid="autopilot-blocked-item-t-blocked-9"]').text()).toContain('TIN-9')
    expect(bar.get('[data-testid="autopilot-blocked-item-t-blocked-9"]').text()).toContain(
      'Merge conflict in auth.ts',
    )

    await bar.get('[data-testid="autopilot-blocked-open-t-blocked-9"]').trigger('click')
    expect(bar.emitted('open-task')?.[0]?.[0]).toMatchObject({ task_id: 't-blocked-9', task_key: 'TIN-9' })

    await bar.get('[data-testid="autopilot-blocked-unblock-t-blocked-9"]').trigger('click')
    await flushPromises()
    expect(bar.emitted('unblocked-task')?.[0]?.[0]).toMatchObject({
      task_id: 't-blocked-9',
      blocked: false,
    })

    bar.unmount()

    // 5. Verify GlobalBoardPage surfaces blocked alert & quick filter pill
    homeController.projects.value = [
      {
        id: 'proj-alpha',
        name: 'Alpha Repo',
        path: '/workspace/alpha',
        created_at: '2026-11-24T00:00:00Z',
        lifecycle_status: 'active',
      },
    ]
    vi.spyOn(api, 'listGlobalBoardTasks').mockResolvedValueOnce([
      blockedTask,
      makeTask({ task_id: 't-normal', task_key: 'TIN-10', blocked: false, status: 'ready' }),
    ])
    vi.spyOn(api, 'getGlobalBoardSummary').mockResolvedValueOnce({
      total_tasks: 2,
      backlog_count: 0,
      ready_count: 2,
      in_progress_count: 0,
      in_review_count: 0,
      done_count: 0,
      blocked_count: 1,
      conflict_count: 0,
      active_run_count: 0,
      needs_action_count: 1,
      projects: [],
      updated_at_unix_ms: Date.now(),
    })
    vi.spyOn(api, 'listBoardViews').mockResolvedValueOnce([])
    vi.spyOn(api, 'subscribeGlobalBoardEvents').mockReturnValue({
      close: vi.fn(),
      closed: false,
      lastSeq: 0,
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/board', component: GlobalBoardPage }],
    })
    await router.push('/board')
    await router.isReady()

    const globalPage = mount(GlobalBoardPage, {
      global: {
        plugins: [i18n, router],
      },
    })
    await flushPromises()

    expect(globalPage.find('[data-testid="global-board-blocked-banner"]').exists()).toBe(true)
    expect(globalPage.get('[data-testid="global-board-blocked-banner"]').text()).toContain('TIN-9')
    await globalPage.get('[data-testid="global-blocked-open-t-blocked-9"]').trigger('click')
    expect(boardInspectorStore.open).toBe(true)
    expect(boardInspectorStore.taskId).toBe('t-blocked-9')
    expect(document.body.querySelector('[data-slot="sheet-backdrop"]')).toBeNull()
    await globalPage.get('[data-testid="global-board-blocked-filter"]').trigger('click')
    await nextTick()
    expect(globalPage.find('[data-testid="board-task-card-t-blocked-9"]').exists()).toBe(true)
    expect(globalPage.find('[data-testid="board-task-card-t-normal"]').exists()).toBe(false)

    globalPage.unmount()
  })

})
