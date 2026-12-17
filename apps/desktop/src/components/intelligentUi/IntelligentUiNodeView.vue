<script setup lang="ts">
import { computed, ref } from 'vue'
import { AlertCircle, ChevronDown, ChevronRight } from '@lucide/vue'
import MarkdownRender from '@/components/MarkdownRender.vue'
import { UiButton } from '@/components/ui'
import {
  createUiActionEvent,
  validateNode,
  type ActionGroupProps,
  type ActionItem,
  type ApprovalConfirmProps,
  type BadgeProps,
  type CardProps,
  type CodeDiffBlockProps,
  type ComparisonTableProps,
  type DiagramBlockProps,
  type ExpandSpatialEvent,
  type FormProps,
  type GridProps,
  type IntelligentUiNode,
  type ScheduleTodoCardProps,
  type SelectorProps,
  type SliderProps,
  type SpatialSliceProps,
  type StackProps,
  type StatusCardProps,
  type TextProps,
  type UiActionEvent,
} from '@/lib/intelligentUi'
import ApprovalConfirmView from './ApprovalConfirmView.vue'
import CodeDiffBlockView from './CodeDiffBlockView.vue'
import ComparisonTableView from './ComparisonTableView.vue'
import DiagramBlockView from './DiagramBlockView.vue'
import FormBlockView from './FormBlockView.vue'
import ScheduleTodoView from './ScheduleTodoView.vue'
import SelectorBlockView from './SelectorBlockView.vue'
import SliderBlockView from './SliderBlockView.vue'
import SpatialSliceBlock from './SpatialSliceBlock.vue'
import StatusCardView from './StatusCardView.vue'

defineOptions({ name: 'IntelligentUiNodeView' })

const props = withDefaults(
  defineProps<{
    node: IntelligentUiNode
    specId: string
    compact?: boolean
    interactive?: boolean
  }>(),
  {
    compact: false,
    interactive: true,
  },
)

const emit = defineEmits<{
  'ui-action': [event: UiActionEvent]
  'expand-spatial': [event: ExpandSpatialEvent]
}>()

const validation = computed(() => validateNode(props.node))
const sp = computed(() => validation.value.sanitizedProps)

const cardCollapsed = ref(Boolean((sp.value as unknown as CardProps).collapsed))

const stackProps = computed(() => sp.value as unknown as StackProps)
const gridProps = computed(() => sp.value as unknown as GridProps)
const cardProps = computed(() => sp.value as unknown as CardProps)
const textProps = computed(() => sp.value as unknown as TextProps)
const badgeProps = computed(() => sp.value as unknown as BadgeProps)
const formProps = computed(() => sp.value as unknown as FormProps)
const sliderProps = computed(() => sp.value as unknown as SliderProps)
const selectorProps = computed(() => sp.value as unknown as SelectorProps)
const tableProps = computed(() => sp.value as unknown as ComparisonTableProps)
const actionGroupProps = computed(() => sp.value as unknown as ActionGroupProps)
const statusCardProps = computed(() => sp.value as unknown as StatusCardProps)
const approvalProps = computed(() => sp.value as unknown as ApprovalConfirmProps)
const scheduleProps = computed(() => sp.value as unknown as ScheduleTodoCardProps)
const diagramProps = computed(() => sp.value as unknown as DiagramBlockProps)
const codeDiffProps = computed(() => sp.value as unknown as CodeDiffBlockProps)
const spatialProps = computed(() => sp.value as unknown as SpatialSliceProps)

const gridStyle = computed(() => {
  const cols = gridProps.value.columns ?? 2
  const minWidth = gridProps.value.minItemWidth
  if (minWidth) {
    return {
      gridTemplateColumns: `repeat(auto-fit, minmax(${minWidth}, 1fr))`,
    }
  }
  return {
    gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
  }
})

function mapButtonVariant(
  variant: ActionItem['variant'],
): 'default' | 'secondary' | 'outline' | 'ghost' | 'destructive' {
  if (variant === 'primary') return 'default'
  if (variant === 'secondary') return 'secondary'
  if (variant === 'ghost') return 'ghost'
  if (variant === 'destructive') return 'destructive'
  return 'outline'
}

function handleActionClick(action: ActionItem) {
  if (!props.interactive || action.disabled) return
  emit(
    'ui-action',
    createUiActionEvent({
      specId: props.specId,
      componentId: props.node.id,
      actionId: action.id,
      payload: {
        label: action.label,
        ...(action.payload ?? {}),
      },
    }),
  )
}
</script>

