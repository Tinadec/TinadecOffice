// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { buildBoardSwimlanes, computeReorderSortKey, filterBoardTasks, groupBoardTasks, sortBoardTasks } from '@/components/board/useProjectBoardView'
import type { ProjectBoardTaskDto } from '@/api'

function task(overrides: Partial<ProjectBoardTaskDto> = {}): ProjectBoardTaskDto {
  return {
    task_id: overrides.task_id ?? 'task-1', project_id: overrides.project_id ?? 'proj-alpha', project_name: overrides.project_name ?? 'Alpha Repo',
    task_key: overrides.task_key ?? 'TIN-1', title: overrides.title ?? 'Implement board task', description_md: overrides.description_md ?? '', checklist: overrides.checklist ?? [],
    status: overrides.status ?? 'ready', priority: overrides.priority ?? 'high', blocked: overrides.blocked ?? false, blocked_reason: overrides.blocked_reason ?? null,
    assignee: overrides.assignee ?? { kind: 'native' }, parent_task_id: overrides.parent_task_id ?? null, depends_on: overrides.depends_on ?? [], labels: overrides.labels ?? [],
    spatial_ref: overrides.spatial_ref ?? null, sort_key: overrides.sort_key ?? 'V', active_session_id: overrides.active_session_id ?? null, active_run_id: overrides.active_run_id ?? null,
    run_status: overrides.run_status ?? null, worktree_path: overrides.worktree_path ?? null, lease_id: overrides.lease_id ?? null, live_digest_summary: overrides.live_digest_summary ?? null,
    diff_stats: overrides.diff_stats ?? null, has_sync_conflict: overrides.has_sync_conflict ?? false, sync_conflict: overrides.sync_conflict ?? null, revision: overrides.revision ?? 1,
    created_at_unix_ms: overrides.created_at_unix_ms ?? 1_700_000_000_000, updated_at_unix_ms: overrides.updated_at_unix_ms ?? 1_700_000_005_000,
  }
}

describe('project board rules', () => {
  it('keeps fractional sort keys ordered for head, middle and tail moves', () => {
    const first = computeReorderSortKey([], 't-1', 0)
    const last = computeReorderSortKey([{ task_id: 't-1', sort_key: first }], 't-2', 1)
    const head = computeReorderSortKey([{ task_id: 't-1', sort_key: first }, { task_id: 't-2', sort_key: last }], 't-0', 0)
    const middle = computeReorderSortKey([{ task_id: 't-0', sort_key: head }, { task_id: 't-1', sort_key: first }, { task_id: 't-2', sort_key: last }], 't-mid', 2)
    expect(head < first).toBe(true); expect(first < middle).toBe(true); expect(middle < last).toBe(true)
    expect(computeReorderSortKey([{ task_id: 'a', sort_key: 'V' }, { task_id: 'b', sort_key: 'V' }], 'moved', 1)).toBeTruthy()
  })

  it('filters, groups, and sorts a dependency graph consistently', () => {
    const root = task({ task_id: 'root', task_key: 'TIN-1', status: 'done', priority: 'medium', assignee: { kind: 'human' }, labels: ['schema'], sort_key: 'Z' })
    const mid = task({ task_id: 'mid', task_key: 'TIN-2', status: 'in_review', priority: 'urgent', assignee: { kind: 'cli', harness_id: 'claude-code' }, depends_on: ['root'], has_sync_conflict: true, labels: ['gateway'], sort_key: 'M' })
    const leaf = task({ task_id: 'leaf', task_key: 'TIN-3', project_id: 'proj-beta', project_name: 'Beta', blocked: true, depends_on: ['mid'], labels: ['ui'], sort_key: 'A' })
    const all = [leaf, mid, root]
    expect(sortBoardTasks(all, 'dependency').map((item) => item.task_id)).toEqual(['root', 'mid', 'leaf'])
    expect(filterBoardTasks(all, { has_conflict: true }).map((item) => item.task_id)).toEqual(['mid'])
    expect(filterBoardTasks(all, { needs_my_action: true }).map((item) => item.task_id)).toEqual(['leaf', 'mid'])
    expect(filterBoardTasks(all, { assignee_kinds: ['cli'] }).map((item) => item.task_id)).toEqual(['mid'])
    expect(groupBoardTasks(all, 'assignee', 'manual').find((group) => group.key === 'cli')?.tasks.map((item) => item.task_id)).toEqual(['mid'])
    const lanes = buildBoardSwimlanes(all, 'project', 'manual', new Map([['proj-alpha', 'Alpha'], ['proj-beta', 'Beta']]))
    expect(lanes).toHaveLength(2); expect(lanes[0]?.cells.in_review.map((item) => item.task_id)).toEqual(['mid']); expect(lanes[1]?.cells.ready.map((item) => item.task_id)).toEqual(['leaf'])
  })
})
