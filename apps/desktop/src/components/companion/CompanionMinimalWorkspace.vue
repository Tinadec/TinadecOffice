<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Briefcase,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FileArchive,
  FolderOpen,
  Globe,
  Hash,
  Home,
  Inbox,
  Library,
  Link2,
  Loader2,
  MessageSquare,
  Minimize2,
  MoreHorizontal,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Pause,
  Pencil,
  Play,
  Plus,
  Radio,
  Search,
  SlidersHorizontal,
  Sparkles,
  Unlink,
  UserMinus,
  UserPlus,
  Users,
  X,
} from '@lucide/vue'
import { api, type ProjectDto } from '@/api'
import AppHeader from '@/components/AppHeader.vue'
import BrandLogo from '@/components/BrandLogo.vue'
import TinadecCalligraphy from '@/components/TinadecCalligraphy.vue'
import CompanionAvatar from '@/components/companion/CompanionAvatar.vue'
import CompanionDenvBridgePanel from '@/components/companion/CompanionDenvBridgePanel.vue'
import CompanionProfileStudio from '@/components/companion/CompanionProfileStudio.vue'
import CompanionRecruitmentCard from '@/components/companion/CompanionRecruitmentCard.vue'
import CompanionSchedulePlanTodoPanel from '@/components/companion/CompanionSchedulePlanTodoPanel.vue'
import Live2dThumbnailControls from '@/components/companion/Live2dThumbnailControls.vue'
import PartnerAcquireModal, { type PartnerAcquireTab } from '@/components/companion/PartnerAcquireModal.vue'
import PartnerDisplaySizeControl from '@/components/companion/PartnerDisplaySizeControl.vue'
import CompanionAvatarPicker from '@/settings/sections/companion/CompanionAvatarPicker.vue'
import CompanionConnectionPanel from '@/settings/sections/companion/CompanionConnectionPanel.vue'
import PetsSection from '@/settings/sections/PetsSection.vue'
import CompanionStage from '@/components/pets/CompanionStage.vue'
import { buildPartnerBundle, downloadPartnerBundle } from '@/lib/partnerBundle'
import PixelPetSprite from '@/components/composerPet/PixelPetSprite.vue'
import { IntelligentUiStream } from '@/components/intelligentUi'
import { useAgentAvatars } from '@/composables/useAgentAvatars'
import { useDenvBindings } from '@/composables/useDenvBindings'
import { useDenvChannelBridge, type DenvBridgeHistoryMode } from '@/composables/useDenvChannelBridge'
import { usePartnerDisplaySize } from '@/composables/usePartnerDisplaySize'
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
  type CompanionDetail,
  type CompanionMessage,
  type CompanionRecruitmentEvent,
  type CompanionSummary,
} from '@/lib/companionApi'
import { companionTopicApi, type CompanionTopicConversation } from '@/lib/companionTopicApi'
import {
  activeCompanions,
  companions as companionStoreList,
  conversations as companionConversationsList,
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
const { pool: agentPetPool, urlForSlug: petUrlForSlug } = useAgentAvatars()
const denvBindings = useDenvBindings()
const channelBridge = useDenvChannelBridge()
const partnerSize = usePartnerDisplaySize()
const sessionPartner = useSessionPartnerBinding()
useCompanionCenter()

const panelStyle = computed(() => getPanelStyle())
const panelDataAttrs = computed(() => getPanelDataAttributes())

type RightToolTab = 'stage' | 'schedules' | 'channels'
type ChannelSubTab = 'denv' | 'connectors'

const infoDrawerOpen = ref(false)
const rightTab = ref<RightToolTab>('stage')
const channelSubTab = ref<ChannelSubTab>('denv')
const inboxExpanded = ref(true)
const stageShowcaseRef = ref<HTMLElement | null>(null)

// Inline Avatar Editor, Quick Settings, Acquisition Modal, Asset Library & Full Profile Studio
const avatarEditorOpen = ref(false)
const avatarDraft = ref('')
const savingAvatar = ref(false)
const profileStudioOpen = ref(false)
const acquireModalOpen = ref(false)
const acquireModalTab = ref<PartnerAcquireTab>('blank')
const assetLibraryOpen = ref(false)

// Quick inline Partner Settings (Name/Tagline + Brain Model selector + Bundle Export)
const quickEditOpen = ref(false)
const quickEditName = ref('')
const quickEditTagline = ref('')
const savingQuickEdit = ref(false)
const quickModelOptions = ref<Array<{ value: string; label: string }>>([])
const quickModelValue = ref('')
const savingQuickModel = ref(false)
const exportingBundle = ref(false)

// DS Bot-inspired Left Sidebar state (collapsible to 58px avatar rail, searchable, display options)
const NAV_WIDTH_KEY = 'tinadec.companionDesk.navWidth.v1'
const RIGHT_WIDTH_KEY = 'tinadec.companionDesk.rightWidth.v1'
const NAV_COLLAPSED_KEY = 'tinadec.companionDesk.navCollapsed.v1'
const DEFAULT_NAV_WIDTH = 260
const DEFAULT_RIGHT_WIDTH = 320

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  if (typeof window === 'undefined' || !window.localStorage) return fallback
  try {
    const parsed = Number.parseInt(window.localStorage.getItem(key) ?? '', 10)
    if (Number.isFinite(parsed)) return Math.max(min, Math.min(max, parsed))
  } catch { /* ignore */ }
  return fallback
}

function writeStoredValue(key: string, value: string): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(key, value)
  } catch { /* ignore */ }
}

const navCardWidth = ref(readStoredWidth(NAV_WIDTH_KEY, DEFAULT_NAV_WIDTH, 204, 380))
const rightCardWidth = ref(readStoredWidth(RIGHT_WIDTH_KEY, DEFAULT_RIGHT_WIDTH, 250, 480))
const navCollapsed = ref<boolean>((() => {
  if (typeof window === 'undefined' || !window.localStorage) return false
  try {
    return window.localStorage.getItem(NAV_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
})())
const activeResizePane = ref<'nav' | 'right' | null>(null)
let cardResizeSession: { pane: 'nav' | 'right'; startX: number; startWidth: number } | null = null

const searchOpen = ref(false)
const searchQuery = ref('')
const displayMenuOpen = ref(false)
const displayMenuWrapRef = ref<HTMLElement | null>(null)
const showPreviews = ref(true)
const showTimestamps = ref(true)

function toggleNavCollapsed(): void {
  navCollapsed.value = !navCollapsed.value
  writeStoredValue(NAV_COLLAPSED_KEY, navCollapsed.value ? '1' : '0')
  if (navCollapsed.value) {
    searchOpen.value = false
    displayMenuOpen.value = false
    createMenuOpen.value = false
    createOpen.value = false
    createGroupOpen.value = false
  }
}

function startCardResize(pane: 'nav' | 'right', event: PointerEvent): void {
  if (event.button !== 0) return
  if (pane === 'nav' && navCollapsed.value) return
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
    navCardWidth.value = Math.max(204, Math.min(380, Math.round(cardResizeSession.startWidth + dx)))
  } else {
    rightCardWidth.value = Math.max(250, Math.min(480, Math.round(cardResizeSession.startWidth - dx)))
  }
}

function onCardResizeEnd(): void {
  if (!cardResizeSession) return
  if (cardResizeSession.pane === 'nav') {
    writeStoredValue(NAV_WIDTH_KEY, String(Math.round(navCardWidth.value)))
  } else {
    writeStoredValue(RIGHT_WIDTH_KEY, String(Math.round(rightCardWidth.value)))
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
    writeStoredValue(NAV_WIDTH_KEY, String(DEFAULT_NAV_WIDTH))
  } else {
    rightCardWidth.value = DEFAULT_RIGHT_WIDTH
    writeStoredValue(RIGHT_WIDTH_KEY, String(DEFAULT_RIGHT_WIDTH))
  }
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as Node | null
  if (displayMenuOpen.value && !(target && displayMenuWrapRef.value?.contains(target))) {
    displayMenuOpen.value = false
  }
  if (createMenuOpen.value && !(target && createMenuWrapRef.value?.contains(target))) {
    createMenuOpen.value = false
  }
  if (membersPopoverOpen.value && !(target && membersPopoverWrapRef.value?.contains(target))) {
    membersPopoverOpen.value = false
  }
  if (bridgePopoverOpen.value && !(target && bridgePopoverWrapRef.value?.contains(target))) {
    bridgePopoverOpen.value = false
  }
}

const live2dAvatars = ref<CompanionAvatarAsset[]>([])
const connections = ref<CompanionConnectionOverview[]>([])
const projects = ref<ProjectDto[]>([])
const messages = ref<CompanionMessage[]>([])
const recruitmentEvents = ref<CompanionRecruitmentEvent[]>([])
const recruitmentBusyId = ref<string | null>(null)
const activeConversationId = ref<string | null>(null)
const loadingMessages = ref(false)
const sending = ref(false)
const draft = ref('')
const loadError = ref('')
const actionNotice = ref('')
const streamEl = ref<HTMLElement | null>(null)
let unsubscribeRelay: (() => void) | undefined

// Lightweight inline "Dispatch Work Session" panel (Autonomous Companion -> Session Partner)
const dispatchOpen = ref(false)
const dispatchTask = ref('')
const dispatchProjectId = ref<string>('')
const dispatchPartner = ref<SessionPartnerBinding>({ ...sessionPartner.draftBinding.value })
const dispatching = ref(false)

// Unified "+" Menu: Create Autonomous Companion OR Create Partner Group
const createMenuOpen = ref(false)
const createMenuWrapRef = ref<HTMLElement | null>(null)
const createOpen = ref(false)
const createName = ref('')
const createTagline = ref('')
const creatingCompanion = ref(false)

const createGroupOpen = ref(false)
const createGroupTitle = ref('')
const createGroupMemberIds = ref<string[]>([])
const creatingGroup = ref(false)

// Group Sub-Topics (Tree nested beneath each group row in left sidebar)
const expandedGroupIds = ref<Record<string, boolean>>({})
const topicsByGroupId = ref<Record<string, CompanionTopicConversation[]>>({})
const showArchivedTopicsByGroup = ref<Record<string, boolean>>({})
const activeTopicId = ref<string | null>(null)
const activeTopicParentGroupId = ref<string | null>(null)
const newTopicGroupId = ref<string | null>(null)
const newTopicDraft = ref('')
const creatingTopic = ref(false)

// Group Member Management & Denv Channel Bridge Popovers
const membersPopoverOpen = ref(false)
const membersPopoverWrapRef = ref<HTMLElement | null>(null)
const memberBusyId = ref<string | null>(null)
const bridgePopoverOpen = ref(false)
const bridgePopoverWrapRef = ref<HTMLElement | null>(null)
const bridgeSelectedBindingId = ref<string>('')
const bridgeHistoryMode = ref<DenvBridgeHistoryMode>('from_now')
const bridgingGroup = ref(false)

const live2dSlugs = computed(() => live2dAvatars.value.map((item) => item.id))

type MinimalListEntry =
  | {
      key: string
      kind: 'bot'
      id: string
      name: string
      preview: string
      updatedAt: string | null
      status: 'idle' | 'running' | 'pending'
      bot: CompanionSummary
    }
  | {
      key: string
      kind: 'group'
      id: string
      name: string
      preview: string
      updatedAt: string | null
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
  const groups: MinimalListEntry[] = groupConversations.value.map((group) => ({
    key: `group:${group.id}`,
    kind: 'group',
    id: group.id,
    name: group.title?.trim() || t('workspaceAxis.companionMinimalGroupDefault'),
    preview: group.members
      .filter((m) => m.member_kind === 'companion')
      .map((m) => m.display_name)
      .join(', '),
    updatedAt: typeof group.updated_at === 'string'
      ? group.updated_at
      : (typeof group.created_at === 'string' ? group.created_at : null),
    status: 'idle',
    group,
  }))

  const bots: MinimalListEntry[] = activeCompanions.value.map((bot) => ({
    key: `bot:${bot.id}`,
    kind: 'bot',
    id: bot.id,
    name: bot.name,
    preview: bot.tagline?.trim() || t('workspaceAxis.companionMinimalFallbackPreview'),
    updatedAt: typeof bot.updated_at === 'string'
      ? bot.updated_at
      : (typeof bot.created_at === 'string' ? bot.created_at : null),
    status: companionDotStatus(bot),
    bot,
  }))

  const all = [...bots, ...groups]
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return all
  return all.filter((entry) =>
    entry.name.toLowerCase().includes(q) || entry.preview.toLowerCase().includes(q),
  )
})

