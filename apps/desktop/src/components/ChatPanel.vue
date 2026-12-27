<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import ChatHeader from './ChatHeader.vue'
import ConversationView from './conversation/ConversationView.vue'
import ComposerBar from './ComposerBar.vue'
import WelcomeScreen from './WelcomeScreen.vue'
import PeerOfflineShadowBanner from './peers/PeerOfflineShadowBanner.vue'
import { useChatResponsiveMode } from '@/composables/useElementSize'
import { usePeerDevices } from '@/composables/usePeerDevices'
import { useWorkspaceCanvas } from '@/composables/useWorkspaceCanvas'
import { useWelcomeIntent } from '@/composables/useWelcomeIntent'
import {
  useSessionPartnerBinding,
  type SessionPartnerBinding,
} from '@/composables/useSessionPartnerBinding'
import { openCompanionPopoutWindow } from '@/composables/useCompanionDrawer'
import { useNotifications } from '@/composables/useNotifications'
import { useHostAccess } from '@/lib/hostAccess'
import { companionApi } from '@/lib/companionApi'
import { companions as companionStoreList, refreshCompanionCenter } from '@/lib/companionStore'
import { dispatchInlineSpatialExpand, formatUiActionMessage } from '@/lib/intelligentUiActionBridge'
import { selectionIdentity } from '@/lib/storageScope'
import { usePeerSubmissionReconcile } from '@/lib/peerSubmissionReconcile'
import { homeController } from '@/controllers/HomeController'
import type { ComposerSubmitOptions, SessionSettingsUpdate, SpaceOptionsDto, MessageDto, SessionDto, ProjectDto, OrchestrationSnapshotDto } from '../api'
import { copySpaceOptions, type ComposerSettings } from '@/lib/composerSettings'
import type { PermissionLevel } from '@/types/mode'
import type { ConversationFeed } from '@/composables/useConversationFeed'
import type { ApprovalDto } from '../api'
import type { TurnRunInput } from '@/lib/conversation/turns'
import type { ComposerPetActivityState, ComposerWhisperMessage } from '@/components/composerPet'
import type { ExpandSpatialEvent, UiActionEvent } from '@/lib/intelligentUi'

const EmbeddedSpatialStage = defineAsyncComponent(() => import('@/pages/SpatialPage.vue'))

const props = defineProps<{
  messages: MessageDto[]
  sessions: SessionDto[]
  projects: ProjectDto[]
  currentSession: SessionDto | null
  currentProject: ProjectDto | null
  selectedProjectId: string | null
  modelName: string
  orchestration: OrchestrationSnapshotDto | null
  busy: boolean
  draft: string
  permission: PermissionLevel
  composerSettings?: ComposerSettings
  settingsSaving?: boolean
  settingsError?: string | null
  panelStyle?: Record<string, string>
  panelDataAttrs?: Record<string, string>
  // new: pass runs for insert picker
  runsForComposer?: Array<{ id: string; status: string }>
  /** True while a run can still be cancelled — drives the composer's stop button. */
  canStop?: boolean
  /**
   * The selected session's transcript is still loading. The panel stays docked (with a
   * skeleton) instead of flashing the welcome screen for a session that has history.
   */
  loading?: boolean
  /** True while rendering inside the compact floating PiP window. */
  compactPip?: boolean
  /**
   * The flat feed's inputs (APP-HOME-108): session messages are paired with these runs and
   * the event-sourced feed into turns by ConversationView. Activity, approvals and streaming
   * answers all come from here; ChatPanel derives none of them itself.
   */
  conversation: {
    feed: ConversationFeed
    runs: readonly TurnRunInput[]
    streamingReplies?: Readonly<Record<string, string>>
    approvals?: readonly ApprovalDto[]
    workspaceRoot?: string | null
  }
}>()

