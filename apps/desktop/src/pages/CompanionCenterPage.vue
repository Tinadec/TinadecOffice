<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import AppHeader from '@/components/AppHeader.vue'
import AppSidebar from '@/components/AppSidebar.vue'
import CompanionContactsRail from '@/components/companion/CompanionContactsRail.vue'
import CompanionThreadWorkspace from '@/components/companion/CompanionThreadWorkspace.vue'
import CompanionRightDock from '@/components/companion/CompanionRightDock.vue'
import CompanionTopicPanel from '@/components/companion/CompanionTopicPanel.vue'
import CompanionProfileStudio, { type CompanionStudioTab } from '@/components/companion/CompanionProfileStudio.vue'
import CompanionBusinessCardPopover, { type BusinessCardAnchorRect } from '@/components/companion/CompanionBusinessCardPopover.vue'
import CompanionDenvBridgePanel from '@/components/companion/CompanionDenvBridgePanel.vue'
import { useCompanionSidebarState } from '@/composables/useCompanionSidebarState'
import { useCompanionChatLayout } from '@/composables/useCompanionChatLayout'
import { useCompanionTopicView } from '@/composables/useCompanionTopicView'
import { useNotifications } from '@/composables/useNotifications'
import { usePageTransition } from '@/composables/usePageTransition'
import { usePanelStyles } from '@/composables/usePanelStyles'
import { useHostAccess } from '@/lib/hostAccess'
import { requestSettingsSection } from '@/lib/pageRequests'
import { companionApi, type CompanionAvatar, type CompanionSummary } from '@/lib/companionApi'
import {
  activeCompanions,
  autonomousCompanions,
  conversations,
  groupConversations,
  mainCompanion,
  selectedCompanion,
  selectedCompanionId,
  selectedConversationId,
  selectCompanion,
  selectConversation,
  useCompanionCenter,
} from '@/lib/companionStore'

const emit = defineEmits<{ ready: [] }>()
const router = useRouter()
const { t } = useI18n()
const { notify } = useNotifications()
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

// Main-Stage Focus Layer state (replaces cramped narrow right CompanionEditorDrawer)
type MainStageMode = 'chat' | 'profile' | 'create' | 'denv-bridge'
const mainStageMode = ref<MainStageMode>('chat')
const studioCompanionId = ref<string | null>(null)
const studioInitialTab = ref<CompanionStudioTab>('persona')

// Lightweight Business Card Floating Island state
const businessCardOpen = ref(false)
const businessCardCompanionId = ref<string | null>(null)
const businessCardRect = ref<BusinessCardAnchorRect | null>(null)

const businessCardCompanion = computed<CompanionSummary | null>(() => {
  if (!businessCardCompanionId.value) return null
  return activeCompanions.value.find((bot) => bot.id === businessCardCompanionId.value) ?? null
})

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

function mapToStudioTab(
  tab?: 'identity' | 'memory' | 'skills' | 'connections' | 'autonomy' | CompanionStudioTab,
): CompanionStudioTab {
  switch (tab) {
    case 'memory':
    case 'skills':
    case 'connections':
    case 'memorySkills':
      return 'memorySkills'
    case 'denvSync':
      return 'denvSync'
    case 'autonomy':
      return 'autonomy'
    default:
      return 'persona'
  }
}

function openCreateStudio() {
  businessCardOpen.value = false
  closeTopic()
  studioCompanionId.value = null
  studioInitialTab.value = 'persona'
  mainStageMode.value = 'create'
}

function openProfileStudio(
  companionId: string,
  tab: 'identity' | 'memory' | 'skills' | 'connections' | 'autonomy' | CompanionStudioTab = 'persona',
) {
  businessCardOpen.value = false
  closeTopic()
  studioCompanionId.value = companionId
  studioInitialTab.value = mapToStudioTab(tab)
  mainStageMode.value = 'profile'
}

function openDenvBridge() {
  businessCardOpen.value = false
  closeTopic()
  mainStageMode.value = 'denv-bridge'
}

function returnToChat() {
  mainStageMode.value = 'chat'
}

function onStudioCreated(companion: { id: string }) {
  selectCompanion(companion.id)
  selectConversation(null)
  mainStageMode.value = 'chat'
  void center.refresh()
}

function onStudioSaved(companion: { id: string }) {
  selectCompanion(companion.id)
  void center.refresh()
}

function openBusinessCard(payload: { companionId: string; rect: DOMRect }) {
  businessCardCompanionId.value = payload.companionId
  businessCardRect.value = {
    top: payload.rect.top,
    left: payload.rect.left,
    right: payload.rect.right,
    bottom: payload.rect.bottom,
    width: payload.rect.width,
    height: payload.rect.height,
  }
  businessCardOpen.value = true
}

function onBusinessCardStartDm(companion: CompanionSummary) {
  selectCompanion(companion.id)
  selectConversation(null)
  mainStageMode.value = 'chat'
}

