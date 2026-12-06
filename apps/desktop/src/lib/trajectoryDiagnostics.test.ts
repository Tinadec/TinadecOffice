// @vitest-environment happy-dom
import { auditContextOverlap } from './contextOverlapWinnowing'
import { buildContextTreemapModel } from './contextTreemapLayout'
import { buildContextWindowBuckets, buildTrajectoryTree } from './trajectoryBuilder'
import { buildDiagnosticDraft, buildOfflineDiagnosticHtml, escapeHtml, exportOfflineDiagnosticHtml, triggerDiagnoseInComposer } from './offlineDiagnosticReport'
import { vi } from 'vitest'
import { describe, expect, it } from 'vitest'
import { makeContextPacks, makeInvocation, makeSnapshot, makeToolExec } from './trajectoryTestFixtures'

describe('Click-to-Diagnose -> Composer & Offline HTML Export', () => {
  it('builds a tinadec_inspect diagnostic draft and injects into composer without creating debug routes', async () => {
    const exec = makeToolExec({
      id: 'e-fail',
      status: 'failed',
      tool_success: false,
      error_category: 'fs_stale_version',
      summary: 'src/auth.ts:42:3 stale hash mismatch (+5/-2)',
      evidence: ['> 42 | verify(token)'],
    })
    const tree = buildTrajectoryTree({ snapshot: makeSnapshot(), toolExecutions: [exec] })
    const failedNode = tree.root.children[0]!.children.find((n) => n.kind === 'tool_call')!
    const treemap = buildContextTreemapModel(makeContextPacks(), 'pack-1')

    const updateDraft = vi.fn()
    const navigateToHome = vi.fn()

    const draft = buildDiagnosticDraft({
      trajectory: tree,
      selectedNode: failedNode,
      treemap,
    })
    expect(draft).toContain('tinadec_inspect')
    expect(draft).toContain('run-1')
    expect(draft).toContain('FS_STALE_VERSION')
    expect(draft).toContain('src/auth.ts:42:3')

    const res = await triggerDiagnoseInComposer(
      { trajectory: tree, selectedNode: failedNode, treemap },
      { updateDraft, navigateToHome, skipFocus: true },
    )
    expect(updateDraft).toHaveBeenCalledWith(res.draft)
    expect(navigateToHome).toHaveBeenCalledTimes(1)
    expect(res.navigated).toBe(true)
  })

  it('exports self-contained XSS-safe monochrome HTML report with zero left border stripes', () => {
    const xssPayload = '<script>alert("xss")</script><img src=x onerror=alert(1)>'
    expect(escapeHtml(xssPayload)).not.toContain('<script>')

    const snapshot = makeSnapshot()
    snapshot.run!.summary = `Investigate ${xssPayload}`
    const exec = makeToolExec({
      id: 'e-xss',
      status: 'failed',
      tool_success: false,
      summary: `Crash on ${xssPayload}`,
      evidence: [`> 10 | const evil = "${xssPayload}"`],
    })
    const trajectory = buildTrajectoryTree({ snapshot, toolExecutions: [exec] })
    const buckets = buildContextWindowBuckets({ contextPacks: makeContextPacks(), toolExecutions: [exec] })
    const treemap = buildContextTreemapModel(makeContextPacks(), 'pack-1')
    const shared =
      'Repeat this exact sixty-four plus character diagnostic rule verbatim across both sources to trigger winnowing overlap detection.'
    const overlap = auditContextOverlap([
      { id: 's1', label: `Prompt ${xssPayload}`, kind: 'system_prompt', content: shared },
      { id: 's2', label: 'Skill B', kind: 'skill', content: shared },
    ])

    const downloaded: Array<{ filename: string; html: string }> = []
    const exported = exportOfflineDiagnosticHtml(
      { trajectory, buckets, treemap, overlap, generatedAt: '2026-11-22T05:00:00.000Z' },
      { download: (filename, html) => downloaded.push({ filename, html }) },
    )

    expect(downloaded).toHaveLength(1)
    expect(exported.filename).toBe('tinadec-diagnostic-run-1-2026-11-22.html')
    expect(exported.bytes).toBeGreaterThan(1000)

    const html = buildOfflineDiagnosticHtml({ trajectory, buckets, treemap, overlap })
    expect(html).toContain('Executive Conclusion Summary')
    expect(html).toContain('5% Context Window Occupancy')
    expect(html).toContain('Context Composition Treemap Breakdown')
    expect(html).toContain('64-Char Winnowing Context Overlap Audit')
    expect(html).toContain('Trajectory Evidence Trace')
    // Strict XSS check: zero raw <script> or unescaped onerror attribute
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;')
    // Zero left border stripes
    expect(html).not.toMatch(/border-left\s*:\s*[23]px/i)
    expect(html).not.toMatch(/inset\s+[23]px\s+0/i)
  })
})

