<script setup lang="ts">
import { computed, getCurrentInstance } from 'vue'
import { useRouter, type Router } from 'vue-router'
import { useI18n } from 'vue-i18n'
import {
  ExternalLink,
  FolderKanban,
  LayoutGrid,
  MessageSquare,
  Sparkles,
  Waypoints,
} from '@lucide/vue'
import { homeController } from '@/controllers/HomeController'
import { selectionIdentity } from '@/lib/storageScope'
import { liveProposals, selectedCompanionId } from '@/lib/companionStore'
import { useCompanionDrawer } from '@/composables/useCompanionDrawer'

export type WorkspaceAxisView = 'chat' | 'canvas' | 'board'

const props = withDefaults(defineProps<{
  activeView: WorkspaceAxisView
  /** Optional explicit boardId override when already inside Spatial Canvas. */
  boardId?: string | null
  /** Compact inline presentation (used inside SpatialPage top chrome). */
  compact?: boolean
}>(), {
  boardId: null,
  compact: false,
})

const emit = defineEmits<{
  'switch-view': [view: WorkspaceAxisView]
  'toggle-companion': []
  'popout-companion': []
}>()

const { t } = useI18n()
const drawer = useCompanionDrawer()

function resolveOptionalRouter(): Router | null {
  try {
    if (!getCurrentInstance()) return null
    return useRouter() ?? null
  } catch {
    return null
  }
}

const router = resolveOptionalRouter()

const activeProject = computed(() => homeController.currentProject.value ?? null)
const activeSession = computed(() => homeController.currentSession.value ?? null)

const workspaceLabel = computed(() => {
  if (activeProject.value?.name) return activeProject.value.name
  return t('workspaceAxis.freeWorkspace')
})

const resolvedBoardId = computed<string | null>(() => {
  if (props.boardId && props.boardId.trim()) return props.boardId.trim()
  const projectId = activeProject.value?.id
  if (projectId) return `prj:${projectId}`
  const sessionKey = homeController.selectedSessionId.value
  if (sessionKey) return selectionIdentity(sessionKey).id
  return null
})

const pendingProposalCount = computed(() =>
  liveProposals.value.filter((item) => item.status === 'proposed').length,
)

async function switchView(view: WorkspaceAxisView): Promise<void> {
  emit('switch-view', view)
  if (!router) return

  const projectId = activeProject.value?.id ?? null
  const sessionId = activeSession.value?.id ?? null

  if (view === 'chat') {
    homeController.setViewMode('flat')
    if (router.currentRoute.value.path !== '/') {
      await router.push('/')
    }
    return
  }

  if (view === 'canvas') {
    homeController.setViewMode('space')
    const query: Record<string, string> = {}
    if (resolvedBoardId.value) query.boardId = resolvedBoardId.value
    if (projectId) query.projectId = projectId
    if (sessionId) query.sessionId = sessionId
    await router.push({ path: '/space', query })
    return
  }

  // Board view: stay inside the current Project Hub board if a project is selected, else Global Board.
  homeController.setViewMode('flat')
  const targetPath = projectId ? `/projects/${encodeURIComponent(projectId)}` : '/board'
  if (router.currentRoute.value.path !== targetPath) {
    await router.push(targetPath)
  }
}

function handleToggleCompanionDrawer(): void {
  drawer.toggleDrawer()
  emit('toggle-companion')
}

function handlePopoutCompanionWindow(): void {
  void drawer.openPopoutWindow({ companionId: selectedCompanionId.value })
  emit('popout-companion')
}
</script>

