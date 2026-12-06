// @vitest-environment happy-dom
import { auditContextOverlap, formatLineRangePair, winnowFingerprints, type ContextAuditSource } from './contextOverlapWinnowing'
import { buildContextTreemapModel, computeSquarifiedTreemap, findTreemapPath } from './contextTreemapLayout'
import { describe, expect, it } from 'vitest'
import { makeContextPacks, makeInvocation, makeSnapshot, makeToolExec } from './trajectoryTestFixtures'

describe('64-Char Winnowing Context Overlap Audit', () => {
  const sharedRule =
    'Always read the exact target file with read_file before editing, verify line hashes against stale versions, and run scoped unit tests prior to completion.'

  it('produces deterministic rolling-hash fingerprints and detects >=64-char overlaps with exact L1 <-> L2 line ranges', () => {
    const fps = winnowFingerprints(sharedRule.toLowerCase(), 64, 16)
    expect(fps.length).toBeGreaterThan(0)

    const sources: ContextAuditSource[] = [
      {
        id: 'sys-1',
        label: 'Coordinator System Prompt',
        kind: 'system_prompt',
        content: [
          'You are the primary coordinator.',
          '',
          'Core execution rule:',
          sharedRule,
          'Keep replies concise.',
        ].join('\n'),
      },
      {
        id: 'skill-1',
        label: 'safe-code-edit',
        kind: 'skill',
        content: [
          '# Safe Code Edit Skill',
          `  ${sharedRule.toUpperCase()}  `,
          'Extra checklist items unique to this skill.',
        ].join('\n'),
      },
      {
        id: 'agents-md',
        label: 'AGENTS.md',
        kind: 'workspace_instructions',
        content: [
          'Repository layout overview.',
          'Build with bun run build.',
          'No overlapping boilerplate here at all.',
        ].join('\n'),
      },
    ]

    const result = auditContextOverlap(sources, { kGramSize: 64, windowSize: 16 })
    expect(result.kGramSize).toBe(64)
    expect(result.sourceCount).toBe(3)
    expect(result.pairs).toHaveLength(1)

    const pair = result.pairs[0]!
    expect(pair.sourceAId).toBe('sys-1')
    expect(pair.sourceBId).toBe('skill-1')
    expect(pair.sharedChars).toBeGreaterThanOrEqual(sharedRule.length - 2)
    expect(pair.overlapPercent).toBeGreaterThan(40)
    expect(pair.remediationCode).toBe('move_to_skill_references')
    expect(pair.remediationSummary).toContain('SKILL.md')

    const match = pair.matches[0]!
    expect(match.sourceALines).toEqual({ start: 4, end: 4 })
    expect(match.sourceBLines).toEqual({ start: 2, end: 2 })
    expect(formatLineRangePair(match.sourceALines, match.sourceBLines)).toBe('L4 <-> L2')
  })

  it('ignores passages shorter than k=64 and recommends AGENTS.md deduplication when workspace instructions overlap', () => {
    const shortShared = 'Always read files before editing them carefully.'
    expect(shortShared.length).toBeLessThan(64)

    const clean = auditContextOverlap([
      { id: 'a', label: 'A', kind: 'system_prompt', content: `Header line.\n${shortShared}\nUnique A tail.` },
      { id: 'b', label: 'B', kind: 'skill', content: `Skill title.\n${shortShared}\nUnique B tail.` },
    ])
    expect(clean.pairs).toHaveLength(0)
    expect(clean.duplicateEstimatedTokens).toBe(0)

    const longAgentsRule =
      'Never modify files outside your assigned write_scope without coordinator approval and always run vitest with pool=threads on Windows.'
    const wsOverlap = auditContextOverlap([
      { id: 'ws', label: 'AGENTS.md', kind: 'workspace_instructions', content: `Line 1\nLine 2\n${longAgentsRule}` },
      { id: 'frag', label: 'global-rules', kind: 'prompt_fragment', content: `${longAgentsRule}\nExtra line.` },
    ])
    expect(wsOverlap.pairs).toHaveLength(1)
    expect(wsOverlap.pairs[0]!.remediationCode).toBe('dedupe_workspace_instructions')
    expect(wsOverlap.pairs[0]!.matches[0]!.sourceALines).toEqual({ start: 3, end: 3 })
    expect(wsOverlap.pairs[0]!.matches[0]!.sourceBLines).toEqual({ start: 1, end: 1 })
  })
})

describe('Squarified Context Treemap & Compaction Reconciliation', () => {
  it('computes non-overlapping area-proportional rectangles filling bounds exactly', () => {
    const items = [
      { id: 'a', value: 60 },
      { id: 'b', value: 30 },
      { id: 'c', value: 20 },
      { id: 'd', value: 10 },
      { id: 'e', value: 5 },
      { id: 'zero', value: 0 },
    ]
    const bounds = { x: 0, y: 0, width: 100, height: 100 }
    const placed = computeSquarifiedTreemap(items, bounds)

    expect(placed).toHaveLength(5)
    const totalArea = placed.reduce((acc, r) => acc + r.width * r.height, 0)
    expect(totalArea).toBeCloseTo(10000, 3)

    // Verify bounds containment and pairwise non-overlap
    for (let i = 0; i < placed.length; i++) {
      const a = placed[i]!
      expect(a.x).toBeGreaterThanOrEqual(-1e-6)
      expect(a.y).toBeGreaterThanOrEqual(-1e-6)
      expect(a.x + a.width).toBeLessThanOrEqual(100 + 1e-6)
      expect(a.y + a.height).toBeLessThanOrEqual(100 + 1e-6)
      for (let j = i + 1; j < placed.length; j++) {
        const b = placed[j]!
        const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
        const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
        expect(overlapX <= 1e-6 || overlapY <= 1e-6).toBe(true)
      }
    }

    // Largest item gets proportional area (60 / 125 = 48%)
    const tileA = placed.find((p) => p.item.id === 'a')!
    expect((tileA.width * tileA.height) / 10000).toBeCloseTo(60 / 125, 4)
  })

  it('builds zoomable hierarchy + compaction reconciliation from Phase 11 ContextPackDto', () => {
    const packs = makeContextPacks()
    const model = buildContextTreemapModel(packs, 'pack-1')

    expect(model.packCount).toBe(2)
    expect(model.reconciliation.retainedTokens).toBe(7200)
    expect(model.reconciliation.droppedTokens).toBe(1700)
    expect(model.reconciliation.preCompactionTokens).toBe(8900)
    expect(model.reconciliation.utilizationPercent).toBe(72)
    expect(model.reconciliation.hasPricingData).toBe(true)

    const memoryCat = model.root.children.find((c) => c.category === 'memory')
    expect(memoryCat).toBeDefined()
    expect(memoryCat!.retainedTokens).toBe(1200)
    expect(memoryCat!.droppedTokens).toBe(300)
    // Two reviewed_memory rows become zoomable children
    expect(memoryCat!.children).toHaveLength(2)

    const path = findTreemapPath(model.root, memoryCat!.children[0]!.id)
    expect(path.map((n) => n.id)).toEqual(['root', memoryCat!.id, memoryCat!.children[0]!.id])

    // Pack 2 delta reconciliation vs Pack 1
    const model2 = buildContextTreemapModel(packs, 'pack-2')
    expect(model2.reconciliation.hasCompactionDigest).toBe(true)
    expect(model2.reconciliation.previousPackRetainedDelta).toBe(5400 - 7200)
    expect(model2.reconciliation.previousPackDroppedDelta).toBe(0 - 1700)
  })
})