<template>
  <!-- Stack -->
  <div
    v-if="validation.known && validation.type === 'Stack'"
    class="iui-stack"
    :class="[
      `dir-${stackProps.direction ?? 'vertical'}`,
      `gap-${stackProps.gap ?? 'md'}`,
      `align-${stackProps.align ?? 'stretch'}`,
      `justify-${stackProps.justify ?? 'start'}`,
      { 'is-wrap': stackProps.wrap },
    ]"
  >
    <IntelligentUiNodeView
      v-for="child in node.children ?? []"
      :key="child.id"
      :node="child"
      :spec-id="specId"
      :compact="compact"
      :interactive="interactive"
      @ui-action="emit('ui-action', $event)"
      @expand-spatial="emit('expand-spatial', $event)"
    />
  </div>

  <!-- Grid -->
  <div
    v-else-if="validation.known && validation.type === 'Grid'"
    class="iui-grid"
    :class="`gap-${gridProps.gap ?? 'md'}`"
    :style="gridStyle"
  >
    <IntelligentUiNodeView
      v-for="child in node.children ?? []"
      :key="child.id"
      :node="child"
      :spec-id="specId"
      :compact="compact"
      :interactive="interactive"
      @ui-action="emit('ui-action', $event)"
      @expand-spatial="emit('expand-spatial', $event)"
    />
  </div>

  <!-- Card -->
  <section
    v-else-if="validation.known && validation.type === 'Card'"
    class="iui-card"
    :class="[`tone-${cardProps.tone ?? 'neutral'}`, { 'is-compact': compact, 'is-unpadded': cardProps.padded === false }]"
  >
    <header v-if="cardProps.title || cardProps.subtitle || cardProps.collapsible" class="iui-card-header">
      <div class="iui-card-titles">
        <span v-if="cardProps.title" class="iui-card-title">{{ cardProps.title }}</span>
        <span v-if="cardProps.subtitle" class="iui-card-subtitle">{{ cardProps.subtitle }}</span>
      </div>
      <button
        v-if="cardProps.collapsible"
        type="button"
        class="iui-card-toggle"
        :aria-expanded="!cardCollapsed"
        @click="cardCollapsed = !cardCollapsed"
      >
        <ChevronRight v-if="cardCollapsed" :size="14" aria-hidden="true" />
        <ChevronDown v-else :size="14" aria-hidden="true" />
      </button>
    </header>
    <div v-if="!cardCollapsed && (node.children?.length ?? 0) > 0" class="iui-card-body">
      <IntelligentUiNodeView
        v-for="child in node.children ?? []"
        :key="child.id"
        :node="child"
        :spec-id="specId"
        :compact="compact"
        :interactive="interactive"
        @ui-action="emit('ui-action', $event)"
        @expand-spatial="emit('expand-spatial', $event)"
      />
    </div>
  </section>

  <!-- Text -->
  <div
    v-else-if="validation.known && validation.type === 'Text'"
    class="iui-text"
    :class="[`variant-${textProps.variant ?? 'body'}`, `tone-${textProps.tone ?? 'neutral'}`]"
  >
    <MarkdownRender v-if="textProps.markdown" :content="textProps.content" />
    <span v-else>{{ textProps.content }}</span>
  </div>

  <!-- Badge -->
  <span
    v-else-if="validation.known && validation.type === 'Badge'"
    class="iui-badge"
    :class="`tone-${badgeProps.tone ?? 'neutral'}`"
  >
    <span v-if="badgeProps.dot" class="iui-badge-dot" aria-hidden="true" />
    <span>{{ badgeProps.label }}</span>
  </span>

  <!-- Form -->
  <FormBlockView
    v-else-if="validation.known && validation.type === 'Form'"
    :spec-id="specId"
    :component-id="node.id"
    :props-data="formProps"
    :compact="compact"
    :interactive="interactive"
    @ui-action="emit('ui-action', $event)"
  />

  <!-- Slider -->
  <SliderBlockView
    v-else-if="validation.known && validation.type === 'Slider'"
    :spec-id="specId"
    :component-id="node.id"
    :props-data="sliderProps"
    :interactive="interactive"
    @ui-action="emit('ui-action', $event)"
  />

  <!-- Selector -->
  <SelectorBlockView
    v-else-if="validation.known && validation.type === 'Selector'"
    :spec-id="specId"
    :component-id="node.id"
    :props-data="selectorProps"
    :interactive="interactive"
    @ui-action="emit('ui-action', $event)"
  />

  <!-- ComparisonTable -->
  <ComparisonTableView
    v-else-if="validation.known && validation.type === 'ComparisonTable'"
    :props-data="tableProps"
    :compact="compact"
  />

  <!-- ActionGroup -->
  <div
    v-else-if="validation.known && validation.type === 'ActionGroup'"
    class="iui-action-group"
    :class="[`align-${actionGroupProps.align ?? 'start'}`, { 'is-wrap': actionGroupProps.wrap !== false }]"
  >
    <UiButton
      v-for="action in actionGroupProps.actions"
      :key="action.id"
      :variant="mapButtonVariant(action.variant)"
      :size="compact ? 'xs' : 'sm'"
      :disabled="!interactive || action.disabled"
      :data-action-id="action.id"
      @click="handleActionClick(action)"
    >
      {{ action.label }}
    </UiButton>
  </div>

  <!-- StatusCard -->
  <StatusCardView
    v-else-if="validation.known && validation.type === 'StatusCard'"
    :spec-id="specId"
    :component-id="node.id"
    :props-data="statusCardProps"
    :compact="compact"
    :interactive="interactive"
    @ui-action="emit('ui-action', $event)"
  />

  <!-- ApprovalConfirm -->
  <ApprovalConfirmView
    v-else-if="validation.known && validation.type === 'ApprovalConfirm'"
    :spec-id="specId"
    :component-id="node.id"
    :props-data="approvalProps"
    :compact="compact"
    :interactive="interactive"
    @ui-action="emit('ui-action', $event)"
  />

  <!-- ScheduleTodoCard -->
  <ScheduleTodoView
    v-else-if="validation.known && validation.type === 'ScheduleTodoCard'"
    :spec-id="specId"
    :component-id="node.id"
    :props-data="scheduleProps"
    :compact="compact"
    :interactive="interactive"
    @ui-action="emit('ui-action', $event)"
  />

  <!-- DiagramBlock (delegates directly to MarkdownDiagram.vue / pele) -->
  <DiagramBlockView
    v-else-if="validation.known && validation.type === 'DiagramBlock'"
    :props-data="diagramProps"
    :compact="compact"
  />

  <!-- CodeDiffBlock (delegates directly to lib/highlight.ts, zero v-html) -->
  <CodeDiffBlockView
    v-else-if="validation.known && validation.type === 'CodeDiffBlock'"
    :props-data="codeDiffProps"
    :compact="compact"
  />

  <!-- SpatialSlice (first-class inline interactive spatial canvas slice) -->
  <SpatialSliceBlock
    v-else-if="validation.known && validation.type === 'SpatialSlice'"
    :spec-id="specId"
    :component-id="node.id"
    :props-data="spatialProps"
    :compact="compact"
    :interactive="interactive"
    @ui-action="emit('ui-action', $event)"
    @expand-spatial="emit('expand-spatial', $event)"
  />

  <!-- Safe Fallback Card for unknown / ungoverned component types -->
  <section v-else class="iui-fallback-card" data-testid="iui-unknown-fallback">
    <div class="iui-fallback-header">
      <AlertCircle :size="14" class="iui-fallback-icon" aria-hidden="true" />
      <span class="iui-fallback-title">Unsupported component: {{ validation.type }}</span>
    </div>
    <p class="iui-fallback-desc">
      This UI component is not registered in the governed ComponentCatalog and was safely skipped.
    </p>
  </section>
