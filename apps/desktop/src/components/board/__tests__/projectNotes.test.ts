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

describe('Project Notes scenario', () => {
  it('loads, edits, inserts templates, saves with expected_revision (Ctrl+S), handles 409 revision_conflict, and refreshes live on SSE notes_updated', async () => {
    const initialNotes = makeNotes({
      revision: 2,
      content_md: '## 项目目标\n- Keep monochrome minimal',
    })
    const savedNotes = makeNotes({
      revision: 3,
      content_md: '## 项目目标\n- Keep monochrome minimal\n\n## 决策与进展记录\n- \n',
    })
    const diskUpdatedNotes = makeNotes({
      revision: 4,
      content_md: '## 项目目标\n- Keep monochrome minimal\n\n## 决策与进展记录\n- [TIN-1] Completed sync',
    })

    vi.spyOn(api, 'listProjectBoardTasks').mockResolvedValue([])
    vi.spyOn(api, 'getProjectBoardSettings').mockResolvedValue(null as never)
    vi.spyOn(api, 'listBoardViews').mockResolvedValue([])
    vi.spyOn(api, 'getProjectNotes').mockResolvedValue(initialNotes)
    vi.spyOn(api, 'getProjectAutopilot').mockResolvedValue(makeAutopilot())
    vi.spyOn(api, 'subscribeProjectBoardEvents').mockReturnValue({
      close: vi.fn(),
      closed: false,
      lastSeq: 0,
    })

    const updateNotesSpy = vi
      .spyOn(api, 'updateProjectNotes')
      .mockResolvedValueOnce(savedNotes)
      .mockRejectedValueOnce(new ApiError('Revision mismatch', 409, 'revision_conflict'))
      .mockResolvedValueOnce(makeNotes({ revision: 5, content_md: 'Force saved content' }))

    const board = useProjectBoardView({
      scope: 'project',
      projectId: 'proj-alpha',
    })
    await flushPromises()

    expect(board.notes.value?.revision).toBe(2)

    const wrapper = mount(ProjectNotesPanel, {
      global: { plugins: [i18n] },
      props: {
        projectId: 'proj-alpha',
        notes: board.notes.value,
      },
    })
    await flushPromises()

    expect(wrapper.get('[data-testid="notes-resolved-path"]').text()).toBe(
      '/workspace/alpha/.tinadec/project/notes.md',
    )
    expect(wrapper.get('[data-testid="notes-revision-badge"]').text()).toBe('r2')

    // Insert structured template section (`## 决策与进展记录` in default zh-CN locale)
    await wrapper.get('[data-testid="notes-template-decisions"]').trigger('click')
    const textarea = wrapper.get('[data-testid="notes-editor-textarea"]')
    expect((textarea.element as HTMLTextAreaElement).value).toContain('## 决策与进展记录')
    expect(wrapper.find('[data-testid="notes-dirty-badge"]').exists()).toBe(true)

    // Save via Ctrl+S keyboard shortcut -> sends optimistic `expected_revision: 2`
    await wrapper.trigger('keydown', { key: 's', ctrlKey: true })
    await flushPromises()

    expect(updateNotesSpy).toHaveBeenNthCalledWith(1, 'proj-alpha', {
      content_md: expect.stringContaining('## 决策与进展记录'),
      expected_revision: 2,
    })
    expect(wrapper.get('[data-testid="notes-revision-badge"]').text()).toBe('r3')
    expect(wrapper.find('[data-testid="notes-dirty-badge"]').exists()).toBe(false)

    // Live SSE `notes_updated` folds into `board.notes` and updates clean studio automatically
    board.applySseEvent({
      seq: 30,
      event_type: 'notes_updated',
      project_id: 'proj-alpha',
      notes: diskUpdatedNotes,
      occurred_at_unix_ms: Date.now(),
    })
    await wrapper.setProps({ notes: board.notes.value })
    await nextTick()

    expect((textarea.element as HTMLTextAreaElement).value).toContain('[TIN-1] Completed sync')
    expect(wrapper.get('[data-testid="notes-revision-badge"]').text()).toBe('r4')
    expect(wrapper.get('[data-testid="notes-external-sync-indicator"]').classes()).toContain('synced')

    // Switch Edit | Preview | Split modes cleanly
    await wrapper.get('[data-testid="notes-mode-preview"]').trigger('click')
    expect(wrapper.find('[data-testid="notes-editor-textarea"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="notes-preview-pane"]').text()).toContain('[TIN-1] Completed sync')
    await wrapper.get('[data-testid="notes-mode-split"]').trigger('click')

    // Trigger 409 `revision_conflict` and resolve via Keep Mine & Save (`expected_revision: null`)
    await wrapper.get('[data-testid="notes-editor-textarea"]').setValue('Force saved content')
    await wrapper.get('[data-testid="notes-save-btn"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="notes-conflict-banner"]').exists()).toBe(true)
    await wrapper.get('[data-testid="notes-conflict-overwrite-btn"]').trigger('click')
    await flushPromises()

    expect(updateNotesSpy).toHaveBeenNthCalledWith(3, 'proj-alpha', {
      content_md: 'Force saved content',
      expected_revision: null,
    })
    expect(wrapper.find('[data-testid="notes-conflict-banner"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="notes-revision-badge"]').text()).toBe('r5')

    wrapper.unmount()
    board.disconnectStream()
  })

})
