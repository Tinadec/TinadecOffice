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

describe('Project Board recovery scenario', () => {
  it('routes non-conflict Notes, Coordinator, and Autopilot errors to useNotifications and silently recovers on canAccessBackend false -> true', async () => {
    const notifications = useNotifications()

    // Start offline (`canAccessBackend = false`) -> recover to `'ready'` (`false -> true`)
    setHostAccessStatus({ state: 'checking', managed: true })

    const getNotesSpy = vi.spyOn(api, 'getProjectNotes').mockResolvedValue(
      makeNotes({ revision: 7, content_md: '# Recovered after reconnect' }),
    )
    const listTasksSpy = vi.spyOn(api, 'listProjectBoardTasks').mockResolvedValue([
      makeTask({ task_id: 't-rec-1', task_key: 'TIN-77', title: 'Recovered Task' }),
    ])
    vi.spyOn(api, 'getProjectBoardSettings').mockResolvedValue(null as never)
    vi.spyOn(api, 'listBoardViews').mockResolvedValue([])
    vi.spyOn(api, 'getProjectAutopilot').mockResolvedValue(makeAutopilot())
    const subscribeSpy = vi.spyOn(api, 'subscribeProjectBoardEvents').mockReturnValue({
      close: vi.fn(),
      closed: false,
      lastSeq: 0,
    })

    const board = useProjectBoardView({ scope: 'project', projectId: 'proj-alpha' })
    const notesWrapper = mount(ProjectNotesPanel, {
      global: { plugins: [i18n] },
      props: { projectId: 'proj-alpha' },
    })
    await flushPromises()
    expect(notesWrapper.get('[data-testid="notes-revision-badge"]').text()).toBe('r1')

    // Transition `canAccessBackend`: false -> true
    setHostAccessStatus({ state: 'ready', managed: true })
    await flushPromises()
    expect(subscribeSpy).toHaveBeenCalled()
    expect(notesWrapper.get('[data-testid="notes-revision-badge"]').text()).toBe('r7')

    // Non-409 save failure routes to `useNotifications` with zero inline `notes-error-banner`
    vi.spyOn(api, 'updateProjectNotes').mockRejectedValueOnce(new ApiError('Disk write error', 500, 'io_error'))
    await notesWrapper.get('[data-testid="notes-save-btn"]').trigger('click')
    await flushPromises()
    expect(notesWrapper.find('[data-testid="notes-error-banner"]').exists()).toBe(false)
    expect(notifications.items.value.some((item) => item.key === 'project-notes-studio')).toBe(true)

    // CoordinatorPlanModal error routes to `useNotifications` with zero inline `coordinator-error-banner`
    vi.spyOn(api, 'planCoordinatorTasks').mockRejectedValueOnce(
      new ApiError('Cycle detected', 422, 'cycle_detected'),
    )
    const modal = mount(CoordinatorPlanModal, {
      attachTo: document.body,
      global: { plugins: [i18n] },
      props: { open: true, projectId: 'proj-alpha' },
    })
    await nextTick()
    const goalArea = document.body.querySelector<HTMLTextAreaElement>('[data-testid="coordinator-goal-input"]')!
    goalArea.value = 'Trigger cycle validation'
    goalArea.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    document.body.querySelector<HTMLButtonElement>('[data-testid="coordinator-generate-btn"]')!.click()
    await flushPromises()
    expect(document.body.querySelector('[data-testid="coordinator-error-banner"]')).toBeNull()
    expect(notifications.items.value.some((item) => item.key === 'board-coordinator-plan')).toBe(true)

    // BoardAutopilotBar action error routes to `useNotifications` with zero inline error alert
    vi.spyOn(api, 'updateProjectAutopilot').mockRejectedValueOnce(new Error('Scheduler unavailable'))
    const autopilotBar = mount(BoardAutopilotBar, {
      global: { plugins: [i18n] },
      props: { projectId: 'proj-alpha', autopilot: makeAutopilot() },
    })
    await autopilotBar.get('[data-testid="autopilot-instant-toggle-btn"]').trigger('click')
    await flushPromises()
    expect(autopilotBar.find('.autopilot-inline-error').exists()).toBe(false)
    expect(autopilotBar.find('[data-testid="autopilot-last-error"]').exists()).toBe(false)
    expect(notifications.items.value.some((item) => item.key === 'board-autopilot-action')).toBe(true)

    autopilotBar.unmount()
    modal.unmount()
    notesWrapper.unmount()
    board.disconnectStream()
  })
})
