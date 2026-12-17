import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  applyUiSpecDelta,
  CATALOG_COMPONENT_TYPES,
  COMPONENT_CATALOG,
  createOpenUiStreamAccumulator,
  createUiActionEvent,
  isCatalogComponentType,
  parseA2UiJson,
  parseIntelligentUi,
  parseOpenUiLang,
  splitIntelligentUiSegments,
  validateNode,
} from './index'

const libDir = path.dirname(fileURLToPath(import.meta.url))
const componentsDir = path.resolve(libDir, '../../components/intelligentUi')

describe('Intelligent UI ComponentCatalog', () => {
  it('registers all 16 required governed catalog components including SpatialSlice', () => {
    const required = [
      'Stack',
      'Grid',
      'Card',
      'Text',
      'Badge',
      'Form',
      'Slider',
      'Selector',
      'ComparisonTable',
      'ActionGroup',
      'StatusCard',
      'ApprovalConfirm',
      'ScheduleTodoCard',
      'DiagramBlock',
      'CodeDiffBlock',
      'SpatialSlice',
    ] as const

    expect(CATALOG_COMPONENT_TYPES).toEqual(required)
    for (const type of required) {
      expect(isCatalogComponentType(type)).toBe(true)
      expect(COMPONENT_CATALOG[type].type).toBe(type)
    }
    expect(isCatalogComponentType('ScriptInjection')).toBe(false)
  })

  it('rejects unknown components and strips dangerous keys during validation', () => {
    const unknown = validateNode({
      id: 'bad-1',
      type: 'RawHtmlWidget',
      props: { innerHTML: '<img src=x onerror=alert(1)>', title: 'Nope' },
    })
    expect(unknown.valid).toBe(false)
    expect(unknown.known).toBe(false)
    expect(unknown.sanitizedProps).not.toHaveProperty('innerHTML')

    const valid = validateNode({
      id: 'card-1',
      type: 'Card',
      props: {
        title: 'Safe Card',
        innerHTML: '<b>blocked</b>',
        'v-html': 'blocked',
        onClick: 'alert(1)',
        constructor: 'pollute',
      },
    })
    expect(valid.valid).toBe(true)
    expect(valid.sanitizedProps.title).toBe('Safe Card')
    expect(valid.sanitizedProps).not.toHaveProperty('innerHTML')
    expect(valid.sanitizedProps).not.toHaveProperty('v-html')
    expect(valid.sanitizedProps).not.toHaveProperty('onClick')
  })

  it('constructs structured ui.action events cleanly', () => {
    const evt = createUiActionEvent({
      specId: 'spec-1',
      componentId: 'actions-1',
      actionId: 'deploy.confirm',
      payload: { target: 'prod', onClick: 'stripped' },
      timestamp: 1700000000000,
    })
    expect(evt).toEqual({
      type: 'ui.action',
      specId: 'spec-1',
      componentId: 'actions-1',
      actionId: 'deploy.confirm',
      payload: { target: 'prod' },
      timestamp: 1700000000000,
    })
  })
})

