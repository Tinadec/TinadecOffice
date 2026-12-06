// @vitest-environment happy-dom
import { buildContextWindowBuckets, buildTrajectoryTree, detectRepeatedArgsStreaks, extractErrorCodeFrames, extractFileEditStats } from './trajectoryBuilder'
import { describe, expect, it } from 'vitest'
import { makeContextPacks, makeInvocation, makeSnapshot, makeToolExec } from './trajectoryTestFixtures'
import type { ModelInvocationDto, ToolExecutionTimelineItemDto } from '@/api'

describe('Trajectory Tree, Governance Signals, Code Frames & 5% Window Buckets', () => {
  it('detects all 7 governance signals, repeated-args streaks, +M/-N edit stats, and error code frames', () => {
    const snapshot = makeSnapshot()
    const execs: ToolExecutionTimelineItemDto[] = [
      makeToolExec({
        id: 'e-edit',
        requested_seq: 1,
        tool_id: 'edit_file',
        summary: 'Patched src/auth.ts (+14/-3)',
      }),
      makeToolExec({
        id: 'e-stale',
        requested_seq: 2,
        tool_id: 'edit_file',
        status: 'failed',
        tool_success: false,
        error_category: 'fs_stale_version',
        arguments_summary: '{"path":"src/auth.ts","line":42}',
        summary: 'src/auth.ts:42:7 line_hash mismatch (modified since last read)',
        evidence: ['41 | export function verify(token: string) {', '> 42 |   return jwt.decode(token)', '43 | }'],
      }),
      makeToolExec({
        id: 'e-stale-retry',
        requested_seq: 3,
        tool_id: 'edit_file',
        status: 'failed',
        tool_success: false,
        error_category: 'fs_stale_version',
        arguments_summary: '{"path":"src/auth.ts","line":42}',
        summary: 'Repeated edit_file call failed with stale version',
      }),
      makeToolExec({
        id: 'e-not-obs',
        requested_seq: 4,
        tool_id: 'write_file',
        status: 'failed',
        tool_success: false,
        error_category: 'fs_not_observed',
        summary: 'File not observed before write',
      }),
      makeToolExec({
        id: 'e-rejected',
        requested_seq: 5,
        tool_id: 'shell',
        status: 'rejected',
        tool_success: false,
        command: 'rm -rf dist',
        summary: 'User rejected approval request',
      }),
      makeToolExec({
        id: 'e-worktree',
        requested_seq: 6,
        tool_id: 'write_file',
        status: 'failed',
        tool_success: false,
        error_category: 'worktree_guard',
        summary: 'Path escapes active worktree isolation boundary',
      }),
      makeToolExec({
        id: 'e-scope',
        requested_seq: 7,
        tool_id: 'edit_file',
        status: 'failed',
        tool_success: false,
        error_category: 'write_scope_locked',
        summary: 'outside write_scope: lease conflict with reviewer',
      }),
      makeToolExec({
        id: 'e-timeout',
        requested_seq: 8,
        tool_id: 'web_fetch',
        status: 'timeout',
        tool_success: false,
        error_category: 'timeout',
        summary: 'web_fetch gave up on https://example.com after 15000 ms',
        duration_ms: 15000,
      }),
    ]

    const streaks = detectRepeatedArgsStreaks(execs)
    expect(streaks.get('e-stale-retry')).toBe(2)

    expect(extractFileEditStats(execs[0]!)).toEqual({ added: 14, removed: 3, filePath: 'src/app.ts' })

    const frames = extractErrorCodeFrames(execs[1]!)
    expect(frames).toHaveLength(1)
    expect(frames[0]!.filePath).toBe('src/auth.ts')
    expect(frames[0]!.line).toBe(42)
    expect(frames[0]!.lines.some((l) => l.highlight && l.lineNumber === 42)).toBe(true)

    const tree = buildTrajectoryTree({
      snapshot,
      toolExecutions: execs,
      modelInvocations: [makeInvocation()],
    })

    expect(tree.totalToolCalls).toBe(8)
    expect(tree.totalModelCalls).toBe(1)
    expect(tree.totalAddedLines).toBe(14)
    expect(tree.totalRemovedLines).toBe(3)
    expect(tree.activeSignals).toEqual(
      expect.arrayContaining([
        'APPROVAL_REJECTED',
        'FS_NOT_OBSERVED',
        'FS_STALE_VERSION',
        'WORKTREE_GUARD',
        'WRITE_SCOPE_LOCKED',
        'TIMEOUT',
        'SAME_ARGS_RETRY',
      ]),
    )
  })

  it('buckets context occupancy into 20 deterministic 5% buckets (0-5% .. 95-100%) and flags high-occupancy degradation', () => {
    const invocations: ModelInvocationDto[] = [
      makeInvocation({
        id: 'i1',
        input_tokens: 12000, // 12% -> bucket 2 (10-15%)
        status: 'completed',
        started_at: '2026-11-22T01:00:00.000Z',
        completed_at: '2026-11-22T01:00:00.800Z',
      }),
      makeInvocation({
        id: 'i2',
        input_tokens: 72000, // 72% -> bucket 14 (70-75%)
        status: 'failed',
        error_category: 'timeout',
        started_at: '2026-11-22T01:01:00.000Z',
        completed_at: '2026-11-22T01:01:04.000Z',
      }),
      makeInvocation({
        id: 'i3',
        input_tokens: 100000, // 100% -> bucket 19 (95-100%)
        status: 'failed',
        error_category: 'context_overflow',
        started_at: '2026-11-22T01:02:00.000Z',
        completed_at: '2026-11-22T01:02:05.000Z',
      }),
    ]

    const report = buildContextWindowBuckets({
      modelInvocations: invocations,
      contextWindowTokens: 100000,
    })

    expect(report.buckets).toHaveLength(20)
    expect(report.buckets[0]!.label).toBe('0-5%')
    expect(report.buckets[19]!.label).toBe('95-100%')
    expect(report.buckets[2]!.sampleCount).toBe(1)
    expect(report.buckets[2]!.errorRate).toBe(0)
    expect(report.buckets[14]!.sampleCount).toBe(1)
    expect(report.buckets[14]!.errorRate).toBe(1)
    expect(report.buckets[19]!.sampleCount).toBe(1)
    expect(report.buckets[19]!.avgLatencyMs).toBe(5000)
    expect(report.peakOccupancyPct).toBe(100)
    expect(report.degradationDetected).toBe(true)
  })
})

