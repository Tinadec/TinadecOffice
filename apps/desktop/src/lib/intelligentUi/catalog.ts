/**
 * Governed ComponentCatalog for the Intelligent UI Rendering Kernel.
 *
 * Every component type must be explicitly registered here with prop sanitization
 * and strict validation. Unknown components degrade gracefully to a safe fallback
 * card; dangerous keys (prototype pollution, inline HTML/event attributes) are
 * stripped before rendering.
 */
import {
  CATALOG_COMPONENT_TYPES,
  type ActionGroupProps,
  type ActionItem,
  type ApprovalConfirmProps,
  type BadgeProps,
  type CardProps,
  type CatalogComponentType,
  type CodeDiffBlockProps,
  type ComparisonTableColumn,
  type ComparisonTableProps,
  type ComparisonTableRow,
  type DiagramBlockProps,
  type FormField,
  type FormProps,
  type GridProps,
  type IntelligentUiNode,
  type IntelligentUiTone,
  type KeyValueDetail,
  type NodeValidationResult,
  type ScheduleTodoCardProps,
  type ScheduleTodoItem,
  type SelectorOption,
  type SelectorProps,
  type SliderProps,
  type SpatialSliceEdge,
  type SpatialSliceNode,
  type SpatialSliceProps,
  type StackProps,
  type StatusCardProps,
  type TextProps,
  type UiActionEvent,
} from './types'

const CATALOG_SET = new Set<string>(CATALOG_COMPONENT_TYPES)

const FORBIDDEN_PROP_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'innerHTML',
  'outerHTML',
  'dangerouslySetInnerHTML',
  'v-html',
])

const VALID_TONES = new Set<IntelligentUiTone>(['neutral', 'info', 'success', 'warning', 'danger'])
const VALID_GAPS = new Set(['xs', 'sm', 'md', 'lg'])

export interface CatalogComponentDefinition<P = Record<string, unknown>> {
  type: CatalogComponentType
  category: 'layout' | 'display' | 'interactive' | 'artifact' | 'spatial'
  acceptsChildren: boolean
  description: string
  requiredProps: readonly string[]
  sanitize: (raw: Record<string, unknown>, warnings: string[]) => P
}

export function isCatalogComponentType(type: string): type is CatalogComponentType {
  return CATALOG_SET.has(type)
}

export function stripUnsafeKeys(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const clean: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_PROP_KEYS.has(key)) continue
    if (/^on[A-Z]/.test(key)) continue
    clean[key] = value
  }
  return clean
}

function asString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return fallback
}

function asOptionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const str = asString(value).trim()
  return str ? str : undefined
}

function asNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function asOptionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  return fallback
}

function asTone(value: unknown, fallback: IntelligentUiTone = 'neutral'): IntelligentUiTone {
  const s = asString(value).toLowerCase() as IntelligentUiTone
  return VALID_TONES.has(s) ? s : fallback
}

function asGap(value: unknown, fallback: 'xs' | 'sm' | 'md' | 'lg' = 'md'): 'xs' | 'sm' | 'md' | 'lg' {
  const s = asString(value).toLowerCase()
  return VALID_GAPS.has(s) ? (s as 'xs' | 'sm' | 'md' | 'lg') : fallback
}

function asDetails(value: unknown): KeyValueDetail[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items: KeyValueDetail[] = []
  for (const entry of value.slice(0, 24)) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const label = asString(rec.label ?? rec.key).trim()
    const val = asString(rec.value).trim()
    if (label || val) items.push({ label: label || 'Info', value: val })
  }
  return items.length > 0 ? items : undefined
}

function sanitizeStack(raw: Record<string, unknown>): StackProps {
  const direction = raw.direction === 'horizontal' || raw.direction === 'row' ? 'horizontal' : 'vertical'
  const align =
    raw.align === 'start' || raw.align === 'center' || raw.align === 'end' || raw.align === 'stretch'
      ? raw.align
      : 'stretch'
  const justify =
    raw.justify === 'start' || raw.justify === 'center' || raw.justify === 'end' || raw.justify === 'between'
      ? raw.justify
      : 'start'
  return {
    direction,
    gap: asGap(raw.gap, 'md'),
    align,
    justify,
    wrap: asBoolean(raw.wrap, false),
  }
}

