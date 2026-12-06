<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import AppHeader from '@/components/AppHeader.vue'
import AppSidebar from '@/components/AppSidebar.vue'
import CompanionContactsRail from '@/components/companion/CompanionContactsRail.vue'
import CompanionThreadWorkspace from '@/components/companion/CompanionThreadWorkspace.vue'
import CompanionRightDock from '@/components/companion/CompanionRightDock.vue'
import CompanionTopicPanel from '@/components/companion/CompanionTopicPanel.vue'
import CompanionEditorDrawer from '@/settings/sections/CompanionEditorDrawer.vue'
import { useCompanionSidebarState } from '@/composables/useCompanionSidebarState'
import { useCompanionChatLayout } from '@/composables/useCompanionChatLayout'
import { useCompanionTopicView } from '@/composables/useCompanionTopicView'
import { usePageTransition } from '@/composables/usePageTransition'
import { usePanelStyles } from '@/composables/usePanelStyles'
import { useHostAccess } from '@/lib/hostAccess'
import { requestSettingsSection } from '@/lib/pageRequests'
import { companionApi, type CompanionAvatar } from '@/lib/companionApi'
import {
  activeCompanions,
  autonomousCompanions,
  conversations,
  mainCompanion,
  selectedCompanion,
  selectedCompanionId,
  selectedConversationId,
  selectCompanion,
  useCompanionCenter,
} from '@/lib/companionStore'

const emit = defineEmits<{ ready: [] }>()
const router = useRouter()
const { transitionClasses } = usePageTransition()
const { canAccessBackend } = useHostAccess()
const { getPanelStyle, getPanelDataAttributes } = usePanelStyles()
const sidebarPanelStyle = computed(() => getPanelStyle())
const pageMaterialStyle = computed(() => {
  const materialStyle = sidebarPanelStyle.value
  return {
    '--material-filter-section': materialStyle['--material-filter-section'] ?? 'none',
    '--material-filter-raised': materialStyle['--material-filter-raised'] ?? 'none',
  }
})
const panelDataAttrs = computed(() => getPanelDataAttributes())
const { collapsed: sidebarCollapsed, toggleCollapsed: toggleSidebarCollapsed } = useCompanionSidebarState()

const center = useCompanionCenter()
const live2dAvatars = ref<CompanionAvatar[]>([])
const live2dSlugs = computed(() => live2dAvatars.value.map((item) => item.id))

const {
  activeTopic,
  isDrawerOpen: isTopicDrawerOpen,
  isFocusOpen: isTopicFocusOpen,
  expandToFocus: expandTopicToFocus,
  dockToRight: dockTopicToRight,
  close: closeTopic,
  notifyTopicSummaryUpdate,
  notifyMirroredMessage,
} = useCompanionTopicView()

const activeTopicParentKind = computed<'private' | 'group'>(() => {
  if (activeTopic.value?.parentConversationKind) return activeTopic.value.parentConversationKind
  const parentId = activeTopic.value?.parentConversationId
  if (parentId) {
    const conv = conversations.value.find((c) => c.id === parentId)
    if (conv?.kind === 'group') return 'group'
  }
  return 'private'
})

const topicChatLayout = useCompanionChatLayout(
  () => activeTopic.value?.parentConversationId ?? selectedConversationId.value ?? (selectedCompanionId.value ? `dm:${selectedCompanionId.value}` : ''),
  activeTopicParentKind,
)

watch([selectedCompanionId, selectedConversationId], () => {
  closeTopic()
})

const drawerOpen = ref(false)
const drawerCompanionId = ref<string | null>(null)
const drawerInitialTab = ref<'identity' | 'memory' | 'skills' | 'connections' | 'autonomy'>('identity')

let alive = true

async function loadAvatars() {
  if (!canAccessBackend.value) return
  try {
    live2dAvatars.value = await companionApi.listCompanionAvatars()
  } catch {
    live2dAvatars.value = []
  }
}

watch(
  [autonomousCompanions, mainCompanion],
  ([bots, main]) => {
    if (selectedCompanionId.value || !bots.length) return
    selectCompanion((main ?? bots[0]!).id)
  },
  { immediate: true },
)

watch(canAccessBackend, (ready) => {
  if (ready) void loadAvatars()
}, { immediate: true })

onMounted(async () => {
  await nextTick()
  if (alive) emit('ready')
})

onBeforeUnmount(() => {
  alive = false
})

function openCreateDrawer() {
  drawerCompanionId.value = null
  drawerInitialTab.value = 'identity'
  drawerOpen.value = true
}

function openEditDrawer(companionId: string, tab: 'identity' | 'memory' | 'skills' | 'connections' | 'autonomy' = 'identity') {
  drawerCompanionId.value = companionId
  drawerInitialTab.value = tab
  drawerOpen.value = true
}

function onDrawerSaved(companion: { id: string }) {
  selectCompanion(companion.id)
  void center.refresh()
}

function openSettings() {
  requestSettingsSection('companions')
  void router.push('/settings')
}

function openPersonal() {
  requestSettingsSection('personal')
  void router.push('/settings')
}

function handleChangeView(mode: 'flat' | 'space') {
  void router.push(mode === 'space' ? '/space' : '/')
}
</script>

