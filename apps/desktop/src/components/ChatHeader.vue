<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ExternalLink, Sparkles, Waypoints } from '@lucide/vue'
import type { SessionDto } from '../api'
import { homeController } from '@/controllers/HomeController'
import { useWorkspaceCanvas } from '@/composables/useWorkspaceCanvas'
import { useCompanionDrawer } from '@/composables/useCompanionDrawer'
import { liveProposals, selectedCompanionId } from '@/lib/companionStore'
import { selectionIdentity } from '@/lib/storageScope'

/**
 * Unified conversation stage header: displays the active session title alongside
 * a restrained canvas expansion toggle and quick Companion trigger — no floating
 * segmented pill bar or route jumps.
 */
defineProps<{
  currentSession: SessionDto | null
}>()

const { t } = useI18n()
const canvas = useWorkspaceCanvas()
const drawer = useCompanionDrawer()

const resolvedBoardId = computed<string | null>(() => {
  const projectId = homeController.currentProject.value?.id
  if (projectId) return `prj:${projectId}`
  const sessionKey = homeController.selectedSessionId.value
  if (sessionKey) return selectionIdentity(sessionKey).id
  return null
})

const hasPendingProposal = computed(() =>
  liveProposals.value.some((item) => item.status === 'proposed'),
)

function handleToggleCanvas(): void {
  canvas.toggle({
    boardId: resolvedBoardId.value,
    sessionId: homeController.currentSession.value?.id ?? null,
  })
}

function handleToggleCompanion(): void {
  drawer.toggleDrawer()
}

function handlePopoutCompanion(): void {
  void drawer.openPopoutWindow({ companionId: selectedCompanionId.value })
}
</script>

<template>
  <div class="conversation-head conversation-head--unified">
    <h1 class="conversation-head-title">{{ currentSession?.title ?? t('chat.title') }}</h1>
    <div class="conversation-head-actions">
      <button
        type="button"
        class="conversation-head-btn"
        :class="{ 'is-active': canvas.expanded.value }"
        :aria-pressed="canvas.expanded.value"
        :title="t('workspaceAxis.expandCanvasHint')"
        data-testid="workspace-canvas-toggle"
        @click="handleToggleCanvas"
      >
        <Waypoints :size="14" aria-hidden="true" />
        <span>{{ t('workspaceAxis.canvasView') }}</span>
      </button>
      <button
        type="button"
        class="conversation-head-btn conversation-head-btn--icon"
        :class="{ 'is-active': drawer.open.value }"
        :aria-pressed="drawer.open.value"
        :title="t('workspaceAxis.companionQuickTitle')"
        :aria-label="t('workspaceAxis.companionQuickTitle')"
        data-testid="workspace-companion-drawer-btn"
        @click="handleToggleCompanion"
      >
        <Sparkles :size="14" aria-hidden="true" />
        <span
          v-if="hasPendingProposal"
          class="conversation-head-dot"
          data-testid="workspace-companion-dot"
          aria-hidden="true"
        />
      </button>
      <button
        type="button"
        class="conversation-head-btn conversation-head-btn--icon"
        :title="t('workspaceAxis.popoutCompanion')"
        :aria-label="t('workspaceAxis.popoutCompanion')"
        data-testid="workspace-companion-popout-btn"
        @click="handlePopoutCompanion"
      >
        <ExternalLink :size="13" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.conversation-head--unified {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 40px;
}

.conversation-head-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conversation-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  -webkit-app-region: no-drag;
}

.conversation-head-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}

.conversation-head-btn--icon {
  width: 28px;
  padding: 0;
  justify-content: center;
}

.conversation-head-btn:hover {
  background: var(--surface-hover, rgba(127, 127, 127, 0.1));
  color: var(--text-primary);
}

.conversation-head-btn.is-active {
  background: color-mix(in srgb, var(--accent-primary) 12%, transparent);
  border-color: color-mix(in srgb, var(--accent-primary) 26%, transparent);
  color: var(--text-primary);
}

.conversation-head-dot {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--accent-warning, #f59e0b);
}
</style>
