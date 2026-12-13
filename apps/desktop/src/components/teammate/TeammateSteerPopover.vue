<script lang="ts">
export interface TeammateSteerAnchorRect {
  top: number
  left: number
  width: number
  height: number
  right?: number
  bottom?: number
}

export interface TeammateSteerTarget {
  runId: string
  handle: string
  displayName?: string | null
  status?: string | null
  paused?: boolean
  taskSummary?: string | null
  thought?: string | null
  role?: string | null
  anchorRect?: TeammateSteerAnchorRect | null
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  normalizeTeammateHandle,
  type TeammateControlStateReceiptDto,
  type TeammateSteerReceiptDto,
} from '@/lib/teammateControlApi'
import SubAgentControlComposer from './SubAgentControlComposer.vue'

const props = withDefaults(defineProps<{
  open: boolean
  runId?: string | null
  handle?: string | null
  displayName?: string | null
  status?: string | null
  paused?: boolean
  taskSummary?: string | null
  thought?: string | null
  role?: string | null
  anchorRect?: TeammateSteerAnchorRect | null
  inline?: boolean
  teleportDisabled?: boolean
  storageId?: string
  initialDraft?: string
  autoFetchStatus?: boolean
  confirmBeforeSend?: boolean
}>(), {
  runId: '',
  handle: '',
  displayName: null,
  status: null,
  paused: false,
  taskSummary: null,
  thought: null,
  role: null,
  anchorRect: null,
  inline: false,
  teleportDisabled: false,
  storageId: undefined,
  initialDraft: '',
  autoFetchStatus: true,
  confirmBeforeSend: true,
})

const emit = defineEmits<{
  'update:open': [value: boolean]
  close: []
  steered: [receipt: TeammateSteerReceiptDto]
  paused: [receipt: TeammateControlStateReceiptDto]
  resumed: [receipt: TeammateControlStateReceiptDto]
  'status-change': [payload: { handle: string; status: string; paused: boolean }]
  error: [message: string]
}>()

const { t, te } = useI18n()
const POPOVER_WIDTH = 340
const POPOVER_ESTIMATED_HEIGHT = 240
const VIEWPORT_MARGIN = 12
const popoverRef = ref<HTMLElement | null>(null)
const normalizedHandle = computed(() => normalizeTeammateHandle(props.handle ?? ''))

const floatingStyle = computed<Record<string, string>>(() => {
  if (props.inline) return {} as Record<string, string>
  const vw = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800
  const width = Math.min(POPOVER_WIDTH, Math.max(250, vw - VIEWPORT_MARGIN * 2))
  const rect = props.anchorRect
  if (!rect) {
    return {
      left: `${Math.round((vw - width) / 2)}px`,
      top: `${Math.max(VIEWPORT_MARGIN, Math.round(vh * 0.24))}px`,
      width: `${width}px`,
    }
  }
  const anchorBottom = rect.bottom ?? rect.top + rect.height
  const anchorCenterX = rect.left + rect.width / 2
  const left = Math.max(VIEWPORT_MARGIN, Math.min(vw - width - VIEWPORT_MARGIN, Math.round(anchorCenterX - width / 2)))
  let top = Math.round(anchorBottom + 8)
  if (top + POPOVER_ESTIMATED_HEIGHT > vh - VIEWPORT_MARGIN && rect.top - POPOVER_ESTIMATED_HEIGHT - 8 >= VIEWPORT_MARGIN) {
    top = Math.round(rect.top - POPOVER_ESTIMATED_HEIGHT - 8)
  } else {
    top = Math.max(VIEWPORT_MARGIN, Math.min(vh - POPOVER_ESTIMATED_HEIGHT - VIEWPORT_MARGIN, top))
  }
  return { left: `${left}px`, top: `${top}px`, width: `${width}px` }
})

function closePopover() {
  if (!props.open) return
  emit('update:open', false)
  emit('close')
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!props.open || props.inline) return
  const target = event.target as Node | null
  if (!target || popoverRef.value?.contains(target)) return
  closePopover()
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (!props.open || props.inline) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closePopover()
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (typeof document === 'undefined') return
    if (isOpen && !props.inline) {
      document.addEventListener('pointerdown', onDocumentPointerDown, true)
      document.addEventListener('keydown', onDocumentKeydown, true)
    } else {
      document.removeEventListener('pointerdown', onDocumentPointerDown, true)
      document.removeEventListener('keydown', onDocumentKeydown, true)
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (typeof document === 'undefined') return
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  document.removeEventListener('keydown', onDocumentKeydown, true)
})
</script>

<template>
  <Teleport to="body" :disabled="inline || teleportDisabled">
    <div
      v-if="open"
      ref="popoverRef"
      class="teammate-steer-popover"
      :class="{ 'is-inline': inline }"
      :style="floatingStyle"
      role="dialog"
      :aria-label="te('teammateControl.title') ? String(t('teammateControl.title')) : 'Direct teammate control'"
      data-testid="teammate-steer-popover"
      :data-teammate-handle="normalizedHandle"
      @click.stop
      @pointerdown.stop
    >
      <SubAgentControlComposer
        variant="popover"
        :active="open"
        :run-id="runId"
        :handle="handle"
        :display-name="displayName"
        :status="status"
        :paused="paused"
        :task-summary="taskSummary"
        :thought="thought"
        :role="role"
        :storage-id="storageId"
        :initial-draft="initialDraft"
        :auto-fetch-status="autoFetchStatus"
        :confirm-before-send="confirmBeforeSend"
        @close="closePopover"
        @steered="emit('steered', $event)"
        @paused="emit('paused', $event)"
        @resumed="emit('resumed', $event)"
        @status-change="emit('status-change', $event)"
        @error="emit('error', $event)"
      />
    </div>
  </Teleport>
</template>

<style scoped>
.teammate-steer-popover {
  position: fixed;
  z-index: 90;
  padding: 10px 12px;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--material-floating-border, var(--border-muted));
  background: var(--material-floating-bg, var(--surface-raised));
  backdrop-filter: var(--material-floating-filter, none);
  -webkit-backdrop-filter: var(--material-floating-filter, none);
  box-shadow: var(--shadow-elevated, 0 8px 28px rgba(0, 0, 0, 0.28));
  color: var(--text-primary);
  box-sizing: border-box;
}
.teammate-steer-popover.is-inline {
  position: relative;
  z-index: 2;
  width: 100%;
  box-shadow: var(--shadow-card-subtle);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  background: var(--surface-raised, var(--bg-overlay));
}
</style>