const activeGroup = computed<CompanionConversation | null>(() => {
  const gid = activeTopicParentGroupId.value ?? selectedConversationId.value
  return gid ? groupConversations.value.find((g) => g.id === gid) ?? null : null
})

const activeTopic = computed<CompanionTopicConversation | null>(() => {
  if (!activeTopicId.value || !activeTopicParentGroupId.value) return null
  const list = topicsByGroupId.value[activeTopicParentGroupId.value] ?? []
  return list.find((item) => item.id === activeTopicId.value) ?? null
})

const activeGroupBridge = computed(() =>
  activeGroup.value ? channelBridge.getBridgeForConversation(activeGroup.value.id) : null,
)

const currentCompanion = computed(() =>
  selectedCompanion.value ?? mainCompanion.value ?? activeCompanions.value[0] ?? null,
)

const headerName = computed(() => {
  if (activeTopic.value) {
    const title = typeof activeTopic.value.title === 'string' ? activeTopic.value.title.trim() : ''
    return title || t('companionDesk.subTopics')
  }
  return activeGroup.value?.title?.trim()
    || currentCompanion.value?.name
    || t('workspaceAxis.companionMinimalTitle')
})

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

const inboxTotalCount = computed(() =>
  relevantProposals.value.length + companionDispatchedSessions.value.length,
)

const connectedChannelsCount = computed(() =>
  connections.value.filter((item) => item.runtime_status === 'connected').length
  + denvBindings.bindings.value.filter((b) => b.status === 'connected' && !b.paused).length,
)

const activeLive2dAvatar = computed<CompanionAvatarAsset | null>(() => {
  const avatar = currentCompanion.value?.avatar?.trim() ?? ''
  if (!avatar) return null
  return live2dAvatars.value.find((item) => item.id === avatar) ?? null
})

const stageSpritePetSlug = computed<string | null>(() => {
  const avatar = currentCompanion.value?.avatar?.trim() ?? ''
  if (!avatar) return null
  if (agentPetPool.value.some((pet) => pet.slug === avatar)) return avatar
  return null
})

const inlineRecruitmentEvents = computed<CompanionRecruitmentEvent[]>(() => {
  const map = new Map<string, CompanionRecruitmentEvent>()
  for (const ev of recruitmentEvents.value) map.set(ev.id, ev)
  for (const msg of messages.value) {
    for (const ev of msg.recruitment_events ?? []) {
      map.set(ev.id, ev)
    }
  }
  return Array.from(map.values())
})

const activeGroupCompanionIds = computed<Set<string>>(() => {
  const set = new Set<string>()
  for (const m of activeGroup.value?.members ?? []) {
    if (m.member_kind === 'companion' && m.companion_id) set.add(m.companion_id)
  }
  return set
})

const availableCompanionsToAdd = computed(() =>
  activeCompanions.value.filter((bot) => !activeGroupCompanionIds.value.has(bot.id)),
)

const dispatchPartnerChoices = computed<SessionPartnerOption[]>(() => [
  ...sessionPartner.petOptions.value.slice(0, 3),
  ...sessionPartner.live2dOptions.value.slice(0, 1),
  ...sessionPartner.avatarOptions.value.slice(0, 2),
])

function formatShortTime(iso: string | null): string {
  if (!iso) return ''
  try {
    return formatClock(iso, locale.value)
  } catch {
    return ''
  }
}

function openRightTool(tab: RightToolTab): void {
  if (infoDrawerOpen.value && rightTab.value === tab) {
    infoDrawerOpen.value = false
    return
  }
  rightTab.value = tab
  infoDrawerOpen.value = true
}

function openRightInbox(): void {
  infoDrawerOpen.value = true
  inboxExpanded.value = true
}

function toggleRightCard(): void {
  infoDrawerOpen.value = !infoDrawerOpen.value
}

function isEntryActive(entry: MinimalListEntry): boolean {
  if (entry.kind === 'group') {
    return !activeTopicId.value && selectedConversationId.value === entry.id
  }
  return !activeTopicId.value && !selectedConversationId.value && currentCompanion.value?.id === entry.id
}

function handleSelectEntry(entry: MinimalListEntry): void {
  activeTopicId.value = null
  activeTopicParentGroupId.value = null
  membersPopoverOpen.value = false
  bridgePopoverOpen.value = false
  if (entry.kind === 'group') {
    selectConversation(entry.id)
  } else {
    selectConversation(null)
    selectCompanion(entry.id)
  }
}

async function toggleGroupTopics(groupId: string): Promise<void> {
  const next = !expandedGroupIds.value[groupId]
  expandedGroupIds.value = { ...expandedGroupIds.value, [groupId]: next }
  if (next && !topicsByGroupId.value[groupId]) {
    await loadTopicsForGroup(groupId)
  }
}

async function loadTopicsForGroup(groupId: string): Promise<void> {
  if (!canAccessBackend.value) return
  try {
    const list = await companionTopicApi.listTopics(groupId, 40)
    topicsByGroupId.value = {
      ...topicsByGroupId.value,
      [groupId]: Array.isArray(list) ? list : [],
    }
  } catch {
    if (!topicsByGroupId.value[groupId]) {
      topicsByGroupId.value = { ...topicsByGroupId.value, [groupId]: [] }
    }
  }
}

function topicIdOf(item: CompanionTopicConversation): string {
  return String(item.id ?? '')
}

function topicTitleOf(item: CompanionTopicConversation): string {
  return typeof item.title === 'string' && item.title.trim()
    ? item.title.trim()
    : t('companionDesk.subTopics')
}

function activeTopicsForGroup(groupId: string): CompanionTopicConversation[] {
  return (topicsByGroupId.value[groupId] ?? []).filter((item) => !channelBridge.isTopicArchived(topicIdOf(item)))
}

function archivedTopicsForGroup(groupId: string): CompanionTopicConversation[] {
  return (topicsByGroupId.value[groupId] ?? []).filter((item) => channelBridge.isTopicArchived(topicIdOf(item)))
}

function selectSubTopic(groupId: string, topicId: string): void {
  activeTopicParentGroupId.value = groupId
  activeTopicId.value = topicId
  selectConversation(groupId)
}

function backToParentGroup(): void {
  const parentId = activeTopicParentGroupId.value
  activeTopicId.value = null
  activeTopicParentGroupId.value = null
  if (parentId) selectConversation(parentId)
}

