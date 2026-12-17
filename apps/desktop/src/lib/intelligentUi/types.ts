/**
 * Intelligent UI Rendering Kernel — Core Types.
 *
 * UI as Data only: every renderable tree is a validated, purely declarative
 * data structure produced by either OpenUI Lang or A2UI JSON.
 */

export type IntelligentUiProtocol = 'openui' | 'a2ui'

export type IntelligentUiTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

export const CATALOG_COMPONENT_TYPES = [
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

export type CatalogComponentType = (typeof CATALOG_COMPONENT_TYPES)[number]

export interface StackProps {
  direction?: 'vertical' | 'horizontal'
  gap?: 'xs' | 'sm' | 'md' | 'lg'
  align?: 'start' | 'center' | 'end' | 'stretch'
  justify?: 'start' | 'center' | 'end' | 'between'
  wrap?: boolean
}

export interface GridProps {
  columns?: number
  gap?: 'xs' | 'sm' | 'md' | 'lg'
  minItemWidth?: string
}

export interface CardProps {
  title?: string
  subtitle?: string
  tone?: IntelligentUiTone
  padded?: boolean
  collapsible?: boolean
  collapsed?: boolean
}

export interface TextProps {
  content: string
  variant?: 'body' | 'title' | 'subtitle' | 'caption' | 'mono'
  tone?: IntelligentUiTone
  markdown?: boolean
}

export interface BadgeProps {
  label: string
  tone?: IntelligentUiTone
  dot?: boolean
}

export interface FormFieldOption {
  label: string
  value: string
}

export interface FormField {
  name: string
  label: string
  kind?: 'text' | 'textarea' | 'number' | 'select' | 'checkbox'
  placeholder?: string
  defaultValue?: string | number | boolean
  required?: boolean
  options?: FormFieldOption[]
}

export interface FormProps {
  title?: string
  description?: string
  fields: FormField[]
  submitLabel?: string
  cancelLabel?: string
  actionId?: string
}

export interface SliderProps {
  label: string
  name?: string
  min?: number
  max?: number
  step?: number
  value?: number
  unit?: string
  description?: string
  actionId?: string
}

export interface SelectorOption {
  value: string
  label: string
  description?: string
  badge?: string
  disabled?: boolean
}

export interface SelectorProps {
  label?: string
  name?: string
  multiple?: boolean
  options: SelectorOption[]
  selected?: string | string[]
  layout?: 'pills' | 'list'
  actionId?: string
}

export interface ComparisonTableColumn {
  key: string
  label: string
  align?: 'left' | 'center' | 'right'
  highlight?: boolean
}

export interface ComparisonTableRow {
  id: string
  cells: Record<string, string>
}

export interface ComparisonTableProps {
  title?: string
  caption?: string
  columns: ComparisonTableColumn[]
  rows: ComparisonTableRow[]
  compact?: boolean
}

export interface ActionItem {
  id: string
  label: string
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'destructive'
  disabled?: boolean
  payload?: Record<string, unknown>
}

export interface ActionGroupProps {
  actions: ActionItem[]
  align?: 'start' | 'end' | 'between'
  wrap?: boolean
}

export interface KeyValueDetail {
  label: string
  value: string
}

export interface StatusCardProps {
  title: string
  status: 'idle' | 'running' | 'success' | 'warning' | 'error' | 'pending'
  summary?: string
  metric?: string
  metricLabel?: string
  progress?: number
  details?: KeyValueDetail[]
  actionId?: string
  actionLabel?: string
}

export interface ApprovalConfirmProps {
  title: string
  description?: string
  risk?: 'low' | 'medium' | 'high'
  details?: KeyValueDetail[]
  approveLabel?: string
  rejectLabel?: string
  approveActionId?: string
  rejectActionId?: string
  status?: 'pending' | 'approved' | 'rejected'
}

export interface ScheduleTodoItem {
  id: string
  title: string
  time?: string
  due?: string
  done?: boolean
  status?: 'todo' | 'in_progress' | 'done' | 'scheduled'
  assignee?: string
  tag?: string
}

export interface ScheduleTodoCardProps {
  title: string
  subtitle?: string
  scheduleLabel?: string
  items: ScheduleTodoItem[]
  actionId?: string
}

export interface DiagramBlockProps {
  title?: string
  caption?: string
  code: string
  diagramType?: string
}

export interface CodeDiffBlockProps {
  title?: string
  filePath?: string
  language?: string
  code?: string
  diff?: string
  before?: string
  after?: string
  addedLines?: number
  removedLines?: number
}

export interface SpatialSliceNode {
  id: string
  title: string
  kind?: 'card' | 'sticky' | 'agent' | 'doc' | 'task' | 'proposal'
  summary?: string
  status?: 'idle' | 'running' | 'done' | 'warning' | 'error' | 'pending' | 'proposed'
  x?: number
  y?: number
  tone?: IntelligentUiTone
  proposal?: boolean
}

export interface SpatialSliceEdge {
  id: string
  from: string
  to: string
  label?: string
  dashed?: boolean
}

export interface SpatialSliceProps {
  boardId: string
  title?: string
  subtitle?: string
  nodes: SpatialSliceNode[]
  edges?: SpatialSliceEdge[]
  expandable?: boolean
  focusNodeId?: string
  proposalLabel?: string
  actionId?: string
}

export interface CatalogPropsMap {
  Stack: StackProps
  Grid: GridProps
  Card: CardProps
  Text: TextProps
  Badge: BadgeProps
  Form: FormProps
  Slider: SliderProps
  Selector: SelectorProps
  ComparisonTable: ComparisonTableProps
  ActionGroup: ActionGroupProps
  StatusCard: StatusCardProps
  ApprovalConfirm: ApprovalConfirmProps
  ScheduleTodoCard: ScheduleTodoCardProps
  DiagramBlock: DiagramBlockProps
  CodeDiffBlock: CodeDiffBlockProps
  SpatialSlice: SpatialSliceProps
}

export interface IntelligentUiNode {
  id: string
  type: string
  props: Record<string, unknown>
  children?: IntelligentUiNode[]
}

export interface IntelligentUiSpec {
  id: string
  protocol: IntelligentUiProtocol
  version?: string
  root: IntelligentUiNode | null
  streaming?: boolean
  errors?: string[]
}

export interface UiActionEvent {
  type: 'ui.action'
  specId: string
  componentId: string
  actionId: string
  payload: Record<string, unknown>
  timestamp: number
}

export interface ExpandSpatialEvent {
  boardId: string
  focusNodeId?: string
  specId?: string
  componentId?: string
}

export type IntelligentUiSegment =
  | {
      kind: 'markdown'
      id: string
      content: string
    }
  | {
      kind: 'ui'
      id: string
      protocol: IntelligentUiProtocol
      spec: IntelligentUiSpec
      raw: string
      streaming: boolean
      error?: string
    }

export interface NodeValidationResult<T extends CatalogComponentType = CatalogComponentType> {
  valid: boolean
  known: boolean
  type: T | string
  sanitizedProps: Record<string, unknown>
  warnings: string[]
  error?: string
}