</template>

<style scoped>
.iui-stack {
  display: flex;
  min-width: 0;
}

.iui-stack.dir-vertical {
  flex-direction: column;
}

.iui-stack.dir-horizontal {
  flex-direction: row;
}

.iui-stack.is-wrap {
  flex-wrap: wrap;
}

.iui-stack.gap-xs { gap: 4px; }
.iui-stack.gap-sm { gap: 8px; }
.iui-stack.gap-md { gap: 12px; }
.iui-stack.gap-lg { gap: 16px; }

.iui-stack.align-start { align-items: flex-start; }
.iui-stack.align-center { align-items: center; }
.iui-stack.align-end { align-items: flex-end; }
.iui-stack.align-stretch { align-items: stretch; }

.iui-stack.justify-start { justify-content: flex-start; }
.iui-stack.justify-center { justify-content: center; }
.iui-stack.justify-end { justify-content: flex-end; }
.iui-stack.justify-between { justify-content: space-between; }

.iui-grid {
  display: grid;
  min-width: 0;
}

.iui-grid.gap-xs { gap: 6px; }
.iui-grid.gap-sm { gap: 8px; }
.iui-grid.gap-md { gap: 12px; }
.iui-grid.gap-lg { gap: 16px; }

@media (max-width: 640px) {
  .iui-grid {
    grid-template-columns: minmax(0, 1fr) !important;
  }
}