async function handleCreateSubTopic(groupId: string): Promise<void> {
  const text = newTopicDraft.value.trim()
  if (!text || creatingTopic.value) return
  creatingTopic.value = true
  try {
    let createdTopic: CompanionTopicConversation | null = null
    if (canAccessBackend.value) {
      try {
        const res = await companionTopicApi.startTopic(groupId, {
          title: text.slice(0, 64),
          body: text,
        })
        createdTopic = res.topic
      } catch {
        createdTopic = null
      }
    }
    if (!createdTopic) {
      createdTopic = {
        id: `topic-${Date.now()}`,
        kind: 'topic',
        title: text.slice(0, 64),
        parent_conversation_id: groupId,
        root_message_id: null,
        reply_count: 1,
        participant_companions: [],
        last_reply_preview: text,
        last_reply_at: new Date().toISOString(),
        members: [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } as unknown as CompanionTopicConversation
    }
    const createdId = topicIdOf(createdTopic)
    const existing = topicsByGroupId.value[groupId] ?? []
    topicsByGroupId.value = {
      ...topicsByGroupId.value,
      [groupId]: [createdTopic, ...existing.filter((tItem) => topicIdOf(tItem) !== createdId)],
    }
    expandedGroupIds.value = { ...expandedGroupIds.value, [groupId]: true }
    newTopicDraft.value = ''
    newTopicGroupId.value = null
    selectSubTopic(groupId, createdId)
  } finally {
    creatingTopic.value = false
  }
}

function toggleCreateGroupMember(companionId: string): void {
  if (createGroupMemberIds.value.includes(companionId)) {
    createGroupMemberIds.value = createGroupMemberIds.value.filter((id) => id !== companionId)
  } else {
    createGroupMemberIds.value = [...createGroupMemberIds.value, companionId]
  }
}

function openCreateCompanionForm(): void {
  openAcquireModal('blank')
}

function openAcquireModal(tab: PartnerAcquireTab = 'blank'): void {
  createMenuOpen.value = false
  createOpen.value = false
  createGroupOpen.value = false
  acquireModalTab.value = tab
  acquireModalOpen.value = true
}

function openAssetLibrary(): void {
  createMenuOpen.value = false
  assetLibraryOpen.value = true
}

async function handlePartnerCreated(created: CompanionDetail): Promise<void> {
  acquireModalOpen.value = false
  if (canAccessBackend.value) {
    await refreshCompanionCenter().catch(() => {})
  }
  if (!companionStoreList.value.some((item) => item.id === created.id)) {
    companionStoreList.value = [created as unknown as CompanionSummary, ...companionStoreList.value]
  }
  activeTopicId.value = null
  activeTopicParentGroupId.value = null
  selectConversation(null)
  selectCompanion(created.id)
  actionNotice.value = t('partnerAcquire.createdNotice', { name: created.name })
  setTimeout(() => { actionNotice.value = '' }, 3200)
}

function handleLive2dImported(avatar: CompanionAvatarAsset): void {
  if (!live2dAvatars.value.some((item) => item.id === avatar.id)) {
    live2dAvatars.value = [avatar, ...live2dAvatars.value]
  }
  void sessionPartner.refreshCatalog()
}

async function handleAssetLibraryChanged(): Promise<void> {
  if (!canAccessBackend.value) return
  try {
    live2dAvatars.value = await companionApi.listCompanionAvatars()
  } catch {
    // ignore transient offline error
  }
  void sessionPartner.refreshCatalog()
}

function openQuickEdit(): void {
  const bot = currentCompanion.value
  if (!bot) return
  quickEditName.value = bot.name
  quickEditTagline.value = bot.tagline ?? ''
  quickEditOpen.value = true
}

async function saveQuickEdit(): Promise<void> {
  const bot = currentCompanion.value
  const nextName = quickEditName.value.trim()
  if (!bot || !nextName || savingQuickEdit.value) return
  savingQuickEdit.value = true
  try {
    const nextTagline = quickEditTagline.value.trim() || null
    if (canAccessBackend.value) {
      try {
        const detail = await companionApi.getCompanion(bot.id)
        await companionApi.patchCompanion(bot.id, detail.revision, {
          name: nextName,
          tagline: nextTagline,
        })
        await refreshCompanionCenter().catch(() => {})
      } catch {
        companionStoreList.value = companionStoreList.value.map((item) =>
          item.id === bot.id ? { ...item, name: nextName, tagline: nextTagline } : item,
        )
      }
    } else {
      companionStoreList.value = companionStoreList.value.map((item) =>
        item.id === bot.id ? { ...item, name: nextName, tagline: nextTagline } : item,
      )
    }
    quickEditOpen.value = false
  } finally {
    savingQuickEdit.value = false
  }
}

async function loadQuickModelState(): Promise<void> {
  const bot = currentCompanion.value
  if (!bot) {
    quickModelValue.value = ''
    return
  }
  const provId = (bot as { model_provider_id?: string | null }).model_provider_id
  const modName = (bot as { model?: string | null }).model
  quickModelValue.value = provId ? `${provId}|${modName ?? ''}` : ''

  if (!canAccessBackend.value || typeof api.listModelProviders !== 'function') return
  try {
    const providers = await api.listModelProviders()
    const opts: Array<{ value: string; label: string }> = []
    for (const provider of providers) {
      if (!provider.enabled) continue
      const models = provider.models?.length ? provider.models : provider.model ? [provider.model] : []
      if (models.length === 0) {
        opts.push({ value: `${provider.id}|`, label: provider.display_name })
      } else {
        for (const m of models) {
          opts.push({ value: `${provider.id}|${m}`, label: `${provider.display_name} · ${m}` })
        }
      }
    }
    quickModelOptions.value = opts
  } catch {
    // ignore transient offline error
  }
}

async function handleQuickModelChange(event: Event): Promise<void> {
  const bot = currentCompanion.value
  if (!bot || savingQuickModel.value) return
  const nextVal = (event.target as HTMLSelectElement).value
  quickModelValue.value = nextVal
  savingQuickModel.value = true
  try {
    if (canAccessBackend.value) {
      const detail = await companionApi.getCompanion(bot.id)
      await companionApi.patchCompanion(bot.id, detail.revision, { model: nextVal })
      await refreshCompanionCenter().catch(() => {})
    }
  } catch {
    // ignore transient offline error
  } finally {
    savingQuickModel.value = false
  }
}

async function handleExportPartnerBundle(): Promise<void> {
  const bot = currentCompanion.value
  if (!bot || exportingBundle.value) return
  exportingBundle.value = true
  try {
    let detail = null
    if (canAccessBackend.value) {
      try {
        detail = await companionApi.getCompanion(bot.id)
      } catch {
        detail = null
      }
    }
    const bundle = buildPartnerBundle(bot, detail)
    downloadPartnerBundle(bundle)
    actionNotice.value = t('partnerAcquire.exportedNotice', { name: bot.name })
    setTimeout(() => { actionNotice.value = '' }, 2800)
  } finally {
    exportingBundle.value = false
  }
}

function openCreateGroupForm(): void {
  createMenuOpen.value = false
  createOpen.value = false
  if (createGroupMemberIds.value.length === 0) {
    createGroupMemberIds.value = activeCompanions.value.slice(0, 2).map((b) => b.id)
  }
  createGroupOpen.value = true
}

async function handleCreateGroup(): Promise<void> {
  const title = createGroupTitle.value.trim()
  if (!title || creatingGroup.value) return
  creatingGroup.value = true
  try {
    const memberIds = createGroupMemberIds.value.length > 0
      ? createGroupMemberIds.value
      : activeCompanions.value.slice(0, 1).map((b) => b.id)
    const ownerId = memberIds[0] ?? currentCompanion.value?.id
    let createdConv: CompanionConversation | null = null
    if (canAccessBackend.value && ownerId) {
      try {
        createdConv = await companionApi.createGroupConversation(ownerId, {
          title,
          member_companion_ids: memberIds,
        } as never)
        await refreshCompanionCenter().catch(() => {})
      } catch {
        createdConv = null
      }
    }
    if (!createdConv) {
      createdConv = {
        id: `grp-${Date.now()}`,
        kind: 'group',
        title,
        members: memberIds.map((cid) => ({
          member_kind: 'companion',
          companion_id: cid,
          display_name: activeCompanions.value.find((b) => b.id === cid)?.name ?? cid,
        })),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } as unknown as CompanionConversation
      companionConversationsList.value = [createdConv, ...companionConversationsList.value]
    }
    createGroupTitle.value = ''
    createGroupOpen.value = false
    activeTopicId.value = null
    activeTopicParentGroupId.value = null
    selectConversation(createdConv.id)
  } finally {
    creatingGroup.value = false
  }
}

async function handleAddGroupMember(companionId: string): Promise<void> {
  if (!activeGroup.value || memberBusyId.value) return
  memberBusyId.value = companionId
  try {
    if (canAccessBackend.value) {
      await companionApi.inviteMember(activeGroup.value.id, { companion_id: companionId } as never)
      await refreshCompanionCenter().catch(() => {})
    }
  } catch {
    // ignore transient offline failure
  } finally {
    memberBusyId.value = null
  }
}

async function handleRemoveGroupMember(companionId: string): Promise<void> {
  if (!activeGroup.value || memberBusyId.value) return
  memberBusyId.value = companionId
  try {
    if (canAccessBackend.value) {
      await companionApi.leaveMember(activeGroup.value.id, companionId)
      await refreshCompanionCenter().catch(() => {})
    }
  } catch {
    // ignore transient offline failure
  } finally {
    memberBusyId.value = null
  }
}

async function handleBridgeActiveGroup(): Promise<void> {
  if (!activeGroup.value || bridgingGroup.value) return
  const binding = denvBindings.bindings.value.find((b) => b.id === bridgeSelectedBindingId.value)
    ?? denvBindings.bindings.value[0]
  if (!binding) return
  bridgingGroup.value = true
  try {
    const recentSummary = bridgeHistoryMode.value === 'recent_summary'
      ? messages.value.slice(-6).map((m) => m.body).join('\n').slice(0, 600)
      : null
    await channelBridge.bridgeLocalGroupToDenv({
      localConversationId: activeGroup.value.id,
      bindingId: binding.id,
      spaceId: binding.space_id,
      spaceName: binding.space_name,
      channelName: activeGroup.value.title?.trim() || t('workspaceAxis.companionMinimalGroupDefault'),
      historyMode: bridgeHistoryMode.value,
      recentSummaryText: recentSummary,
    })
    bridgePopoverOpen.value = false
  } finally {
    bridgingGroup.value = false
  }
}

async function handleUnbridgeActiveGroup(): Promise<void> {
  if (!activeGroup.value) return
  await channelBridge.unbridgeLocalGroupFromDenv(activeGroup.value.id)
  bridgePopoverOpen.value = false
}

async function handleRecruitmentDecision(
  event: CompanionRecruitmentEvent,
  decision: 'approve' | 'reject' | 'undo',
): Promise<void> {
  if (recruitmentBusyId.value) return
  recruitmentBusyId.value = event.id
  try {
    let updated: CompanionRecruitmentEvent | null = null
    if (canAccessBackend.value) {
      if (decision === 'approve') {
        updated = await companionApi.approveRecruitmentEvent(event.id, event.revision)
      } else if (decision === 'reject') {
        updated = await companionApi.rejectRecruitmentEvent(event.id, event.revision)
      } else {
        updated = await companionApi.undoRecruitmentEvent(event.id, { expected_revision: event.revision })
      }
      await refreshCompanionCenter().catch(() => {})
    }
    if (updated) {
      recruitmentEvents.value = recruitmentEvents.value.map((item) => (item.id === updated!.id ? updated! : item))
    } else {
      const nextStatus = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'undone'
      recruitmentEvents.value = recruitmentEvents.value.map((item) =>
        item.id === event.id ? { ...item, status: nextStatus } : item,
      )
    }
  } finally {
    recruitmentBusyId.value = null
  }
}

function toggleInlineAvatarEditor(): void {
  if (!avatarEditorOpen.value && currentCompanion.value) {
    avatarDraft.value = currentCompanion.value.avatar ?? ''
  }
  avatarEditorOpen.value = !avatarEditorOpen.value
}

async function saveInlineAvatar(): Promise<void> {
  const bot = currentCompanion.value
  if (!bot || savingAvatar.value) return
  savingAvatar.value = true
  try {
    if (canAccessBackend.value) {
      try {
        const detail = await companionApi.getCompanion(bot.id)
        await companionApi.patchCompanion(bot.id, detail.revision, { avatar: avatarDraft.value || null })
        await refreshCompanionCenter().catch(() => {})
      } catch {
        companionStoreList.value = companionStoreList.value.map((item) =>
          item.id === bot.id ? { ...item, avatar: avatarDraft.value || null } : item,
        )
      }
    } else {
      companionStoreList.value = companionStoreList.value.map((item) =>
        item.id === bot.id ? { ...item, avatar: avatarDraft.value || null } : item,
      )
    }
    avatarEditorOpen.value = false
  } finally {
    savingAvatar.value = false
  }
}

async function handleLive2dSyncBundleToggle(enabled: boolean): Promise<void> {
  const bot = currentCompanion.value
  const modelId = activeLive2dAvatar.value?.id
  const binding = denvBindings.bindings.value[0]
  if (!bot || !modelId || !binding) return
  await channelBridge.syncLive2dModelBundleToDenv({
    bindingId: binding.id,
    companionId: bot.id,
    modelId,
    enabled,
  })
}

function handleProfileStudioSaved(): void {
  profileStudioOpen.value = false
  void refreshCompanionCenter()
}

function handleCapsuleClick(): void {
  if (!activeGroup.value && currentCompanion.value) {
    rightTab.value = 'stage'
    infoDrawerOpen.value = true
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
    if (activeTopicId.value) {
      activeConversationId.value = activeTopicId.value
      const [msgs, recs] = await Promise.allSettled([
        companionTopicApi.listTopicMessages(activeTopicId.value, undefined, 80),
        companionApi.listConversationRecruitmentEvents(activeTopicId.value),
      ])
      messages.value = msgs.status === 'fulfilled' ? msgs.value : []
      recruitmentEvents.value = recs.status === 'fulfilled' ? recs.value : []
      await scrollStreamToBottom()
      return
    }
    if (activeGroup.value) {
      activeConversationId.value = activeGroup.value.id
      const [msgs, recs] = await Promise.allSettled([
        companionApi.listMessages(activeGroup.value.id, undefined, 80),
        companionApi.listConversationRecruitmentEvents(activeGroup.value.id),
      ])
      messages.value = msgs.status === 'fulfilled' ? msgs.value : []
      recruitmentEvents.value = recs.status === 'fulfilled' ? recs.value : []
      await scrollStreamToBottom()
      return
    }
    const bot = currentCompanion.value
    if (!bot) {
      activeConversationId.value = null
      messages.value = []
      recruitmentEvents.value = []
      return
    }
    const dm = await companionApi.ensurePrivateConversation(bot.id)
    activeConversationId.value = dm.id
    const [msgs, recs] = await Promise.allSettled([
      companionApi.listMessages(dm.id, undefined, 80),
      companionApi.listConversationRecruitmentEvents(dm.id),
    ])
    messages.value = msgs.status === 'fulfilled' ? msgs.value : []
    recruitmentEvents.value = recs.status === 'fulfilled' ? recs.value : []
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
    if (activeTopicId.value) {
      await companionTopicApi.sendTopicMessage(activeTopicId.value, { body: trimmed })
      messages.value = await companionTopicApi.listTopicMessages(activeTopicId.value, undefined, 80)
    } else {
      await companionApi.sendMessage(convId, { body: trimmed })
      messages.value = await companionApi.listMessages(convId, undefined, 80)
    }
    await scrollStreamToBottom()
  } catch (error) {
    if (activeGroup.value && activeGroupBridge.value) {
      channelBridge.enqueueOfflineBridgeMessage({
        localConversationId: activeGroup.value.id,
        topicId: activeTopicId.value,
        body: trimmed,
        authorName: t('companion.chat.you'),
      })
      messages.value = [
        ...messages.value,
        {
          id: `queued-${Date.now()}`,
          conversation_id: activeGroup.value.id,
          author_kind: 'user',
          body: trimmed,
          created_at: new Date().toISOString(),
        } as CompanionMessage,
      ]
      await scrollStreamToBottom()
    } else {
      loadError.value = error instanceof Error ? error.message : String(error)
    }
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
    entryModelJson: option.entryModelJson ?? null,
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
    denvBindings.refreshBindings().catch(() => []),
    channelBridge.refreshChannelBridges().catch(() => []),
  ])
  if (avatarsRes.status === 'fulfilled') live2dAvatars.value = avatarsRes.value
  if (connRes.status === 'fulfilled') connections.value = connRes.value
  if (projectsRes.status === 'fulfilled' && Array.isArray(projectsRes.value)) {
    projects.value = projectsRes.value
    if (!dispatchProjectId.value && projects.value[0]) {
      dispatchProjectId.value = projects.value[0].id
    }
  }
  if (!bridgeSelectedBindingId.value && denvBindings.bindings.value[0]) {
    bridgeSelectedBindingId.value = denvBindings.bindings.value[0].id
  }
  void channelBridge.flushBridgeOutbox().catch(() => 0)
}

watch(
  () => props.initialCompanionId,
  (id) => {
    if (id) {
      activeTopicId.value = null
      activeTopicParentGroupId.value = null
      selectConversation(null)
      selectCompanion(id)
    }
  },
  { immediate: true },
)

watch(
  [() => currentCompanion.value?.id, () => activeGroup.value?.id, () => activeTopicId.value],
  () => {
    avatarEditorOpen.value = false
    quickEditOpen.value = false
    void loadQuickModelState()
    void loadConversationMessages()
  },
  { immediate: true },
)

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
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
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  window.removeEventListener('pointermove', onCardResizeMove)
  window.removeEventListener('pointerup', onCardResizeEnd)
  window.removeEventListener('pointercancel', onCardResizeEnd)
})
</script>

