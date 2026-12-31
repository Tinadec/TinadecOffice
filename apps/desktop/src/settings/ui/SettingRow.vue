<script setup lang="ts">
import { computed } from 'vue'
import { RotateCcw } from '@lucide/vue'
import InfoTip from '@/components/ui/InfoTip.vue'
import { anchorDomId } from '@/settings/reveal'

const props = withDefaults(defineProps<{
  /** Search / deep-link anchor id (e.g. `close-to-tray` or `shell.timeout_ms`). */
  anchor?: string
  label: string
  /** On-demand explanation shown via InfoTip (never a permanent subtitle paragraph). */
  tip?: string
  /** Non-default value indicator (shows inline reset button only; never a row dot). */
  modified?: boolean
  /** Compact badge rendered beside the label (e.g. state or capability). */
  badge?: string
  badgeVariant?: 'default' | 'secondary' | 'outline' | 'destructive'
  /** Inline source annotation (shown only when meaningful, e.g. environment override). */
  source?: string
  /** When set, subordinate or temporarily unavailable rows explain why in one short line. */
  disabledReason?: string
  error?: string
  disabled?: boolean
  /** Show reset button when `modified` is true. Defaults to true. */
  resettable?: boolean
  resetLabel?: string
  /** Force controls below label (wide selects, multi-field forms). */
  stacked?: boolean
  forId?: string
}>(), {
  anchor: undefined,
  tip: undefined,
  modified: false,
  badge: undefined,
  badgeVariant: 'secondary',
  source: undefined,
  disabledReason: undefined,
  error: undefined,
  disabled: false,
  resettable: true,
  resetLabel: undefined,
  stacked: false,
  forId: undefined,
})

const emit = defineEmits<{
  reset: []
}>()

const domId = computed(() => props.anchor ? anchorDomId(props.anchor) : undefined)
</script>

<template>
  <div
    :id="domId"
    :data-setting-id="anchor"
    class="sr-row"
    :class="{
      'sr-row--stacked': stacked,
      'sr-row--modified': modified,
      'sr-row--disabled': disabled,
      'sr-row--has-error': Boolean(error),
    }"
  >
    <div class="sr-row-main">
      <div class="sr-row-label-block">
        <component :is="forId ? 'label' : 'div'" :for="forId" class="sr-row-label">
          <span class="sr-row-label-text">{{ label }}</span>
          <InfoTip v-if="tip" :text="tip" :label="label" side="top" />
          <span v-if="badge" class="sr-row-badge" :data-variant="badgeVariant">{{ badge }}</span>
          <slot name="label-extra" />
        </component>
        <span v-if="source" class="sr-row-source">{{ source }}</span>
      </div>

      <div class="sr-row-control">
        <button
          v-if="modified && resettable"
          type="button"
          class="sr-reset-btn"
          :title="resetLabel"
          :aria-label="resetLabel"
          :disabled="disabled"
          @click.stop="emit('reset')"
        >
          <RotateCcw :size="13" aria-hidden="true" />
        </button>
        <slot />
      </div>
    </div>

    <div v-if="disabledReason || error || $slots.below" class="sr-row-extra">
      <p v-if="disabledReason" class="sr-row-reason">{{ disabledReason }}</p>
      <p v-if="error" class="sr-row-error" role="alert">{{ error }}</p>
      <slot name="below" />
    </div>
  </div>
</template>
