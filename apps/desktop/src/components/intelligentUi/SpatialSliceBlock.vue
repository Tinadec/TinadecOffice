<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, Maximize2, Sparkles, StickyNote, X, Layers } from '@lucide/vue'
import {
  createUiActionEvent,
  type ExpandSpatialEvent,
  type SpatialSliceNode,
  type SpatialSliceProps,
  type UiActionEvent,
} from '@/lib/intelligentUi'

const props = withDefaults(
  defineProps<{
    specId: string
    componentId: string
    propsData: SpatialSliceProps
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

const focusedNodeId = ref<string | undefined>(props.propsData.focusNodeId)
const proposalDecisions = ref<Record<string, 'accepted' | 'dismissed'>>({})

interface PositionedNode {
  node: SpatialSliceNode
  x: number
  y: number
  width: number
  height: number
}

const NODE_WIDTH = 188
const NODE_HEIGHT = 76
const GAP_X = 48
const GAP_Y = 30
const PAD_X = 22
const PAD_Y = 20

const visibleNodes = computed(() =>
  props.propsData.nodes.filter((n) => proposalDecisions.value[n.id] !== 'dismissed'),
)

const layout = computed(() => {
  const nodes = visibleNodes.value
  const hasExplicitCoords =
    nodes.length > 0 && nodes.every((n) => typeof n.x === 'number' && typeof n.y === 'number')

  const positioned: PositionedNode[] = []

  if (hasExplicitCoords) {
    let minX = Infinity
    let minY = Infinity
    for (const n of nodes) {
      minX = Math.min(minX, n.x!)
      minY = Math.min(minY, n.y!)
    }
    for (const n of nodes) {
      const h = n.proposal || n.summary ? 86 : NODE_HEIGHT
      positioned.push({
        node: n,
        x: Math.round(n.x! - minX + PAD_X),
        y: Math.round(n.y! - minY + PAD_Y),
        width: NODE_WIDTH,
        height: h,
      })
    }
  } else {
    const cols = props.compact ? Math.min(2, Math.max(1, nodes.length)) : Math.min(3, Math.max(1, nodes.length))
    nodes.forEach((n, idx) => {
      const col = idx % cols
      const row = Math.floor(idx / cols)
      const h = n.proposal || n.summary ? 86 : NODE_HEIGHT
      positioned.push({
        node: n,
        x: PAD_X + col * (NODE_WIDTH + GAP_X),
        y: PAD_Y + row * (92 + GAP_Y),
        width: NODE_WIDTH,
        height: h,
      })
    })
  }

  let maxRight = 460
  let maxBottom = props.compact ? 176 : 210
  for (const item of positioned) {
    maxRight = Math.max(maxRight, item.x + item.width + PAD_X)
    maxBottom = Math.max(maxBottom, item.y + item.height + PAD_Y)
  }

  const byId = new Map<string, PositionedNode>()
  for (const item of positioned) byId.set(item.node.id, item)

  const edges = (props.propsData.edges ?? [])
    .map((edge) => {
      const source = byId.get(edge.from)
      const target = byId.get(edge.to)
      if (!source || !target) return null
      const sameRow = Math.abs(source.y - target.y) < 40
      let x1: number
      let y1: number
      let x2: number
      let y2: number
      let path: string

      if (sameRow && target.x >= source.x) {
        x1 = source.x + source.width
        y1 = source.y + source.height / 2
        x2 = target.x
        y2 = target.y + target.height / 2
        const dx = Math.max(24, (x2 - x1) * 0.5)
        path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
      } else if (sameRow && target.x < source.x) {
        x1 = source.x
        y1 = source.y + source.height / 2
        x2 = target.x + target.width
        y2 = target.y + target.height / 2
        const dx = Math.max(24, (x1 - x2) * 0.5)
        path = `M ${x1} ${y1} C ${x1 - dx} ${y1}, ${x2 + dx} ${y2}, ${x2} ${y2}`
      } else {
        x1 = source.x + source.width / 2
        y1 = source.y + source.height
        x2 = target.x + target.width / 2
        y2 = target.y
        const dy = Math.max(20, Math.abs(y2 - y1) * 0.48)
        path = `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`
      }

      return {
        edge,
        path,
        midX: Math.round((x1 + x2) / 2),
        midY: Math.round((y1 + y2) / 2),
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)

  return {
    width: maxRight,
    height: maxBottom,
    positioned,
    edges,
  }
})

function handleFocusNode(node: SpatialSliceNode) {
  if (!props.interactive) return
  focusedNodeId.value = node.id
  emit(
    'ui-action',
    createUiActionEvent({
      specId: props.specId,
      componentId: props.componentId,
      actionId: props.propsData.actionId ?? 'spatial.node.select',
      payload: {
        boardId: props.propsData.boardId,
        nodeId: node.id,
        title: node.title,
      },
    }),
  )
}

function handleProposalAction(node: SpatialSliceNode, decision: 'accepted' | 'dismissed') {
  if (!props.interactive) return
  proposalDecisions.value = {
    ...proposalDecisions.value,
    [node.id]: decision,
  }
  emit(
    'ui-action',
    createUiActionEvent({
      specId: props.specId,
      componentId: props.componentId,
      actionId: decision === 'accepted' ? 'spatial.proposal.accept' : 'spatial.proposal.dismiss',
      payload: {
        boardId: props.propsData.boardId,
        nodeId: node.id,
        title: node.title,
        decision,
      },
    }),
  )
}

function handleExpandCanvas() {
  emit('expand-spatial', {
    boardId: props.propsData.boardId,
    ...(focusedNodeId.value ? { focusNodeId: focusedNodeId.value } : {}),
    specId: props.specId,
    componentId: props.componentId,
  })
}

function statusClass(status: SpatialSliceNode['status']): string {
  return `status-${status ?? 'idle'}`
}
</script>

<template>
  <section
    class="iui-spatial-slice"
    :class="{ 'is-compact': compact }"
    :data-board-id="propsData.boardId"
  >
    <header class="iui-spatial-header">
      <div class="iui-spatial-heading">
        <Layers :size="14" class="iui-spatial-icon" aria-hidden="true" />
        <div class="iui-spatial-titles">
          <span class="iui-spatial-title">{{ propsData.title || 'Spatial Canvas' }}</span>
          <span v-if="propsData.subtitle" class="iui-spatial-subtitle">{{ propsData.subtitle }}</span>
        </div>
        <span class="iui-spatial-count">
          {{ visibleNodes.length }} {{ visibleNodes.length === 1 ? 'node' : 'nodes' }}
        </span>
      </div>

      <button
        v-if="propsData.expandable !== false"
        type="button"
        class="iui-expand-btn"
        data-testid="spatial-expand-btn"
        @click="handleExpandCanvas"
      >
        <Maximize2 :size="12" aria-hidden="true" />
        <span>Expand Canvas</span>
      </button>
    </header>

    <div class="iui-spatial-viewport">
      <div
        class="iui-spatial-stage"
        :style="{ width: `${layout.width}px`, height: `${layout.height}px` }"
      >
        <svg
          class="iui-spatial-edges"
          :width="layout.width"
          :height="layout.height"
          aria-hidden="true"
        >
          <g v-for="item in layout.edges" :key="item.edge.id">
            <path
              :d="item.path"
              class="iui-edge-path"
              :class="{ 'is-dashed': item.edge.dashed }"
              fill="none"
            />
          </g>
        </svg>

        <div
          v-for="item in layout.edges"
          v-show="item.edge.label"
          :key="`label-${item.edge.id}`"
          class="iui-edge-label"
          :style="{ left: `${item.midX}px`, top: `${item.midY}px` }"
        >
          {{ item.edge.label }}
        </div>

        <div
          v-for="item in layout.positioned"
          :key="item.node.id"
          role="button"
          tabindex="0"
          class="iui-spatial-node"
          :class="[
            `kind-${item.node.kind ?? 'card'}`,
            {
              'is-focused': focusedNodeId === item.node.id,
              'is-proposal': item.node.proposal && proposalDecisions[item.node.id] !== 'accepted',
              'is-accepted': proposalDecisions[item.node.id] === 'accepted',
            },
          ]"
          :style="{
            left: `${item.x}px`,
            top: `${item.y}px`,
            width: `${item.width}px`,
            minHeight: `${item.height}px`,
          }"
          :data-node-id="item.node.id"
          @click="handleFocusNode(item.node)"
          @keydown.enter.prevent="handleFocusNode(item.node)"
          @keydown.space.prevent="handleFocusNode(item.node)"
        >
          <div class="iui-node-top">
            <span class="iui-status-dot" :class="statusClass(item.node.status)" aria-hidden="true" />
            <StickyNote
              v-if="item.node.kind === 'sticky'"
              :size="11"
              class="iui-node-kind-icon"
              aria-hidden="true"
            />
            <Sparkles
              v-else-if="item.node.proposal"
              :size="11"
              class="iui-node-kind-icon is-proposal-icon"
              aria-hidden="true"
            />
            <span class="iui-node-title">{{ item.node.title }}</span>
          </div>

          <p v-if="item.node.summary" class="iui-node-summary">
            {{ item.node.summary }}
          </p>

          <div
            v-if="item.node.proposal && proposalDecisions[item.node.id] !== 'accepted'"
            class="iui-proposal-pills"
            @click.stop
          >
            <button
              type="button"
              class="iui-pill-btn is-accept"
              data-testid="spatial-proposal-accept"
              @click="handleProposalAction(item.node, 'accepted')"
            >
              <Check :size="10" aria-hidden="true" />
              <span>Accept</span>
            </button>
            <button
              type="button"
              class="iui-pill-btn is-dismiss"
              data-testid="spatial-proposal-dismiss"
              @click="handleProposalAction(item.node, 'dismissed')"
            >
              <X :size="10" aria-hidden="true" />
              <span>Dismiss</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.iui-spatial-slice {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-default));
  background: var(--surface-section, var(--bg-secondary));
  overflow: hidden;
  min-width: 0;
}

