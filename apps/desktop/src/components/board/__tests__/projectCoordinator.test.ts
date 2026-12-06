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

describe('Coordinator planner scenario', () => {
  it('runs CoordinatorPlanModal from goal input -> draft generation -> draft editing/deletion/dependency tweak -> applyCoordinatorPlan', async () => {
    const planResultMock: CoordinatorPlanResultDto = {
      project_id: 'proj-alpha',
      goal: 'Deliver living notes and concurrent autopilot',
      summary: 'Decomposed into 3 sequential & parallel cards',
      planner_source: 'heuristic',
      auto_applied: false,
      drafts: [
        {
          draft_id: 'draft-1',
          title: 'Add notes.md bidirectional sync',
          description_md: 'Watch .tinadec/project/notes.md',
          checklist: [{ id: 'c1', text: 'SHA-256 anti-echo', done: false }],
          priority: 'high',
          status: 'ready',
          assignee: { kind: 'native' },
          labels: ['notes'],
          depends_on_draft_ids: [],
          depends_on_task_ids: [],
        },
        {
          draft_id: 'draft-2',
          title: 'Obsolete spike draft',
          description_md: 'Will be deleted by user',
          checklist: [],
          priority: 'low',
          status: 'backlog',
          assignee: { kind: 'native' },
          labels: [],
          depends_on_draft_ids: ['draft-1'],
          depends_on_task_ids: [],
        },
        {
          draft_id: 'draft-3',
          title: 'Wire Autopilot concurrent scheduler',
          description_md: 'Enforce max_concurrency',
          checklist: [],
          priority: 'medium',
          status: 'ready',
          assignee: { kind: 'native' },
          labels: ['autopilot'],
          depends_on_draft_ids: ['draft-2'],
          depends_on_task_ids: [],
        },
      ],
      created_tasks: [],
    }

    const createdTasksMock = [
      makeTask({ task_id: 'task-101', task_key: 'TIN-101', title: 'Add notes.md sync & context injection' }),
      makeTask({
        task_id: 'task-102',
        task_key: 'TIN-102',
        title: 'Wire Autopilot concurrent scheduler',
        depends_on: ['task-101', 'existing-1'],
      }),
    ]

    const planSpy = vi.spyOn(api, 'planCoordinatorTasks').mockResolvedValueOnce(planResultMock)
    const applySpy = vi.spyOn(api, 'applyCoordinatorPlan').mockResolvedValueOnce({
      project_id: 'proj-alpha',
      created_tasks: createdTasksMock,
    })

    const existingTask = makeTask({ task_id: 'existing-1', task_key: 'TIN-1', title: 'Phase 1 foundation' })

    const modal = mount(CoordinatorPlanModal, {
      attachTo: document.body,
      global: { plugins: [i18n] },
      props: {
        open: true,
        projectId: 'proj-alpha',
        existingTasks: [existingTask],
        defaultAssigneeKind: 'native',
      },
    })
    await nextTick()

    // Step 1: Enter goal, adjust max_tasks, and generate drafts
    const goalArea = document.body.querySelector<HTMLTextAreaElement>('[data-testid="coordinator-goal-input"]')!
    goalArea.value = 'Deliver living notes and concurrent autopilot'
    goalArea.dispatchEvent(new Event('input', { bubbles: true }))

    const maxInput = document.body.querySelector<HTMLInputElement>('[data-testid="coordinator-max-tasks"]')!
    maxInput.value = '6'
    maxInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    document.body.querySelector<HTMLButtonElement>('[data-testid="coordinator-generate-btn"]')!.click()
    await flushPromises()

    // Step 2: Draft review & tweak
    expect(document.body.querySelector('[data-testid="coordinator-step-review"]')).not.toBeNull()
    expect(document.body.querySelectorAll('[data-testid^="coordinator-draft-card-"]')).toHaveLength(3)

    // Delete `draft-2` -> also strips `draft-2` from `draft-3.depends_on_draft_ids`
    document.body.querySelector<HTMLButtonElement>('[data-testid="coordinator-draft-delete-draft-2"]')!.click()
    await nextTick()
    expect(document.body.querySelectorAll('[data-testid^="coordinator-draft-card-"]')).toHaveLength(2)

    // Edit `draft-1` title
    const draft1Title = document.body.querySelector<HTMLInputElement>(
      '[data-testid="coordinator-draft-title-draft-1"]',
    )!
    draft1Title.value = 'Add notes.md sync & context injection'
    draft1Title.dispatchEvent(new Event('input', { bubbles: true }))

    // Add `draft-1` and `existing-1` as prerequisites on `draft-3`
    document.body
      .querySelector<HTMLButtonElement>('[data-testid="coordinator-dep-draft-draft-3-draft-1"]')!
      .click()
    document.body
      .querySelector<HTMLButtonElement>('[data-testid="coordinator-dep-task-draft-3-existing-1"]')!
      .click()
    await nextTick()

    // Click Apply to Board
    document.body.querySelector<HTMLButtonElement>('[data-testid="coordinator-apply-btn"]')!.click()
    await flushPromises()

    expect(applySpy).toHaveBeenCalledTimes(1)
    const sentPayload = applySpy.mock.calls[0]?.[1]
    expect(sentPayload?.update_notes).toBe(true)
    expect(sentPayload?.drafts).toHaveLength(2)
    expect(sentPayload?.drafts[0]?.title).toBe('Add notes.md sync & context injection')
    expect(sentPayload?.drafts[1]?.depends_on_draft_ids).toEqual(['draft-1'])
    expect(sentPayload?.drafts[1]?.depends_on_task_ids).toEqual(['existing-1'])

    expect(modal.emitted('applied')?.[0]?.[0]).toEqual(createdTasksMock)
    expect(modal.emitted('update:open')?.at(-1)).toEqual([false])

    modal.unmount()
  })

})