describe('OpenUI Lang Streaming Parser', () => {
  it('parses forward references, nested calls, multi-line strings, and SpatialSlice', () => {
    const dsl = `
      root = Stack([metrics, diagram, slice, actions], gap="md")
      metrics = Grid([s1, s2], columns=2)
      s1 = StatusCard(title="CI Pipeline", status="success", metric="100%", summary="All checks passing")
      s2 = StatusCard(title="API Drift", status="running", metric="0 diff")
      diagram = DiagramBlock("""
      flowchart LR
        Gateway --> Desktop
        Desktop --> Spatial
      """, title="Data Flow")
      slice = SpatialSlice(
        boardId="board-arch",
        title="System Map",
        expandable=true,
        nodes=[
          {id: "n1", title: "Gateway", status: "done"},
          {id: "n2", title: "Spatial UI", status: "proposed", proposal: true}
        ],
        edges=[{from: "n1", to: "n2", label: "SSE"}]
      )
      actions = ActionGroup(actions=[{id: "ship", label: "Ship", variant: "primary"}])
    `
    const spec = parseOpenUiLang(dsl)
    expect(spec.protocol).toBe('openui')
    expect(spec.errors).toBeUndefined()
    expect(spec.root?.type).toBe('Stack')
    expect(spec.root?.children?.map((c) => c.type)).toEqual([
      'Grid',
      'DiagramBlock',
      'SpatialSlice',
      'ActionGroup',
    ])

    const diagramNode = spec.root?.children?.[1]
    expect(String(diagramNode?.props.code)).toContain('Gateway --> Desktop')

    const sliceNode = spec.root?.children?.[2]
    expect(sliceNode?.props.boardId).toBe('board-arch')
    expect(sliceNode?.props.expandable).toBe(true)
    expect(Array.isArray(sliceNode?.props.nodes)).toBe(true)
    expect((sliceNode?.props.nodes as unknown[]).length).toBe(2)
  })

  it('handles incremental ui.spec.delta streaming with partial/unclosed lines without throwing', () => {
    let state = createOpenUiStreamAccumulator('stream-release', 'openui')

    // Chunk 1: root references children not streamed yet + partial line
    state = applyUiSpecDelta(
      state,
      'root = Stack([s1, s2], gap="sm")\ns1 = StatusCard(title="Build", status="suc',
    )
    expect(state.spec.streaming).toBe(true)
    expect(state.spec.root?.type).toBe('Stack')
    // s1 is still incomplete so it is held back cleanly
    expect(state.spec.root?.children).toBeUndefined()
    expect(state.spec.errors).toBeUndefined()

    // Chunk 2: completes s1, starts s2
    state = applyUiSpecDelta(
      state,
      'cess", metric="42s")\ns2 = Badge("Ready", tone="suc',
    )
    expect(state.spec.streaming).toBe(true)
    expect(state.spec.root?.children?.length).toBe(1)
    expect(state.spec.root?.children?.[0]?.type).toBe('StatusCard')
    expect(state.spec.root?.children?.[0]?.props.metric).toBe('42s')

    // Chunk 3: completes s2 and closes stream
    state = applyUiSpecDelta(state, 'cess")', { done: true })
    expect(state.spec.streaming).toBe(false)
    expect(state.spec.root?.children?.length).toBe(2)
    expect(state.spec.root?.children?.[1]?.type).toBe('Badge')
    expect(state.spec.root?.children?.[1]?.props.label).toBe('Ready')
  })

  it('prevents infinite recursion on cyclic OpenUI references', () => {
    const spec = parseOpenUiLang(`
      root = Stack([a])
      a = Stack([root])
    `)
    expect(spec.root?.type).toBe('Stack')
    expect(spec.root?.children?.length).toBe(1)
    expect(spec.root?.children?.[0]?.children).toBeUndefined()
  })
})

describe('A2UI Declarative JSON Parser', () => {
  it('parses nested A2UI component trees', () => {
    const json = JSON.stringify({
      version: '1.0',
      specId: 'a2ui-approval',
      root: {
        id: 'stack-1',
        type: 'Stack',
        props: { gap: 'md' },
        children: [
          {
            id: 'confirm-1',
            type: 'ApprovalConfirm',
            props: {
              title: 'Run migration',
              risk: 'high',
              approveLabel: 'Run now',
            },
          },
        ],
      },
    })
    const spec = parseA2UiJson(json)
    expect(spec.id).toBe('a2ui-approval')
    expect(spec.protocol).toBe('a2ui')
    expect(spec.root?.type).toBe('Stack')
    expect(spec.root?.children?.[0]?.type).toBe('ApprovalConfirm')
    expect(spec.root?.children?.[0]?.props.risk).toBe('high')
  })

  it('parses Google A2UI surfaceUpdate flat adjacency lists', () => {
    const spec = parseA2UiJson({
      surfaceUpdate: {
        surfaceId: 'surface-companion',
        rootId: 'root',
        components: [
          {
            id: 'root',
            component: {
              Stack: {
                direction: 'vertical',
                children: { explicitList: ['todo-1', 'actions-1'] },
              },
            },
          },
          {
            id: 'todo-1',
            component: {
              ScheduleTodoCard: {
                title: 'Morning Plan',
                items: [{ id: 't1', title: 'Review PR', time: '09:30' }],
              },
            },
          },
          {
            id: 'actions-1',
            component: {
              ActionGroup: {
                actions: [{ id: 'sync', label: 'Sync Calendar' }],
              },
            },
          },
        ],
      },
    })
    expect(spec.id).toBe('surface-companion')
    expect(spec.root?.type).toBe('Stack')
    expect(spec.root?.children?.map((c) => c.type)).toEqual(['ScheduleTodoCard', 'ActionGroup'])
  })

  it('handles partial streaming JSON without error and degrades gracefully on completed malformed JSON', () => {
    const partial = parseA2UiJson('{"type": "StatusCard", "props": {"title": "Loading', {
      streaming: true,
    })
    expect(partial.streaming).toBe(true)
    expect(partial.root).toBeNull()
    expect(partial.errors).toBeUndefined()

    const malformed = parseA2UiJson('{not valid json', { streaming: false })
    expect(malformed.root).toBeNull()
    expect(malformed.errors?.length).toBeGreaterThan(0)

    const autoDetected = parseIntelligentUi('{"type":"Badge","props":{"label":"Auto"}}')
    expect(autoDetected.protocol).toBe('a2ui')
    expect(autoDetected.root?.type).toBe('Badge')
  })
})

