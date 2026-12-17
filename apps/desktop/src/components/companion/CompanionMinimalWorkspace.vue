<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowUp,
  ArrowUpRight,
  Briefcase,
  CalendarClock,
  Check,
  FolderOpen,
  Loader2,
  Minimize2,
  PanelRight,
  Pause,
  Play,
  Plus,
  Radio,
  Sparkles,
  Users,
  X,
} from '@lucide/vue'
import { api, type ProjectDto } from '@/api'
import AppHeader from '@/components/AppHeader.vue'
import BrandLogo from '@/components/BrandLogo.vue'
import CompanionAvatar from '@/components/companion/CompanionAvatar.vue'
import CompanionSchedulePlanTodoPanel from '@/components/companion/CompanionSchedulePlanTodoPanel.vue'
import CompanionStage from '@/components/pets/CompanionStage.vue'
import PixelPetSprite from '@/components/composerPet/PixelPetSprite.vue'
import { IntelligentUiStream } from '@/components/intelligentUi'
import { usePanelStyles } from '@/composables/usePanelStyles'
import { usePlatform } from '@/composables/usePlatform'
import {
  useSessionPartnerBinding,
  type SessionPartnerBinding,
  type SessionPartnerOption,
} from '@/composables/useSessionPartnerBinding'
import { dispatchInlineSpatialExpand, formatUiActionMessage } from '@/lib/intelligentUiActionBridge'
import type { ExpandSpatialEvent, UiActionEvent } from '@/lib/intelligentUi'
import {
  companionApi,
  subscribeCompanionEventRelay,
  type CompanionAvatar as CompanionAvatarAsset,
  type CompanionConnectionOverview,
  type CompanionConversation,
  type CompanionMessage,
  type CompanionSummary,
} from '@/lib/companionApi'
import {
  activeCompanions,
  companions as companionStoreList,
  dismissProposalNotice,
  groupConversations,
  liveProposals,
  mainCompanion,
  refreshCompanionCenter,
  selectedCompanion,
  selectedCompanionId,
  selectedConversationId,
  selectCompanion,
  selectConversation,
  useCompanionCenter,
} from '@/lib/companionStore'
import { formatClock } from '@/lib/conversation/format'
import { useHostAccess } from '@/lib/hostAccess'
import type { PetState } from '@/pets/petRuntime'

const props = withDefaults(defineProps<{
  initialCompanionId?: string | null
  speaking?: boolean
  emotion?: string | null
  stageState?: PetState
  showBackToCompact?: boolean
}>(), {
  initialCompanionId: null,
  speaking: false,
  emotion: null,
  stageState: 'idle',
  showBackToCompact: false,
})

const emit = defineEmits<{
  'back-compact': []
  'open-main-session': [sessionId: string]
}>()

const { t, locale } = useI18n()
const { canAccessBackend } = useHostAccess()
const { isElectronMac } = usePlatform()
const { getPanelStyle, getPanelDataAttributes } = usePanelStyles()
const sessionPartner = useSessionPartnerBinding()
useCompanionCenter()

const panelStyle = computed(() => getPanelStyle())
const panelDataAttrs = computed(() => getPanelDataAttributes())

type RightCardTab = 'stage' | 'dispatched' | 'schedules' | 'channels'

const infoDrawerOpen = ref(false)
const rightTab = ref<RightCardTab>('stage')

// Smooth draggable card-width resizing (persisted cleanly per user, double-click resets)
const NAV_WIDTH_KEY = 'tinadec.companionDesk.navWidth.v1'
const RIGHT_WIDTH_KEY = 'tinadec.companionDesk.rightWidth.v1'
const DEFAULT_NAV_WIDTH = 244
const DEFAULT_RIGHT_WIDTH = 312

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  if (typeof window === 'undefined' || !window.localStorage) return fallback
  try {
    const parsed = Number.parseInt(window.localStorage.getItem(key) ?? '', 10)
    if (Number.isFinite(parsed)) return Math.max(min, Math.min(max, parsed))
  } catch { /* ignore */ }
  return fallback
}

function writeStoredWidth(key: string, value: number): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(key, String(Math.round(value)))
  } catch { /* ignore */ }
}

const navCardWidth = ref(readStoredWidth(NAV_WIDTH_KEY, DEFAULT_NAV_WIDTH, 180, 420))
const rightCardWidth = ref(readStoredWidth(RIGHT_WIDTH_KEY, DEFAULT_RIGHT_WIDTH, 240, 480))
const activeResizePane = ref<'nav' | 'right' | null>(null)
let cardResizeSession: { pane: 'nav' | 'right'; startX: number; startWidth: number } | null = null

function startCardResize(pane: 'nav' | 'right', event: PointerEvent): void {
  if (event.button !== 0) return
  event.preventDefault()
  activeResizePane.value = pane
  cardResizeSession = {
    pane,
    startX: event.clientX,
    startWidth: pane === 'nav' ? navCardWidth.value : rightCardWidth.value,
  }
  window.addEventListener('pointermove', onCardResizeMove)
  window.addEventListener('pointerup', onCardResizeEnd)
  window.addEventListener('pointercancel', onCardResizeEnd)
}

function onCardResizeMove(event: PointerEvent): void {
  if (!cardResizeSession) return
  const dx = event.clientX - cardResizeSession.startX
  if (cardResizeSession.pane === 'nav') {
    navCardWidth.value = Math.max(180, Math.min(420, Math.round(cardResizeSession.startWidth + dx)))
  } else {
    rightCardWidth.value = Math.max(240, Math.min(480, Math.round(cardResizeSession.startWidth - dx)))
  }
}

function onCardResizeEnd(): void {
  if (!cardResizeSession) return
  if (cardResizeSession.pane === 'nav') {
    writeStoredWidth(NAV_WIDTH_KEY, navCardWidth.value)
  } else {
    writeStoredWidth(RIGHT_WIDTH_KEY, rightCardWidth.value)
  }
  cardResizeSession = null
  activeResizePane.value = null
  window.removeEventListener('pointermove', onCardResizeMove)
  window.removeEventListener('pointerup', onCardResizeEnd)
  window.removeEventListener('pointercancel', onCardResizeEnd)
}

function resetCardWidth(pane: 'nav' | 'right'): void {
  if (pane === 'nav') {
    navCardWidth.value = DEFAULT_NAV_WIDTH
    writeStoredWidth(NAV_WIDTH_KEY, DEFAULT_NAV_WIDTH)
  } else {
    rightCardWidth.value = DEFAULT_RIGHT_WIDTH
    writeStoredWidth(RIGHT_WIDTH_KEY, DEFAULT_RIGHT_WIDTH)
  }
}
const live2dAvatars = ref<CompanionAvatarAsset[]>([])
const connections = ref<CompanionConnectionOverview[]>([])
const projects = ref<ProjectDto[]>([])
const messages = ref<CompanionMessage[]>([])
const activeConversationId = ref<string | null>(null)
const loadingMessages = ref(false)
const sending = ref(false)
const draft = ref('')
const loadError = ref('')
const actionNotice = ref('')
const streamEl = ref<HTMLElement | null>(null)
let unsubscribeRelay: (() => void) | undefined