<template>
  <!-- Tinadec Partner Independent Window:
       1) Left Card (full-height, SINGLE brand lockup [眼镜 Logo + Tinadec SVG + PARTNER], DS Bot sidebar rhythm, collapsible)
       2) Right Stage Column (36px frameless window chrome strip -> Center Conversation Card + Right Tools & Partner Inbox Card) -->
  <div
    class="companion-desk-shell"
    :class="{ 'is-macos': isElectronMac, 'is-resizing': activeResizePane !== null }"
    v-bind="panelDataAttrs"
    data-testid="companion-minimal-workspace"
  >
    <!-- CARD 1: Full-height Left Partner Switching Card (DS Bot rhythm + Tinadec card surface) -->
    <aside
      class="desk-card desk-nav-card"
      :class="{ 'is-collapsed': navCollapsed }"
      :style="[panelStyle, { width: navCollapsed ? '58px' : `${navCardWidth}px` }]"
      v-bind="panelDataAttrs"
      data-testid="companion-minimal-list"
    >
      <!-- SINGLE Unified Brand Lockup (ZERO duplicate logo/title anywhere else in the window) -->
      <div class="desk-brand-bar" :class="{ 'is-macos-spacer': isElectronMac }">
        <div class="desk-brand-lockup" data-testid="partner-brand-lockup">
          <BrandLogo :size="15" class="desk-brand-logo" />
          <template v-if="!navCollapsed">
            <TinadecCalligraphy :size="14" class="desk-brand-wordmark" />
            <span class="desk-partner-badge">PARTNER</span>
          </template>
        </div>

        <button
          v-if="!navCollapsed"
          type="button"
          class="desk-icon-btn desk-collapse-btn"
          :title="t('sidebar.collapse')"
          :aria-label="t('sidebar.collapse')"
          data-testid="companion-nav-collapse"
          @click="toggleNavCollapsed"
        >
          <PanelLeftClose :size="15" />
        </button>
      </div>

      <!-- Collapsed 58px Avatar-Only Rail -->
      <template v-if="navCollapsed">
        <div class="desk-rail-top-actions">
          <button
            type="button"
            class="desk-rail-btn"
            :title="t('sidebar.expand')"
            :aria-label="t('sidebar.expand')"
            data-testid="companion-nav-expand"
            @click="toggleNavCollapsed"
          >
            <PanelLeftOpen :size="15" />
          </button>
        </div>

        <div class="desk-nav-scroll desk-nav-scroll--collapsed">
          <button
            v-for="entry in listEntries"
            :key="entry.key"
            type="button"
            class="desk-collapsed-item"
            :class="{ 'is-active': isEntryActive(entry) }"
            :title="entry.name"
            data-testid="companion-minimal-item"
            @click="handleSelectEntry(entry)"
          >
            <CompanionAvatar
              v-if="entry.kind === 'bot'"
              :companion="entry.bot"
              :live2d-ids="live2dSlugs"
              :size="partnerSize.sidebarCollapsedAvatarPx.value"
              rounded="rounded"
              :animated="true"
              :activity="entry.status"
            />
            <span v-else class="desk-group-square desk-group-square--sm">
              <Hash :size="14" aria-hidden="true" />
            </span>
            <span
              class="desk-avatar-pip"
              :class="`is-${entry.status}`"
              :data-status="entry.status"
              data-testid="companion-status-dot"
              aria-hidden="true"
            />
          </button>
        </div>

        <div class="desk-nav-footer desk-nav-footer--collapsed">
          <button
            type="button"
            class="desk-rail-btn"
            :title="t('companionDesk.backToMain')"
            @click="handleOpenDispatchedInMain(null)"
          >
            <Home :size="15" />
          </button>
        </div>
      </template>

      <!-- Expanded DS Bot-Inspired Sidebar -->
      <template v-else>
        <!-- Primary Action + Quiet Capability Shortcuts -->
        <div class="desk-top-actions">
          <button
            type="button"
            class="desk-primary-cta"
            :class="{ 'is-active': dispatchOpen }"
            data-testid="companion-sidebar-dispatch-cta"
            @click="dispatchOpen = !dispatchOpen"
          >
            <Plus :size="14" aria-hidden="true" />
            <span>{{ t('companionDesk.dispatchSession') }}</span>
          </button>

          <button
            type="button"
            class="desk-shortcut-row"
            :class="{ 'is-active': infoDrawerOpen && rightTab === 'schedules' }"
            data-testid="companion-nav-schedules"
            @click="openRightTool('schedules')"
          >
            <CalendarClock :size="14" class="desk-shortcut-icon" />
            <span class="desk-shortcut-label">{{ t('companionDesk.navSchedules') }}</span>
          </button>

          <button
            type="button"
            class="desk-shortcut-row"
            :class="{ 'is-active': infoDrawerOpen && rightTab === 'channels' }"
            data-testid="companion-nav-channels"
            @click="openRightTool('channels')"
          >
            <Radio :size="14" class="desk-shortcut-icon" />
            <span class="desk-shortcut-label">{{ t('companionDesk.navChannels') }}</span>
            <span v-if="connectedChannelsCount > 0" class="desk-live-pip" aria-hidden="true" />
          </button>
        </div>

        <!-- Partners & Messages Section Header with DS Bot inline [ 🔍 ··· + ] tools -->
        <div class="desk-section-head">
          <span class="desk-section-title">{{ t('companionDesk.sectionMessages') }}</span>
          <div class="desk-section-tools">
            <button
              type="button"
              class="desk-tool-btn"
              :class="{ 'is-active': searchOpen }"
              :title="t('companionDesk.searchPlaceholder')"
              :aria-label="t('companionDesk.searchPlaceholder')"
              data-testid="companion-search-toggle"
              @click="searchOpen = !searchOpen; if (!searchOpen) searchQuery = ''"
            >
              <Search :size="13" />
            </button>

            <div ref="displayMenuWrapRef" class="desk-display-wrap">
              <button
                type="button"
                class="desk-tool-btn"
                :class="{ 'is-active': displayMenuOpen }"
                :title="t('companionDesk.displayOptions')"
                :aria-label="t('companionDesk.displayOptions')"
                data-testid="companion-display-toggle"
                @click="displayMenuOpen = !displayMenuOpen"
              >
                <MoreHorizontal :size="13" />
              </button>

              <div
                v-if="displayMenuOpen"
                class="desk-display-popover"
                role="menu"
                data-testid="companion-display-popover"
              >
                <button
                  type="button"
                  role="menuitemcheckbox"
                  :aria-checked="showPreviews"
                  class="desk-display-option"
                  @click="showPreviews = !showPreviews"
                >
                  <span class="desk-display-option-label">{{ t('companionDesk.showPreview') }}</span>
                  <span class="desk-switch" :class="{ 'is-on': showPreviews }" aria-hidden="true">
                    <span class="desk-switch-thumb" />
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  :aria-checked="showTimestamps"
                  class="desk-display-option"
                  @click="showTimestamps = !showTimestamps"
                >
                  <span class="desk-display-option-label">{{ t('companionDesk.showTimestamp') }}</span>
                  <span class="desk-switch" :class="{ 'is-on': showTimestamps }" aria-hidden="true">
                    <span class="desk-switch-thumb" />
                  </span>
                </button>
                <div class="desk-menu-divider" role="separator" />
                <div class="desk-display-size-wrap" @click.stop>
                  <PartnerDisplaySizeControl
                    mode="compact"
                    :surfaces="['sidebar', 'stage']"
                  />
                </div>
              </div>
            </div>

            <div ref="createMenuWrapRef" class="desk-display-wrap">
              <button
                type="button"
                class="desk-tool-btn"
                :class="{ 'is-active': createMenuOpen || createOpen || createGroupOpen }"
                :title="t('companionDesk.newCompanion')"
                :aria-label="t('companionDesk.newCompanion')"
                data-testid="companion-create-toggle"
                @click="createMenuOpen = !createMenuOpen"
              >
                <Plus :size="14" />
              </button>

              <div
                v-if="createMenuOpen"
                class="desk-display-popover desk-create-popover"
                role="menu"
                data-testid="companion-create-menu"
              >
                <button
                  type="button"
                  role="menuitem"
                  class="desk-display-option"
                  data-testid="companion-create-bot-option"
                  @click="openAcquireModal('blank')"
                >
                  <span class="desk-create-menu-item">
                    <UserPlus :size="13" />
                    <span>{{ t('partnerAcquire.menuCreatePartner') }}</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="desk-display-option"
                  data-testid="companion-create-templates-option"
                  @click="openAcquireModal('templates')"
                >
                  <span class="desk-create-menu-item">
                    <Sparkles :size="13" />
                    <span>{{ t('partnerAcquire.menuTemplatesAwaken') }}</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="desk-display-option"
                  data-testid="companion-create-group-option"
                  @click="openCreateGroupForm"
                >
                  <span class="desk-create-menu-item">
                    <Users :size="13" />
                    <span>{{ t('companionDesk.newGroup') }}</span>
                  </span>
                </button>
                <div class="desk-menu-divider" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  class="desk-display-option"
                  data-testid="companion-create-import-option"
                  @click="openAcquireModal('import')"
                >
                  <span class="desk-create-menu-item">
                    <FileArchive :size="13" />
                    <span>{{ t('partnerAcquire.menuImportBundle') }}</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="desk-display-option"
                  data-testid="companion-open-asset-library"
                  @click="openAssetLibrary"
                >
                  <span class="desk-create-menu-item">
                    <Library :size="13" />
                    <span>{{ t('partnerAcquire.menuAssetLibrary') }}</span>
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- Inline Search Input -->
        <div v-if="searchOpen" class="desk-search-wrap">
          <input
            v-model="searchQuery"
            type="text"
            class="desk-mini-input"
            :placeholder="t('companionDesk.searchPlaceholder')"
            data-testid="companion-search-input"
          />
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

        <!-- Inline Quick Create Partner Group Form -->
        <form
          v-if="createGroupOpen"
          class="desk-inline-create"
          data-testid="companion-create-group-form"
          @submit.prevent="handleCreateGroup"
        >
          <input
            v-model="createGroupTitle"
            type="text"
            class="desk-mini-input"
            :placeholder="t('companionDesk.groupNamePlaceholder')"
            required
          />
          <div class="desk-group-member-chips">
            <button
              v-for="bot in activeCompanions"
              :key="bot.id"
              type="button"
              class="desk-member-chip"
              :class="{ 'is-selected': createGroupMemberIds.includes(bot.id) }"
              @click="toggleCreateGroupMember(bot.id)"
            >
              <CompanionAvatar :companion="bot" :live2d-ids="live2dSlugs" :size="15" rounded="rounded" :animated="false" />
              <span>{{ bot.name }}</span>
            </button>
          </div>
          <div class="desk-inline-create-actions">
            <button type="button" class="desk-mini-btn" @click="createGroupOpen = false">
              {{ t('common.cancel') }}
            </button>
            <button type="submit" class="desk-mini-btn is-primary" :disabled="!createGroupTitle.trim() || creatingGroup">
              {{ t('companionDesk.createGroupAction') }}
            </button>
          </div>
        </form>

        <!-- DS Bot-Style Companion & Group List (34px live avatars + collapsible group sub-topics + Denv badge) -->
        <div class="desk-nav-scroll">
          <div
            v-for="entry in listEntries"
            :key="entry.key"
            class="desk-nav-entry-wrap"
          >
            <div class="desk-nav-row-shell">
              <button
                v-if="entry.kind === 'group'"
                type="button"
                class="desk-tree-chevron"
                :aria-expanded="Boolean(expandedGroupIds[entry.id])"
                :title="t('companionDesk.subTopics')"
                data-testid="companion-group-topics-toggle"
                @click.stop="toggleGroupTopics(entry.id)"
              >
                <component :is="expandedGroupIds[entry.id] ? ChevronDown : ChevronRight" :size="12" />
              </button>

              <button
                type="button"
                class="desk-nav-item"
                :class="{ 'is-active': isEntryActive(entry), 'has-chevron': entry.kind === 'group' }"
                data-testid="companion-minimal-item"
                @click="handleSelectEntry(entry)"
              >
                <span class="desk-nav-avatar-square">
                  <CompanionAvatar
                    v-if="entry.kind === 'bot'"
                    :companion="entry.bot"
                    :live2d-ids="live2dSlugs"
                    :size="partnerSize.sidebarAvatarPx.value"
                    rounded="rounded"
                    :animated="true"
                    :activity="entry.status"
                  />
                  <span
                    v-else
                    class="desk-group-square"
                    :style="{ width: `${partnerSize.sidebarAvatarPx.value}px`, height: `${partnerSize.sidebarAvatarPx.value}px` }"
                  >
                    <Hash :size="15" aria-hidden="true" />
                  </span>
                  <span
                    class="desk-avatar-pip"
                    :class="`is-${entry.status}`"
                    :data-status="entry.status"
                    data-testid="companion-status-dot"
                    aria-hidden="true"
                  />
                </span>

                <span class="desk-nav-copy">
                  <span class="desk-nav-top-line">
                    <span class="desk-nav-name">{{ entry.name }}</span>
                    <span
                      v-if="entry.kind === 'group' && channelBridge.getBridgeForConversation(entry.id)"
                      class="desk-denv-mini-badge"
                      data-testid="companion-group-denv-badge"
                    >
                      Denv
                    </span>
                    <span v-if="showTimestamps && entry.updatedAt" class="desk-nav-time">
                      {{ formatShortTime(entry.updatedAt) }}
                    </span>
                  </span>
                  <span v-if="showPreviews" class="desk-nav-preview">{{ entry.preview }}</span>
                </span>
              </button>
            </div>

            <!-- Collapsible Group Sub-Topics Tree -->
            <div
              v-if="entry.kind === 'group' && expandedGroupIds[entry.id]"
              class="desk-subtopic-tree"
              data-testid="companion-group-subtopic-tree"
            >
              <div
                v-for="topicItem in activeTopicsForGroup(entry.id)"
                :key="topicIdOf(topicItem)"
                class="desk-subtopic-row"
                :class="{ 'is-active': activeTopicId === topicIdOf(topicItem) }"
                data-testid="companion-subtopic-item"
              >
                <button
                  type="button"
                  class="desk-subtopic-btn"
                  @click="selectSubTopic(entry.id, topicIdOf(topicItem))"
                >
                  <MessageSquare :size="11" class="desk-subtopic-icon" />
                  <span class="desk-subtopic-label">{{ topicTitleOf(topicItem) }}</span>
                  <span v-if="topicItem.reply_count > 0" class="desk-subtopic-count">{{ topicItem.reply_count }}</span>
                </button>
                <button
                  type="button"
                  class="desk-subtopic-archive-btn"
                  :title="t('companionDesk.archiveTopic')"
                  :aria-label="t('companionDesk.archiveTopic')"
                  data-testid="companion-subtopic-archive-btn"
                  @click.stop="channelBridge.toggleTopicArchived(topicIdOf(topicItem))"
                >
                  <Archive :size="11" />
                </button>
              </div>

              <!-- Quick Inline New Sub-Topic Form -->
              <form
                v-if="newTopicGroupId === entry.id"
                class="desk-subtopic-create"
                @submit.prevent="handleCreateSubTopic(entry.id)"
              >
                <input
                  v-model="newTopicDraft"
                  type="text"
                  class="desk-mini-input"
                  :placeholder="t('companionDesk.subTopicPlaceholder')"
                  data-testid="companion-new-subtopic-input"
                />
                <button type="submit" class="desk-mini-btn is-primary" :disabled="!newTopicDraft.trim() || creatingTopic">
                  <Plus :size="11" />
                </button>
              </form>

              <div class="desk-subtopic-footer">
                <button
                  type="button"
                  class="desk-subtopic-add-btn"
                  data-testid="companion-new-subtopic-toggle"
                  @click="newTopicGroupId = newTopicGroupId === entry.id ? null : entry.id"
                >
                  <Plus :size="11" />
                  <span>{{ t('companionDesk.newSubTopic') }}</span>
                </button>

                <button
                  v-if="archivedTopicsForGroup(entry.id).length > 0"
                  type="button"
                  class="desk-subtopic-add-btn"
                  @click="showArchivedTopicsByGroup[entry.id] = !showArchivedTopicsByGroup[entry.id]"
                >
                  <Archive :size="10" />
                  <span>{{ t('companionDesk.archivedTopics', { count: archivedTopicsForGroup(entry.id).length }) }}</span>
                </button>
              </div>

              <template v-if="showArchivedTopicsByGroup[entry.id]">
                <div
                  v-for="archItem in archivedTopicsForGroup(entry.id)"
                  :key="`arch-${topicIdOf(archItem)}`"
                  class="desk-subtopic-row is-archived"
                >
                  <button
                    type="button"
                    class="desk-subtopic-btn"
                    @click="selectSubTopic(entry.id, topicIdOf(archItem))"
                  >
                    <MessageSquare :size="11" class="desk-subtopic-icon" />
                    <span class="desk-subtopic-label">{{ topicTitleOf(archItem) }}</span>
                  </button>
                  <button
                    type="button"
                    class="desk-subtopic-archive-btn"
                    :title="t('companionDesk.unarchiveTopic')"
                    @click.stop="channelBridge.toggleTopicArchived(topicIdOf(archItem))"
                  >
                    <ArchiveRestore :size="11" />
                  </button>
                </div>
              </template>
            </div>
          </div>
        </div>

        <!-- Quiet Single-Row Footer -->
        <div class="desk-nav-footer">
          <button
            type="button"
            class="desk-util-row"
            @click="handleOpenDispatchedInMain(null)"
          >
            <Home :size="14" class="desk-util-icon" />
            <span class="desk-util-label">{{ t('companionDesk.backToMain') }}</span>
          </button>

          <button
            v-if="showBackToCompact"
            type="button"
            class="desk-icon-btn"
            :title="t('common.close')"
            @click="emit('back-compact')"
          >
            <Minimize2 :size="14" />
          </button>
        </div>
      </template>
    </aside>

    <!-- Drag-resize splitter between Left Card and Right Stage Column -->
    <div
      class="desk-card-splitter"
      :class="{ 'is-active': activeResizePane === 'nav', 'is-disabled': navCollapsed }"
      role="separator"
      aria-orientation="vertical"
      data-testid="companion-nav-splitter"
      @pointerdown="startCardResize('nav', $event)"
      @dblclick="resetCardWidth('nav')"
    />

    <!-- RIGHT WORKSPACE COLUMN: Clean 36px window chrome strip -> Center Stage Card + Right Tools/Inbox Card -->
    <div class="desk-workspace-column">
      <!-- Frameless drag strip + Tinadec custom window controls ONLY (ZERO duplicate brand/title) -->
      <div class="companion-desk-windowbar" :class="{ 'is-macos': isElectronMac }">
        <div class="companion-desk-drag-zone" aria-hidden="true" />
        <AppHeader v-if="!isElectronMac" :show-search="false" class="companion-desk-header" />
      </div>

      <div class="desk-stage-row">
        <!-- CARD 2: Center Main Conversation Card (Grok Bot / DS Bot serene stage) -->
        <main
          class="desk-card desk-stage-card"
          :style="panelStyle"
          v-bind="panelDataAttrs"
        >
          <header class="desk-stage-header">
            <div class="desk-stage-header-left">
              <button
                v-if="activeTopic"
                type="button"
                class="desk-back-group-btn"
                data-testid="companion-back-to-group-btn"
                @click="backToParentGroup"
              >
                <ArrowLeft :size="12" />
                <span>{{ activeGroup?.title || t('companionDesk.backToGroup') }}</span>
              </button>
            </div>

            <!-- Centered floating partner / group / sub-topic identity capsule -->
            <button
              type="button"
              class="desk-stage-capsule"
              :class="{ 'is-clickable': !activeGroup }"
              @click="handleCapsuleClick"
            >
              <CompanionAvatar
                v-if="currentCompanion && !activeGroup"
                :companion="currentCompanion"
                :live2d-ids="live2dSlugs"
                :size="22"
                rounded="rounded"
                :animated="true"
                :activity="headerStatus"
              />
              <span v-else class="desk-group-square desk-group-square--xs">
                <MessageSquare v-if="activeTopic" :size="11" aria-hidden="true" />
                <Users v-else :size="11" aria-hidden="true" />
              </span>
              <h1 class="desk-stage-name">{{ headerName }}</h1>
              <span class="desk-stage-dot" :class="`is-${headerStatus}`" :title="headerStatusLabel" />
            </button>

            <div class="desk-stage-actions">
              <!-- Group Member Manager & Denv Bridge Triggers -->
              <div v-if="activeGroup" ref="membersPopoverWrapRef" class="desk-display-wrap">
                <button
                  type="button"
                  class="desk-header-pill"
                  :class="{ 'is-active': membersPopoverOpen }"
                  data-testid="companion-group-members-toggle"
                  @click="membersPopoverOpen = !membersPopoverOpen"
                >
                  <Users :size="12" />
                  <span>{{ t('companionDesk.manageMembers', { count: activeGroupCompanionIds.size }) }}</span>
                </button>

                <div
                  v-if="membersPopoverOpen"
                  class="desk-display-popover desk-group-popover"
                  data-testid="companion-group-members-popover"
                >
                  <div class="desk-popover-list">
                    <div
                      v-for="member in activeGroup.members.filter((m) => m.member_kind === 'companion' && m.companion_id)"
                      :key="member.companion_id || member.display_name"
                      class="desk-popover-member-row"
                    >
                      <span class="desk-popover-member-name">{{ member.display_name }}</span>
                      <button
                        type="button"
                        class="desk-popover-mini-action"
                        :disabled="memberBusyId === member.companion_id"
                        @click="member.companion_id && handleRemoveGroupMember(member.companion_id)"
                      >
                        <UserMinus :size="11" />
                        <span>{{ t('companionDesk.removeMember') }}</span>
                      </button>
                    </div>
                  </div>
                  <div v-if="availableCompanionsToAdd.length > 0" class="desk-popover-divider" />
                  <div v-if="availableCompanionsToAdd.length > 0" class="desk-popover-list">
                    <button
                      v-for="bot in availableCompanionsToAdd"
                      :key="bot.id"
                      type="button"
                      class="desk-display-option"
                      :disabled="memberBusyId === bot.id"
                      @click="handleAddGroupMember(bot.id)"
                    >
                      <span class="desk-create-menu-item">
                        <UserPlus :size="12" />
                        <span>{{ bot.name }}</span>
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              <div v-if="activeGroup" ref="bridgePopoverWrapRef" class="desk-display-wrap">
                <button
                  type="button"
                  class="desk-header-pill"
                  :class="{ 'is-active': bridgePopoverOpen || Boolean(activeGroupBridge) }"
                  data-testid="companion-group-bridge-toggle"
                  @click="bridgePopoverOpen = !bridgePopoverOpen"
                >
                  <Globe :size="12" />
                  <span>
                    {{ activeGroupBridge
                      ? t('companionDesk.bridgedToDenv', { space: activeGroupBridge.spaceName })
                      : t('companionDesk.bridgeToDenv') }}
                  </span>
                </button>

                <div
                  v-if="bridgePopoverOpen"
                  class="desk-display-popover desk-group-popover"
                  data-testid="companion-group-bridge-popover"
                >
                  <template v-if="activeGroupBridge">
                    <div class="desk-bridge-info-line">
                      <Link2 :size="12" />
                      <span>#{{ activeGroupBridge.denvChannelName }} · {{ activeGroupBridge.spaceName }}</span>
                    </div>
                    <div v-if="channelBridge.queuedCount.value > 0" class="desk-bridge-queued-line">
                      {{ t('companionDesk.bridgeOfflineQueued', { count: channelBridge.queuedCount.value }) }}
                    </div>
                    <button
                      type="button"
                      class="desk-display-option"
                      data-testid="companion-group-unbridge-btn"
                      @click="handleUnbridgeActiveGroup"
                    >
                      <span class="desk-create-menu-item">
                        <Unlink :size="12" />
                        <span>{{ t('companionDesk.unbridgeFromDenv') }}</span>
                      </span>
                    </button>
                  </template>
                  <template v-else>
                    <select
                      v-if="denvBindings.bindings.value.length > 0"
                      v-model="bridgeSelectedBindingId"
                      class="desk-mini-input"
                    >
                      <option v-for="b in denvBindings.bindings.value" :key="b.id" :value="b.id">
                        {{ b.space_name }}
                      </option>
                    </select>
                    <div class="desk-bridge-mode-row">
                      <button
                        type="button"
                        class="desk-mini-btn"
                        :class="{ 'is-primary': bridgeHistoryMode === 'from_now' }"
                        @click="bridgeHistoryMode = 'from_now'"
                      >
                        {{ t('companionDesk.bridgeHistoryFromNow') }}
                      </button>
                      <button
                        type="button"
                        class="desk-mini-btn"
                        :class="{ 'is-primary': bridgeHistoryMode === 'recent_summary' }"
                        @click="bridgeHistoryMode = 'recent_summary'"
                      >
                        {{ t('companionDesk.bridgeHistorySummary') }}
                      </button>
                    </div>
                    <button
                      type="button"
                      class="desk-mini-btn is-primary"
                      :disabled="denvBindings.bindings.value.length === 0 || bridgingGroup"
                      data-testid="companion-group-bridge-confirm"
                      @click="handleBridgeActiveGroup"
                    >
                      {{ t('companionDesk.bridgeToDenv') }}
                    </button>
                  </template>
                </div>
              </div>

              <button
                type="button"
                :class="[
                  navCollapsed ? 'desk-dispatch-trigger' : 'desk-icon-btn',
                  { 'is-active': dispatchOpen },
                ]"
                :title="t('companionDesk.dispatchSession')"
                :aria-label="t('companionDesk.dispatchSession')"
                data-testid="companion-dispatch-session-btn"
                @click="dispatchOpen = !dispatchOpen"
              >
                <Briefcase :size="navCollapsed ? 13 : 15" aria-hidden="true" />
                <span v-if="navCollapsed">{{ t('companionDesk.dispatchSession') }}</span>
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

              <!-- Inline Dispatched Work Session Cards -->
              <section
                v-for="work in companionDispatchedSessions.slice(0, 2)"
                :key="work.id"
                class="desk-inline-card desk-work-card"
                data-testid="companion-dispatched-card"
              >
                <div class="desk-inline-card-head">
                  <span class="desk-work-partner-badge">
                    <PixelPetSprite
                      v-if="work.partner.avatarKind === 'pet'"
                      :pet-slug="work.partner.slug"
                      :sprite-url="work.partner.avatarSrc ?? (petUrlForSlug(work.partner.slug) || null)"
                      :size="16"
                    />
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

              <!-- Inline Partner Recruitment / Pull Approval Cards -->
              <CompanionRecruitmentCard
                v-for="recEvent in inlineRecruitmentEvents"
                :key="recEvent.id"
                :event="recEvent"
                :busy="recruitmentBusyId === recEvent.id"
                :live2d-slugs="live2dSlugs"
                @approve="handleRecruitmentDecision($event, 'approve')"
                @reject="handleRecruitmentDecision($event, 'reject')"
                @undo="handleRecruitmentDecision($event, 'undo')"
                @open-profile="selectCompanion($event); rightTab = 'stage'; infoDrawerOpen = true"
              />

              <!-- Calm Empty Welcome -->
              <div
                v-if="!loadingMessages && messages.length === 0 && relevantProposals.length === 0 && inlineRecruitmentEvents.length === 0"
                class="desk-empty-welcome"
              >
                <CompanionAvatar
                  v-if="currentCompanion && !activeGroup"
                  :companion="currentCompanion"
                  :live2d-ids="live2dSlugs"
                  :size="46"
                  rounded="rounded"
                  :animated="true"
                  :activity="headerStatus"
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

        <!-- Drag-resize splitter between Center Stage Card and Right Tools Card -->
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

        <!-- CARD 3: Right Partner Tools & Partner Inbox Card (DS Bot right-pane harmony adapted to Tinadec) -->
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
                :title="t('companionDesk.stageCardTitle')"
                @click="rightTab = 'stage'"
              >
                <Sparkles :size="13" />
                <span v-if="rightTab === 'stage'">{{ t('companionDesk.stageCardTitle') }}</span>
              </button>
              <button
                type="button"
                role="tab"
                class="desk-right-tab"
                :class="{ 'is-active': rightTab === 'schedules' }"
                :title="t('companionDesk.navSchedules')"
                @click="rightTab = 'schedules'"
              >
                <CalendarClock :size="13" />
                <span v-if="rightTab === 'schedules'">{{ t('companionDesk.navSchedules') }}</span>
              </button>
              <button
                type="button"
                role="tab"
                class="desk-right-tab"
                :class="{ 'is-active': rightTab === 'channels' }"
                :title="t('companionDesk.navChannels')"
                @click="rightTab = 'channels'"
              >
                <Radio :size="13" />
                <span v-if="rightTab === 'channels'">{{ t('companionDesk.navChannels') }}</span>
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

          <!-- Upper Zone: Active Partner Tool (Stage / Schedules / Channels) -->
          <div class="desk-right-body">
            <template v-if="rightTab === 'stage'">
              <div
                ref="stageShowcaseRef"
                class="desk-stage-showcase"
                :style="{ height: `${partnerSize.stageLive2dHeightPx.value}px` }"
                data-testid="companion-live-stage-box"
              >
                <CompanionStage
                  v-if="activeLive2dAvatar"
                  avatar-kind="live2d"
                  :pet-slug="activeLive2dAvatar.id"
                  :entry-model-json="activeLive2dAvatar.entry_model_json"
                  :state="stageState"
                  :speaking="speaking"
                  :emotion="emotion"
                  :height="partnerSize.stageLive2dHeightPx.value"
                />
                <CompanionStage
                  v-else-if="stageSpritePetSlug"
                  avatar-kind="sprite"
                  :pet-slug="stageSpritePetSlug"
                  :state="stageState"
                  :speaking="speaking"
                  :emotion="emotion"
                  :height="partnerSize.stageSpriteHeightPx.value"
                />
                <div v-else-if="currentCompanion" class="desk-stage-portrait">
                  <div class="desk-stage-portrait-ring" :class="`is-${headerStatus}`">
                    <CompanionAvatar
                      :companion="currentCompanion"
                      :live2d-ids="live2dSlugs"
                      :size="partnerSize.stagePortraitPx.value"
                      rounded="rounded"
                      :animated="true"
                      :activity="headerStatus"
                    />
                  </div>
                  <span class="desk-stage-portrait-status">{{ headerStatusLabel }}</span>
                </div>
              </div>

              <div v-if="currentCompanion" class="desk-meta-block">
                <template v-if="quickEditOpen">
                  <form class="desk-quick-edit-form" data-testid="companion-quick-edit-form" @submit.prevent="saveQuickEdit">
                    <input
                      v-model="quickEditName"
                      type="text"
                      maxlength="60"
                      class="desk-mini-input"
                      :placeholder="t('partnerAcquire.nameLabel')"
                      required
                    />
                    <input
                      v-model="quickEditTagline"
                      type="text"
                      maxlength="140"
                      class="desk-mini-input"
                      :placeholder="t('partnerAcquire.taglinePlaceholder')"
                    />
                    <div class="desk-inline-create-actions">
                      <button type="button" class="desk-mini-btn" @click="quickEditOpen = false">
                        {{ t('common.cancel') }}
                      </button>
                      <button type="submit" class="desk-mini-btn is-primary" :disabled="!quickEditName.trim() || savingQuickEdit">
                        {{ t('settings.save') }}
                      </button>
                    </div>
                  </form>
                </template>
                <template v-else>
                  <div class="desk-meta-row">
                    <div class="desk-meta-name-wrap">
                      <span class="desk-meta-name">{{ currentCompanion.name }}</span>
                      <button
                        type="button"
                        class="desk-meta-pencil"
                        :title="t('partnerAcquire.quickEditIdentity')"
                        :aria-label="t('partnerAcquire.quickEditIdentity')"
                        data-testid="companion-quick-edit-btn"
                        @click="openQuickEdit"
                      >
                        <Pencil :size="11" />
                      </button>
                    </div>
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
                </template>

                <!-- Simplified Brain Model Quick Selector (defaults to host default, zero setup required) -->
                <div class="desk-quick-model-row" data-testid="companion-quick-model-row">
                  <label class="desk-quick-model-label" for="partner-quick-model-select">
                    {{ t('partnerAcquire.quickModelLabel') }}
                  </label>
                  <select
                    id="partner-quick-model-select"
                    :value="quickModelValue"
                    class="desk-quick-model-select"
                    :disabled="savingQuickModel"
                    data-testid="companion-quick-model-select"
                    @change="handleQuickModelChange"
                  >
                    <option value="">{{ t('partnerAcquire.modelHostDefault') }}</option>
                    <option v-for="opt in quickModelOptions" :key="opt.value" :value="opt.value">
                      {{ opt.label }}
                    </option>
                  </select>
                </div>

                <div class="desk-stage-edit-actions">
                  <button
                    type="button"
                    class="desk-stage-edit-btn"
                    :class="{ 'is-active': avatarEditorOpen }"
                    data-testid="companion-edit-avatar-toggle"
                    @click="toggleInlineAvatarEditor"
                  >
                    <Palette :size="12" />
                    <span>{{ t('companionDesk.editAvatar') }}</span>
                  </button>
                  <button
                    type="button"
                    class="desk-stage-edit-btn"
                    data-testid="companion-edit-profile-btn"
                    @click="profileStudioOpen = true"
                  >
                    <SlidersHorizontal :size="12" />
                    <span>{{ t('companionDesk.editProfile') }}</span>
                  </button>
                  <button
                    type="button"
                    class="desk-stage-edit-btn desk-stage-edit-btn--icon"
                    :disabled="exportingBundle"
                    :title="t('partnerAcquire.exportBundle')"
                    :aria-label="t('partnerAcquire.exportBundle')"
                    data-testid="companion-export-bundle-btn"
                    @click="handleExportPartnerBundle"
                  >
                    <Download :size="12" />
                  </button>
                </div>

                <!-- Live2D Thumbnail Customizer (always visible when active partner uses Live2D) -->
                <Live2dThumbnailControls
                  v-if="activeLive2dAvatar"
                  :model-id="activeLive2dAvatar.id"
                  :companion-id="currentCompanion.id"
                  :companion-name="currentCompanion.name"
                  :stage-container-el="stageShowcaseRef"
                  @sync-bundle-toggle="handleLive2dSyncBundleToggle"
                />

                <!-- Inline Equal 4-Mode Avatar Picker (Pets / Live2D / Photo / Vector) -->
                <div v-if="avatarEditorOpen" class="desk-inline-avatar-editor" data-testid="companion-inline-avatar-editor">
                  <CompanionAvatarPicker
                    v-model="avatarDraft"
                    :companion-id="currentCompanion.id"
                    :companion-name="currentCompanion.name"
                    :live2d-avatars="live2dAvatars"
                    scope="partner-desk"
                    :compact="true"
                    @live2d-imported="handleLive2dImported"
                    @open-library="openAssetLibrary"
                  />
                  <div class="desk-inline-create-actions">
                    <button type="button" class="desk-mini-btn" @click="avatarEditorOpen = false">
                      {{ t('common.cancel') }}
                    </button>
                    <button
                      type="button"
                      class="desk-mini-btn is-primary"
                      :disabled="savingAvatar"
                      data-testid="companion-save-avatar-btn"
                      @click="saveInlineAvatar"
                    >
                      {{ t('companionDesk.saveAvatar') }}
                    </button>
                  </div>
                </div>
              </div>
            </template>

            <template v-else-if="rightTab === 'schedules'">
              <div class="desk-sub-title">{{ t('companionDesk.schedulesTitle') }}</div>
              <CompanionSchedulePlanTodoPanel
                v-if="currentCompanion"
                :companion="currentCompanion"
                :active-conversation-id="activeConversationId"
              />
            </template>

            <template v-else-if="rightTab === 'channels'">
              <div class="desk-channel-subtabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  class="desk-channel-subtab"
                  :class="{ 'is-active': channelSubTab === 'denv' }"
                  data-testid="companion-channel-tab-denv"
                  @click="channelSubTab = 'denv'"
                >
                  <Globe :size="12" />
                  <span>{{ t('companionDesk.channelTabDenv') }}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  class="desk-channel-subtab"
                  :class="{ 'is-active': channelSubTab === 'connectors' }"
                  data-testid="companion-channel-tab-connectors"
                  @click="channelSubTab = 'connectors'"
                >
                  <Radio :size="12" />
                  <span>{{ t('companionDesk.channelTabConnectors') }}</span>
                </button>
              </div>

              <div v-if="channelSubTab === 'denv'" class="desk-embedded-panel" data-testid="companion-denv-bridge-embedded">
                <CompanionDenvBridgePanel
                  :companions="activeCompanions"
                  :live2d-slugs="live2dSlugs"
                />
              </div>

              <div v-else class="desk-embedded-panel" data-testid="companion-connectors-embedded">
                <CompanionConnectionPanel
                  v-if="currentCompanion"
                  :companion-id="currentCompanion.id"
                />
              </div>
            </template>
          </div>

          <!-- Lower Zone: Collapsible Partner Inbox (organically combines proposals + dispatched sessions) -->
          <section class="desk-inbox-dock" data-testid="partner-inbox-dock">
            <button
              type="button"
              class="desk-inbox-head"
              :aria-expanded="inboxExpanded"
              @click="inboxExpanded = !inboxExpanded"
            >
              <component :is="inboxExpanded ? ChevronDown : ChevronRight" :size="13" class="desk-inbox-chevron" />
              <Inbox :size="13" class="desk-inbox-icon" />
              <span class="desk-inbox-title">{{ t('companionDesk.inboxTitle') }}</span>
              <span class="desk-inbox-count">{{ inboxTotalCount }}</span>
            </button>

            <div v-if="inboxExpanded" class="desk-inbox-body">
              <p v-if="inboxTotalCount === 0" class="desk-sub-empty">
                {{ t('companionDesk.inboxEmpty') }}
              </p>

              <!-- Pending Proposals in Inbox -->
              <div
                v-for="prop in relevantProposals"
                :key="`inb-p-${prop.proposalId}`"
                class="desk-inbox-row"
              >
                <div class="desk-inbox-row-top">
                  <span class="desk-inbox-dot is-pending" />
                  <span class="desk-inbox-row-title">{{ prop.action }}</span>
                </div>
                <div class="desk-inbox-row-actions">
                  <button
                    type="button"
                    class="desk-inbox-mini-btn is-primary"
                    @click="handleProposalAction(prop.proposalId, 'approve')"
                  >{{ t('workspaceAxis.approveAction') }}</button>
                  <button
                    type="button"
                    class="desk-inbox-mini-btn"
                    @click="handleProposalAction(prop.proposalId, 'dismiss')"
                  >{{ t('workspaceAxis.dismissAction') }}</button>
                </div>
              </div>

              <!-- Dispatched Work Sessions in Inbox -->
              <div
                v-for="work in companionDispatchedSessions"
                :key="`inb-w-${work.id}`"
                class="desk-inbox-row"
              >
                <div class="desk-inbox-row-top">
                  <PixelPetSprite
                    v-if="work.partner.avatarKind === 'pet'"
                    :pet-slug="work.partner.slug"
                    :sprite-url="work.partner.avatarSrc ?? (petUrlForSlug(work.partner.slug) || null)"
                    :size="14"
                  />
                  <CompanionAvatar v-else-if="work.partner.avatarKind === 'avatar'" :avatar="work.partner.slug" :name="work.partner.name" :size="14" rounded="circle" />
                  <Sparkles v-else :size="11" />
                  <span class="desk-inbox-row-title">{{ work.title }}</span>
                </div>
                <div class="desk-inbox-row-foot">
                  <span class="desk-inbox-meta">{{ work.projectName }} · {{ work.partner.name }}</span>
                  <button
                    type="button"
                    class="desk-inbox-jump"
                    @click="handleOpenDispatchedInMain(work.sessionId)"
                  >
                    <span>{{ t('companionDesk.takeOverInMain') }}</span>
                    <ArrowUpRight :size="11" />
                  </button>
                </div>
              </div>
            </div>
          </section>
        </aside>

        <!-- Collapsed Right Floating Thin Rail (matches Tinadec Main Window right rail) -->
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
            @click="openRightTool('stage')"
          >
            <Sparkles :size="15" />
          </button>
          <button
            type="button"
            class="desk-rail-btn"
            :title="t('companionDesk.navSchedules')"
            @click="openRightTool('schedules')"
          >
            <CalendarClock :size="15" />
          </button>
          <button
            type="button"
            class="desk-rail-btn"
            :title="t('companionDesk.navChannels')"
            @click="openRightTool('channels')"
          >
            <Radio :size="15" />
          </button>
          <button
            type="button"
            class="desk-rail-btn desk-rail-btn--inbox"
            :title="t('companionDesk.inboxTitle')"
            @click="openRightInbox"
          >
            <Inbox :size="15" />
            <span v-if="inboxTotalCount > 0" class="desk-rail-badge">{{ inboxTotalCount }}</span>
          </button>
        </aside>
      </div>
    </div>

    <!-- Unified Partner Acquisition Modal (Blank / Templates & Awaken / Import Bundle / Git) -->
    <PartnerAcquireModal
      v-if="acquireModalOpen"
      :initial-tab="acquireModalTab"
      :live2d-avatars="live2dAvatars"
      @close="acquireModalOpen = false"
      @created="handlePartnerCreated"
      @live2d-imported="handleLive2dImported"
      @open-library="acquireModalOpen = false; assetLibraryOpen = true"
    />

    <!-- Embedded Partner Asset Library (Petdex Pixel Pets + Live2D Folder Import + Cubism Core SDK) -->
    <div
      v-if="assetLibraryOpen"
      class="desk-studio-backdrop"
      data-testid="companion-asset-library-overlay"
      @click.self="assetLibraryOpen = false"
    >
      <div class="desk-studio-sheet desk-library-sheet">
        <header class="desk-library-head">
          <div class="desk-library-title-wrap">
            <Library :size="15" />
            <h2 class="desk-library-title">{{ t('partnerAcquire.menuAssetLibrary') }}</h2>
          </div>
          <button
            type="button"
            class="desk-icon-btn"
            :aria-label="t('common.close')"
            data-testid="companion-asset-library-close"
            @click="assetLibraryOpen = false"
          >
            <X :size="15" />
          </button>
        </header>
        <div class="desk-library-body">
          <PetsSection
            :embedded="true"
            :live2d-avatars="live2dAvatars"
            @avatars-changed="handleAssetLibraryChanged"
          />
        </div>
      </div>
    </div>

    <!-- Full Profile & Persona Studio Overlay (keeps user right inside Partner Desk) -->
    <div
      v-if="profileStudioOpen && currentCompanion"
      class="desk-studio-backdrop"
      data-testid="companion-profile-studio-overlay"
      @click.self="profileStudioOpen = false"
    >
      <div class="desk-studio-sheet">
        <CompanionProfileStudio
          :companion-id="currentCompanion.id"
          :live2d-avatars="live2dAvatars"
          @back="profileStudioOpen = false"
          @saved="handleProfileStudioSaved"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Outer Frameless Canvas — transparent so the synced main-window background layer shines through */