.iui-card {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-default));
  background: var(--surface-section, var(--bg-secondary));
  overflow: hidden;
  min-width: 0;
}

.iui-card.tone-info {
  border-color: color-mix(in srgb, var(--accent-info, #4a9eff) 40%, var(--border-default));
}

.iui-card.tone-success {
  border-color: color-mix(in srgb, var(--accent-success, #3fb950) 40%, var(--border-default));
}

.iui-card.tone-warning {
  border-color: color-mix(in srgb, var(--accent-warning, #d29922) 45%, var(--border-default));
}

.iui-card.tone-danger {
  border-color: color-mix(in srgb, var(--accent-danger, #f85149) 45%, var(--border-default));
}

.iui-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-muted, var(--border-default));
  background: var(--surface-raised, var(--bg-primary));
}

.iui-card-titles {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.iui-card-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.iui-card-subtitle {
  font-size: 11.5px;
  color: var(--text-muted);
}

.iui-card-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.iui-card-toggle:hover {
  background: var(--surface-hover, var(--bg-hover));
  color: var(--text-primary);
}

.iui-card-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
}

.iui-card.is-compact .iui-card-body {
  padding: 10px 12px;
}

.iui-card.is-unpadded .iui-card-body {
  padding: 0;
}

.iui-text {
  color: var(--text-primary);
  font-size: 13px;
  line-height: 1.55;
  word-break: break-word;
}

.iui-text.variant-title {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.iui-text.variant-subtitle {
  font-size: 13.5px;
  font-weight: 500;
  color: var(--text-secondary);
}

.iui-text.variant-caption {
  font-size: 11.5px;
  color: var(--text-muted);
}

.iui-text.variant-mono {
  font-family: var(--font-mono);
  font-size: 12px;
}

.iui-text.tone-info { color: var(--accent-info, #1c6fd0); }
.iui-text.tone-success { color: var(--accent-success, #1a7f37); }
.iui-text.tone-warning { color: var(--accent-warning, #9a6700); }
.iui-text.tone-danger { color: var(--accent-danger, #cf222e); }

.iui-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
  border: 1px solid var(--border-muted, var(--border-default));
  background: var(--bg-status-neutral, var(--bg-tertiary));
  color: var(--text-secondary);
  width: fit-content;
}

.iui-badge.tone-info {
  background: var(--bg-status-info, var(--bg-tertiary));
  color: var(--accent-info, #1c6fd0);
  border-color: color-mix(in srgb, var(--accent-info, #4a9eff) 30%, transparent);
}

.iui-badge.tone-success {
  background: var(--bg-status-ok, var(--bg-tertiary));
  color: var(--accent-success, #1a7f37);
  border-color: color-mix(in srgb, var(--accent-success, #3fb950) 30%, transparent);
}

.iui-badge.tone-warning {
  background: var(--bg-status-warn, var(--bg-tertiary));
  color: var(--accent-warning, #9a6700);
  border-color: color-mix(in srgb, var(--accent-warning, #d29922) 35%, transparent);
}

.iui-badge.tone-danger {
  background: var(--bg-status-danger, var(--bg-tertiary));
  color: var(--accent-danger, #cf222e);
  border-color: color-mix(in srgb, var(--accent-danger, #f85149) 35%, transparent);
}

.iui-badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
}

.iui-action-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.iui-action-group.is-wrap {
  flex-wrap: wrap;
}

.iui-action-group.align-start { justify-content: flex-start; }
.iui-action-group.align-end { justify-content: flex-end; }
.iui-action-group.align-between { justify-content: space-between; }

.iui-fallback-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: var(--radius-card, 10px);
  border: 1px dashed var(--border-default);
  background: var(--surface-section, var(--bg-secondary));
}

.iui-fallback-header {
  display: flex;
  align-items: center;
  gap: 6px;
}

.iui-fallback-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.iui-fallback-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.iui-fallback-desc {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-muted);
}
</style>