// Lightweight inline "Dispatch Work Session" drawer (Autonomous Companion -> Session Partner)
const dispatchOpen = ref(false)
const dispatchTask = ref('')
const dispatchProjectId = ref<string>('')
const dispatchPartner = ref<SessionPartnerBinding>({ ...sessionPartner.draftBinding.value })
const dispatching = ref(false)

// Lightweight inline "New Autonomous Companion" creator
const createOpen = ref(false)
const createName = ref('')
const createTagline = ref('')
const creatingCompanion = ref(false)

const live2dSlugs = computed(() => live2dAvatars.value.map((item) => item.id))

type MinimalListEntry =
  | {
      key: string
      kind: 'bot'
      id: string
      name: string
      preview: string
      status: 'idle' | 'running' | 'pending'
      bot: CompanionSummary
    }
  | {
      key: string
      kind: 'group'
      id: string
      name: string
      preview: string
      status: 'idle' | 'running' | 'pending'
      group: CompanionConversation
    }

function companionDotStatus(bot: CompanionSummary): 'idle' | 'running' | 'pending' {
  const hasPending = liveProposals.value.some(
    (p) => p.companionId === bot.id && p.status === 'proposed',
  )
  if (hasPending) return 'pending'
  if (bot.current_activity && bot.current_activity !== 'idle' && bot.current_activity !== 'paused') {
    return 'running'
  }
  return 'idle'
}

const listEntries = computed<MinimalListEntry[]>(() => {
  const bots: MinimalListEntry[] = activeCompanions.value.map((bot) => ({
    key: `bot:${bot.id}`,
    kind: 'bot',
    id: bot.id,
    name: bot.name,
    preview: bot.tagline?.trim() || t('workspaceAxis.companionMinimalFallbackPreview'),
    status: companionDotStatus(bot),
    bot,
  }))

  const groups: MinimalListEntry[] = groupConversations.value.map((group) => ({
    key: `group:${group.id}`,
    kind: 'group',
    id: group.id,
    name: group.title?.trim() || t('workspaceAxis.companionMinimalGroupDefault'),
    preview: group.members
      .filter((m) => m.member_kind === 'companion')
      .map((m) => m.display_name)
      .join(', '),
    status: 'idle',
    group,
  }))

  return [...bots, ...groups]
})

const activeGroup = computed<CompanionConversation | null>(() =>
  selectedConversationId.value
    ? groupConversations.value.find((g) => g.id === selectedConversationId.value) ?? null
    : null,
)

const currentCompanion = computed(() =>
  selectedCompanion.value ?? mainCompanion.value ?? activeCompanions.value[0] ?? null,
)

const headerName = computed(() =>
  activeGroup.value?.title?.trim()
    || currentCompanion.value?.name
    || t('workspaceAxis.companionMinimalTitle'),
)

const headerStatus = computed<'idle' | 'running' | 'pending'>(() => {
  if (activeGroup.value) return 'idle'
  return currentCompanion.value ? companionDotStatus(currentCompanion.value) : 'idle'
})

const headerStatusLabel = computed(() => {
  if (headerStatus.value === 'running') return t('workspaceAxis.statusRunning')
  if (headerStatus.value === 'pending') return t('workspaceAxis.statusPending')
  return t('workspaceAxis.statusIdle')
})

const relevantProposals = computed(() => {
  const botId = currentCompanion.value?.id
  return liveProposals.value.filter(
    (item) => item.status === 'proposed' && (!botId || item.companionId === botId),
  )
})

const companionDispatchedSessions = computed(() => {
  const botId = currentCompanion.value?.id
  if (!botId) return sessionPartner.dispatchedWorkSessions.value
  return sessionPartner.dispatchedWorkSessions.value.filter(
    (item) => !item.companionId || item.companionId === botId,
  )
})

const connectedChannelsCount = computed(() =>
  connections.value.filter((item) => item.runtime_status === 'connected').length,
)

const stagePetSlug = computed<string | null>(() => {
  const avatar = currentCompanion.value?.avatar?.trim() ?? ''
  if (avatar && live2dSlugs.value.includes(avatar)) return avatar
  return live2dSlugs.value[0] ?? null
})

const dispatchPartnerChoices = computed<SessionPartnerOption[]>(() => [
  ...sessionPartner.petOptions.value.slice(0, 3),
  ...sessionPartner.live2dOptions.value.slice(0, 1),
  ...sessionPartner.avatarOptions.value.slice(0, 2),
])

function openRightCard(tab: RightCardTab): void {
  if (infoDrawerOpen.value && rightTab.value === tab) {
    infoDrawerOpen.value = false
    return
  }
  rightTab.value = tab
  infoDrawerOpen.value = true
}

function toggleRightCard(): void {
  infoDrawerOpen.value = !infoDrawerOpen.value
}

function isEntryActive(entry: MinimalListEntry): boolean {
  if (entry.kind === 'group') return selectedConversationId.value === entry.id
  return !selectedConversationId.value && currentCompanion.value?.id === entry.id
}

function handleSelectEntry(entry: MinimalListEntry): void {
  if (entry.kind === 'group') {
    selectConversation(entry.id)
  } else {
    selectConversation(null)
    selectCompanion(entry.id)
  }
}

async function scrollStreamToBottom(): Promise<void> {
  await nextTick()
  if (streamEl.value) {
    streamEl.value.scrollTop = streamEl.value.scrollHeight
  }
}

async function loadConversationMessages(): Promise<void> {
  if (!canAccessBackend.value) return
  loadingMessages.value = true
  loadError.value = ''
  try {
    if (activeGroup.value) {
      activeConversationId.value = activeGroup.value.id
      messages.value = await companionApi.listMessages(activeGroup.value.id, undefined, 80)
      await scrollStreamToBottom()
      return
    }
    const bot = currentCompanion.value
    if (!bot) {
      activeConversationId.value = null
      messages.value = []
      return
    }
    const dm = await companionApi.ensurePrivateConversation(bot.id)
    activeConversationId.value = dm.id
    messages.value = await companionApi.listMessages(dm.id, undefined, 80)
    await scrollStreamToBottom()
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error)
  } finally {
    loadingMessages.value = false
  }
}

async function sendText(body: string): Promise<void> {
  const trimmed = body.trim()
  if (!trimmed || sending.value) return
  sending.value = true
  actionNotice.value = ''
  try {
    let convId = activeConversationId.value
    if (!convId && currentCompanion.value && canAccessBackend.value) {
      const dm = await companionApi.ensurePrivateConversation(currentCompanion.value.id)
      convId = dm.id
      activeConversationId.value = convId
    }
    if (!convId) {
      messages.value = [
        ...messages.value,
        {
          id: `local-${Date.now()}`,
          conversation_id: 'local',
          author_kind: 'user',
          body: trimmed,
          created_at: new Date().toISOString(),
        } as CompanionMessage,
      ]
      await scrollStreamToBottom()
      return
    }
    await companionApi.sendMessage(convId, { body: trimmed })
    messages.value = await companionApi.listMessages(convId, undefined, 80)
    await scrollStreamToBottom()
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error)
  } finally {
    sending.value = false
  }
}

