<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { MessageSquare, Waypoints } from '@lucide/vue'
import type { SessionDto } from '../api'
import { homeController } from '@/controllers/HomeController'
import { useWorkspaceCanvas } from '@/composables/useWorkspaceCanvas'
import { selectionIdentity } from '@/lib/storageScope'

/**
 * Persistent unified conversation stage header across BOTH 1D Stream and 2D Canvas.
 * Left: clean session / project title.
 * Right: ONE unmistakable segmented control [ Stream | Canvas ] — zero mystery icons.
 */
const props = defineProps<{
  currentSession: SessionDto | null
}>()

const { t } = useI18n()
const canvas = useWorkspaceCanvas()

const resolvedBoardId = computed<string | null>(() => {
  const projectId = homeController.currentProject.value?.id
  if (projectId) return `prj:${projectId}`
  const sessionKey = homeController.selectedSessionId.value
  if (sessionKey) return selectionIdentity(sessionKey).id
  return null
})

const stageTitle = computed(() =>
  props.currentSession?.title
    || homeController.currentProject.value?.name
    || t('chat.title'),
)

function selectStream(): void {
  if (canvas.expanded.value) {
    canvas.collapse()
  }
}

function selectCanvas(): void {
  if (!canvas.expanded.value) {
    canvas.expand({
      boardId: resolvedBoardId.value,
      sessionId: homeController.currentSession.value?.id ?? null,
    })
  }
}
</script>

<template>
  <header class="conversation-head conversation-head--unified" data-testid="chat-stage-header">
    <h1 class="conversation-head-title">{{ stageTitle }}</h1>

    <div
      class="stage-segmented-control"
      role="tablist"
      :aria-label="t('workspaceAxis.viewSwitcherLabel')"
      data-testid="workspace-stage-switcher"
    >
      <button
        type="button"
        role="tab"
        class="stage-segment"
        :class="{ 'is-active': !canvas.expanded.value }"
        :aria-selected="!canvas.expanded.value"
        :title="t('workspaceAxis.streamView')"
        data-testid="workspace-stream-tab"
        @click="selectStream"
      >
        <MessageSquare :size="13" aria-hidden="true" />
        <span>{{ t('workspaceAxis.streamView') }}</span>
      </button>

      <button
        type="button"
        role="tab"
        class="stage-segment"
        :class="{ 'is-active': canvas.expanded.value }"
        :aria-selected="canvas.expanded.value"
        :title="t('workspaceAxis.expandCanvasHint')"
        data-testid="workspace-canvas-toggle"
        @click="selectCanvas"
      >
        <Waypoints :size="13" aria-hidden="true" />
        <span>{{ t('workspaceAxis.canvasShortView') }}</span>
      </button>
    </div>

    <!-- Right spacer balances the 3-column grid and keeps the segmented control clear of global window chrome -->
    <div class="conversation-head-spacer" aria-hidden="true" />
  </header>
</template>

<style scoped>
.conversation-head--unified {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  min-height: 44px;
  padding: 6px 18px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.12));
  background: transparent;
}

.conversation-head-title {
  min-width: 0;
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conversation-head-spacer {
  min-width: 112px;
}

.stage-segmented-control {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle, var(--border-muted));
  background: color-mix(in srgb, var(--surface-muted, var(--surface-section)) 72%, transparent);
  flex-shrink: 0;
  -webkit-app-region: no-drag;
}

.stage-segment {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 6.5px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  transition:
    background-color 140ms ease,
    color 140ms ease,
    border-color 140ms ease,
    box-shadow 140ms ease;
}

.stage-segment:hover:not(.is-active) {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--surface-hover, rgba(127, 127, 127, 0.08)) 70%, transparent);
}

.stage-segment.is-active {
  background: var(--surface-raised, var(--bg-primary));
  border-color: var(--border-default, var(--border-muted));
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.07);
}

.stage-segment:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
}
</style>