function sanitizeGrid(raw: Record<string, unknown>): GridProps {
  const columns = Math.min(4, Math.max(1, Math.round(asNumber(raw.columns, 2))))
  return {
    columns,
    gap: asGap(raw.gap, 'md'),
    minItemWidth: asOptionalString(raw.minItemWidth),
  }
}

function sanitizeCard(raw: Record<string, unknown>): CardProps {
  return {
    title: asOptionalString(raw.title),
    subtitle: asOptionalString(raw.subtitle),
    tone: asTone(raw.tone, 'neutral'),
    padded: asBoolean(raw.padded, true),
    collapsible: asBoolean(raw.collapsible, false),
    collapsed: asBoolean(raw.collapsed, false),
  }
}

function sanitizeText(raw: Record<string, unknown>, warnings: string[]): TextProps {
  const content = asString(raw.content ?? raw.text ?? raw.value, '')
  if (!content) warnings.push('Text component has empty content')
  const variant =
    raw.variant === 'title' ||
    raw.variant === 'subtitle' ||
    raw.variant === 'caption' ||
    raw.variant === 'mono' ||
    raw.variant === 'body'
      ? raw.variant
      : 'body'
  return {
    content,
    variant,
    tone: asTone(raw.tone, 'neutral'),
    markdown: asBoolean(raw.markdown, false),
  }
}

function sanitizeBadge(raw: Record<string, unknown>, warnings: string[]): BadgeProps {
  const label = asString(raw.label ?? raw.text ?? raw.value, '').trim()
  if (!label) warnings.push('Badge component missing label')
  return {
    label: label || 'Badge',
    tone: asTone(raw.tone, 'neutral'),
    dot: asBoolean(raw.dot, false),
  }
}

function sanitizeForm(raw: Record<string, unknown>, warnings: string[]): FormProps {
  const rawFields = Array.isArray(raw.fields) ? raw.fields : []
  const fields: FormField[] = []
  rawFields.slice(0, 32).forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return
    const rec = entry as Record<string, unknown>
    const name = asString(rec.name ?? rec.id, `field_${index + 1}`).trim()
    const label = asString(rec.label ?? rec.title, name).trim()
    const kindRaw = asString(rec.kind ?? rec.type, 'text').toLowerCase()
    const kind: FormField['kind'] =
      kindRaw === 'textarea' || kindRaw === 'number' || kindRaw === 'select' || kindRaw === 'checkbox'
        ? kindRaw
        : 'text'
    const options = Array.isArray(rec.options)
      ? rec.options
          .slice(0, 50)
          .map((opt) => {
            if (typeof opt === 'string') return { label: opt, value: opt }
            if (opt && typeof opt === 'object') {
              const o = opt as Record<string, unknown>
              const val = asString(o.value ?? o.id ?? o.label)
              return { label: asString(o.label, val), value: val }
            }
            return null
          })
          .filter((x): x is { label: string; value: string } => x !== null && x.value.length > 0)
      : undefined
    fields.push({
      name,
      label,
      kind,
      placeholder: asOptionalString(rec.placeholder),
      defaultValue:
        typeof rec.defaultValue === 'string' ||
        typeof rec.defaultValue === 'number' ||
        typeof rec.defaultValue === 'boolean'
          ? rec.defaultValue
          : typeof rec.value === 'string' ||
              typeof rec.value === 'number' ||
              typeof rec.value === 'boolean'
            ? rec.value
            : undefined,
      required: asBoolean(rec.required, false),
      options,
    })
  })
  if (fields.length === 0) warnings.push('Form component has no fields')
  return {
    title: asOptionalString(raw.title),
    description: asOptionalString(raw.description),
    fields,
    submitLabel: asOptionalString(raw.submitLabel) ?? 'Submit',
    cancelLabel: asOptionalString(raw.cancelLabel),
    actionId: asOptionalString(raw.actionId) ?? 'form.submit',
  }
}

function sanitizeSlider(raw: Record<string, unknown>): SliderProps {
  const min = asNumber(raw.min, 0)
  const maxCandidate = asNumber(raw.max, 100)
  const max = maxCandidate > min ? maxCandidate : min + 100
  const stepCandidate = asNumber(raw.step, 1)
  const step = stepCandidate > 0 ? stepCandidate : 1
  const rawValue = asNumber(raw.value ?? raw.defaultValue, min)
  const value = Math.min(max, Math.max(min, rawValue))
  return {
    label: asString(raw.label ?? raw.title, 'Value').trim() || 'Value',
    name: asOptionalString(raw.name) ?? 'value',
    min,
    max,
    step,
    value,
    unit: asOptionalString(raw.unit),
    description: asOptionalString(raw.description),
    actionId: asOptionalString(raw.actionId) ?? 'slider.change',
  }
}

