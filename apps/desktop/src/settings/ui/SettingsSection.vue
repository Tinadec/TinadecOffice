<script setup lang="ts">
import { computed, useId } from 'vue'
import './row-kit.css'

const props = withDefaults(defineProps<{
  title?: string
  /** Optional heading meta (e.g. scope or count), kept subtle. */
  meta?: string
  /** Optional extra keyword context on the heading tooltip. */
  tip?: string
  id?: string
}>(), {
  title: undefined,
  meta: undefined,
  tip: undefined,
  id: undefined,
})

const headingId = computed(() => props.id ? `${props.id}-heading` : useId())
</script>

<template>
  <section class="sr-group" :aria-labelledby="title ? headingId : undefined">
    <header v-if="title || $slots.actions" class="sr-group-head">
      <div class="sr-group-head-left">
        <h3 :id="headingId" class="sr-group-title">{{ title }}</h3>
        <span v-if="meta" class="sr-group-meta">{{ meta }}</span>
      </div>
      <div v-if="$slots.actions" class="sr-group-actions">
        <slot name="actions" />
      </div>
    </header>
    <div class="sr-group-body" :class="{ 'sr-group-body--unframed': !$slots.default }">
      <slot />
    </div>
  </section>
</template>