.companion-desk-shell {
  position: relative;
  display: flex;
  width: 100%;
  height: 100vh;
  padding: 8px;
  gap: 0;
  box-sizing: border-box;
  overflow: hidden;
  background: transparent;
  color: var(--text-primary);
  font-family: var(--font-sans, inherit);
}

:global(:root[data-theme="light"]) .companion-desk-shell {
  background: transparent;
}

.companion-desk-shell.is-resizing {
  user-select: none;
  cursor: col-resize;
}

.desk-card {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-radius: 14px;
  border: 1px solid var(--material-panel-border, var(--border-card, var(--border-default)));
  background: var(--surface-section, var(--bg-secondary));
  box-shadow: var(--shadow-card-subtle);
  overflow: hidden;
  backdrop-filter: var(--material-filter-section, none);
  -webkit-backdrop-filter: var(--material-filter-section, none);
}

/* ── CARD 1: Left Partner Card (Full Height, Single Brand Lockup, DS Bot Rhythm) ── */
.desk-nav-card {
  flex-shrink: 0;
  height: 100%;
  transition: width 160ms cubic-bezier(0.16, 1, 0.3, 1);
}

.companion-desk-shell.is-resizing .desk-nav-card {
  transition: none;
}

.desk-brand-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 10px 10px 12px;
  flex-shrink: 0;
  -webkit-app-region: drag;
}