function sanitizeSelector(raw: Record<string, unknown>, warnings: string[]): SelectorProps {
  const rawOptions = Array.isArray(raw.options) ? raw.options : []
  const options: SelectorOption[] = []
  rawOptions.slice(0, 48).forEach((entry, index) => {
    if (typeof entry === 'string') {
      options.push({ value: entry, label: entry })
      return
    }
    if (!entry || typeof entry !== 'object') return
    const rec = entry as Record<string, unknown>
    const value = asString(rec.value ?? rec.id ?? rec.label, `opt_${index + 1}`).trim()
    const label = asString(rec.label ?? rec.title, value).trim()
    if (!value) return
    options.push({
      value,
      label,
      description: asOptionalString(rec.description),
      badge: asOptionalString(rec.badge),
      disabled: asBoolean(rec.disabled, false),
    })
  })
  if (options.length === 0) warnings.push('Selector component has no options')
  const multiple = asBoolean(raw.multiple ?? (raw.mode === 'multi' || raw.mode === 'multiple'), false)
  let selected: string | string[] | undefined
  if (Array.isArray(raw.selected ?? raw.value)) {
    selected = ((raw.selected ?? raw.value) as unknown[]).map((v) => asString(v)).filter(Boolean)
  } else if (raw.selected !== undefined || raw.value !== undefined) {
    const val = asString(raw.selected ?? raw.value).trim()
    selected = multiple ? (val ? [val] : []) : val
  }
  return {
    label: asOptionalString(raw.label ?? raw.title),
    name: asOptionalString(raw.name) ?? 'selection',
    multiple,
    options,
    selected,
    layout: raw.layout === 'list' ? 'list' : 'pills',
    actionId: asOptionalString(raw.actionId) ?? 'selector.change',
  }
}

function sanitizeComparisonTable(raw: Record<string, unknown>, warnings: string[]): ComparisonTableProps {
  const rawCols = Array.isArray(raw.columns) ? raw.columns : []
  const columns: ComparisonTableColumn[] = rawCols
    .slice(0, 16)
    .map((entry, idx): ComparisonTableColumn | null => {
      if (typeof entry === 'string') return { key: entry, label: entry, align: 'left' }
      if (!entry || typeof entry !== 'object') return null
      const rec = entry as Record<string, unknown>
      const key = asString(rec.key ?? rec.id ?? rec.label, `col_${idx}`).trim()
      const label = asString(rec.label ?? rec.title, key).trim()
      const align =
        rec.align === 'center' || rec.align === 'right' || rec.align === 'left' ? rec.align : 'left'
      return {
        key,
        label,
        align,
        highlight: asBoolean(rec.highlight, false),
      }
    })
    .filter((c): c is ComparisonTableColumn => c !== null)

  const rawRows = Array.isArray(raw.rows) ? raw.rows : []
  const rows: ComparisonTableRow[] = rawRows
    .slice(0, 100)
    .map((entry, idx): ComparisonTableRow | null => {
      if (Array.isArray(entry)) {
        const cells: Record<string, string> = {}
        columns.forEach((col, cIdx) => {
          cells[col.key] = asString(entry[cIdx], '')
        })
        return { id: `row_${idx}`, cells }
      }
      if (!entry || typeof entry !== 'object') return null
      const rec = entry as Record<string, unknown>
      const sourceCells =
        rec.cells && typeof rec.cells === 'object' && !Array.isArray(rec.cells)
          ? (rec.cells as Record<string, unknown>)
          : rec
      const cells: Record<string, string> = {}
      if (columns.length > 0) {
        for (const col of columns) {
          cells[col.key] = asString(sourceCells[col.key] ?? sourceCells[col.label], '')
        }
      } else {
        for (const [k, v] of Object.entries(sourceCells)) {
          if (k === 'id') continue
          cells[k] = asString(v, '')
        }
      }
      return {
        id: asString(rec.id, `row_${idx}`),
        cells,
      }
    })
    .filter((r): r is ComparisonTableRow => r !== null)

  // Infer columns from first row if columns were omitted
  if (columns.length === 0 && rows.length > 0) {
    for (const key of Object.keys(rows[0]!.cells)) {
      columns.push({ key, label: key, align: 'left' })
    }
  }
  if (columns.length === 0) warnings.push('ComparisonTable has no columns')

  return {
    title: asOptionalString(raw.title),
    caption: asOptionalString(raw.caption),
    columns,
    rows,
    compact: asBoolean(raw.compact, false),
  }
}