const emit = defineEmits<{
  'update:draft': [value: string]
  'update:permission': [value: PermissionLevel]
  'update:settings': [value: SessionSettingsUpdate]
  'send': [payload?: ComposerSubmitOptions]
  'welcome-send': [payload: ComposerSubmitOptions & { content: string }]
  'create-project': []
  'select-project': [id: string | null]
  'edit-message': [payload: { id: string; content: string }]
  'retry-turn': [payload: { id: string; content: string; mode: 'retry' | 'continue' }]
  'stop': []
}>()

const { t } = useI18n()
const { canAccessBackend } = useHostAccess()
const { notify } = useNotifications()
const canvas = useWorkspaceCanvas()
const welcomeIntent = useWelcomeIntent()
const sessionPartner = useSessionPartnerBinding()

const activeSessionPartner = computed<SessionPartnerBinding>(() =>
  sessionPartner.getBindingForSession(props.currentSession?.id ?? null),
)

watch(
  () => props.currentSession?.id ?? null,
  (nextSessionId) => {
    if (nextSessionId) {
      sessionPartner.ensureSessionBound(nextSessionId)
    }
  },
  { immediate: true },
)

function handleSwitchSessionPartner(next: SessionPartnerBinding): void {
  sessionPartner.setBindingForSession(props.currentSession?.id ?? null, next)
}

async function handlePromoteSessionPartner(payload: { name: string; includeMemory: boolean }): Promise<void> {
  const current = activeSessionPartner.value
  const cleanName = payload.name.trim() || current.name
  const summaryParts: string[] = []
  if (payload.includeMemory) {
    if (props.currentProject?.name) summaryParts.push(`Project: ${props.currentProject.name}`)
    if (props.currentSession?.title) summaryParts.push(`Session: ${props.currentSession.title}`)
    const latestAssistant = [...props.messages].reverse().find((m) => m.role === 'assistant' && m.content?.trim())
    if (latestAssistant?.content) {
      summaryParts.push(latestAssistant.content.trim().slice(0, 220))
    }
  }
  const personaPrompt = summaryParts.length > 0
    ? `Promoted from work session partner.\n${summaryParts.join('\n')}`
    : `Promoted from work session partner (${current.avatarKind}:${current.slug}).`

  let createdId: string | null = null
  if (canAccessBackend.value) {
    try {
      const created = await companionApi.createCompanion({
        name: cleanName,
        tagline: props.currentProject?.name
          ? `${props.currentProject.name} · Autonomous`
          : t('whisper.promoteToAutonomous'),
        avatar: current.slug,
        persona_document: personaPrompt,
        role: 'autonomous',
        autonomy: { enabled: true },
      })
      createdId = created.id
      await refreshCompanionCenter().catch(() => {})
    } catch {
      createdId = null
    }
  }

  if (!createdId) {
    createdId = `bot-promoted-${Date.now()}`
    companionStoreList.value = [
      ...companionStoreList.value,
      {
        id: createdId,
        name: cleanName,
        tagline: props.currentProject?.name || t('whisper.promoteToAutonomous'),
        avatar: current.slug,
        role: 'autonomous',
        status: 'active',
        autonomy_enabled: true,
        autonomy_paused: false,
        current_activity: 'idle',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } as never,
    ]
  }

  notify.success(t('whisper.promotedNotice', { name: cleanName }), {
    title: cleanName,
    action: {
      label: t('whisper.openAutonomousWindow'),
      run: () => {
        void openCompanionPopoutWindow({ companionId: createdId })
      },
    },
  })
}

// meeting_model_override 原样透传。此前这里把它读成 `payload.meeting_model`（字符串）
// 再以 `meeting_model` 键 emit，`as never` 压掉了类型错误，HomeController 读
// `meeting_model_override` 于是永远拿到 undefined —— 会话级会议模型覆写一路被丢。
function onComposerSubmit(payload: ComposerSubmitOptions) {
  emit('send', payload)
}

function onWelcomeSubmit(payload: ComposerSubmitOptions & { content: string }) {
  emit('welcome-send', payload)
}

