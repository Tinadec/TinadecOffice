<script setup lang="ts">
import { computed } from 'vue'
import { AlertTriangle, Sparkles } from '@lucide/vue'
import {
  parseIntelligentUi,
  type ExpandSpatialEvent,
  type IntelligentUiProtocol,
  type IntelligentUiSpec,
  type UiActionEvent,
} from '@/lib/intelligentUi'
import IntelligentUiNodeView from './IntelligentUiNodeView.vue'

const props = withDefaults(
  defineProps<{
    /** Pre-parsed IntelligentUiSpec (preferred when using splitIntelligentUiSegments). */
    spec?: IntelligentUiSpec | null
    /** Optional raw OpenUI Lang or A2UI JSON string (parsed automatically when spec is omitted). */
    source?: string
    /** Optional protocol hint when parsing `source`. */
    protocol?: IntelligentUiProtocol
    /** True while chunks are still arriving. */
    streaming?: boolean
    /** Compact density for companion pane or floating overlays. */
    compact?: boolean
    /** Enable interactive controls and ui.action emission. */
    interactive?: boolean
    /** Optional explicit error override from caller. */
    error?: string
  }>(),
  {
    spec: null,
    streaming: false,
    compact: false,
    interactive: true,
  },
)

const emit = defineEmits<{
  'ui-action': [event: UiActionEvent]
  'expand-spatial': [event: ExpandSpatialEvent]
}>()

const resolvedSpec = computed<IntelligentUiSpec | null>(() => {
  if (props.spec) return props.spec
  if (typeof props.source === 'string' && props.source.trim().length > 0) {
    return parseIntelligentUi(props.source, {
      protocol: props.protocol,
      streaming: props.streaming,
    })
  }
  return null
})

const isStreaming = computed(() => Boolean(props.streaming || resolvedSpec.value?.streaming))

const displayError = computed(() => {
  if (isStreaming.value) return undefined
  if (props.error) return props.error
  const errs = resolvedSpec.value?.errors
  if (errs && errs.length > 0 && !resolvedSpec.value?.root) return errs[0]
  return undefined
})
</script>

<template>
  <div
    class="iui-renderer"
    :class="{ 'is-compact': compact, 'is-streaming': isStreaming }"
    :data-protocol="resolvedSpec?.protocol ?? protocol ?? 'openui'"
    :data-spec-id="resolvedSpec?.id"
  >
    <IntelligentUiNodeView
      v-if="resolvedSpec?.root"
      :node="resolvedSpec.root"
      :spec-id="resolvedSpec.id"
      :compact="compact"
      :interactive="interactive"
      @ui-action="emit('ui-action', $event)"
      @expand-spatial="emit('expand-spatial', $event)"
    />

    <div
      v-else-if="isStreaming"
      class="iui-streaming-skeleton"
      role="status"
      aria-live="polite"
      data-testid="iui-streaming-skeleton"
    >
      <Sparkles :size="13" class="iui-streaming-icon" aria-hidden="true" />
      <span>Rendering live interface…</span>
    </div>

    <section
      v-else-if="displayError"
      class="iui-error-fallback"
      role="status"
      data-testid="iui-error-fallback"
    >
      <div class="iui-error-header">
        <AlertTriangle :size="14" class="iui-error-icon" aria-hidden="true" />
        <span class="iui-error-title">Unable to render UI block</span>
      </div>
      <p class="iui-error-message">{{ displayError }}</p>
    </section>

    <div
      v-if="resolvedSpec?.root && isStreaming"
      class="iui-streaming-tail"
      aria-live="polite"
    >
      <span class="iui-streaming-dot" aria-hidden="true" />
      <span>Streaming updates…</span>
    </div>
  </div>
</template>

<style scoped>
.iui-renderer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  width: 100%;
  font-family: var(--font-sans, inherit);
}

.iui-streaming-skeleton {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 10px 12px;
  border-radius: var(--radius-island, 12px);
  border: 1px dashed var(--border-default);
  background: var(--surface-section, var(--bg-secondary));
  color: var(--text-muted);
  font-size: 12px;
}

.iui-streaming-icon {
  color: var(--text-secondary);
  flex-shrink: 0;
}

.iui-streaming-tail {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
  padding-left: 2px;
}

.iui-streaming-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--accent-info, #4a9eff);
}

.iui-error-fallback {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: var(--radius-card, 10px);
  border: 1px solid var(--border-default);
  background: var(--surface-section, var(--bg-secondary));
}

.iui-error-header {
  display: flex;
  align-items: center;
  gap: 6px;
}

.iui-error-icon {
  color: var(--accent-warning, #d29922);
  flex-shrink: 0;
}

.iui-error-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.iui-error-message {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-muted);
  font-family: var(--font-mono);
}
</style>