function sanitizeActionGroup(raw: Record<string, unknown>, warnings: string[]): ActionGroupProps {
  const rawActions = Array.isArray(raw.actions) ? raw.actions : []
  const actions: ActionItem[] = rawActions
    .slice(0, 16)
    .map((entry, index): ActionItem | null => {
      if (typeof entry === 'string') {
        return { id: entry.toLowerCase().replace(/\s+/g, '_'), label: entry, variant: 'outline' }
      }
      if (!entry || typeof entry !== 'object') return null
      const rec = entry as Record<string, unknown>
      const label = asString(rec.label ?? rec.title, '').trim()
      const id = asString(rec.id ?? rec.actionId ?? label, `action_${index + 1}`).trim()
      if (!label && !id) return null
      const vRaw = asString(rec.variant, index === 0 ? 'primary' : 'outline').toLowerCase()
      const variant: ActionItem['variant'] =
        vRaw === 'primary' ||
        vRaw === 'secondary' ||
        vRaw === 'outline' ||
        vRaw === 'ghost' ||
        vRaw === 'destructive'
          ? vRaw
          : 'outline'
      return {
        id,
        label: label || id,
        variant,
        disabled: asBoolean(rec.disabled, false),
        payload:
          rec.payload && typeof rec.payload === 'object' && !Array.isArray(rec.payload)
            ? stripUnsafeKeys(rec.payload)
            : undefined,
      }
    })
    .filter((a): a is ActionItem => a !== null)

  if (actions.length === 0) warnings.push('ActionGroup has no actions')
  const align = raw.align === 'end' || raw.align === 'between' ? raw.align : 'start'
  return {
    actions,
    align,
    wrap: asBoolean(raw.wrap, true),
  }
}

function sanitizeStatusCard(raw: Record<string, unknown>): StatusCardProps {
  const statusRaw = asString(raw.status, 'idle').toLowerCase()
  const status: StatusCardProps['status'] =
    statusRaw === 'running' ||
    statusRaw === 'success' ||
    statusRaw === 'warning' ||
    statusRaw === 'error' ||
    statusRaw === 'pending' ||
    statusRaw === 'idle'
      ? statusRaw
      : statusRaw === 'done' || statusRaw === 'ok'
        ? 'success'
        : statusRaw === 'failed' || statusRaw === 'danger'
          ? 'error'
          : 'idle'
  const progressRaw = asOptionalNumber(raw.progress)
  const progress =
    progressRaw !== undefined ? Math.min(100, Math.max(0, progressRaw)) : undefined
  return {
    title: asString(raw.title ?? raw.label, 'Status').trim() || 'Status',
    status,
    summary: asOptionalString(raw.summary ?? raw.description),
    metric: asOptionalString(raw.metric ?? raw.value),
    metricLabel: asOptionalString(raw.metricLabel),
    progress,
    details: asDetails(raw.details),
    actionId: asOptionalString(raw.actionId),
    actionLabel: asOptionalString(raw.actionLabel),
  }
}

function sanitizeApprovalConfirm(raw: Record<string, unknown>): ApprovalConfirmProps {
  const riskRaw = asString(raw.risk, 'medium').toLowerCase()
  const risk: ApprovalConfirmProps['risk'] =
    riskRaw === 'low' || riskRaw === 'high' ? riskRaw : 'medium'
  const statusRaw = asString(raw.status, 'pending').toLowerCase()
  const status: ApprovalConfirmProps['status'] =
    statusRaw === 'approved' || statusRaw === 'rejected' ? statusRaw : 'pending'
  return {
    title: asString(raw.title, 'Approval Required').trim() || 'Approval Required',
    description: asOptionalString(raw.description ?? raw.summary),
    risk,
    details: asDetails(raw.details),
    approveLabel: asOptionalString(raw.approveLabel) ?? 'Approve',
    rejectLabel: asOptionalString(raw.rejectLabel) ?? 'Decline',
    approveActionId: asOptionalString(raw.approveActionId) ?? 'approval.approve',
    rejectActionId: asOptionalString(raw.rejectActionId) ?? 'approval.reject',
    status,
  }
}