.desk-brand-bar.is-macos-spacer {
  padding-top: 34px;
}

.desk-nav-card.is-collapsed .desk-brand-bar {
  justify-content: center;
  padding: 12px 6px 6px;
}

.desk-brand-lockup {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.desk-brand-logo {
  color: var(--text-primary);
  flex-shrink: 0;
}

.desk-brand-wordmark {
  color: var(--text-primary);
  flex-shrink: 0;
  transform: translateY(0.5px);
}

/* Crisp monochrome [PARTNER] tag matching DS Bot's [HARNESS] lockup */
.desk-partner-badge {
  display: inline-flex;
  align-items: center;
  height: 16px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--text-primary);
  color: var(--bg-primary);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.06em;
  line-height: 1;
  flex-shrink: 0;
}

.desk-collapse-btn {
  -webkit-app-region: no-drag;
}

/* DS Bot Top Action Zone */
.desk-top-actions {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 2px 10px 8px;
  flex-shrink: 0;
}

.desk-primary-cta {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 34px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid var(--border-default);
  background: var(--surface-raised, var(--bg-tertiary));
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  margin-bottom: 4px;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.desk-primary-cta:hover,
.desk-primary-cta.is-active {
  background: var(--surface-hover);
  border-color: color-mix(in srgb, var(--text-primary) 26%, var(--border-default));
}

.desk-shortcut-row {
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
  font-size: 12.5px;
  font-weight: 450;
  text-align: left;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}

.desk-shortcut-row:hover,
.desk-shortcut-row.is-active {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.desk-shortcut-icon {
  flex-shrink: 0;
  opacity: 0.85;
}

.desk-shortcut-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* DS Bot Section Header: [ 伙伴与消息   🔍  ···  + ] */
.desk-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 10px 4px 14px;
  flex-shrink: 0;
}

.desk-section-title {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-muted);
}