async function handleSend(): Promise<void> {
  const text = draft.value.trim()
  if (!text || sending.value) return
  draft.value = ''
  await sendText(text)
}

function handleComposerKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void handleSend()
  }
}

function handleUiAction(event: UiActionEvent): void {
  const message = formatUiActionMessage(event)
  void sendText(message)
}

function handleExpandSpatial(event: ExpandSpatialEvent): void {
  dispatchInlineSpatialExpand(event)
}

async function handleProposalAction(proposalId: string, decision: 'approve' | 'dismiss'): Promise<void> {
  const proposal = relevantProposals.value.find((item) => item.proposalId === proposalId)
  dismissProposalNotice(proposalId)
  actionNotice.value = decision === 'approve'
    ? t('workspaceAxis.proposalApprovedNotice')
    : t('workspaceAxis.proposalDismissedNotice')
  if (proposal && activeConversationId.value && canAccessBackend.value) {
    const formatted = formatUiActionMessage({
      type: 'ui.action',
      specId: 'proposal-inline',
      componentId: proposal.proposalId,
      actionId: decision === 'approve' ? 'approve_proposal' : 'dismiss_proposal',
      payload: {
        proposal_id: proposal.proposalId,
        action: proposal.action,
      },
      timestamp: Date.now(),
    })
    await companionApi.sendMessage(activeConversationId.value, { body: formatted }).catch(() => {})
  }
}

async function toggleAutonomyPause(): Promise<void> {
  const bot = currentCompanion.value
  if (!bot || !canAccessBackend.value) return
  try {
    const detail = await companionApi.getCompanion(bot.id)
    await companionApi.patchCompanion(bot.id, detail.revision, {
      autonomy: { paused: !bot.autonomy_paused },
    })
    await refreshCompanionCenter()
  } catch {
    // ignore transient offline error
  }
}

function pickDispatchPartner(option: SessionPartnerOption): void {
  dispatchPartner.value = {
    avatarKind: option.avatarKind,
    slug: option.slug,
    name: option.name,
    avatarSrc: option.avatarSrc ?? null,
    dispatchedByCompanionId: currentCompanion.value?.id ?? null,
  }
}

async function handleDispatchWorkSession(): Promise<void> {
  const brief = dispatchTask.value.trim()
  if (!brief || dispatching.value) return
  dispatching.value = true
  try {
    const chosenProject = projects.value.find((p) => p.id === dispatchProjectId.value) ?? null
    const projectId = chosenProject?.id ?? null
    const projectName = chosenProject?.name ?? t('workspaceAxis.freeWorkspace')
    const bot = currentCompanion.value
    const partnerBinding: SessionPartnerBinding = {
      ...dispatchPartner.value,
      dispatchedByCompanionId: bot?.id ?? null,
    }

    let createdSessionId: string | null = null
    if (canAccessBackend.value) {
      try {
        const created = await api.createSession(projectId, brief.slice(0, 72))
        createdSessionId = created.id
      } catch {
        createdSessionId = null
      }
    }

    sessionPartner.recordDispatchedWorkSession({
      sessionId: createdSessionId,
      companionId: bot?.id ?? '',
      companionName: bot?.name ?? t('workspaceAxis.companionMinimalTitle'),
      projectId,
      projectName,
      title: brief,
      partner: partnerBinding,
      status: 'running',
    })

    dispatchTask.value = ''
    dispatchOpen.value = false
    actionNotice.value = t('companionDesk.dispatchedNotice', { project: projectName })
  } finally {
    dispatching.value = false
  }
}