.iui-spatial-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--border-muted, var(--border-default));
  background: var(--surface-raised, var(--bg-primary));
}

.iui-spatial-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.iui-spatial-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.iui-spatial-titles {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
}

.iui-spatial-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.iui-spatial-subtitle {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.iui-spatial-count {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--text-muted);
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border-muted, var(--border-default));
  background: var(--bg-tertiary, var(--bg-secondary));
  flex-shrink: 0;
}

.iui-expand-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: var(--radius-control, 6px);
  border: 1px solid var(--border-default);
  background: var(--surface-button, var(--bg-primary));
  color: var(--text-primary);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.iui-expand-btn:hover {
  background: var(--surface-button-hover, var(--bg-hover));
  border-color: var(--border-input-focus, var(--text-secondary));
}

.iui-spatial-viewport {
  position: relative;
  overflow: auto;
  background-color: var(--bg-primary, var(--surface-section));
  background-image: radial-gradient(
    color-mix(in srgb, var(--border-default) 80%, transparent) 1px,
    transparent 1px
  );
  background-size: 16px 16px;
}

.iui-spatial-stage {
  position: relative;
  min-width: 100%;
}

.iui-spatial-edges {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.iui-edge-path {
  stroke: var(--border-empty-action, var(--border-default));
  stroke-width: 1.5;
}

.iui-edge-path.is-dashed {
  stroke-dasharray: 4 3;
}

.iui-edge-label {
  position: absolute;
  transform: translate(-50%, -50%);
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border-muted, var(--border-default));
  background: var(--surface-raised, var(--bg-primary));
  color: var(--text-muted);
  font-size: 10px;
  font-family: var(--font-mono);
  white-space: nowrap;
  pointer-events: none;
}

