<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronRight } from '@lucide/vue'
import {
  isAdvancedBlockOpen,
  openAdvancedBlocks,
  settingsReveal,
  setAdvancedBlockOpen,
} from '@/settings/reveal'

const props = withDefaults(defineProps<{
  /** Stable session key for open/close memory and deep-link auto-expansion. */
  id: string
  title?: string
  /** Optional trailing badge text (e.g. number of overrides inside). */
  badge?: string
  count?: number
  defaultOpen?: boolean
}>(), {
  title: undefined,
  badge: undefined,
  count: undefined,
  defaultOpen: false,
})

const { t } = useI18n()

const isOpen = computed(() => isAdvancedBlockOpen(props.id, props.defaultOpen))
// Reference reactive map explicitly for template tracking.
void openAdvancedBlocks

const heading = computed(() => props.title || t('settingsHub.advanced'))

function toggle() {
  setAdvancedBlockOpen(props.id, !isOpen.value)
}

import { watch } from 'vue'
watch(() => settingsReveal.seq, () => {
  if (settingsReveal.advanced === props.id) setAdvancedBlockOpen(props.id, true)
})
</script>

<template>
  <div class="sr-advanced" :data-state="isOpen ? 'open' : 'closed'">
    <button
      type="button"
      class="sr-advanced-trigger"
      :aria-expanded="isOpen"
      @click="toggle"
    >
      <ChevronRight :size="14" class="sr-advanced-chevron" :class="{ 'is-open': isOpen }" aria-hidden="true" />
      <span class="sr-advanced-title">{{ heading }}</span>
      <span v-if="count !== undefined && count > 0" class="sr-advanced-count">{{ count }}</span>
      <span v-else-if="badge" class="sr-advanced-badge">{{ badge }}</span>
    </button>
    <div v-show="isOpen" class="sr-advanced-body">
      <div class="sr-group-body">
        <slot />
      </div>
    </div>
  </div>
</template>