async function handleCreateCompanion(): Promise<void> {
  const cleanName = createName.value.trim()
  if (!cleanName || creatingCompanion.value) return
  creatingCompanion.value = true
  try {
    let createdId: string | null = null
    if (canAccessBackend.value) {
      try {
        const created = await companionApi.createCompanion({
          name: cleanName,
          tagline: createTagline.value.trim() || null,
          avatar: 'vector:ghost:indigo',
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
      createdId = `bot-${Date.now()}`
      companionStoreList.value = [
        ...companionStoreList.value,
        {
          id: createdId,
          name: cleanName,
          tagline: createTagline.value.trim() || t('workspaceAxis.companionMinimalFallbackPreview'),
          avatar: 'vector:ghost:indigo',
          role: 'autonomous',
          status: 'active',
          autonomy_enabled: true,
          autonomy_paused: false,
          current_activity: 'idle',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        } as CompanionSummary,
      ]
    }
    selectConversation(null)
    selectCompanion(createdId)
    createName.value = ''
    createTagline.value = ''
    createOpen.value = false
  } finally {
    creatingCompanion.value = false
  }
}

function handleOpenDispatchedInMain(sessionId: string | null): void {
  if (sessionId) {
    emit('open-main-session', sessionId)
    return
  }
  const host = (window as unknown as { tinadec?: { companion?: { openMainSurface?: (p: Record<string, unknown>) => Promise<unknown> } } }).tinadec?.companion
  void host?.openMainSurface?.({ target: 'session' })
}

async function loadWorkspaceMeta(): Promise<void> {
  if (!canAccessBackend.value) return
  const [avatarsRes, connRes, projectsRes] = await Promise.allSettled([
    companionApi.listCompanionAvatars(),
    companionApi.listConnectionsOverview(),
    api.listProjects({ lifecycleStatus: 'active' }),
  ])
  if (avatarsRes.status === 'fulfilled') live2dAvatars.value = avatarsRes.value
  if (connRes.status === 'fulfilled') connections.value = connRes.value
  if (projectsRes.status === 'fulfilled' && Array.isArray(projectsRes.value)) {
    projects.value = projectsRes.value
    if (!dispatchProjectId.value && projects.value[0]) {
      dispatchProjectId.value = projects.value[0].id
    }
  }
}

watch(
  () => props.initialCompanionId,
  (id) => {
    if (id) {
      selectConversation(null)
      selectCompanion(id)
    }
  },
  { immediate: true },
)

watch(
  [() => currentCompanion.value?.id, () => activeGroup.value?.id],
  () => {
    void loadConversationMessages()
  },
  { immediate: true },
)

onMounted(() => {
  void sessionPartner.refreshCatalog()
  void loadWorkspaceMeta()
  unsubscribeRelay = subscribeCompanionEventRelay((event) => {
    if (event.type === 'companion.delta' || event.type === 'companion.run' || event.type === 'companion.activity') {
      void loadConversationMessages()
    }
  })
})

onBeforeUnmount(() => {
  unsubscribeRelay?.()
  window.removeEventListener('pointermove', onCardResizeMove)
  window.removeEventListener('pointerup', onCardResizeEnd)
  window.removeEventListener('pointercancel', onCardResizeEnd)
})
</script>

<template>
  <!-- Frameless Tinadec Floating Material Card Autonomous Companion Workspace:
       Custom AppHeader window controls + 3 rounded floating cards (QBot Nav | Grok Bot Stage | Expandable Live Desk). -->
  <div
    class="companion-desk-shell"
    :class="{ 'is-macos': isElectronMac }"
    v-bind="panelDataAttrs"
    data-testid="companion-minimal-workspace"
  >
    <!-- Frameless custom window topbar: inset drag zone keeps outer 5px top edge natively resizable on Windows -->
    <div class="companion-desk-topbar">
      <div class="companion-desk-drag-zone" aria-hidden="true" />
      <div class="companion-desk-topbar-brand">
        <BrandLogo :size="13" class="desk-brand-logo" />
        <span>{{ t('companionDesk.title') }}</span>
      </div>
      <AppHeader :show-search="false" class="companion-desk-header" />
    </div>

    <!-- Floating Material Card Deck (8px gutters with smooth drag-resize splitters) -->
    <div class="companion-card-deck" :class="{ 'is-resizing': activeResizePane !== null }">
      <!-- CARD 1: Left Navigation Card (QBot structured clarity × Tinadec quiet rows) -->
      <aside
        class="desk-card desk-nav-card"
        :style="[panelStyle, { width: `${navCardWidth}px` }]"
        v-bind="panelDataAttrs"
        data-testid="companion-minimal-list"
      >
        <div class="desk-nav-head" :class="{ 'is-macos-spacer': isElectronMac }">
          <span class="desk-nav-title">{{ t('welcomeLaunchpad.sectionCompanions') }}</span>
          <button
            type="button"
            class="desk-icon-btn"
            :title="t('companionDesk.newCompanion')"
            :aria-label="t('companionDesk.newCompanion')"
            data-testid="companion-create-toggle"
            @click="createOpen = !createOpen"
          >
            <Plus :size="14" />
          </button>
        </div>

        <!-- Inline Quick Create Companion Form -->
        <form
          v-if="createOpen"
          class="desk-inline-create"
          data-testid="companion-create-form"
          @submit.prevent="handleCreateCompanion"
        >
          <input
            v-model="createName"
            type="text"
            class="desk-mini-input"
            :placeholder="t('companionDesk.newCompanion')"
            required
          />
          <input
            v-model="createTagline"
            type="text"
            class="desk-mini-input"
            :placeholder="t('workspaceAxis.companionMinimalFallbackPreview')"
          />
          <div class="desk-inline-create-actions">
            <button type="button" class="desk-mini-btn" @click="createOpen = false">
              {{ t('common.cancel') }}
            </button>
            <button type="submit" class="desk-mini-btn is-primary" :disabled="!createName.trim() || creatingCompanion">
              {{ t('companionDesk.newCompanion') }}
            </button>
          </div>
        </form>

        <!-- Primary Companions & Groups List -->
        <div class="desk-nav-scroll">
          <button
            v-for="entry in listEntries"
            :key="entry.key"
            type="button"
            class="desk-nav-item"
            :class="{ 'is-active': isEntryActive(entry) }"
            data-testid="companion-minimal-item"
            @click="handleSelectEntry(entry)"
          >
            <span class="desk-nav-avatar">
              <CompanionAvatar
                v-if="entry.kind === 'bot'"
                :companion="entry.bot"
                :size="28"
              />
              <span v-else class="desk-group-avatar">
                <Users :size="13" aria-hidden="true" />
              </span>
            </span>

            <span class="desk-nav-copy">
              <span class="desk-nav-name">{{ entry.name }}</span>
              <span class="desk-nav-preview">{{ entry.preview }}</span>
            </span>

            <span
              class="desk-status-dot"
              :class="`is-${entry.status}`"
              :data-status="entry.status"
              data-testid="companion-status-dot"
              aria-hidden="true"
            />
          </button>
        </div>

        <!-- QBot-style Quiet Utility Dock (Schedules / Channels / Dispatched) -->
        <div class="desk-nav-footer">
          <button
            type="button"
            class="desk-util-row"
            :class="{ 'is-active': infoDrawerOpen && rightTab === 'dispatched' }"
            data-testid="companion-nav-dispatched"
            @click="openRightCard('dispatched')"
          >
            <Briefcase :size="14" class="desk-util-icon" />
            <span class="desk-util-label">{{ t('companionDesk.navDispatched') }}</span>
            <span v-if="companionDispatchedSessions.length > 0" class="desk-util-count">
              {{ companionDispatchedSessions.length }}
            </span>
          </button>

          <button
            type="button"
            class="desk-util-row"
            :class="{ 'is-active': infoDrawerOpen && rightTab === 'schedules' }"
            data-testid="companion-nav-schedules"
            @click="openRightCard('schedules')"
          >
            <CalendarClock :size="14" class="desk-util-icon" />
            <span class="desk-util-label">{{ t('companionDesk.navSchedules') }}</span>
          </button>

          <button
            type="button"
            class="desk-util-row"
            :class="{ 'is-active': infoDrawerOpen && rightTab === 'channels' }"
            data-testid="companion-nav-channels"
            @click="openRightCard('channels')"
          >
            <Radio :size="14" class="desk-util-icon" />
            <span class="desk-util-label">{{ t('companionDesk.navChannels') }}</span>
            <span v-if="connectedChannelsCount > 0" class="desk-live-pip" aria-hidden="true" />
          </button>

          <button
            v-if="showBackToCompact"
            type="button"
            class="desk-util-row"
            @click="emit('back-compact')"
          >
            <Minimize2 :size="14" class="desk-util-icon" />
            <span class="desk-util-label">{{ t('common.close') }}</span>
          </button>
        </div>
      </aside>

      <!-- Drag-resize splitter between Left Navigation Card and Center Stage Card -->
      <div
        class="desk-card-splitter"
        :class="{ 'is-active': activeResizePane === 'nav' }"
        role="separator"
        aria-orientation="vertical"
        data-testid="companion-nav-splitter"
        @pointerdown="startCardResize('nav', $event)"
        @dblclick="resetCardWidth('nav')"
      />

      <!-- CARD 2: Center Main Stage Card (Grok Bot serene conversation + inline Work Session dispatch) -->
      <main
        class="desk-card desk-stage-card"
        :style="panelStyle"
        v-bind="panelDataAttrs"
      >
        <header class="desk-stage-header">
          <div class="desk-stage-identity">
            <CompanionAvatar
              v-if="currentCompanion && !activeGroup"
              :companion="currentCompanion"
              :size="24"
            />
            <span v-else class="desk-group-avatar desk-group-avatar--sm">
              <Users :size="12" aria-hidden="true" />
            </span>
            <h1 class="desk-stage-name">{{ headerName }}</h1>
            <span class="desk-stage-pill" :class="`is-${headerStatus}`">
              <span class="desk-stage-pill-dot" />
              <span>{{ headerStatusLabel }}</span>
            </span>
          </div>

          <div class="desk-stage-actions">
            <button
              type="button"
              class="desk-dispatch-trigger"
              :class="{ 'is-active': dispatchOpen }"
              data-testid="companion-dispatch-session-btn"
              @click="dispatchOpen = !dispatchOpen"
            >
              <Briefcase :size="13" aria-hidden="true" />
              <span>{{ t('companionDesk.dispatchSession') }}</span>
            </button>

            <button
              type="button"
              class="desk-icon-btn"
              :class="{ 'is-active': infoDrawerOpen }"
              :title="t('companionDesk.stageCardTitle')"
              :aria-label="t('companionDesk.stageCardTitle')"
              :aria-expanded="infoDrawerOpen"
              data-testid="companion-info-drawer-toggle"
              @click="toggleRightCard"
            >
              <PanelRight :size="15" />
            </button>
          </div>
        </header>

        <!-- Collapsible Inline Work Session Dispatch Card (Autonomous Bot -> Session Partner handoff) -->
        <form
          v-if="dispatchOpen"
          class="desk-dispatch-bar"
          data-testid="companion-dispatch-panel"
          @submit.prevent="handleDispatchWorkSession"
        >
          <div class="desk-dispatch-row">
            <label class="desk-dispatch-field">
              <span class="desk-dispatch-label">{{ t('companionDesk.dispatchTargetProject') }}</span>
              <select v-model="dispatchProjectId" class="desk-dispatch-select" data-testid="companion-dispatch-project-select">
                <option value="">{{ t('workspaceAxis.freeWorkspace') }}</option>
                <option v-for="proj in projects" :key="proj.id" :value="proj.id">
                  {{ proj.name }}
                </option>
              </select>
            </label>

            <div class="desk-dispatch-field desk-dispatch-field--grow">
              <span class="desk-dispatch-label">{{ t('companionDesk.dispatchPartnerLabel') }}</span>
              <div class="desk-dispatch-partners">
                <button
                  v-for="opt in dispatchPartnerChoices"
                  :key="opt.id"
                  type="button"
                  class="desk-partner-chip"
                  :class="{ 'is-active': dispatchPartner.avatarKind === opt.avatarKind && dispatchPartner.slug === opt.slug }"
                  @click="pickDispatchPartner(opt)"
                >
                  <PixelPetSprite v-if="opt.avatarKind === 'pet'" :pet-slug="opt.slug" :sprite-url="opt.avatarSrc ?? null" :size="15" />
                  <CompanionAvatar v-else-if="opt.avatarKind === 'avatar'" :avatar="opt.slug" :name="opt.name" :size="15" rounded="circle" />
                  <Sparkles v-else :size="11" />
                  <span>{{ opt.name }}</span>
                </button>
              </div>
            </div>
          </div>

          <div class="desk-dispatch-input-row">
            <input
              v-model="dispatchTask"
              type="text"
              class="desk-dispatch-input"
              :placeholder="t('companionDesk.dispatchPlaceholder')"
              data-testid="companion-dispatch-task-input"
            />
            <button
              type="submit"
              class="desk-dispatch-submit"
              :disabled="!dispatchTask.trim() || dispatching"
              data-testid="companion-dispatch-submit"
            >
              {{ t('companionDesk.dispatchSend') }}
            </button>
          </div>
        </form>

        <!-- Serene Centered Message Stream -->
        <div ref="streamEl" class="desk-stream">
          <div class="desk-stream-inner">
            <div v-if="loadingMessages && messages.length === 0" class="desk-stream-empty">
              <Loader2 :size="16" class="animate-spin" />
            </div>

            <div v-if="loadError" class="desk-notice is-error">{{ loadError }}</div>
            <div v-if="actionNotice" class="desk-notice is-ok">{{ actionNotice }}</div>

            <!-- Inline Proactive Proposal Cards -->
            <section
              v-for="proposal in relevantProposals"
              :key="proposal.proposalId"
              class="desk-inline-card desk-proposal-card"
              data-testid="companion-inline-proposal"
            >
              <div class="desk-inline-card-head">
                <span class="desk-inline-pill is-pending">
                  <Sparkles :size="12" aria-hidden="true" />
                  <span>{{ t('workspaceAxis.companionProposalLabel') }}</span>
                </span>
                <span class="desk-inline-title">{{ proposal.action }}</span>
              </div>
              <p v-if="proposal.summary" class="desk-inline-body">{{ proposal.summary }}</p>
              <div class="desk-inline-actions">
                <button
                  type="button"
                  class="desk-action-btn is-primary"
                  data-testid="companion-proposal-approve"
                  @click="handleProposalAction(proposal.proposalId, 'approve')"
                >
                  <Check :size="12" aria-hidden="true" />
                  <span>{{ t('workspaceAxis.approveAction') }}</span>
                </button>
                <button
                  type="button"
                  class="desk-action-btn"
                  data-testid="companion-proposal-dismiss"
                  @click="handleProposalAction(proposal.proposalId, 'dismiss')"
                >
                  <X :size="12" aria-hidden="true" />
                  <span>{{ t('workspaceAxis.dismissAction') }}</span>
                </button>
              </div>
            </section>

            <!-- Inline Dispatched Work Session Cards (recent 2 right in the stream for Grok-style live tracking) -->
            <section
              v-for="work in companionDispatchedSessions.slice(0, 2)"
              :key="work.id"
              class="desk-inline-card desk-work-card"
              data-testid="companion-dispatched-card"
            >
              <div class="desk-inline-card-head">
                <span class="desk-work-partner-badge">
                  <PixelPetSprite v-if="work.partner.avatarKind === 'pet'" :pet-slug="work.partner.slug" :size="16" />
                  <CompanionAvatar v-else-if="work.partner.avatarKind === 'avatar'" :avatar="work.partner.slug" :name="work.partner.name" :size="16" rounded="circle" />
                  <Sparkles v-else :size="12" />
                  <span>{{ work.partner.name }}</span>
                </span>
                <span class="desk-work-project">
                  <FolderOpen :size="11" />
                  <span>{{ work.projectName }}</span>
                </span>
                <button
                  type="button"
                  class="desk-work-jump"
                  @click="handleOpenDispatchedInMain(work.sessionId)"
                >
                  <span>{{ t('companionDesk.takeOverInMain') }}</span>
                  <ArrowUpRight :size="11" />
                </button>
              </div>
              <p class="desk-inline-body">{{ work.title }}</p>
            </section>

            <!-- Calm Grok-style Empty Welcome -->
            <div
              v-if="!loadingMessages && messages.length === 0 && relevantProposals.length === 0"
              class="desk-empty-welcome"
            >
              <CompanionAvatar
                v-if="currentCompanion && !activeGroup"
                :companion="currentCompanion"
                :size="40"
              />
              <h2 class="desk-empty-title">
                {{ t('companionDesk.emptyWelcome', { name: headerName }) }}
              </h2>
              <p class="desk-empty-hint">{{ t('companionDesk.emptyHint') }}</p>
            </div>

            <!-- Message Stream -->
            <article
              v-for="msg in messages"
              :key="msg.id"
              class="desk-msg"
              :class="msg.author_kind === 'user' ? 'is-user' : 'is-assistant'"
            >
              <div v-if="msg.author_kind === 'user'" class="desk-user-bubble">
                {{ msg.body }}
              </div>
              <div v-else class="desk-assistant-body">
                <IntelligentUiStream
                  :content="msg.body"
                  :spec-id-prefix="`comp-${msg.id}`"
                  @ui-action="handleUiAction"
                  @expand-spatial="handleExpandSpatial"
                />
                <span v-if="msg.created_at" class="desk-msg-time">
                  {{ formatClock(msg.created_at, locale) }}
                </span>
              </div>
            </article>
          </div>
        </div>

        <!-- Floating Native Composer Surface -->
        <footer class="desk-composer-wrap">
          <div class="desk-composer-box">
            <textarea
              v-model="draft"
              class="desk-composer-input"
              rows="1"
              :placeholder="t('welcomeLaunchpad.companionPlaceholder', { name: headerName })"
              data-testid="companion-minimal-input"
              @keydown="handleComposerKeydown"
            />
            <button
              type="button"
              class="desk-composer-send"
              :disabled="!draft.trim() || sending"
              :aria-label="t('chat.send')"
              data-testid="companion-minimal-send"
              @click="handleSend"
            >
              <Loader2 v-if="sending" :size="14" class="animate-spin" />
              <ArrowUp v-else :size="14" />
            </button>
          </div>
        </footer>
      </main>

      <!-- Drag-resize splitter between Center Stage Card and Expanded Right Card -->
      <div
        v-if="infoDrawerOpen"
        class="desk-card-splitter"
        :class="{ 'is-active': activeResizePane === 'right' }"
        role="separator"
        aria-orientation="vertical"
        data-testid="companion-right-splitter"
        @pointerdown="startCardResize('right', $event)"
        @dblclick="resetCardWidth('right')"
      />

      <!-- CARD 3: Right Expandable Live Stage & Activity Card (collapses cleanly into Tinadec thin icon rail) -->
      <aside
        v-if="infoDrawerOpen"
        class="desk-card desk-right-card"
        :style="[panelStyle, { width: `${rightCardWidth}px` }]"
        v-bind="panelDataAttrs"
        data-testid="companion-info-drawer"
      >
        <div class="desk-right-head">
          <div class="desk-right-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              class="desk-right-tab"
              :class="{ 'is-active': rightTab === 'stage' }"
              @click="rightTab = 'stage'"
            >
              <Sparkles :size="13" />
            </button>
            <button
              type="button"
              role="tab"
              class="desk-right-tab"
              :class="{ 'is-active': rightTab === 'dispatched' }"
              @click="rightTab = 'dispatched'"
            >
              <Briefcase :size="13" />
            </button>
            <button
              type="button"
              role="tab"
              class="desk-right-tab"
              :class="{ 'is-active': rightTab === 'schedules' }"
              @click="rightTab = 'schedules'"
            >
              <CalendarClock :size="13" />
            </button>
            <button
              type="button"
              role="tab"
              class="desk-right-tab"
              :class="{ 'is-active': rightTab === 'channels' }"
              @click="rightTab = 'channels'"
            >
              <Radio :size="13" />
            </button>
          </div>
          <button
            type="button"
            class="desk-icon-btn"
            :aria-label="t('common.close')"
            @click="infoDrawerOpen = false"
          >
            <X :size="14" />
          </button>
        </div>

        <div class="desk-right-body">
          <!-- Sub-view 1: Live Stage & Autonomy Controls -->
          <template v-if="rightTab === 'stage'">
            <div class="desk-stage-showcase">
              <CompanionStage
                v-if="stagePetSlug"
                :pet-slug="stagePetSlug"
                :state="stageState"
                :speaking="speaking"
                :emotion="emotion"
              />
              <div v-else-if="currentCompanion" class="desk-stage-portrait">
                <div class="desk-stage-portrait-ring" :class="`is-${headerStatus}`">
                  <CompanionAvatar :companion="currentCompanion" :size="60" />
                </div>
                <span class="desk-stage-portrait-status">{{ headerStatusLabel }}</span>
              </div>
            </div>

            <div v-if="currentCompanion" class="desk-meta-block">
              <div class="desk-meta-row">
                <span class="desk-meta-name">{{ currentCompanion.name }}</span>
                <button
                  type="button"
                  class="desk-autonomy-btn"
                  @click="toggleAutonomyPause"
                >
                  <Play v-if="currentCompanion.autonomy_paused" :size="11" />
                  <Pause v-else :size="11" />
                  <span>{{ currentCompanion.autonomy_paused ? t('companionDesk.autonomyPaused') : t('companionDesk.autonomyActive') }}</span>
                </button>
              </div>
              <p v-if="currentCompanion.tagline" class="desk-meta-tagline">
                {{ currentCompanion.tagline }}
              </p>
            </div>
          </template>

          <!-- Sub-view 2: Dispatched Work Sessions -->
          <template v-else-if="rightTab === 'dispatched'">
            <div class="desk-sub-title">{{ t('companionDesk.navDispatched') }}</div>
            <p v-if="companionDispatchedSessions.length === 0" class="desk-sub-empty">
              {{ t('companionDesk.dispatchedEmpty') }}
            </p>
            <div v-else class="desk-sub-list">
              <div
                v-for="work in companionDispatchedSessions"
                :key="work.id"
                class="desk-sub-item"
              >
                <div class="desk-sub-item-top">
                  <span class="desk-work-partner-badge">
                    <PixelPetSprite v-if="work.partner.avatarKind === 'pet'" :pet-slug="work.partner.slug" :size="15" />
                    <CompanionAvatar v-else-if="work.partner.avatarKind === 'avatar'" :avatar="work.partner.slug" :name="work.partner.name" :size="15" rounded="circle" />
                    <Sparkles v-else :size="11" />
                    <span>{{ work.partner.name }}</span>
                  </span>
                  <button
                    type="button"
                    class="desk-work-jump"
                    @click="handleOpenDispatchedInMain(work.sessionId)"
                  >
                    <span>{{ t('companionDesk.takeOverInMain') }}</span>
                    <ArrowUpRight :size="11" />
                  </button>
                </div>
                <div class="desk-sub-item-title">{{ work.title }}</div>
                <div class="desk-sub-item-meta">{{ work.projectName }}</div>
              </div>
            </div>
          </template>

          <!-- Sub-view 3: Schedules & Plans -->
          <template v-else-if="rightTab === 'schedules'">
            <div class="desk-sub-title">{{ t('companionDesk.schedulesTitle') }}</div>
            <CompanionSchedulePlanTodoPanel
              v-if="currentCompanion"
              :companion="currentCompanion"
              :active-conversation-id="activeConversationId"
            />
          </template>

          <!-- Sub-view 4: Channels & Denv -->
          <template v-else-if="rightTab === 'channels'">
            <div class="desk-sub-title">{{ t('companionDesk.channelsTitle') }}</div>
            <div v-if="connections.length === 0" class="desk-sub-empty">
              {{ t('companionDesk.channelsStandby') }}
            </div>
            <div v-else class="desk-sub-list">
              <div
                v-for="conn in connections"
                :key="conn.id"
                class="desk-sub-item"
              >
                <div class="desk-sub-item-top">
                  <span class="desk-sub-item-title">{{ conn.name || conn.kind }}</span>
                  <span class="desk-stage-pill" :class="conn.runtime_status === 'connected' ? 'is-running' : 'is-idle'">
                    <span class="desk-stage-pill-dot" />
                    <span>{{ conn.runtime_status === 'connected' ? t('companionDesk.channelsConnected') : t('companionDesk.channelsStandby') }}</span>
                  </span>
                </div>
              </div>
            </div>
          </template>
        </div>
      </aside>

      <!-- Collapsed Right Floating Thin Icon Rail (matches Tinadec Main Window right rail) -->
      <aside
        v-else
        class="desk-card desk-right-rail"
        :style="panelStyle"
        v-bind="panelDataAttrs"
      >
        <button
          type="button"
          class="desk-rail-btn"
          :title="t('companionDesk.stageCardTitle')"
          @click="openRightCard('stage')"
        >
          <Sparkles :size="15" />
        </button>
        <button
          type="button"
          class="desk-rail-btn"
          :title="t('companionDesk.navDispatched')"
          @click="openRightCard('dispatched')"
        >
          <Briefcase :size="15" />
        </button>
        <button
          type="button"
          class="desk-rail-btn"
          :title="t('companionDesk.navSchedules')"
          @click="openRightCard('schedules')"
        >
          <CalendarClock :size="15" />
        </button>
        <button
          type="button"
          class="desk-rail-btn"
          :title="t('companionDesk.navChannels')"
          @click="openRightCard('channels')"
        >
          <Radio :size="15" />
        </button>
      </aside>
    </div>
  </div>
</template>

<style scoped>
/* Outer Frameless Canvas matching Tinadec Main Window */
.companion-desk-shell {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100vh;
  overflow: hidden;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-family: var(--font-sans, inherit);
}

/* Clean 38px top clearance with inset drag zone so Windows top-edge resize works smoothly */
.companion-desk-topbar {
  position: relative;
  height: 38px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 12px;
}

.companion-desk-drag-zone {
  position: absolute;
  top: 5px;
  left: 5px;
  right: 120px;
  bottom: 0;
  -webkit-app-region: drag;
  pointer-events: none;
}

.companion-desk-topbar-brand {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding-left: 4px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 550;
  letter-spacing: -0.01em;
  user-select: none;
  pointer-events: none;
}

.companion-desk-shell.is-macos .companion-desk-topbar-brand {
  padding-left: 72px;
}

/* Floating Material Card Deck */
.companion-card-deck {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 0;
  padding: 0 8px 8px;
  overflow: hidden;
}

.companion-card-deck.is-resizing {
  user-select: none;
  cursor: col-resize;
}

.desk-card-splitter {
  position: relative;
  width: 8px;
  flex-shrink: 0;
  cursor: col-resize;
  touch-action: none;
}

.desk-card-splitter::after {
  content: '';
  position: absolute;
  top: 12px;
  bottom: 12px;
  left: 3px;
  width: 2px;
  border-radius: 999px;
  background: transparent;
  transition: background-color 140ms ease;
}

.desk-card-splitter:hover::after,
.desk-card-splitter.is-active::after {
  background: color-mix(in srgb, var(--text-primary) 26%, transparent);
}

.desk-right-rail {
  margin-left: 8px;
}

.desk-card {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-radius: 12px;
  border: 1px solid var(--border-subtle, var(--border-muted));
  background: var(--surface-section, var(--bg-secondary));
  box-shadow: var(--shadow-card-subtle);
  overflow: hidden;
  backdrop-filter: var(--material-filter-section, none);
  -webkit-backdrop-filter: var(--material-filter-section, none);
}

/* ── CARD 1: Left Navigation Card ────────────────────────────── */
.desk-nav-card {
  width: 244px;
  flex-shrink: 0;
}

.desk-nav-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 10px 8px 14px;
  flex-shrink: 0;
}

.desk-nav-head.is-macos-spacer {
  padding-top: 16px;
}

.desk-nav-brand {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.desk-brand-logo {
  color: var(--text-primary);
}

.desk-nav-title {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}

.desk-inline-create {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 8px 8px;
  padding: 8px;
  border-radius: 9px;
  border: 1px solid var(--border-default);
  background: var(--surface-raised);
}

.desk-mini-input {
  height: 28px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border-muted);
  background: var(--surface-input, var(--bg-input));
  color: var(--text-primary);
  font-size: 12px;
  outline: none;
}

.desk-inline-create-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

.desk-mini-btn {
  height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  cursor: pointer;
}

.desk-mini-btn.is-primary {
  border-color: transparent;
  background: var(--bg-primary-button);
  color: var(--text-on-primary);
}

.desk-nav-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 4px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.desk-nav-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 7px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.desk-nav-item:hover {
  background: var(--surface-hover);
}

.desk-nav-item.is-active {
  background: var(--surface-selected);
  border-color: var(--border-card-active, var(--border-muted));
}

.desk-nav-avatar {
  flex-shrink: 0;
  display: inline-flex;
}

.desk-group-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  background: var(--surface-hover);
  color: var(--text-secondary);
}

.desk-group-avatar--sm {
  width: 24px;
  height: 24px;
}

.desk-nav-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.desk-nav-name {
  font-size: 12.5px;
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desk-nav-preview {
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desk-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
}

.desk-status-dot.is-idle {
  background: color-mix(in srgb, var(--text-muted) 42%, transparent);
}

.desk-status-dot.is-running {
  background: #10b981;
}

.desk-status-dot.is-pending {
  background: #f59e0b;
}

/* Bottom QBot-style quiet utility dock */
.desk-nav-footer {
  padding: 6px 8px 8px;
  border-top: 1px solid var(--border-subtle, var(--border-muted));
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex-shrink: 0;
}

.desk-util-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}

.desk-util-row:hover,
.desk-util-row.is-active {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.desk-util-icon {
  flex-shrink: 0;
  opacity: 0.85;
}

.desk-util-label {
  flex: 1;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desk-util-count {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--surface-selected);
  color: var(--text-primary);
}

.desk-live-pip {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #10b981;
}

/* ── CARD 2: Center Main Stage Card ──────────────────────────── */
.desk-stage-card {
  flex: 1;
  min-width: 0;
  background: var(--bg-primary);
}

.desk-stage-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 48px;
  padding: 0 16px;
  border-bottom: 1px solid var(--border-subtle, var(--border-muted));
  flex-shrink: 0;
}

.desk-stage-identity {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.desk-stage-name {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desk-stage-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--surface-section);
  border: 1px solid var(--border-subtle, var(--border-muted));
}

.desk-stage-pill-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--text-muted);
}