.iui-spatial-node {
  position: absolute;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid var(--border-default);
  background: var(--surface-raised, var(--bg-primary));
  box-shadow: var(--shadow-subtle, 0 1px 3px rgba(0, 0, 0, 0.06));
  cursor: pointer;
  transition: border-color 140ms ease, box-shadow 140ms ease, transform 140ms ease;
}

.iui-spatial-node:hover {
  border-color: var(--border-input-focus, var(--text-secondary));
  box-shadow: var(--shadow-card-hover, 0 2px 8px rgba(0, 0, 0, 0.08));
}

.iui-spatial-node.is-focused {
  border-color: var(--accent-primary, var(--text-primary));
  box-shadow: var(--focus-ring, 0 0 0 2px color-mix(in srgb, var(--accent-primary) 22%, transparent));
}

.iui-spatial-node.kind-sticky {
  background: var(--bg-status-warn, var(--surface-raised));
  border-color: color-mix(in srgb, var(--accent-warning, #d29922) 38%, var(--border-default));
}

.iui-spatial-node.is-proposal {
  border-style: dashed;
  border-color: color-mix(in srgb, var(--accent-info, #4a9eff) 65%, var(--border-default));
  background: color-mix(in srgb, var(--bg-status-info, var(--surface-raised)) 48%, var(--surface-raised, var(--bg-primary)));
}

.iui-spatial-node.is-accepted {
  border-color: color-mix(in srgb, var(--accent-success, #3fb950) 55%, var(--border-default));
}

.iui-node-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.iui-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--text-muted);
}

.iui-status-dot.status-done {
  background: var(--accent-success, #3fb950);
}

.iui-status-dot.status-running {
  background: var(--accent-info, #4a9eff);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-info, #4a9eff) 20%, transparent);
}

.iui-status-dot.status-warning {
  background: var(--accent-warning, #d29922);
}

.iui-status-dot.status-error {
  background: var(--accent-danger, #f85149);
}

.iui-status-dot.status-proposed,
.iui-status-dot.status-pending {
  background: var(--accent-recovery, #7a4fd0);
}

.iui-node-kind-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.iui-node-kind-icon.is-proposal-icon {
  color: var(--accent-info, #4a9eff);
}

.iui-node-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.iui-node-summary {
  margin: 0;
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.iui-proposal-pills {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
}

.iui-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
  border: 1px solid var(--border-default);
  background: var(--surface-raised, var(--bg-primary));
  color: var(--text-primary);
  transition: background-color 120ms ease, border-color 120ms ease;
}

.iui-pill-btn.is-accept {
  border-color: color-mix(in srgb, var(--accent-success, #3fb950) 50%, var(--border-default));
  color: var(--text-approve, var(--accent-success));
}

.iui-pill-btn.is-accept:hover {
  background: var(--bg-status-ok, var(--bg-hover));
}

.iui-pill-btn.is-dismiss {
  color: var(--text-secondary);
}

.iui-pill-btn.is-dismiss:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
</style>