<template>
  <div
    class="companion-center-page"
    :class="transitionClasses"
    :style="pageMaterialStyle"
    v-bind="panelDataAttrs"
    data-testid="companion-center-workspace"
  >
    <div class="top-drag-bar" />
    <AppHeader />

    <div
      class="companion-center-shell"
      :class="{ 'companion-center-shell--collapsed': sidebarCollapsed }"
    >
      <AppSidebar
        class="companion-center-rail"
        :companion-domain="true"
        :companion-center-active="true"
        :collapsed="sidebarCollapsed"
        :panel-style="sidebarPanelStyle"
        :panel-data-attrs="panelDataAttrs"
        data-testid="companion-sidebar-shell"
        @change-view="handleChangeView"
        @go-settings="openSettings"
        @go-personal="openPersonal"
        @toggle-collapse="toggleSidebarCollapsed"
      >
        <template #companion-body="{ collapsed }">
          <CompanionContactsRail
            :collapsed="collapsed"
            :live2d-slugs="live2dSlugs"
            @create-companion="openCreateDrawer"
            @edit-companion="openEditDrawer($event)"
          />
        </template>
      </AppSidebar>

      <div
        class="companion-center-body"
        :data-topic-mode="isTopicFocusOpen ? 'focus' : isTopicDrawerOpen ? 'drawer' : 'closed'"
      >
        <div
          v-show="!isTopicFocusOpen"
          class="companion-pane-slot"
          data-testid="companion-main-thread-slot"
        >
          <CompanionThreadWorkspace
            :companion="selectedCompanion"
            :conversation-id="selectedConversationId"
            :live2d-slugs="live2dSlugs"
            @edit-companion="openEditDrawer($event)"
          />
        </div>

        <CompanionTopicPanel
          v-if="isTopicFocusOpen && activeTopic"
          :topic="activeTopic"
          mode="focus"
          :layout="topicChatLayout.layout.value"
          :companion="selectedCompanion"
          :companions="activeCompanions"
          :mention-candidates="activeTopic.mentionCandidates ?? []"
          :live2d-slugs="live2dSlugs"
          @close="closeTopic"
          @dock-right="dockTopicToRight"
          @toggle-layout="topicChatLayout.toggleLayout()"
          @topic-updated="notifyTopicSummaryUpdate"
          @mirrored-message="notifyMirroredMessage"
        />

        <div
          v-show="!isTopicDrawerOpen"
          class="companion-pane-slot"
          data-testid="companion-right-dock-slot"
        >
          <CompanionRightDock
            :companion="selectedCompanion"
            :conversation-id="selectedConversationId"
            :live2d-slugs="live2dSlugs"
            @edit-companion="(id, tab) => openEditDrawer(id, tab)"
          />
        </div>

        <CompanionTopicPanel
          v-if="isTopicDrawerOpen && activeTopic"
          :topic="activeTopic"
          mode="drawer"
          :layout="topicChatLayout.layout.value"
          :companion="selectedCompanion"
          :companions="activeCompanions"
          :mention-candidates="activeTopic.mentionCandidates ?? []"
          :live2d-slugs="live2dSlugs"
          @close="closeTopic"
          @expand-focus="expandTopicToFocus"
          @toggle-layout="topicChatLayout.toggleLayout()"
          @topic-updated="notifyTopicSummaryUpdate"
          @mirrored-message="notifyMirroredMessage"
        />
      </div>
    </div>

    <CompanionEditorDrawer
      :open="drawerOpen"
      :companion-id="drawerCompanionId"
      :initial-tab="drawerInitialTab"
      :live2d-avatars="live2dAvatars"
      @update:open="drawerOpen = $event"
      @close="drawerOpen = false"
      @created="onDrawerSaved"
      @saved="onDrawerSaved"
    />
  </div>
</template>

<style scoped>
.companion-center-page {
  --radius-island: 12px;
  position: relative;
  width: 100%;
  height: 100vh;
  overflow: hidden;
  background: transparent;
}

.companion-center-shell {
  display: grid;
  grid-template-columns: 270px minmax(0, 1fr);
  gap: 8px;
  width: 100%;
  height: 100%;
  padding: 8px;
  box-sizing: border-box;
  overflow: hidden;
  transition: grid-template-columns 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

.companion-center-shell--collapsed {
  grid-template-columns: 60px minmax(0, 1fr);
}

.companion-center-rail {
  min-height: 0;
  height: 100%;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-muted));
  background: var(--surface-section);
  box-shadow: var(--shadow-card-subtle, var(--shadow-panel));
  transition: box-shadow 0.2s ease;
}

.companion-center-rail:hover {
  box-shadow: var(--shadow-card-hover, var(--shadow-card-subtle, var(--shadow-panel)));
}

.companion-center-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 380px;
  gap: 8px;
  margin-top: 40px;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.companion-pane-slot {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
}

.companion-pane-slot > :deep(*) {
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.companion-center-body :deep(.companion-thread),
.companion-center-body :deep(.companion-dock),
.companion-center-body :deep(.companion-topic-panel) {
  border-radius: var(--radius-island, 12px);
}

@media (max-width: 1120px) {
  .companion-center-shell:not(.companion-center-shell--collapsed) {
    grid-template-columns: 240px minmax(0, 1fr);
  }

  .companion-center-body {
    grid-template-columns: minmax(0, 1fr) 320px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .companion-center-shell,
  .companion-center-rail {
    transition: none;
  }
}

:global([data-reduced-motion='true']) .companion-center-shell,
:global([data-reduced-motion='true']) .companion-center-rail {
  transition: none;
}
</style>