.desk-stage-pill.is-running .desk-stage-pill-dot {
  background: #10b981;
}

.desk-stage-pill.is-pending .desk-stage-pill-dot {
  background: #f59e0b;
}

.desk-stage-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.desk-dispatch-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border-default);
  background: var(--surface-section);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.desk-dispatch-trigger:hover,
.desk-dispatch-trigger.is-active {
  background: var(--surface-hover);
  border-color: color-mix(in srgb, var(--text-primary) 28%, var(--border-default));
}

.desk-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}

.desk-icon-btn:hover,
.desk-icon-btn.is-active {
  background: var(--surface-hover);
  color: var(--text-primary);
}

/* Inline Work Session Dispatch Panel */
.desk-dispatch-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 16px 12px;
  border-bottom: 1px solid var(--border-subtle, var(--border-muted));
  background: var(--surface-section);
  flex-shrink: 0;
}

.desk-dispatch-row {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 10px 14px;
}

.desk-dispatch-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.desk-dispatch-field--grow {
  flex: 1;
  min-width: 220px;
}

.desk-dispatch-label {
  font-size: 10.5px;
  font-weight: 500;
  color: var(--text-muted);
}

.desk-dispatch-select {
  height: 28px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--border-default);
  background: var(--surface-input, var(--bg-input));
  color: var(--text-primary);
  font-size: 12px;
}

