<script setup lang="ts">
import { HelpCircle } from '@lucide/vue'
import { cn, type ClassValue } from '@/lib/utils'
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import { UiTransition } from './ui-transition'

export type InfoTipSide = 'top' | 'bottom' | 'left' | 'right'
export type InfoTipAlign = 'center' | 'start' | 'end'

interface Props {
  text?: string
  label?: string
  side?: InfoTipSide
  align?: InfoTipAlign
  class?: ClassValue
  contentClass?: ClassValue
}

const props = withDefaults(defineProps<Props>(), {
  side: 'top',
  align: 'center',
})

const tooltipId = useId()
const rootRef = ref<HTMLElement | null>(null)
const hovered = ref(false)
const focused = ref(false)
const pinned = ref(false)

const isOpen = computed(() => pinned.value || hovered.value || focused.value)
const accessibleLabel = computed(() => props.label || props.text || '?')

const positionClass = computed(() => {
  const { side, align } = props
  if (side === 'bottom') {
    const horiz = align === 'start' ? 'left-0' : align === 'end' ? 'right-0' : 'left-1/2 -translate-x-1/2'
    return `top-full mt-1.5 ${horiz}`
  }
  if (side === 'left') {
    const vert = align === 'start' ? 'top-0' : align === 'end' ? 'bottom-0' : 'top-1/2 -translate-y-1/2'
    return `right-full mr-1.5 ${vert}`
  }
  if (side === 'right') {
    const vert = align === 'start' ? 'top-0' : align === 'end' ? 'bottom-0' : 'top-1/2 -translate-y-1/2'
    return `left-full ml-1.5 ${vert}`
  }
  const horiz = align === 'start' ? 'left-0' : align === 'end' ? 'right-0' : 'left-1/2 -translate-x-1/2'
  return `bottom-full mb-1.5 ${horiz}`
})

function closeAll() {
  pinned.value = false
  hovered.value = false
  focused.value = false
}

function togglePin() {
  pinned.value = !pinned.value
}

function onPointerDownOutside(event: PointerEvent) {
  const target = event.target as Node | null
  if (!target || rootRef.value?.contains(target)) return
  closeAll()
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  event.preventDefault()
  closeAll()
}

watch(
  isOpen,
  (open) => {
    if (open) {
      window.addEventListener('pointerdown', onPointerDownOutside, true)
      window.addEventListener('keydown', onKeydown)
    } else {
      window.removeEventListener('pointerdown', onPointerDownOutside, true)
      window.removeEventListener('keydown', onKeydown)
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onPointerDownOutside, true)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <span
    ref="rootRef"
    :class="cn('relative inline-flex items-center align-middle', props.class)"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
  >
    <button
      type="button"
      class="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-[var(--text-muted,var(--text-tertiary))] transition-colors duration-150 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color,var(--accent-primary))] focus-visible:ring-offset-1 focus-visible:ring-offset-transparent"
      :aria-label="accessibleLabel"
      :aria-describedby="isOpen ? tooltipId : undefined"
      :aria-expanded="isOpen"
      @click.stop="togglePin"
      @focus="focused = true"
      @blur="focused = false"
    >
      <HelpCircle class="size-3.5" aria-hidden="true" />
    </button>
    <UiTransition name="ui-infotip">
      <div
        v-if="isOpen && (props.text || $slots.default)"
        :id="tooltipId"
        role="tooltip"
        data-slot="info-tip-content"
        :class="cn(
          'absolute z-50 w-max max-w-[260px] rounded-[var(--radius-control,6px)] border border-[var(--border-default)] bg-[var(--surface-raised)] px-2.5 py-1.5 text-left text-[11px] font-normal leading-relaxed whitespace-normal text-[var(--text-primary)] shadow-[var(--shadow-panel)]',
          positionClass,
          props.contentClass,
        )"
      >
        <slot>{{ props.text }}</slot>
      </div>
    </UiTransition>
  </span>
</template>

<style scoped>
.ui-infotip-enter-active {
  transition: opacity 140ms var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1)),
              transform 140ms var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1));
}

.ui-infotip-leave-active {
  transition: opacity 100ms var(--ease-exit, cubic-bezier(0.4, 0, 1, 1)),
              transform 100ms var(--ease-exit, cubic-bezier(0.4, 0, 1, 1));
}

.ui-infotip-enter-from,
.ui-infotip-leave-to {
  opacity: 0;
  transform: scale(0.96);
}

@media (prefers-reduced-motion: reduce) {
  .ui-infotip-enter-active,
  .ui-infotip-leave-active {
    transition: none;
  }

  .ui-infotip-enter-from,
  .ui-infotip-leave-to {
    transform: none;
  }
}
</style>
