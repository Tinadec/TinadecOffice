// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import {
  parseA2UiJson,
  parseOpenUiLang,
  type ExpandSpatialEvent,
  type UiActionEvent,
} from '@/lib/intelligentUi'
import IntelligentUiRenderer from './IntelligentUiRenderer.vue'
import IntelligentUiStream from './IntelligentUiStream.vue'

function makeTestI18n() {
  return createI18n({
    legacy: false,
    locale: 'en',
    messages: {
      en: {
        chat: {
          markdownDiagram: 'Diagram',
          markdownDiagramError: 'Unable to render diagram',
          markdownFootnotes: 'Footnotes',
          markdownBackReference: 'Back {n}',
          markdownDocRef: '{path}',
          markdownDocRefLine: '{path}:{line}',
          callout: {
            note: 'Note',
            tip: 'Tip',
            important: 'Important',
            warning: 'Warning',
            caution: 'Caution',
          },
        },
      },
    },
  })
}

describe('IntelligentUiRenderer', () => {
  it('renders OpenUI Lang dashboard with StatusCard, ComparisonTable, ActionGroup, DiagramBlock, CodeDiffBlock, and SpatialSlice', () => {
    const source = `
      root = Stack([metrics, table, diagram, diff, slice, actions], gap="md")
      metrics = Grid([s1, s2], columns=2)
      s1 = StatusCard(title="CI Checks", status="success", metric="100%", progress=100, summary="All pipelines green")
      s2 = StatusCard(title="OpenAPI Drift", status="running", metric="0", metricLabel="diffs")
      table = ComparisonTable(
        title="Runtime Comparison",
        columns=[{key: "name", label: "Target"}, {key: "status", label: "Status", align: "right"}],
        rows=[{name: "Gateway", status: "Pass"}, {name: "Desktop", status: "Pass"}]
      )
      diagram = DiagramBlock("""
      flowchart LR
        A[Stream] --> B[Renderer]
      """, title="Pipeline")
      diff = CodeDiffBlock(
        filePath="src/router.ts",
        language="ts",
        diff="@@ -1,2 +1,2 @@\\n-redirect: '/space'\\n+redirect: '/?canvas=expanded'"
      )
      slice = SpatialSlice(
        boardId="board-1",
        title="Unified Workspace Flow",
        expandable=true,
        nodes=[
          {id: "n1", title: "Conversation", status: "done", summary: "Flat stream"},
          {id: "n2", title: "Spatial Proposal", kind: "proposal", status: "proposed", proposal: true, summary: "Add live trace card"}
        ],
        edges=[{from: "n1", to: "n2", label: "expands"}]
      )
      actions = ActionGroup(actions=[
        {id: "apply", label: "Apply Changes", variant: "primary"},
        {id: "cancel", label: "Cancel", variant: "outline"}
      ])
    `

    const wrapper = mount(IntelligentUiRenderer, {
      props: { source, protocol: 'openui' },
      global: {
        plugins: [makeTestI18n()],
        stubs: {
          MarkdownDiagram: {
            props: ['code'],
            template: '<div data-testid="stub-markdown-diagram">{{ code }}</div>',
          },
        },
      },
    })

    expect(wrapper.text()).toContain('CI Checks')
    expect(wrapper.text()).toContain('100%')
    expect(wrapper.text()).toContain('Runtime Comparison')
    expect(wrapper.text()).toContain('Gateway')
    expect(wrapper.find('[data-testid="stub-markdown-diagram"]').text()).toContain('A[Stream] --> B[Renderer]')
    expect(wrapper.text()).toContain('src/router.ts')
    expect(wrapper.text()).toContain('Unified Workspace Flow')
    expect(wrapper.text()).toContain('Apply Changes')
  })

  it('emits structured ui-action events from ActionGroup, Selector, Slider, Form, ApprovalConfirm, and ScheduleTodoCard', async () => {
    const spec = parseA2UiJson({
      specId: 'interactive-spec',
      root: {
        id: 'root',
        type: 'Stack',
        props: { gap: 'md' },
        children: [
          {
            id: 'actions-1',
            type: 'ActionGroup',
            props: {
              actions: [{ id: 'deploy', label: 'Deploy Now', variant: 'primary', payload: { env: 'prod' } }],
            },
          },
          {
            id: 'selector-1',
            type: 'Selector',
            props: {
              label: 'Modes',
              multiple: true,
              options: [
                { value: 'fast', label: 'Fast' },
                { value: 'deep', label: 'Deep' },
              ],
            },
          },
          {
            id: 'slider-1',
            type: 'Slider',
            props: { label: 'Temperature', name: 'temp', min: 0, max: 100, value: 40, unit: '%' },
          },
          {
            id: 'form-1',
            type: 'Form',
            props: {
              title: 'Quick Config',
              fields: [{ name: 'branch', label: 'Branch', defaultValue: 'main' }],
              submitLabel: 'Save',
            },
          },
          {
            id: 'approval-1',
            type: 'ApprovalConfirm',
            props: {
              title: 'Merge PR #42',
              risk: 'high',
            },
          },
          {
            id: 'todo-1',
            type: 'ScheduleTodoCard',
            props: {
              title: 'Checklist',
              items: [{ id: 'item-1', title: 'Run typecheck', done: false }],
            },
          },
        ],
      },
    })

    const wrapper = mount(IntelligentUiRenderer, {
      props: { spec },
      global: { plugins: [makeTestI18n()] },
    })

    // 1. ActionGroup
    await wrapper.find('[data-action-id="deploy"]').trigger('click')
    // 2. Selector (multi)
    await wrapper.find('[data-option-value="fast"]').trigger('click')
    await wrapper.find('[data-option-value="deep"]').trigger('click')
    // 3. Slider (`setValue` dispatches both `input` and `change` in @vue/test-utils)
    const range = wrapper.find('input[type="range"]')
    await range.setValue('75')
    // 4. Form submit
    await wrapper.find('form').trigger('submit')
    // 5. ApprovalConfirm
    await wrapper.find('[data-testid="approval-approve-btn"]').trigger('click')
    // 6. ScheduleTodoCard toggle
    await wrapper.find('.iui-todo-check').trigger('click')

    const emitted = (wrapper.emitted('ui-action') ?? []).map((args) => args[0] as UiActionEvent)
    expect(emitted.length).toBe(7)

    expect(emitted[0]).toMatchObject({
      type: 'ui.action',
      specId: 'interactive-spec',
      componentId: 'actions-1',
      actionId: 'deploy',
      payload: { label: 'Deploy Now', env: 'prod' },
    })
    expect(emitted[2]).toMatchObject({
      type: 'ui.action',
      componentId: 'selector-1',
      actionId: 'selector.change',
      payload: { selected: ['fast', 'deep'], multiple: true },
    })
    expect(emitted[3]).toMatchObject({
      type: 'ui.action',
      componentId: 'slider-1',
      actionId: 'slider.change',
      payload: { name: 'temp', value: 75 },
    })
    expect(emitted[4]).toMatchObject({
      type: 'ui.action',
      componentId: 'form-1',
      actionId: 'form.submit',
      payload: { values: { branch: 'main' } },
    })
    expect(emitted[5]).toMatchObject({
      type: 'ui.action',
      componentId: 'approval-1',
      actionId: 'approval.approve',
      payload: { decision: 'approved' },
    })
    expect(emitted[6]).toMatchObject({
      type: 'ui.action',
      componentId: 'todo-1',
      actionId: 'schedule.toggle',
      payload: { itemId: 'item-1', done: true },
    })
  })

  it('emits expand-spatial with boardId & focusNodeId and handles SpatialSlice AI proposal Accept/Dismiss', async () => {
    const spec = parseOpenUiLang(`
      slice = SpatialSlice(
        boardId="board-unified",
        title="Release Canvas",
        expandable=true,
        nodes=[
          {id: "n-gateway", title: "Gateway", status: "done"},
          {id: "n-proposal", title: "Add Health Probe", proposal: true, status: "proposed"}
        ],
        edges=[{from: "n-gateway", to: "n-proposal", label: "proposes"}]
      )
    `)

    const wrapper = mount(IntelligentUiRenderer, {
      props: { spec },
      global: { plugins: [makeTestI18n()] },
    })

    // Click node to focus it
    await wrapper.find('[data-node-id="n-gateway"]').trigger('click')
    // Click Expand Canvas
    await wrapper.find('[data-testid="spatial-expand-btn"]').trigger('click')

    const expandEvents = (wrapper.emitted('expand-spatial') ?? []).map(
      (args) => args[0] as ExpandSpatialEvent,
    )
    expect(expandEvents).toHaveLength(1)
    expect(expandEvents[0]).toMatchObject({
      boardId: 'board-unified',
      focusNodeId: 'n-gateway',
    })

    // Accept proposal pill
    await wrapper.find('[data-testid="spatial-proposal-accept"]').trigger('click')
    const actions = (wrapper.emitted('ui-action') ?? []).map((args) => args[0] as UiActionEvent)
    expect(actions.some((a) => a.actionId === 'spatial.proposal.accept' && a.payload.nodeId === 'n-proposal')).toBe(
      true,
    )
  })

  it('degrades gracefully on unknown catalog components and malformed specs without crashing', () => {
    const unknownSpec = parseA2UiJson({
      type: 'UnregisteredWidget',
      props: { title: 'Secret' },
    })
    const unknownWrapper = mount(IntelligentUiRenderer, {
      props: { spec: unknownSpec },
      global: { plugins: [makeTestI18n()] },
    })
    expect(unknownWrapper.find('[data-testid="iui-unknown-fallback"]').exists()).toBe(true)
    expect(unknownWrapper.text()).toContain('Unsupported component: UnregisteredWidget')

    const malformedWrapper = mount(IntelligentUiRenderer, {
      props: { source: '{broken json', protocol: 'a2ui', streaming: false },
      global: { plugins: [makeTestI18n()] },
    })
    expect(malformedWrapper.find('[data-testid="iui-error-fallback"]').exists()).toBe(true)

    const streamingWrapper = mount(IntelligentUiRenderer, {
      props: { source: '{"type": "Status', protocol: 'a2ui', streaming: true },
      global: { plugins: [makeTestI18n()] },
    })
    expect(streamingWrapper.find('[data-testid="iui-streaming-skeleton"]').exists()).toBe(true)
  })

  it('renders mixed markdown and inline UI blocks via IntelligentUiStream and forwards expand-spatial', async () => {
    const content = [
      'Here is your live workspace slice:',
      '',
      '```openui',
      'SpatialSlice(boardId="board-stream", title="Live Map", expandable=true, nodes=[{id:"a", title:"Spec", status:"done"}])',
      '```',
      '',
      'Click Expand Canvas to open in-place.',
    ].join('\n')

    const wrapper = mount(IntelligentUiStream, {
      props: { content },
      global: { plugins: [makeTestI18n()] },
    })

    expect(wrapper.text()).toContain('Here is your live workspace slice:')
    expect(wrapper.text()).toContain('Live Map')
    expect(wrapper.text()).toContain('Click Expand Canvas to open in-place.')

    await wrapper.find('[data-testid="spatial-expand-btn"]').trigger('click')
    const expanded = (wrapper.emitted('expand-spatial') ?? []).map(
      (args) => args[0] as ExpandSpatialEvent,
    )
    expect(expanded).toHaveLength(1)
    expect(expanded[0]?.boardId).toBe('board-stream')
  })
})