.desk-dispatch-partners {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.desk-partner-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
  color: var(--text-secondary);
  font-size: 11.5px;
  cursor: pointer;
}

.desk-partner-chip.is-active {
  border-color: color-mix(in srgb, var(--text-primary) 42%, var(--border-default));
  background: var(--surface-selected);
  color: var(--text-primary);
  font-weight: 500;
}

.desk-dispatch-input-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.desk-dispatch-input {
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--border-default);
  background: var(--surface-input, var(--bg-input));
  color: var(--text-primary);
  font-size: 12.5px;
  outline: none;
}

.desk-dispatch-submit {
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 8px;
  background: var(--bg-primary-button);
  color: var(--text-on-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  flex-shrink: 0;
}

.desk-dispatch-submit:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* Stream */
.desk-stream {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px 12px;
}

.desk-stream-inner {
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.desk-stream-empty {
  display: flex;
  justify-content: center;
  padding: 40px 0;
  color: var(--text-muted);
}

.desk-empty-welcome {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 56px 16px 32px;
}

.desk-empty-title {
  margin: 0;
  font-size: 17px;
  font-weight: 500;
  letter-spacing: -0.015em;
  color: var(--text-primary);
}

.desk-empty-hint {
  margin: 0;
  max-width: 440px;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-muted);
}

.desk-notice {
  padding: 8px 12px;
  border-radius: 9px;
  font-size: 12px;
}

.desk-notice.is-error {
  background: var(--bg-error);
  color: #f87171;
}

.desk-notice.is-ok {
  background: var(--surface-section);
  border: 1px solid var(--border-subtle, var(--border-muted));
  color: var(--text-secondary);
}

/* Inline Cards (Proposals & Dispatched Work Sessions) */
.desk-inline-card {
  padding: 12px 14px;
  border-radius: 11px;
  border: 1px solid var(--border-default);
  background: var(--surface-section);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.desk-inline-card-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.desk-inline-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
}

.desk-inline-pill.is-pending {
  background: rgba(245, 158, 11, 0.14);
  color: #f59e0b;
}

.desk-inline-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.desk-inline-body {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.desk-inline-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.desk-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 27px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border-default);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.desk-action-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.desk-action-btn.is-primary {
  border-color: transparent;
  background: var(--bg-primary-button);
  color: var(--text-on-primary);
}

.desk-work-partner-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 550;
  color: var(--text-primary);
}