describe('splitIntelligentUiSegments', () => {
  it('splits mixed markdown, normal code fences, openui, and a2ui blocks cleanly', () => {
    const md = [
      'Here is the release summary:',
      '',
      '```ts',
      'const keepMe = "normal code fence"',
      '```',
      '',
      '```openui',
      'StatusCard(title="Build", status="success", metric="99.9%")',
      '```',
      '',
      'And an approval block:',
      '',
      '```a2ui',
      '{"type":"ApprovalConfirm","props":{"title":"Publish v0.6.1","risk":"medium"}}',
      '```',
      '',
      'Let me know how you want to proceed.',
    ].join('\n')

    const segments = splitIntelligentUiSegments(md)
    expect(segments.map((s) => s.kind)).toEqual(['markdown', 'ui', 'markdown', 'ui', 'markdown'])
    expect(segments[0]?.kind === 'markdown' && segments[0].content).toContain('const keepMe')
    expect(segments[1]?.kind === 'ui' && segments[1].protocol).toBe('openui')
    expect(segments[1]?.kind === 'ui' && segments[1].spec.root?.type).toBe('StatusCard')
    expect(segments[3]?.kind === 'ui' && segments[3].protocol).toBe('a2ui')
    expect(segments[3]?.kind === 'ui' && segments[3].spec.root?.type).toBe('ApprovalConfirm')
  })

  it('handles unclosed trailing openui fence smoothly during streaming', () => {
    const streamingMd = [
      'Analyzing architecture…',
      '',
      '```openui',
      'root = Stack([s1, s2])',
      's1 = StatusCard(title="Gateway", status="success")',
      's2 = StatusCard(title="Desktop", status="run',
    ].join('\n')

    const segments = splitIntelligentUiSegments(streamingMd, { streaming: true })
    expect(segments.length).toBe(2)
    expect(segments[1]?.kind).toBe('ui')
    if (segments[1]?.kind === 'ui') {
      expect(segments[1].streaming).toBe(true)
      expect(segments[1].error).toBeUndefined()
      expect(segments[1].spec.root?.type).toBe('Stack')
      expect(segments[1].spec.root?.children?.length).toBe(1)
    }
  })
})

describe('Hard Security & Dependency Redlines', () => {
  it('uses zero eval, zero new Function, and zero v-html across intelligentUi modules', () => {
    const files = [
      ...readdirSync(libDir)
        .filter((f) => !f.endsWith('.test.ts'))
        .map((f) => path.join(libDir, f)),
      ...readdirSync(componentsDir)
        .filter((f) => !f.endsWith('.test.ts'))
        .map((f) => path.join(componentsDir, f)),
    ]

    for (const file of files) {
      const content = readFileSync(file, 'utf8')
      expect(content, `${file} must not call eval()`).not.toMatch(/\beval\s*\(/)
      expect(content, `${file} must not call new Function()`).not.toMatch(/\bnew\s+Function\s*\(/)
      if (file.endsWith('.vue')) {
        expect(content, `${file} must not use v-html directive`).not.toMatch(/\bv-html\s*=/)
      }
    }
  })
})
