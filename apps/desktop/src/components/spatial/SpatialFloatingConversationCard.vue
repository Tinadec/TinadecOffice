<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, Maximize2, MessageSquare } from '@lucide/vue'
import type { MessageDto } from '@/api'

const props = withDefaults(defineProps<{
  title?: string
  messages: readonly MessageDto[]
  /** Automatically fold to a compact pill when the right-side inspector drawer is open. */
  forceCollapsed?: boolean
}>(), {
  title: '',
  forceCollapsed: false,
})

const emit = defineEmits<{
  'return-to-stream': []
}>()

const { t } = useI18n()
const manuallyCollapsed = ref(false)
const isCollapsed = computed(() => props.forceCollapsed || manuallyCollapsed.value)

const visibleMessages = computed(() =>
  props.messages
    .filter((msg) => msg.role !== 'tool_evidence' && Boolean(msg.content?.trim()))
    .slice(-6),
)

function previewText(raw: string): string {
  // Collapse fenced openui/a2ui/code blocks and inline markdown markers to clean plain text
  const stripped = raw
    .replace(/```(?:openui|a2ui|json)[\s\S]*?```/gi, '[Interactive UI]')
    .replace(/```[\s\S]*?```/g, '[Code]')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  return stripped.length > 180 ? `${stripped.slice(0, 177)}…` : stripped
}
</script>

<template>
  <aside
    class="spatial-floating-conv"
    :class="{ 'is-collapsed': isCollapsed }"
    role="complementary"
    :aria-label="t('workspaceAxis.floatingConversationTitle')"
    data-testid="spatial-floating-conversation"
  >
    <button
      v-if="isCollapsed"
      type="button"
      class="sfc-pill"
      data-testid="spatial-floating-conv-pill"
      @click="manuallyCollapsed = false"
    >
      <MessageSquare :size="14" aria-hidden="true" />
      <span class="sfc-pill-title">{{ title || t('workspaceAxis.floatingConversationTitle') }}</span>
      <span v-if="visibleMessages.length > 0" class="sfc-pill-count">{{ visibleMessages.length }}</span>
    </button>

    <div v-else class="sfc-card">
      <header class="sfc-header">
        <div class="sfc-header-left">
          <MessageSquare :size="13" aria-hidden="true" />
          <span class="sfc-title">{{ title || t('workspaceAxis.floatingConversationTitle') }}</span>
        </div>
        <div class="sfc-header-actions">
          <button
            type="button"
            class="sfc-action-btn"
            :title="t('workspaceAxis.returnToStream')"
            data-testid="spatial-return-to-stream-btn"
            @click="emit('return-to-stream')"
          >
            <Maximize2 :size="12" aria-hidden="true" />
            <span>{{ t('workspaceAxis.returnToStream') }}</span>
          </button>
          <button
            type="button"
            class="sfc-icon-btn"
            :title="t('workspaceAxis.collapseConversationOverlay')"
            :aria-label="t('workspaceAxis.collapseConversationOverlay')"
            data-testid="spatial-floating-conv-collapse"
            @click="manuallyCollapsed = true"
          >
            <ChevronDown :size="13" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div class="sfc-body">
        <p v-if="visibleMessages.length === 0" class="sfc-empty">
          {{ t('workspaceAxis.floatingConversationEmpty') }}
        </p>
        <div
          v-for="msg in visibleMessages"
          :key="msg.id"
          class="sfc-msg"
          :class="msg.role === 'user' ? 'is-user' : 'is-assistant'"
        >
          <span class="sfc-role">{{ msg.role === 'user' ? t('workspaceAxis.roleYou') : t('workspaceAxis.roleAssistant') }}</span>
          <p class="sfc-text">{{ previewText(msg.content) }}</p>
        </div>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.spatial-floating-conv {
  position: absolute;
  right: 16px;
  top: 68px;
  z-index: 13;
  pointer-events: auto;
  max-width: 332px;
}

.sfc-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--material-floating-border, var(--border-subtle, rgba(127, 127, 127, 0.22)));
  background: var(--material-floating-bg, var(--surface-raised, rgba(255, 255, 255, 0.88)));
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
}

.sfc-pill-title {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sfc-pill-count {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
}

.sfc-card {
  width: 320px;
  max-height: 360px;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1px solid var(--material-floating-border, var(--border-subtle, rgba(127, 127, 127, 0.2)));
  background: var(--material-floating-bg, var(--surface-raised, rgba(255, 255, 255, 0.9)));
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.14);
  overflow: hidden;
}

.sfc-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 10px 9px 12px;
  border-bottom: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.14));
}

.sfc-header-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
}

.sfc-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sfc-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.sfc-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.2));
  background: var(--surface-base, transparent);
  color: var(--text-primary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.sfc-action-btn:hover {
  background: var(--surface-hover, rgba(127, 127, 127, 0.1));
}

.sfc-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.sfc-icon-btn:hover {
  background: var(--surface-hover, rgba(127, 127, 127, 0.1));
  color: var(--text-primary);
}

.sfc-body {
  padding: 10px 12px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sfc-empty {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
}

.sfc-msg {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 9px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface-muted, rgba(127, 127, 127, 0.08)) 70%, transparent);
}

.sfc-msg.is-user {
  background: color-mix(in srgb, var(--accent-primary, #2563eb) 10%, transparent);
}

.sfc-role {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted, var(--text-secondary));
}

.sfc-text {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-primary);
  word-break: break-word;
}
</style>