.desk-work-project {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.desk-work-jump {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-raised);
  color: var(--text-primary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.desk-work-jump:hover {
  background: var(--surface-hover);
}

/* Messages */
.desk-msg {
  display: flex;
  flex-direction: column;
}

.desk-msg.is-user {
  align-items: flex-end;
}

.desk-user-bubble {
  max-width: 78%;
  padding: 9px 13px;
  border-radius: 12px;
  background: var(--bg-user-msg, var(--surface-section));
  border: 1px solid var(--border-subtle, var(--border-muted));
  font-size: 13px;
  line-height: 1.5;
  white-space: pre-wrap;
}

.desk-assistant-body {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13.5px;
  line-height: 1.6;
}

.desk-msg-time {
  font-size: 10.5px;
  color: var(--text-muted);
}

/* Bottom Floating Composer */
.desk-composer-wrap {
  padding: 8px 24px 16px;
  flex-shrink: 0;
}

.desk-composer-box {
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 8px 10px 8px 14px;
  border-radius: 12px;
  border: 1px solid var(--border-default);
  background: var(--surface-input, var(--bg-secondary));
  box-shadow: var(--shadow-panel);
}

.desk-composer-input {
  flex: 1;
  min-width: 0;
  max-height: 140px;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.5;
  resize: none;
  outline: none;
  padding: 3px 0;
}

.desk-composer-input::placeholder {
  color: var(--text-muted);
}

.desk-composer-send {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 999px;
  background: var(--bg-primary-button);
  color: var(--text-on-primary);
  cursor: pointer;
  flex-shrink: 0;
  transition: opacity 120ms ease;
}

.desk-composer-send:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

/* ── CARD 3: Right Expandable Activity Card & Collapsed Thin Rail ── */
.desk-right-card {
  width: 312px;
  flex-shrink: 0;
}

.desk-right-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-subtle, var(--border-muted));
  flex-shrink: 0;
}