function sanitizeScheduleTodoCard(raw: Record<string, unknown>): ScheduleTodoCardProps {
  const rawItems = Array.isArray(raw.items) ? raw.items : []
  const items: ScheduleTodoItem[] = rawItems
    .slice(0, 40)
    .map((entry, idx): ScheduleTodoItem | null => {
      if (typeof entry === 'string') {
        return { id: `todo_${idx + 1}`, title: entry, done: false, status: 'todo' }
      }
      if (!entry || typeof entry !== 'object') return null
      const rec = entry as Record<string, unknown>
      const title = asString(rec.title ?? rec.label ?? rec.text, '').trim()
      if (!title) return null
      const statusRaw = asString(rec.status, '').toLowerCase()
      const done = asBoolean(rec.done ?? (statusRaw === 'done' || statusRaw === 'completed'), false)
      const status: ScheduleTodoItem['status'] =
        statusRaw === 'in_progress' || statusRaw === 'scheduled' || statusRaw === 'done' || statusRaw === 'todo'
          ? statusRaw
          : done
            ? 'done'
            : 'todo'
      return {
        id: asString(rec.id, `todo_${idx + 1}`),
        title,
        time: asOptionalString(rec.time),
        due: asOptionalString(rec.due),
        done,
        status,
        assignee: asOptionalString(rec.assignee),
        tag: asOptionalString(rec.tag),
      }
    })
    .filter((item): item is ScheduleTodoItem => item !== null)

  return {
    title: asString(raw.title, 'Schedule & Tasks').trim() || 'Schedule & Tasks',
    subtitle: asOptionalString(raw.subtitle),
    scheduleLabel: asOptionalString(raw.scheduleLabel ?? raw.date),
    items,
    actionId: asOptionalString(raw.actionId) ?? 'schedule.toggle',
  }
}

function sanitizeDiagramBlock(raw: Record<string, unknown>, warnings: string[]): DiagramBlockProps {
  const code = asString(raw.code ?? raw.source ?? raw.mermaid, '')
  if (!code.trim()) warnings.push('DiagramBlock has empty code')
  return {
    title: asOptionalString(raw.title),
    caption: asOptionalString(raw.caption),
    code,
    diagramType: asOptionalString(raw.diagramType ?? raw.format),
  }
}

function sanitizeCodeDiffBlock(raw: Record<string, unknown>, warnings: string[]): CodeDiffBlockProps {
  const diff = asOptionalString(raw.diff)
  const code = asOptionalString(raw.code)
  const before = typeof raw.before === 'string' ? raw.before : undefined
  const after = typeof raw.after === 'string' ? raw.after : undefined
  if (!diff && !code && before === undefined && after === undefined) {
    warnings.push('CodeDiffBlock has no code or diff content')
  }
  return {
    title: asOptionalString(raw.title),
    filePath: asOptionalString(raw.filePath ?? raw.path ?? raw.filename),
    language: asOptionalString(raw.language ?? raw.lang),
    code,
    diff,
    before,
    after,
    addedLines: asOptionalNumber(raw.addedLines),
    removedLines: asOptionalNumber(raw.removedLines),
  }
}

