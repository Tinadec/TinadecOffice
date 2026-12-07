<script setup lang="ts">
import { computed, type CSSProperties } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DropdownPlacement } from '@/lib/dropdownPlacement'
import CompanionAvatar from './CompanionAvatar.vue'
import type { CompanionMentionCandidate } from './companionMentions'

const props = defineProps<{
  open: boolean
  candidates: readonly CompanionMentionCandidate[]
  activeIndex: number
  placement: DropdownPlacement
  menuId?: string
  live2dIds?: readonly string[]
}>()

const emit = defineEmits<{
  select: [candidate: CompanionMentionCandidate]
  highlight: [index: number]
}>()

const { t } = useI18n()

const menuStyle = computed<CSSProperties>(() => ({ ...props.placement }))
</script>

<template>
  <Teleport v-if="open && candidates.length" to="body">
    <ul
      :id="menuId"
      class="composer-commands-portal companion-mention-portal"
      :style="menuStyle"
      role="listbox"
      :aria-label="t('companionCenter.filterBots')"
      data-testid="companion-mention-menu"
    >
      <li
        v-for="(candidate, index) in candidates"
        :key="candidate.id"
        role="option"
        class="companion-mention-option"
        :class="{ 'is-active': index === activeIndex }"
        :aria-selected="index === activeIndex"
        :data-testid="`companion-mention-option-${candidate.id}`"
        @mouseenter="emit('highlight', index)"
        @mousedown.prevent="emit('select', candidate)"
      >
        <span class="companion-mention-avatar">
          <slot name="avatar" :candidate="candidate">
            <CompanionAvatar
              :companion="candidate"
              :live2d-ids="live2dIds"
              :size="22"
            />
          </slot>
        </span>
        <span class="companion-mention-copy">
          <strong class="companion-mention-name">@{{ candidate.name }}</strong>
          <span v-if="candidate.tagline" class="companion-mention-tagline">{{ candidate.tagline }}</span>
        </span>
      </li>
    </ul>
  </Teleport>
</template>

<style scoped>
.companion-mention-portal {
  z-index: 9999;
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 4px;
  list-style: none;
  min-width: 210px;
  max-width: 300px;
  border-radius: 10px;
  background: var(--surface-section);
  border: 1px solid var(--border-default, var(--border-muted));
  box-shadow: var(--shadow-panel);
  overscroll-behavior: contain;
}

.companion-mention-option {
  display: flex;
  flex: 0 0 auto;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 7px;
  cursor: pointer;
  min-width: 0;
  transition: background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}

.companion-mention-option.is-active,
.companion-mention-option:hover {
  background: var(--surface-hover, var(--bg-hover));
}

.companion-mention-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.companion-mention-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.companion-mention-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.companion-mention-tagline {
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  .companion-mention-option {
    transition: none;
  }
}
</style>