.desk-section-tools {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.desk-tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}

.desk-tool-btn:hover,
.desk-tool-btn.is-active {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.desk-display-wrap {
  position: relative;
}

.desk-display-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 60;
  min-width: 176px;
  padding: 5px;
  border-radius: 10px;
  border: 1px solid var(--border-default);
  background: var(--bg-overlay, var(--bg-secondary));
  box-shadow: var(--shadow-elevated, var(--shadow-panel));
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.desk-display-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  font-family: inherit;
  font-size: 12px;
  font-weight: 450;
  color: var(--text-primary);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 110ms ease;
}

.desk-display-option:hover {
  background: var(--bg-hover, var(--surface-hover));
}

.desk-display-option-label {
  white-space: nowrap;
}

.desk-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 28px;
  height: 16px;
  padding: 2px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text-muted) 32%, transparent);
  transition: background-color 150ms ease;
  flex-shrink: 0;
}

.desk-switch.is-on {
  background: var(--text-primary);
}

.desk-switch-thumb {
  width: 12px;
  height: 12px;
  border-radius: 999px;
  background: var(--bg-primary);
  transform: translateX(0);
  transition: transform 150ms cubic-bezier(0.16, 1, 0.3, 1);
}

.desk-switch.is-on .desk-switch-thumb {
  transform: translateX(12px);
}

.desk-search-wrap {
  padding: 2px 10px 6px;
  flex-shrink: 0;
}

.desk-inline-create {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 10px 8px;
  padding: 8px;
  border-radius: 9px;
  border: 1px solid var(--border-default);
  background: var(--bg-overlay, var(--bg-tertiary));
}

.desk-mini-input {
  width: 100%;
  box-sizing: border-box;
  height: 28px;
  padding: 0 8px;
  border-radius: 7px;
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

/* DS Bot Companion Rows */
.desk-nav-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 4px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.desk-nav-scroll--collapsed {
  align-items: center;
  padding: 6px 4px;
  gap: 6px;
}

.desk-nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px 8px;
  border: 1px solid transparent;
  border-radius: 9px;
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
  border-color: var(--border-card-active, var(--border-subtle, transparent));
}

.desk-nav-avatar-square {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
  border-radius: 9px;
}

.desk-avatar-pip {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  border: 1.5px solid var(--bg-secondary);
}

.desk-avatar-pip.is-idle {
  background: color-mix(in srgb, var(--text-muted) 52%, transparent);
}

.desk-avatar-pip.is-running {
  background: #10b981;
}

.desk-avatar-pip.is-pending {
  background: #f59e0b;
}

.desk-group-square {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: var(--surface-hover);
  color: var(--text-secondary);
}

.desk-group-square--sm {
  width: 32px;
  height: 32px;
}

.desk-group-square--xs {
  width: 20px;
  height: 20px;
  border-radius: 6px;
}