.desk-right-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.desk-right-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.desk-right-tab:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.desk-right-tab.is-active {
  background: var(--surface-selected);
  color: var(--text-primary);
}

.desk-right-body {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.desk-stage-showcase {
  height: 184px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle, var(--border-muted));
  background: radial-gradient(circle at 50% 42%, color-mix(in srgb, var(--accent-primary) 8%, var(--bg-primary)), var(--bg-primary) 72%);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.desk-stage-portrait {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.desk-stage-portrait-ring {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 6px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle, var(--border-muted));
  background: color-mix(in srgb, var(--surface-section) 80%, transparent);
}

.desk-stage-portrait-ring.is-running {
  border-color: rgba(16, 185, 129, 0.45);
  box-shadow: 0 0 24px rgba(16, 185, 129, 0.14);
}

.desk-stage-portrait-ring.is-pending {
  border-color: rgba(245, 158, 11, 0.5);
  box-shadow: 0 0 24px rgba(245, 158, 11, 0.14);
}

.desk-stage-portrait-status {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
}

.desk-meta-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.desk-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.desk-meta-name {
  font-size: 13.5px;
  font-weight: 600;
}

.desk-autonomy-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--surface-raised);
  color: var(--text-secondary);
  font-size: 11px;
  cursor: pointer;
}

.desk-autonomy-btn:hover {
  color: var(--text-primary);
  background: var(--surface-hover);
}

.desk-meta-tagline {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.desk-sub-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.desk-sub-empty {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-muted);
}

.desk-sub-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.desk-sub-item {
  padding: 10px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle, var(--border-muted));
  background: var(--bg-primary);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.desk-sub-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.desk-sub-item-title {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
}

.desk-sub-item-meta {
  font-size: 11px;
  color: var(--text-muted);
}

/* Collapsed Right Floating Thin Rail (matches Tinadec Main Window) */
.desk-right-rail {
  width: 44px;
  flex-shrink: 0;
  align-items: center;
  padding: 8px 0;
  gap: 4px;
}

.desk-rail-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}

.desk-rail-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
</style>
