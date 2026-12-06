// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import * as offlineDiagnosticReport from './offlineDiagnosticReport'
import { buildContextWindowBuckets, buildTrajectoryTree } from './trajectoryBuilder'
import { buildContextTreemapModel } from './contextTreemapLayout'
import { ContextAuditSource, winnowFingerprints } from './contextOverlapWinnowing'
import TrajectoryTreePanel from '@/components/trajectory/TrajectoryTreePanel.vue'
import ContextWindowBucketChart from '@/components/trajectory/ContextWindowBucketChart.vue'
import ContextTreemap from '@/components/trajectory/ContextTreemap.vue'
import ContextOverlapPanel from '@/components/trajectory/ContextOverlapPanel.vue'
import { describe, expect, it } from 'vitest'
import { makeContextPacks, makeInvocation, makeSnapshot, makeToolExec, makeI18n } from './trajectoryTestFixtures'

describe('Stage-1 Vue Components', () => {
  it('mounts TrajectoryTreePanel with governance badges, code frames, and Diagnose in Composer emit', async () => {
    const exec = makeToolExec({
      id: 'e-ui',
      status: 'failed',
      tool_success: false,
      error_category: 'write_scope_locked',
      summary: 'src/app.ts:9:2 write_scope violation (+8/-1)',
      evidence: ['> 9 | fs.writeFileSync("outside.ts", data)'],
    })
    const trajectory = buildTrajectoryTree({ snapshot: makeSnapshot(), toolExecutions: [exec] })
    const wrapper = mount(TrajectoryTreePanel, {
      props: { trajectory },
      global: { plugins: [makeI18n()] },
    })

    expect(wrapper.find('[data-testid="traj-badge-WRITE_SCOPE_LOCKED"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="traj-kpi-edits"]').text()).toContain('+8')

    await wrapper.get('[data-testid="traj-row-tool:e-ui"]').trigger('click')
    expect(wrapper.find('[data-testid="traj-code-frame"]').exists()).toBe(true)

    await wrapper.get('[data-testid="traj-diagnose-btn"]').trigger('click')
    expect(wrapper.emitted('diagnose-node')).toHaveLength(1)
  })

  it('mounts ContextWindowBucketChart with 20 bucket slots and degradation indicator', () => {
    const report = buildContextWindowBuckets({
      modelInvocations: [
        makeInvocation({ id: 'a', input_tokens: 10000, status: 'completed' }),
        makeInvocation({ id: 'b', input_tokens: 85000, status: 'failed', error_category: 'timeout' }),
      ],
      contextWindowTokens: 100000,
    })

    const wrapper = mount(ContextWindowBucketChart, {
      props: { report },
      global: { plugins: [makeI18n()] },
    })

    expect(wrapper.findAll('[data-testid^="bucket-bar-"]')).toHaveLength(20)
    expect(wrapper.find('[data-testid="bucket-degradation-badge"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="bucket-readout"]').text()).toContain('85-90%')
  })

  it('mounts ContextTreemap with click-to-zoom breadcrumbs and retained/dropped detail drawer', async () => {
    const wrapper = mount(ContextTreemap, {
      props: { contextPacks: makeContextPacks() },
      global: { plugins: [makeI18n()] },
    })

    // Switch to pack-1 (which has multi-item memory and dropped tokens)
    await wrapper.get('[data-testid="treemap-pack-select"]').setValue('pack-1')
    expect(wrapper.find('[data-testid="treemap-dropped-badge"]').text()).toContain('1,700')

    // Click composite memory category tile -> zooms in + opens detail drawer
    await wrapper.get('[data-testid="treemap-tile-cat:memory"]').trigger('click')
    expect(wrapper.find('[data-testid="treemap-crumb-cat:memory"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="treemap-detail-drawer"]').text()).toContain('1,200 tok')
    expect(wrapper.find('[data-testid="treemap-detail-drawer"]').text()).toContain('300 tok')

    // Click root breadcrumb -> zooms back to root
    await wrapper.get('[data-testid="treemap-crumb-root"]').trigger('click')
    expect(wrapper.find('[data-testid="treemap-crumb-cat:memory"]').exists()).toBe(false)
  })

  it('mounts ContextOverlapPanel with 64-char Winnowing matches, line ranges, and collapsible toggle', async () => {
    const shared =
      'Always invoke tinadec_inspect before applying any agent or mode configuration change and verify revision conflicts explicitly.'
    const sources: ContextAuditSource[] = [
      { id: 'p1', label: 'System Prompt', kind: 'system_prompt', content: `Intro\n${shared}` },
      { id: 's1', label: 'config-skill', kind: 'skill', content: `# Skill\n\n${shared}` },
    ]

    const wrapper = mount(ContextOverlapPanel, {
      props: { sources, collapsible: true, defaultOpen: false },
      global: { plugins: [makeI18n()] },
    })

    expect(wrapper.find('[data-testid="context-overlap-body"]').exists()).toBe(false)
    await wrapper.get('[data-testid="context-overlap-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="context-overlap-body"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="overlap-line-range"]').text()).toContain('L2 <-> L3')
    expect(wrapper.find('[data-testid="overlap-remediation"]').text()).toContain('SKILL.md')
  })
})