.desk-nav-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.desk-nav-top-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.desk-nav-name {
  font-size: 13px;
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desk-nav-time {
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
  flex-shrink: 0;
}

.desk-nav-preview {
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Collapsed Avatar Rail Items */
.desk-rail-top-actions {
  display: flex;
  justify-content: center;
  padding: 2px 0 4px;
}

.desk-collapsed-item {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border-radius: 10px;
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
}

.desk-collapsed-item:hover {
  background: var(--surface-hover);
}

.desk-collapsed-item.is-active {
  background: var(--surface-selected);
  border-color: var(--border-card-active, var(--border-muted));
}

/* Quiet Single-Row Footer — borderless floating rhythm */
.desk-nav-footer {
  padding: 8px 8px 10px;
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.desk-nav-footer--collapsed {
  justify-content: center;
}

.desk-util-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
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

.desk-util-row:hover {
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

.desk-live-pip {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #10b981;
}

/* ── Splitters ───────────────────────────────────────────────── */
.desk-card-splitter {
  position: relative;
  width: 8px;
  flex-shrink: 0;
  cursor: col-resize;
  touch-action: none;
}

.desk-card-splitter.is-disabled {
  cursor: default;
  pointer-events: none;
}

.desk-card-splitter::after {
  content: '';
  position: absolute;
  top: 14px;
  bottom: 14px;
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

/* ── RIGHT WORKSPACE COLUMN (Window Chrome Strip + Center/Right Cards) ── */
.desk-workspace-column {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.companion-desk-windowbar {
  position: relative;
  height: 32px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  margin-bottom: 4px;
}

.companion-desk-windowbar.is-macos {
  height: 16px;
}

.companion-desk-drag-zone {
  position: absolute;
  top: 0;
  left: 0;
  right: 118px;
  bottom: 0;
  -webkit-app-region: drag;
  pointer-events: none;
}

/* Override AppHeader's viewport-fixed .topbar cleanly inside our right column bar */
.companion-desk-windowbar :deep(.topbar) {
  position: static;
  top: auto;
  right: auto;
  height: 32px;
  padding: 0;
  background: transparent;
}

.companion-desk-windowbar :deep(.topbar-brand) {
  display: none;
}

.desk-stage-row {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

/* ── CARD 2: Center Main Conversation Stage Card (inherits global panel material) ── */
.desk-stage-card {
  flex: 1;
  min-width: 0;
}

.desk-stage-header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  height: 48px;
  padding: 0 14px;
  flex-shrink: 0;
}

.desk-stage-capsule {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 11px 0 6px;
  border-radius: 999px;
  border: 0;
  background: color-mix(in srgb, var(--surface-raised, var(--bg-tertiary)) 72%, transparent);
  backdrop-filter: var(--material-filter-raised, none);
  -webkit-backdrop-filter: var(--material-filter-raised, none);
  max-width: 280px;
}

.desk-stage-name {
  margin: 0;
  font-size: 13px;
  font-weight: 550;
  letter-spacing: -0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desk-stage-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--text-muted);
  flex-shrink: 0;
}

.desk-stage-dot.is-running {
  background: #10b981;
}

.desk-stage-dot.is-pending {
  background: #f59e0b;
}

.desk-stage-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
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

/* Inline Work Session Dispatch Panel — floating inset island, no slice line */
.desk-dispatch-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0 12px 8px;
  padding: 10px 14px 12px;
  border-radius: 12px;
  background: var(--surface-raised, var(--surface-section));
  backdrop-filter: var(--material-filter-raised, none);
  -webkit-backdrop-filter: var(--material-filter-raised, none);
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

/* Inline Cards */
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

/* ── CARD 3: Right Partner Tools + Partner Inbox Card ────────── */
.desk-right-card {
  flex-shrink: 0;
}

.desk-right-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 10px 4px;
  flex-shrink: 0;
}

.desk-right-tabs {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.desk-right-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  min-width: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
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
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.desk-stage-showcase {
  min-height: 110px;
  border-radius: 12px;
  border: 0;
  background: radial-gradient(
    circle at 50% 42%,
    color-mix(in srgb, var(--accent-primary) 10%, var(--surface-raised, var(--bg-primary))),
    color-mix(in srgb, var(--surface-section, var(--bg-primary)) 58%, transparent) 78%
  );
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: height 140ms ease;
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
  border-radius: 16px;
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
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-muted);
}

.desk-sub-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.desk-sub-item {
  padding: 10px;
  border-radius: 10px;
  border: 0;
  background: var(--surface-raised, var(--surface-section));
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

/* Lower Zone of Card 3: Floating Inset Partner Inbox Island (zero divider line) */
.desk-inbox-dock {
  flex-shrink: 0;
  margin: 0 8px 8px;
  border-radius: 11px;
  background: color-mix(in srgb, var(--surface-raised, var(--surface-section)) 68%, transparent);
  display: flex;
  flex-direction: column;
  max-height: 44%;
}

.desk-inbox-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
}

.desk-inbox-head:hover {
  background: var(--surface-hover);
}

.desk-inbox-chevron,
.desk-inbox-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.desk-inbox-title {
  flex: 1;
  text-align: left;
}

.desk-inbox-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--surface-selected);
  color: var(--text-primary);
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.desk-inbox-body {
  overflow-y: auto;
  padding: 0 10px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.desk-inbox-row {
  padding: 8px 9px;
  border-radius: 8px;
  border: 0;
  background: var(--surface-section);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.desk-inbox-row-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.desk-inbox-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
}

.desk-inbox-dot.is-pending {
  background: #f59e0b;
}

.desk-inbox-row-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desk-inbox-row-actions,
.desk-inbox-row-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.desk-inbox-meta {
  font-size: 10.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desk-inbox-mini-btn,
.desk-inbox-jump {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: transparent;
  color: var(--text-primary);
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
  flex-shrink: 0;
}

.desk-inbox-mini-btn.is-primary {
  border-color: transparent;
  background: var(--bg-primary-button);
  color: var(--text-on-primary);
}

/* Collapsed Right Floating Thin Rail (matches Tinadec Main Window) */
.desk-right-rail {
  width: 44px;
  margin-left: 8px;
  flex-shrink: 0;
  align-items: center;
  padding: 8px 0;
  gap: 4px;
}

.desk-rail-btn {
  position: relative;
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

.desk-rail-badge {
  position: absolute;
  top: 2px;
  right: 2px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 999px;
  background: var(--bg-primary-button);
  color: var(--text-on-primary);
  font-size: 9px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

/* ── Batch 1: Unified +, Group Tree Sub-Topics, Member/Bridge Popovers, Inline Avatar Editor ── */
.desk-create-menu-item {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  white-space: nowrap;
}

.desk-group-member-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.desk-member-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 7px 0 4px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}

.desk-member-chip.is-selected {
  border-color: var(--text-primary);
  background: var(--bg-selected, var(--surface-hover));
  color: var(--text-primary);
  font-weight: 500;
}

.desk-nav-entry-wrap {
  display: flex;
  flex-direction: column;
}

.desk-nav-row-shell {
  position: relative;
  display: flex;
  align-items: center;
}

.desk-tree-chevron {
  position: absolute;
  left: 2px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.desk-tree-chevron:hover {
  background: var(--bg-hover, var(--surface-hover));
  color: var(--text-primary);
}

.desk-nav-item.has-chevron {
  padding-left: 19px;
}

.desk-denv-mini-badge {
  display: inline-flex;
  align-items: center;
  height: 15px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid var(--border-default);
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  flex-shrink: 0;
}

.desk-subtopic-tree {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 2px 6px 6px 24px;
  padding-left: 4px;
}

.desk-subtopic-row {
  display: flex;
  align-items: center;
  gap: 4px;
  border-radius: 6px;
  padding-right: 4px;
}

.desk-subtopic-row:hover,
.desk-subtopic-row.is-active {
  background: var(--bg-hover, var(--surface-hover));
}

.desk-subtopic-row.is-archived {
  opacity: 0.65;
}

.desk-subtopic-btn {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 6px;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}

.desk-subtopic-row.is-active .desk-subtopic-btn {
  color: var(--text-primary);
  font-weight: 500;
}

.desk-subtopic-icon {
  flex-shrink: 0;
  opacity: 0.72;
}

.desk-subtopic-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desk-subtopic-count {
  font-size: 10px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.desk-subtopic-archive-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  opacity: 0;
  transition: opacity 110ms ease, color 110ms ease;
}

.desk-subtopic-row:hover .desk-subtopic-archive-btn,
.desk-subtopic-row.is-archived .desk-subtopic-archive-btn {
  opacity: 1;
}

.desk-subtopic-archive-btn:hover {
  color: var(--text-primary);
}

.desk-subtopic-create {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 2px;
}

.desk-subtopic-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 2px;
}

.desk-subtopic-add-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}

.desk-subtopic-add-btn:hover {
  background: var(--bg-hover, var(--surface-hover));
  color: var(--text-primary);
}

.desk-back-group-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.desk-back-group-btn:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.desk-stage-capsule.is-clickable {
  cursor: pointer;
}

.desk-header-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 27px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}

.desk-header-pill:hover,
.desk-header-pill.is-active {
  color: var(--text-primary);
  border-color: color-mix(in srgb, var(--text-primary) 30%, var(--border-default));
  background: var(--bg-hover);
}

.desk-group-popover {
  min-width: 210px;
  padding: 8px;
  gap: 6px;
}

.desk-popover-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.desk-popover-member-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 6px;
  font-size: 12px;
}

.desk-popover-member-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desk-popover-mini-action {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  padding: 2px 5px;
}

.desk-popover-mini-action:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.desk-popover-divider {
  height: 0;
  margin: 5px 0;
}

.desk-bridge-info-line {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-primary);
  padding: 2px 4px;
}

.desk-bridge-queued-line {
  font-size: 11px;
  color: var(--accent-warning, #d29922);
  padding: 0 4px;
}

.desk-bridge-mode-row {
  display: flex;
  gap: 4px;
}

.desk-stage-edit-actions {
  display: flex;
  gap: 6px;
  margin-top: 6px;
}

.desk-stage-edit-btn {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid var(--border-default);
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}

.desk-stage-edit-btn:hover,
.desk-stage-edit-btn.is-active {
  color: var(--text-primary);
  background: var(--bg-hover);
  border-color: color-mix(in srgb, var(--text-primary) 26%, var(--border-default));
}

.desk-inline-avatar-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
  padding: 8px;
  border-radius: 10px;
  border: 1px solid var(--border-default);
  background: var(--bg-tertiary);
}

.desk-channel-subtabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  padding: 3px;
  border-radius: 9px;
  background: var(--bg-tertiary);
  margin-bottom: 10px;
}

.desk-channel-subtab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 27px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}

.desk-channel-subtab.is-active {
  background: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: var(--shadow-subtle);
}

.desk-embedded-panel {
  min-width: 0;
}

.desk-embedded-panel :deep(.denv-bridge-stage) {
  padding: 0;
  border: 0;
  background: transparent;
  box-shadow: none;
}

.desk-embedded-panel :deep(.bridge-back-btn) {
  display: none;
}

.desk-embedded-panel :deep(.bridge-header) {
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 2px 10px;
}

.desk-embedded-panel :deep(.bridge-header-left) {
  min-width: 0;
}

.desk-embedded-panel :deep(.bridge-title-wrap h2) {
  font-size: 13px;
  white-space: nowrap;
}

.desk-embedded-panel :deep(.bridge-header-actions) {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}

.desk-studio-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.desk-studio-sheet {
  width: min(840px, 94vw);
  height: min(680px, 88vh);
  border-radius: 16px;
  border: 1px solid var(--material-floating-border, var(--border-default));
  background: var(--material-floating-bg, var(--bg-secondary));
  backdrop-filter: var(--material-floating-filter, none);
  -webkit-backdrop-filter: var(--material-floating-filter, none);
  box-shadow: var(--shadow-elevated);
  overflow: auto;
  padding: 16px;
}

.desk-create-popover {
  min-width: 196px;
}

.desk-menu-divider {
  height: 0;
  margin: 6px 0;
}

.desk-display-size-wrap {
  padding: 4px 8px 6px;
  min-width: 192px;
}

.desk-meta-name-wrap {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.desk-meta-pencil {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  opacity: 0.72;
  transition: opacity 120ms ease, background-color 120ms ease, color 120ms ease;
}

.desk-meta-pencil:hover {
  opacity: 1;
  background: var(--bg-hover);
  color: var(--text-primary);
}

.desk-quick-edit-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.desk-quick-model-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 10px;
  border: 0;
  background: var(--surface-raised, var(--bg-tertiary));
}

.desk-quick-model-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
  white-space: nowrap;
}

.desk-quick-model-select {
  flex: 1 1 auto;
  min-width: 0;
  max-width: 185px;
  padding: 3px 6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--surface-input, var(--bg-primary));
  color: var(--text-primary);
  font-size: 11.5px;
  font-family: inherit;
  outline: none;
  cursor: pointer;
}

.desk-quick-model-select:focus {
  border-color: var(--text-primary);
}

.desk-stage-edit-btn--icon {
  flex: 0 0 auto;
  padding: 6px 8px;
}

.desk-library-sheet {
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
}

.desk-library-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px 8px;
}

.desk-library-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-primary);
}

.desk-library-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.desk-library-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 14px 16px 18px;
}
</style>