<template>
  <nav
    class="workspace-axis-bar"
    :class="{ 'is-compact': compact }"
    :aria-label="t('workspaceAxis.viewSwitcherLabel')"
    data-testid="project-workspace-view-bar"
  >
    <div class="axis-context-pill" data-testid="workspace-axis-context">
      <FolderKanban :size="13" aria-hidden="true" />
      <span class="axis-context-name">{{ workspaceLabel }}</span>
      <span v-if="activeSession?.title" class="axis-context-sep" aria-hidden="true">/</span>
      <span v-if="activeSession?.title" class="axis-context-session">{{ activeSession.title }}</span>
    </div>

    <div
      class="axis-segmented"
      role="tablist"
      :aria-label="t('workspaceAxis.viewSwitcherLabel')"
      data-testid="workspace-view-switcher"
    >
      <button
        type="button"
        role="tab"
        class="axis-tab"
        :class="{ 'is-active': activeView === 'chat' }"
        :aria-selected="activeView === 'chat'"
        data-testid="workspace-view-chat"
        @click="switchView('chat')"
      >
        <MessageSquare :size="13" aria-hidden="true" />
        <span>{{ t('workspaceAxis.chatView') }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="axis-tab"
        :class="{ 'is-active': activeView === 'canvas' }"
        :aria-selected="activeView === 'canvas'"
        data-testid="workspace-view-canvas"
        @click="switchView('canvas')"
      >
        <Waypoints :size="13" aria-hidden="true" />
        <span>{{ t('workspaceAxis.canvasView') }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="axis-tab"
        :class="{ 'is-active': activeView === 'board' }"
        :aria-selected="activeView === 'board'"
        data-testid="workspace-view-board"
        @click="switchView('board')"
      >
        <LayoutGrid :size="13" aria-hidden="true" />
        <span>{{ t('workspaceAxis.boardView') }}</span>
      </button>
    </div>

    <div class="axis-companion-actions">
      <button
        type="button"
        class="axis-companion-btn"
        :class="{ 'is-open': drawer.open.value }"
        :aria-pressed="drawer.open.value"
        :title="t('workspaceAxis.companionQuickTitle')"
        data-testid="workspace-companion-drawer-btn"
        @click="handleToggleCompanionDrawer"
      >
        <Sparkles :size="13" aria-hidden="true" />
        <span>{{ t('workspaceAxis.companionQuickToggle') }}</span>
        <span
          v-if="pendingProposalCount > 0"
          class="axis-proposal-dot"
          data-testid="workspace-companion-badge"
        >{{ pendingProposalCount }}</span>
      </button>
      <button
        type="button"
        class="axis-popout-btn"
        :title="t('workspaceAxis.popoutCompanion')"
        :aria-label="t('workspaceAxis.popoutCompanion')"
        data-testid="workspace-companion-popout-btn"
        @click="handlePopoutCompanionWindow"
      >
        <ExternalLink :size="13" aria-hidden="true" />
      </button>
    </div>
  </nav>
</template>

<style scoped>
.workspace-axis-bar {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 12px;
  border: 1px solid var(--border-card, rgba(148, 163, 184, 0.24));
  background: color-mix(in srgb, var(--surface-raised, #ffffff) 88%, transparent);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.08);
  max-width: min(100%, 760px);
  font-size: 12px;
  color: var(--text-primary);
  pointer-events: auto;
}

.workspace-axis-bar.is-compact {
  padding: 3px 6px;
  gap: 6px;
  border-radius: 10px;
  box-shadow: none;
}

.axis-context-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: 190px;
  padding: 2px 7px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface-section, rgba(148, 163, 184, 0.14)) 70%, transparent);
  color: var(--text-secondary);
  font-size: 11px;
}

.axis-context-name,
.axis-context-session {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.axis-context-name {
  font-weight: 600;
  color: var(--text-primary);
}

.axis-context-sep {
  opacity: 0.5;
  flex-shrink: 0;
}

.axis-segmented {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--surface-section, rgba(148, 163, 184, 0.14)) 80%, transparent);
}

.axis-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease;
}

.axis-tab:hover {
  color: var(--text-primary);
}

.axis-tab.is-active {
  background: var(--surface-raised, #ffffff);
  color: var(--accent-primary, #2563eb);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.1);
}

.axis-companion-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.axis-companion-btn,
.axis-popout-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--accent-primary, #2563eb) 28%, var(--border-card, transparent));
  background: color-mix(in srgb, var(--accent-primary, #2563eb) 8%, transparent);
  color: var(--text-primary);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.axis-popout-btn {
  padding: 4px 6px;
  border-color: var(--border-card, rgba(148, 163, 184, 0.24));
  background: transparent;
  color: var(--text-secondary);
}

.axis-companion-btn:hover,
.axis-companion-btn.is-open {
  background: color-mix(in srgb, var(--accent-primary, #2563eb) 16%, transparent);
  border-color: color-mix(in srgb, var(--accent-primary, #2563eb) 48%, transparent);
  color: var(--accent-primary, #2563eb);
}

.axis-popout-btn:hover {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--surface-section, rgba(148, 163, 184, 0.16)) 85%, transparent);
}

.axis-proposal-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--accent-primary, #2563eb);
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
}
</style>