async function onCompanionSubmit(content: string) {
  const trimmed = content.trim()
  if (!trimmed) return
  const targetBot = welcomeIntent.activeCompanion.value
  emit('update:draft', '')
  if (targetBot && canAccessBackend.value) {
    try {
      const dm = await companionApi.ensurePrivateConversation(targetBot.id)
      await companionApi.sendMessage(dm.id, { body: trimmed })
      await openCompanionPopoutWindow({ companionId: targetBot.id })
      return
    } catch (error) {
      notify.error(error, { title: targetBot.name })
    }
  }
  await openCompanionPopoutWindow({ companionId: targetBot?.id ?? null })
}

function handleOpenCompanionWindow() {
  void openCompanionPopoutWindow({
    companionId: welcomeIntent.activeCompanion.value?.id ?? null,
  })
}

// ---- Responsive mode detection for chat area ----
const conversationRef = ref<HTMLElement | null>(null)
const { mode: chatMode } = useChatResponsiveMode(conversationRef)

const {
  activeEndpoint,
  activePeerDevice,
  isActivePeerOfflineReadonly,
  activePeerLastSyncedAt,
  connectDevice,
  clearDeviceLocalCache,
} = usePeerDevices()

const { sessionRecords: uncertainSessionRecords } = usePeerSubmissionReconcile({
  endpoint: () => activeEndpoint.value,
  sessionId: () => props.currentSession?.id ?? null,
})

const shadowReconnecting = ref(false)
const shadowClearingCache = ref(false)

async function handleReconnectShadowPeer(deviceId: string) {
  shadowReconnecting.value = true
  try {
    await connectDevice(deviceId)
    await homeController.refreshProjectsAndSessions().catch(() => {})
    await homeController.loadMessagesAndApprovals().catch(() => {})
  } catch {
    // Error is already captured in usePeerDevices().error
  } finally {
    shadowReconnecting.value = false
  }
}

async function handleClearShadowPeerCache(deviceId: string) {
  shadowClearingCache.value = true
  try {
    await clearDeviceLocalCache(deviceId)
    await homeController.refreshProjectsAndSessions().catch(() => {})
  } catch {
    // Error is already captured in usePeerDevices().error
  } finally {
    shadowClearingCache.value = false
  }
}

// Unified 1D <-> 2D stage state inside ChatPanel:
// When expanded to 2D Canvas, ChatHeader and ComposerBar remain continuously mounted.
const isCanvasExpanded = computed(() => !props.compactPip && canvas.expanded.value)

const resolvedCanvasBoardId = computed<string | null>(() => {
  if (canvas.boardId.value) return canvas.boardId.value
  if (props.currentProject?.id) return `prj:${props.currentProject.id}`
  if (props.currentSession?.id) return selectionIdentity(props.currentSession.id).id
  return null
})

const hero = computed(
  () =>
    !isCanvasExpanded.value
    && props.messages.length === 0
    && uncertainSessionRecords.value.length === 0
    && !props.loading,
)

// ---- Session Partner Pet & Inline Whisper Bubble state ----
const whisperOpen = ref(false)
const whisperSending = ref(false)
const whisperMessages = ref<ComposerWhisperMessage[]>([])

const pendingApprovalCount = computed(() =>
  (props.conversation.approvals ?? []).filter((item) => item.status === 'pending').length,
)

const petActivityState = computed<ComposerPetActivityState>(() => {
  if (pendingApprovalCount.value > 0) return 'approval'
  if (props.busy || props.canStop || homeController.working.value) return 'working'
  return 'idle'
})

const petStatusHint = computed<string | null>(() => {
  if (pendingApprovalCount.value > 0) {
    return t('whisper.statusApproval', { count: pendingApprovalCount.value })
  }
  if (props.busy || props.canStop || homeController.working.value) {
    return t('whisper.statusWorking')
  }
  return null
})