async function onBusinessCardInviteToGroup(payload: { companion: CompanionSummary; conversationId: string | null }) {
  try {
    if (payload.conversationId) {
      const updated = await companionApi.inviteMember(payload.conversationId, {
        companion_id: payload.companion.id,
        share_history: false,
      })
      selectConversation(updated.id)
      mainStageMode.value = 'chat'
      void center.refresh()
      notify.success({ title: t('companionCenter.businessCard.addedToGroup'), message: payload.companion.name })
      return
    }
    const members = [payload.companion.id]
    if (selectedCompanionId.value && selectedCompanionId.value !== payload.companion.id) {
      members.unshift(selectedCompanionId.value)
    }
    const created = await companionApi.createGroupConversation(members[0]!, {
      companion_ids: members,
    })
    selectCompanion(payload.companion.id)
    selectConversation(created.id)
    mainStageMode.value = 'chat'
    void center.refresh()
  } catch (error) {
    notify.error(error)
  }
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
            @create-companion="openCreateStudio"
            @edit-companion="openProfileStudio($event)"
            @open-avatar="openBusinessCard"
            @open-denv-bridge="openDenvBridge"
            @select-chat="returnToChat"
          />
        </template>
      </AppSidebar>

      <div
        class="companion-center-body"
        :class="{ 'companion-center-body--focus-layer': mainStageMode !== 'chat' }"
        :data-stage-mode="mainStageMode"
        :data-topic-mode="isTopicFocusOpen ? 'focus' : isTopicDrawerOpen ? 'drawer' : 'closed'"
      >
        <!-- Main-Stage Focus Layer: Companion Profile & Studio (Edit or Create) -->
        <div
          v-if="mainStageMode === 'profile' || mainStageMode === 'create'"
          class="companion-focus-slot"
          data-testid="companion-profile-studio-slot"
        >
          <CompanionProfileStudio
            :key="mainStageMode === 'create' ? 'create' : (studioCompanionId ?? 'edit')"
            :companion-id="mainStageMode === 'create' ? null : studioCompanionId"
            :initial-tab="studioInitialTab"
            :live2d-avatars="live2dAvatars"
            @back="returnToChat"
            @created="onStudioCreated"
            @saved="onStudioSaved"
            @open-denv-bridge="openDenvBridge"
          />
        </div>

        <!-- Main-Stage Focus Layer: Office-Side Denv Node Binding Panel -->
        <div
          v-else-if="mainStageMode === 'denv-bridge'"
          class="companion-focus-slot"
          data-testid="companion-denv-bridge-slot"
        >
          <CompanionDenvBridgePanel
            :companions="activeCompanions"
            :live2d-slugs="live2dSlugs"
            @back="returnToChat"
          />
        </div>

        <!-- Default Chat & Dock Workspace -->
        <template v-else>
          <div
            v-show="!isTopicFocusOpen"
            class="companion-pane-slot"
            data-testid="companion-main-thread-slot"
          >
            <CompanionThreadWorkspace
              :companion="selectedCompanion"
              :conversation-id="selectedConversationId"
              :live2d-slugs="live2dSlugs"
              @edit-companion="openProfileStudio($event)"
              @open-profile="openProfileStudio($event)"
              @open-avatar="openBusinessCard"
              @open-denv-bridge="openDenvBridge"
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
              @edit-companion="(id, tab) => openProfileStudio(id, tab)"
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
        </template>
      </div>
    </div>

    <!-- Lightweight Business Card Floating Island (triggered on any companion avatar click) -->
    <CompanionBusinessCardPopover
      :open="businessCardOpen"
      :companion="businessCardCompanion"
      :anchor-rect="businessCardRect"
      :groups="groupConversations"
      :live2d-slugs="live2dSlugs"
      @close="businessCardOpen = false"
      @start-dm="onBusinessCardStartDm"
      @invite-to-group="onBusinessCardInviteToGroup"
      @open-profile="openProfileStudio($event)"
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

.companion-center-body--focus-layer {
  grid-template-columns: minmax(0, 1fr);
}

.companion-pane-slot,
.companion-focus-slot {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
}

.companion-pane-slot > :deep(*),
.companion-focus-slot > :deep(*) {
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.companion-center-body :deep(.companion-thread),
.companion-center-body :deep(.companion-dock),
.companion-center-body :deep(.companion-topic-panel),
.companion-center-body :deep(.companion-profile-studio),
.companion-center-body :deep(.denv-bridge-stage) {
  border-radius: var(--radius-island, 12px);
}

@media (max-width: 1120px) {
  .companion-center-shell:not(.companion-center-shell--collapsed) {
    grid-template-columns: 240px minmax(0, 1fr);
  }

  .companion-center-body:not(.companion-center-body--focus-layer) {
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