function sanitizeSpatialSlice(raw: Record<string, unknown>, warnings: string[]): SpatialSliceProps {
  const boardId = asString(raw.boardId ?? raw.id, 'default-board').trim() || 'default-board'
  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : []
  const nodes: SpatialSliceNode[] = rawNodes
    .slice(0, 64)
    .map((entry, idx): SpatialSliceNode | null => {
      if (typeof entry === 'string') {
        return { id: `node_${idx + 1}`, title: entry, kind: 'card', status: 'idle' }
      }
      if (!entry || typeof entry !== 'object') return null
      const rec = entry as Record<string, unknown>
      const id = asString(rec.id, `node_${idx + 1}`).trim()
      const title = asString(rec.title ?? rec.label, id).trim()
      const kindRaw = asString(rec.kind ?? rec.type, 'card').toLowerCase()
      const kind: SpatialSliceNode['kind'] =
        kindRaw === 'sticky' ||
        kindRaw === 'agent' ||
        kindRaw === 'doc' ||
        kindRaw === 'task' ||
        kindRaw === 'proposal' ||
        kindRaw === 'card'
          ? kindRaw
          : 'card'
      const statusRaw = asString(rec.status, 'idle').toLowerCase()
      const status: SpatialSliceNode['status'] =
        statusRaw === 'running' ||
        statusRaw === 'done' ||
        statusRaw === 'warning' ||
        statusRaw === 'error' ||
        statusRaw === 'pending' ||
        statusRaw === 'proposed' ||
        statusRaw === 'idle'
          ? statusRaw
          : statusRaw === 'success'
            ? 'done'
            : 'idle'
      const proposal = asBoolean(rec.proposal, kind === 'proposal' || status === 'proposed')
      return {
        id,
        title,
        kind,
        summary: asOptionalString(rec.summary ?? rec.description ?? rec.content),
        status,
        x: asOptionalNumber(rec.x),
        y: asOptionalNumber(rec.y),
        tone: rec.tone ? asTone(rec.tone, 'neutral') : undefined,
        proposal,
      }
    })
    .filter((n): n is SpatialSliceNode => n !== null)

  const nodeIdSet = new Set(nodes.map((n) => n.id))
  const rawEdges = Array.isArray(raw.edges) ? raw.edges : []
  const edges: SpatialSliceEdge[] = rawEdges
    .slice(0, 128)
    .map((entry, idx): SpatialSliceEdge | null => {
      if (!entry || typeof entry !== 'object') return null
      const rec = entry as Record<string, unknown>
      const from = asString(rec.from ?? rec.source, '').trim()
      const to = asString(rec.to ?? rec.target, '').trim()
      if (!from || !to) return null
      if (nodeIdSet.size > 0 && (!nodeIdSet.has(from) || !nodeIdSet.has(to))) return null
      return {
        id: asString(rec.id, `edge_${idx + 1}`),
        from,
        to,
        label: asOptionalString(rec.label),
        dashed: asBoolean(rec.dashed, false),
      }
    })
    .filter((e): e is SpatialSliceEdge => e !== null)

  if (nodes.length === 0) warnings.push('SpatialSlice has no nodes')

  return {
    boardId,
    title: asOptionalString(raw.title) ?? 'Spatial Canvas',
    subtitle: asOptionalString(raw.subtitle),
    nodes,
    edges,
    expandable: asBoolean(raw.expandable, true),
    focusNodeId: asOptionalString(raw.focusNodeId),
    proposalLabel: asOptionalString(raw.proposalLabel),
    actionId: asOptionalString(raw.actionId) ?? 'spatial.node.select',
  }
}