const leapingToCanvas = computed(() =>
  isCanvasExpanded.value
  && (canvas.petOnCanvas.value || props.busy || Boolean(props.canStop) || homeController.working.value),
)

async function handleWhisperSend(text: string) {
  const trimmed = text.trim()
  if (!trimmed || whisperSending.value) return
  const userMsg: ComposerWhisperMessage = {
    id: `w-user-${Date.now()}`,
    role: 'user',
    content: trimmed,
    createdAt: Date.now(),
  }
  whisperMessages.value = [...whisperMessages.value, userMsg]
  whisperSending.value = true
  try {
    const bot = welcomeIntent.activeCompanion.value
    if (bot && canAccessBackend.value) {
      const dm = await companionApi.ensurePrivateConversation(bot.id)
      await companionApi.sendMessage(dm.id, { body: trimmed })
      const latest = await companionApi.listMessages(dm.id, undefined, 10)
      const latestReply = [...latest].reverse().find((m) => m.author_kind === 'companion' && m.body?.trim())
      if (latestReply) {
        whisperMessages.value = [
          ...whisperMessages.value,
          {
            id: latestReply.id,
            role: 'assistant',
            content: latestReply.body,
            createdAt: latestReply.created_at ?? Date.now(),
          },
        ]
        return
      }
    }
    const contextLabel = props.currentSession?.title || props.currentProject?.name || t('workspaceAxis.freeWorkspace')
    whisperMessages.value = [
      ...whisperMessages.value,
      {
        id: `w-reply-${Date.now()}`,
        role: 'assistant',
        content: t('whisper.localReply', { context: contextLabel }),
        createdAt: Date.now(),
      },
    ]
  } catch {
    const contextLabel = props.currentSession?.title || props.currentProject?.name || t('workspaceAxis.freeWorkspace')
    whisperMessages.value = [
      ...whisperMessages.value,
      {
        id: `w-fallback-${Date.now()}`,
        role: 'assistant',
        content: t('whisper.localReply', { context: contextLabel }),
        createdAt: Date.now(),
      },
    ]
  } finally {
    whisperSending.value = false
  }
}

function handleWhisperUiAction(event: UiActionEvent) {
  const formatted = formatUiActionMessage(event)
  void handleWhisperSend(formatted)
}

function handleWhisperExpandSpatial(event: ExpandSpatialEvent) {
  whisperOpen.value = false
  dispatchInlineSpatialExpand(event)
}

function onOpenWhisperEvent(event: Event) {
  const detail = (event as CustomEvent<{ open?: boolean; messages?: ComposerWhisperMessage[] }>).detail
  if (Array.isArray(detail?.messages)) {
    whisperMessages.value = [...detail.messages]
  }
  whisperOpen.value = typeof detail?.open === 'boolean' ? detail.open : true
}

onMounted(() => {
  window.addEventListener('tinadec:open-session-whisper', onOpenWhisperEvent)
  void sessionPartner.refreshCatalog()
})

onUnmounted(() => {
  window.removeEventListener('tinadec:open-session-whisper', onOpenWhisperEvent)
})

const modeVersionId = ref<string | null>(null)
const spaceOptions = ref<SpaceOptionsDto | null>(null)
function selectModePreset(payload: { mode_version_id: string | null; space_options: SpaceOptionsDto }) {
  const nextSpace = copySpaceOptions(payload.space_options)
  modeVersionId.value = payload.mode_version_id
  spaceOptions.value = nextSpace
  emit('update:settings', payload.mode_version_id
    ? { mode_version_id: payload.mode_version_id, space_options: copySpaceOptions(nextSpace) }
    : { clear_mode_version: true, space_options: copySpaceOptions(nextSpace) })
}
function updateSpaceOptions(value: SpaceOptionsDto) {
  const nextSpace = copySpaceOptions(value)
  spaceOptions.value = nextSpace
  emit('update:settings', { space_options: copySpaceOptions(nextSpace) })
}
watch(
  () => [props.currentSession?.id, props.currentSession?.mode_version_id, props.currentSession?.space_options] as const,
  () => {
    modeVersionId.value = props.currentSession?.mode_version_id ?? null
    spaceOptions.value = props.currentSession?.space_options ? copySpaceOptions(props.currentSession.space_options) : null
  },
  { immediate: true },
)

const conversationClass = computed(() => ({
  'chat-narrow': props.compactPip ? true : (chatMode.value === 'narrow' || chatMode.value === 'ultra'),
  'chat-ultra': props.compactPip ? false : chatMode.value === 'ultra',
  'composer-hero': hero.value,
  'is-canvas-mode': isCanvasExpanded.value,
}))

// Immersive dock: the composer box is one persistent element. When the first
// message flips the panel between hero (centered) and docked (bottom), FLIP it
// from its previous position so it visibly sinks/rises instead of being
// swapped for a differently-styled box. Transform goes on the box itself —
// never on an ancestor of the backdrop-filtered surface.
watch(hero, async () => {
  const container = conversationRef.value
  const before = container?.querySelector<HTMLElement>('.composer-box')
  const from = before?.getBoundingClientRect()
  await nextTick()
  if (!from || !from.width || !from.height) return
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const after = container?.querySelector<HTMLElement>('.composer-box')
  if (!after || typeof after.animate !== 'function') return
  const to = after.getBoundingClientRect()
  if (!to.width || !to.height) return
  const dy = from.top - to.top
  if (Math.abs(dy) < 1) return
  after.animate(
    [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0px)' }],
    { duration: 350, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
  )
})
</script>

<template>
  <section ref="conversationRef" class="conversation" :class="conversationClass">
    <PeerOfflineShadowBanner
      v-if="activeEndpoint.kind === 'peer' && isActivePeerOfflineReadonly && !compactPip"
      :device-id="activeEndpoint.deviceId"
      :device-name="activePeerDevice?.display_name ?? activeEndpoint.deviceId"
      :state="activePeerDevice?.last_state ?? 'disconnected'"
      :last-synced-at="activePeerLastSyncedAt"
      :reconnecting="shadowReconnecting"
      :clearing-cache="shadowClearingCache"
      @reconnect="handleReconnectShadowPeer"
      @clear-cache="handleClearShadowPeerCache"
    />

    <!-- Persistent ChatHeader stays rock-steady across BOTH 1D Stream & 2D Canvas -->
    <ChatHeader v-if="!hero" :current-session="currentSession" />

    <!-- Unified Stage Body: Welcome Launchpad OR 1D Stream OR In-Place 2D Canvas -->
    <Transition name="chat-panel">
      <WelcomeScreen
        v-if="hero"
        key="welcome"
        :projects="projects"
        :selected-project-id="selectedProjectId"
        :session-id="currentSession?.id ?? null"
        @select-project="emit('select-project', $event)"
        @create-project="emit('create-project')"
      />

      <div
        v-else-if="isCanvasExpanded"
        key="canvas-active"
        class="chat-canvas-stage"
        data-testid="home-spatial-stage"
      >
        <EmbeddedSpatialStage
          embedded
          hide-composer
          hide-top-bar
          :board-id="resolvedCanvasBoardId"
          :focus-object-id="canvas.focusObjectId.value"
          @collapse-canvas="canvas.collapse()"
        />
      </div>

      <div
        v-else
        key="chat-active"
        class="chat-active-panel"
        style="background: transparent !important; border: none !important; box-shadow: none !important;"
      >
        <ConversationView
          :session-id="currentSession?.id ?? null"
          :messages="messages"
          :runs="conversation.runs"
          :feed="conversation.feed"
          :streaming-replies="conversation.streamingReplies"
          :approvals="conversation.approvals"
          :workspace-root="conversation.workspaceRoot"
          :space-options="composerSettings ? composerSettings.space_options : spaceOptions"
          :loading="loading"
          @edit="emit('edit-message', $event)"
          @retry="emit('retry-turn', $event)"
        />
      </div>
    </Transition>

    <!-- THE ONE Persistent ComposerBar: NEVER remounts across Welcome <-> 1D Stream <-> 2D Canvas!
         In 2D Canvas mode it floats cleanly at bottom-center with full toolbar + leaping pet. -->
    <div class="composer-dock-layer" :class="{ 'is-canvas-floating': isCanvasExpanded }">
      <ComposerBar
        :hero="hero"
        :busy="busy"
        :can-stop="canStop"
        :model-value="draft"
        :permission="permission"
        :projects="projects"
        :selected-project-id="selectedProjectId"
        :session-id="currentSession?.id ?? null"
        :mode-version-id="composerSettings ? composerSettings.mode_version_id : modeVersionId"
        :meeting-model-override="composerSettings ? composerSettings.meeting_model_override : currentSession?.meeting_model_override ?? null"
        :space-options="composerSettings ? composerSettings.space_options : spaceOptions"
        :settings-saving="settingsSaving"
        :settings-error="settingsError"
        :runs="runsForComposer"
        :panel-style="panelStyle"
        :panel-data-attrs="panelDataAttrs"
        :welcome-intent="hero ? welcomeIntent.mode.value : 'project'"
        :active-companion="welcomeIntent.activeCompanion.value"
        :pet-enabled="!compactPip"
        :pet-name="activeSessionPartner.name || t('whisper.partnerName')"
        :pet-avatar-kind="activeSessionPartner.avatarKind"
        :pet-avatar-src="activeSessionPartner.avatarSrc ?? null"
        :pet-slug="activeSessionPartner.slug"
        :pet-live2d-entry-model-json="activeSessionPartner.entryModelJson ?? null"
        :pet-activity-state="petActivityState"

        :pet-status-hint="petStatusHint"
        :leaping-to-canvas="leapingToCanvas"
        :whisper-open="whisperOpen"
        :whisper-messages="whisperMessages"
        :whisper-sending="whisperSending"
        @update:model-value="emit('update:draft', $event)"
        @update:permission="emit('update:permission', $event)"
        @select-mode="selectModePreset"
        @update:space-options="updateSpaceOptions"
        @update:meeting-model-override="emit('update:settings', $event ? { meeting_model_override: $event } : { clear_meeting_model_override: true })"
        @welcome-submit="onWelcomeSubmit"
        @companion-submit="onCompanionSubmit"
        @upgrade-to-project="welcomeIntent.setMode('project')"
        @open-companion-window="handleOpenCompanionWindow"
        @toggle-whisper="whisperOpen = !whisperOpen"
        @close-whisper="whisperOpen = false"
        @whisper-send="handleWhisperSend"
        @whisper-ui-action="handleWhisperUiAction"
        @whisper-expand-spatial="handleWhisperExpandSpatial"
        @switch-partner="handleSwitchSessionPartner"
        @promote-partner="handlePromoteSessionPartner"
        @submit="onComposerSubmit"
        @stop="emit('stop')"
        @create-project="emit('create-project')"
        @select-project="emit('select-project', $event)"
      />
    </div>
  </section>
</template>

<style scoped>
.conversation.is-canvas-mode {
  position: relative;
}

.chat-canvas-stage {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  width: 100%;
  overflow: hidden;
  background: var(--bg-canvas, var(--bg-primary));
}

.composer-dock-layer {
  width: 100%;
  flex-shrink: 0;
  z-index: 20;
  overflow: visible;
}

.composer-dock-layer.is-canvas-floating {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding-bottom: 4px;
  pointer-events: none;
}

.composer-dock-layer.is-canvas-floating :deep(.composer) {
  pointer-events: auto;
}

.composer-dock-layer.is-canvas-floating :deep(.composer-box) {
  box-shadow: 0 12px 34px rgba(15, 23, 42, 0.16), var(--shadow-card-subtle);
}
</style>