export const COMPONENT_CATALOG: Record<CatalogComponentType, CatalogComponentDefinition> = {
  Stack: {
    type: 'Stack',
    category: 'layout',
    acceptsChildren: true,
    description: 'Vertical or horizontal flex layout container',
    requiredProps: [],
    sanitize: sanitizeStack as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  Grid: {
    type: 'Grid',
    category: 'layout',
    acceptsChildren: true,
    description: 'Responsive multi-column grid container (1–4 columns)',
    requiredProps: [],
    sanitize: sanitizeGrid as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  Card: {
    type: 'Card',
    category: 'layout',
    acceptsChildren: true,
    description: 'Structured surface container with optional header',
    requiredProps: [],
    sanitize: sanitizeCard as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  Text: {
    type: 'Text',
    category: 'display',
    acceptsChildren: false,
    description: 'Formatted text or inline markdown block',
    requiredProps: ['content'],
    sanitize: sanitizeText as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  Badge: {
    type: 'Badge',
    category: 'display',
    acceptsChildren: false,
    description: 'Compact status or category pill',
    requiredProps: ['label'],
    sanitize: sanitizeBadge as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  Form: {
    type: 'Form',
    category: 'interactive',
    acceptsChildren: false,
    description: 'Structured input form emitting a ui.action payload on submit',
    requiredProps: ['fields'],
    sanitize: sanitizeForm as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  Slider: {
    type: 'Slider',
    category: 'interactive',
    acceptsChildren: false,
    description: 'Numeric range control with live value readout',
    requiredProps: ['label'],
    sanitize: sanitizeSlider as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  Selector: {
    type: 'Selector',
    category: 'interactive',
    acceptsChildren: false,
    description: 'Single- or multi-select pill/list chooser',
    requiredProps: ['options'],
    sanitize: sanitizeSelector as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  ComparisonTable: {
    type: 'ComparisonTable',
    category: 'display',
    acceptsChildren: false,
    description: 'Clean structured comparison matrix',
    requiredProps: ['columns', 'rows'],
    sanitize: sanitizeComparisonTable as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  ActionGroup: {
    type: 'ActionGroup',
    category: 'interactive',
    acceptsChildren: false,
    description: 'Row of governed action buttons emitting ui.action',
    requiredProps: ['actions'],
    sanitize: sanitizeActionGroup as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  StatusCard: {
    type: 'StatusCard',
    category: 'display',
    acceptsChildren: false,
    description: 'Concise status readout with optional metric, progress, and action',
    requiredProps: ['title', 'status'],
    sanitize: sanitizeStatusCard as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  ApprovalConfirm: {
    type: 'ApprovalConfirm',
    category: 'interactive',
    acceptsChildren: false,
    description: 'Human-in-the-loop approval confirmation card',
    requiredProps: ['title'],
    sanitize: sanitizeApprovalConfirm as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  ScheduleTodoCard: {
    type: 'ScheduleTodoCard',
    category: 'interactive',
    acceptsChildren: false,
    description: 'Interactive schedule and task checklist card',
    requiredProps: ['title', 'items'],
    sanitize: sanitizeScheduleTodoCard as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  DiagramBlock: {
    type: 'DiagramBlock',
    category: 'artifact',
    acceptsChildren: false,
    description: 'Mermaid/Pele diagram rendered via MarkdownDiagram.vue',
    requiredProps: ['code'],
    sanitize: sanitizeDiagramBlock as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  CodeDiffBlock: {
    type: 'CodeDiffBlock',
    category: 'artifact',
    acceptsChildren: false,
    description: 'Syntax-highlighted code or unified diff rendered via lib/highlight.ts',
    requiredProps: [],
    sanitize: sanitizeCodeDiffBlock as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
  SpatialSlice: {
    type: 'SpatialSlice',
    category: 'spatial',
    acceptsChildren: false,
    description: 'First-class inline interactive spatial canvas slice with 1-click Expand Canvas',
    requiredProps: ['boardId', 'nodes'],
    sanitize: sanitizeSpatialSlice as unknown as (raw: Record<string, unknown>, warnings: string[]) => Record<string, unknown>,
  },
}

/**
 * Validate and sanitize a single node against the governed ComponentCatalog.
 * Never throws; unknown types return `known: false, valid: false` so the
 * renderer can display a calm, safe fallback card.
 */
export function validateNode(node: IntelligentUiNode): NodeValidationResult {
  const warnings: string[] = []
  if (!node || typeof node !== 'object' || typeof node.type !== 'string') {
    return {
      valid: false,
      known: false,
      type: 'Unknown',
      sanitizedProps: {},
      warnings,
      error: 'Invalid node structure',
    }
  }
  const type = node.type.trim()
  if (!isCatalogComponentType(type)) {
    return {
      valid: false,
      known: false,
      type,
      sanitizedProps: stripUnsafeKeys(node.props),
      warnings,
      error: `Component "${type}" is not in the governed ComponentCatalog`,
    }
  }
  const def = COMPONENT_CATALOG[type]
  const cleanRaw = stripUnsafeKeys(node.props)
  const sanitizedProps = def.sanitize(cleanRaw, warnings)
  return {
    valid: true,
    known: true,
    type,
    sanitizedProps,
    warnings,
  }
}

/**
 * Construct a standardized bidirectional `ui.action` event payload.
 */
export function createUiActionEvent(params: {
  specId: string
  componentId: string
  actionId: string
  payload?: Record<string, unknown>
  timestamp?: number
}): UiActionEvent {
  return {
    type: 'ui.action',
    specId: params.specId || 'spec',
    componentId: params.componentId || 'root',
    actionId: params.actionId,
    payload: stripUnsafeKeys(params.payload ?? {}),
    timestamp: params.timestamp ?? Date.now(),
  }
}
