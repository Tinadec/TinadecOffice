<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  Hand,
  Hash,
  MessageSquare,
  MessageSquarePlus,
  PanelLeft,
  Pause,
  Play,
  Server,
  Settings,
  Sparkles,
  UserPlus,
  X,
} from '@lucide/vue'
import { UiButton } from '@/components/ui'
import CompanionAvatar from './CompanionAvatar.vue'
import CompanionComposer, { type CompanionComposerSubmitPayload } from './CompanionComposer.vue'
import CompanionMessageStream, { type CompanionStreamProposalItem } from './CompanionMessageStream.vue'
import type { CompanionMirroredTopicRef } from './CompanionMessageItem.vue'
import type { CompanionMentionCandidate } from './companionMentions'
import { ApiError } from '@/lib/apiError'
import { useNotifications } from '@/composables/useNotifications'
import { useCompanionChatLayout } from '@/composables/useCompanionChatLayout'
import {
  useCompanionTopicView,
  type CompanionTopicSummaryView,
} from '@/composables/useCompanionTopicView'
import { COMPANION_TOPIC_UPDATED_EVENT } from '@/events/companionEventTypes'
import {
  companionApi,
  companionStreamSupported,
  subscribeCompanionFeed,
  type CompanionConnectedWorkSession,
  type CompanionConversation,
  type CompanionMandate,
  type CompanionMessage,
  type CompanionRecruitment,
  type CompanionRecruitmentEvent,
  type CompanionRun,
  type CompanionSummary,
} from '@/lib/companionApi'
import {
  applyTopicSummaryToMessage,
  applyTopicUpdatedNoticeToMessages,
  companionTopicApi,
  extractTopicSummary,
  type CompanionTopicMessage,
  type CompanionTopicSummaryDto,
} from '@/lib/companionTopicApi'
import {
  activeCompanions,
  activity,
  autonomousCompanions,
  dismissProposalNotice,
  liveProposals,
  liveRecruitmentEvents,
  liveWorkSessions,
  maxBotHopDepth,
  refreshCompanionCenter,
  refreshWorkSessions,
  selectConversation,
  stageCues,
  streamingTurns,
  upsertLiveRecruitmentEvent,
  workSessionBackflows,
  workSessionsByCompanion,
} from '@/lib/companionStore'
import {
  buildMessageWorkSessionMap,
  extractToolCallWorkSessions,
  formatQuotedMessage,
  resolveWorkSessionCard,
} from '@/lib/companionMessageMeta'

const props = defineProps<{
  companion: CompanionSummary | null
  conversationId: string | null
  live2dSlugs?: readonly string[]
}>()

const emit = defineEmits<{
  'edit-companion': [companionId: string]
  'open-profile': [companionId: string]
  'open-avatar': [payload: { companionId: string; rect: DOMRect }]
  'open-denv-bridge': []
  'stop': [conversationId: string]
}>()

const { t, te, locale } = useI18n()
const { notify } = useNotifications()

const streamRef = ref<InstanceType<typeof CompanionMessageStream> | null>(null)
const composerRef = ref<InstanceType<typeof CompanionComposer> | null>(null)

const activeConversation = ref<CompanionConversation | null>(null)
const messages = ref<CompanionTopicMessage[]>([])
const trackedRuns = ref<Record<string, CompanionRun>>({})
const mandates = ref<CompanionMandate[]>([])
const recruitments = ref<CompanionRecruitment[]>([])
const recruitmentEvents = ref<CompanionRecruitmentEvent[]>([])
const busyRecruitmentIds = ref<Record<string, boolean>>({})
const draft = ref('')
const loading = ref(false)
const sending = ref(false)
const inviteOpen = ref(false)
const inviteTargetId = ref('')
const inviteShareHistory = ref(false)
const hopBlockedNotice = ref<{ depth: number; limit: number } | null>(null)
const voiceEnabled = ref(false)

// Explicit named-topic creation state (Plan C: explicit topic from composer toolbar)
const newTopicMode = ref(false)
const newTopicTitle = ref('')
const openingTopicMsgId = ref<string | null>(null)

let loadSeq = 0
let lastSeq = 0
let lastSpokenId: string | null = null
let unsubscribeTopicFeed: (() => void) | null = null

const live2dSlugsList = computed(() => [...(props.live2dSlugs ?? [])])
const speechAvailable = computed(
  () => typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined',
)

function label(key: string, zh: string, en: string): string {
  if (te(key)) return t(key)
  return locale.value.startsWith('zh') ? zh : en
}

// Per-conversation dual chat layout (`bubble` default for DM, `compact` default for Group)
const layoutScopeId = computed(() =>
  activeConversation.value?.id
    ?? props.conversationId
    ?? (props.companion?.id ? `dm:${props.companion.id}` : ''),
)
const conversationKind = computed<'private' | 'group'>(() =>
  activeConversation.value?.kind === 'group' ? 'group' : 'private',
)
const { layout: chatLayout, toggleLayout } = useCompanionChatLayout(layoutScopeId, conversationKind)

// Shared topic drawer / focus panel controller
const {
  activeTopic,
  openDrawer: openTopicDrawer,
  lastTopicSummaryEvent,
  lastMirroredMessageEvent,
} = useCompanionTopicView()

function speakText(text: string) {
  if (!voiceEnabled.value || !speechAvailable.value || !text.trim()) return
  try {
    window.speechSynthesis.cancel()
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(text))
  } catch { /* speech synthesis optional */ }
}

function toggleVoice() {
  if (!speechAvailable.value) return
  voiceEnabled.value = !voiceEnabled.value
  if (!voiceEnabled.value) {
    try { window.speechSynthesis.cancel() } catch { /* ignore */ }
  }
}

async function scrollToBottom() {
  await nextTick()
  await streamRef.value?.scrollToBottom()
}

async function loadThread() {
  const convId = props.conversationId
  const botId = props.companion?.id ?? null
  if (!convId && !botId) {
    activeConversation.value = null
    messages.value = []
    mandates.value = []
    return
  }
  const seq = ++loadSeq
  loading.value = true
  hopBlockedNotice.value = null
  newTopicMode.value = false
  newTopicTitle.value = ''
  try {
    const conv = convId
      ? await companionApi.getConversation(convId)
      : await companionApi.ensurePrivateConversation(botId!)
    if (seq !== loadSeq) return
    activeConversation.value = conv
    const [msgList, botMandates, allRecruits, convRecEvents] = await Promise.all([
      companionApi.listMessages(conv.id, undefined, 200),
      botId ? companionApi.listMandates(botId).catch(() => [] as CompanionMandate[]) : Promise.resolve([] as CompanionMandate[]),
      companionApi.listRecruitments().catch(() => [] as CompanionRecruitment[]),
      typeof companionApi.listConversationRecruitmentEvents === 'function'
        ? companionApi.listConversationRecruitmentEvents(conv.id).catch(() => [] as CompanionRecruitmentEvent[])
        : Promise.resolve([] as CompanionRecruitmentEvent[]),
    ])
    if (seq !== loadSeq) return
    messages.value = (msgList ?? []) as CompanionTopicMessage[]
    lastSeq = messages.value.reduce((max, row) => Math.max(max, row.seq), 0)
    mandates.value = botMandates ?? []
    recruitments.value = allRecruits ?? []
    recruitmentEvents.value = convRecEvents ?? []
    if (botId) void refreshWorkSessions(botId)
    await scrollToBottom()
  } catch (error) {
    if (seq === loadSeq) notify.error(error)
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(() => [props.companion?.id, props.conversationId] as const, () => {
  void loadThread()
}, { immediate: true })

async function catchUpMessages() {
  const conv = activeConversation.value
  if (!conv) return
  try {
    const fresh = await companionApi.listMessages(conv.id, lastSeq || undefined, 200)
    if (!fresh.length || activeConversation.value?.id !== conv.id) return
    const known = new Set(messages.value.map((m) => m.id))
    const appended: CompanionTopicMessage[] = []
    for (const row of fresh as CompanionTopicMessage[]) {
      if (!known.has(row.id)) {
        appended.push(row)
        messages.value.push(row)
      }
      if (row.seq > lastSeq) lastSeq = row.seq
    }
    if (appended.length > 0) {
      const latestBot = [...appended].reverse().find((m) => m.author_kind === 'companion' && m.id !== lastSpokenId)
      if (latestBot) {
        lastSpokenId = latestBot.id
        speakText(latestBot.body)
      }
      await scrollToBottom()
    }
  } catch { /* silent background sync */ }
}

const activeLiveTurns = computed(() => {
  const convId = activeConversation.value?.id
  if (!convId) return []
  return Object.values(streamingTurns.value).filter((turn) => turn.conversationId === convId)
})

watch(() => Object.keys(streamingTurns.value).length, (next, prev) => {
  if (next < prev) void catchUpMessages()
})

watch(() => activeLiveTurns.value.map((turn) => turn.body).join('\u0000'), () => {
  void scrollToBottom()
})

// Sync topic summary updates emitted from CompanionTopicPanel (drawer or focus mode)
watch(lastTopicSummaryEvent, (evt) => {
  if (!evt) return
  applySummaryUpdate(evt.summary)
})

// Append mirrored messages sent from CompanionTopicPanel (`also_send_to_main: true`)
watch(lastMirroredMessageEvent, (evt) => {
  if (!evt) return
  const msg = evt.message
  if (activeConversation.value?.id !== msg.conversation_id) return
  if (!messages.value.some((m) => m.id === msg.id)) {
    messages.value = [...messages.value, msg]
    lastSeq = Math.max(lastSeq, msg.seq)
    void scrollToBottom()
  }
})

function applySummaryUpdate(summary: CompanionTopicSummaryDto) {
  const convId = activeConversation.value?.id
  if (!convId) return
  if (summary.parent_conversation_id && summary.parent_conversation_id !== convId) return
  const rootId = summary.root_message_id
  if (!rootId) return
  let changed = false
  const next = messages.value.map((msg) => {
    if (msg.id !== rootId) return msg
    changed = true
    return applyTopicSummaryToMessage(msg, summary)
  })
  if (changed) messages.value = next
}

onMounted(() => {
  if (companionStreamSupported()) {
    unsubscribeTopicFeed = subscribeCompanionFeed((notice) => {
      if (notice.type !== COMPANION_TOPIC_UPDATED_EVENT || !notice.topicUpdated) return
      const convId = activeConversation.value?.id
      if (!convId || notice.topicUpdated.parentConversationId !== convId) return
      messages.value = applyTopicUpdatedNoticeToMessages(messages.value, notice.topicUpdated)
      if (notice.topicUpdated.mirroredMessageId) {
        void catchUpMessages()
      }
    })
  }
})

const orderedMessages = computed(() => [...messages.value].sort((a, b) => a.seq - b.seq))

const mergedRecruitmentEvents = computed<CompanionRecruitmentEvent[]>(() => {
  const convId = activeConversation.value?.id
  if (!convId) return []
  const byId = new Map<string, CompanionRecruitmentEvent>()
  for (const ev of recruitmentEvents.value) {
    byId.set(ev.id, ev)
  }
  for (const ev of liveRecruitmentEvents.value[convId] ?? []) {
    byId.set(ev.id, ev)
  }
  return [...byId.values()].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
})

function applyLocalRecruitmentEvent(updated: CompanionRecruitmentEvent) {
  const idx = recruitmentEvents.value.findIndex((item) => item.id === updated.id)
  if (idx >= 0) {
    recruitmentEvents.value = recruitmentEvents.value.map((item, at) => (at === idx ? updated : item))
  } else {
    recruitmentEvents.value = [...recruitmentEvents.value, updated]
  }
  upsertLiveRecruitmentEvent(updated)
}

async function refreshConversationRecruitmentEvents() {
  const convId = activeConversation.value?.id
  if (!convId || typeof companionApi.listConversationRecruitmentEvents !== 'function') return
  try {
    const fresh = await companionApi.listConversationRecruitmentEvents(convId)
    recruitmentEvents.value = fresh
    liveRecruitmentEvents.value = {
      ...liveRecruitmentEvents.value,
      [convId]: fresh,
    }
    const freshConv = await companionApi.getConversation(convId).catch(() => null)
    if (freshConv && freshConv.id === convId) {
      activeConversation.value = freshConv
    }
  } catch { /* silent conflict recovery */ }
}

function isRecruitmentConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409
}

async function handleApproveRecruitment(ev: CompanionRecruitmentEvent) {
  if (busyRecruitmentIds.value[ev.id]) return
  busyRecruitmentIds.value = { ...busyRecruitmentIds.value, [ev.id]: true }
  try {
    const updated = await companionApi.approveRecruitmentEvent(ev.id, ev.revision)
    applyLocalRecruitmentEvent(updated)
    if (activeConversation.value?.id) {
      activeConversation.value = await companionApi.getConversation(activeConversation.value.id).catch(() => activeConversation.value)
    }
    void refreshCompanionCenter()
    notify.success({ title: t('companionCenter.recruitment.approvedNotice'), message: updated.target_name })
  } catch (error) {
    if (isRecruitmentConflict(error)) {
      await refreshConversationRecruitmentEvents()
      void refreshCompanionCenter()
    }
    notify.error(error)
  } finally {
    busyRecruitmentIds.value = { ...busyRecruitmentIds.value, [ev.id]: false }
  }
}

async function handleRejectRecruitment(ev: CompanionRecruitmentEvent) {
  if (busyRecruitmentIds.value[ev.id]) return
  busyRecruitmentIds.value = { ...busyRecruitmentIds.value, [ev.id]: true }
  try {
    const updated = await companionApi.rejectRecruitmentEvent(ev.id, ev.revision)
    applyLocalRecruitmentEvent(updated)
    notify.success({ title: t('companionCenter.recruitment.rejectedNotice'), message: updated.target_name })
  } catch (error) {
    if (isRecruitmentConflict(error)) {
      await refreshConversationRecruitmentEvents()
    }
    notify.error(error)
  } finally {
    busyRecruitmentIds.value = { ...busyRecruitmentIds.value, [ev.id]: false }
  }
}

async function handleUndoRecruitment(ev: CompanionRecruitmentEvent) {
  if (busyRecruitmentIds.value[ev.id]) return
  busyRecruitmentIds.value = { ...busyRecruitmentIds.value, [ev.id]: true }
  try {
    const updated = await companionApi.undoRecruitmentEvent(
      ev.id,
      typeof ev.revision === 'number' ? { expected_revision: ev.revision } : undefined,
    )
    applyLocalRecruitmentEvent(updated)
    if (activeConversation.value?.id) {
      activeConversation.value = await companionApi.getConversation(activeConversation.value.id).catch(() => activeConversation.value)
    }
    void refreshCompanionCenter()
    notify.success({ title: t('companionCenter.recruitment.undoneNotice'), message: updated.target_name })
  } catch (error) {
    if (isRecruitmentConflict(error)) {
      await refreshConversationRecruitmentEvents()
      void refreshCompanionCenter()
    }
    notify.error(error)
  } finally {
    busyRecruitmentIds.value = { ...busyRecruitmentIds.value, [ev.id]: false }
  }
}

function onHeaderAvatarClick(botId: string, event: MouseEvent) {
  const target = event.currentTarget as HTMLElement | null
  if (target) {
    emit('open-avatar', { companionId: botId, rect: target.getBoundingClientRect() })
  }
}

const pendingProposals = computed<CompanionStreamProposalItem[]>(() => {
  const botId = props.companion?.id
  const convId = activeConversation.value?.id ?? null
  const items: CompanionStreamProposalItem[] = []
  const seen = new Set<string>()
  for (const m of mandates.value) {
    if (m.status !== 'proposed') continue
    seen.add(`mandate:${m.id}`)
    const sessionId = typeof m.proposal?.session_id === 'string' ? m.proposal.session_id : null
    items.push({
      key: `mandate:${m.id}`,
      kind: 'mandate',
      id: m.id,
      companionId: m.companion_id,
      revision: m.revision,
      title: m.action,
      summary: m.summary ?? m.action,
      dispatchedSessionId: sessionId,
    })
  }
  for (const r of recruitments.value) {
    if (r.status !== 'proposed' || (botId && r.proposer_id !== botId)) continue
    seen.add(`recruitment:${r.id}`)
    items.push({
      key: `recruitment:${r.id}`,
      kind: 'recruitment',
      id: r.id,
      companionId: r.proposer_id,
      revision: r.revision,
      title: r.name,
      summary: r.rationale ?? r.persona_document ?? r.name,
    })
  }
  for (const live of liveProposals.value) {
    if (live.status !== 'proposed') continue
    if (live.conversationId && convId && live.conversationId !== convId) continue
    if (botId && live.companionId && live.companionId !== botId) continue
    const key = `${live.kind}:${live.proposalId}`
    if (seen.has(key)) continue
    items.push({
      key,
      kind: live.kind,
      id: live.proposalId,
      companionId: live.companionId ?? botId ?? '',
      revision: 0,
      title: live.action ?? t('companionCenter.chat.proposalTitle'),
      summary: live.summary ?? live.action ?? '',
    })
  }
  return items
})

const WORK_SESSION_ACTIVITY_KINDS = new Set([
  'work_session_backflow',
  'companion_dispatched',
  'companion_steered',
  'companion_session_created',
])

const messageWorkSessionMap = computed<Record<string, CompanionConnectedWorkSession[]>>(() => {
  void liveWorkSessions.value
  void workSessionsByCompanion.value
  return buildMessageWorkSessionMap(orderedMessages.value, t('companionCenter.chat.dispatchCardTitle'))
})

const liveTurnWorkSessions = computed<Record<string, CompanionConnectedWorkSession[]>>(() => {
  void liveWorkSessions.value
  void workSessionsByCompanion.value
  const map: Record<string, CompanionConnectedWorkSession[]> = {}
  const fallbackTitle = t('companionCenter.chat.dispatchCardTitle')
  for (const turn of activeLiveTurns.value) {
    const cards = extractToolCallWorkSessions(turn.toolCalls, fallbackTitle)
    if (cards.length) map[turn.runId] = cards
  }
  return map
})

const inlineRenderedSessionIds = computed(() => {
  const ids = new Set<string>()
  for (const cards of Object.values(messageWorkSessionMap.value)) {
    for (const card of cards) ids.add(card.session_id)
  }
  for (const cards of Object.values(liveTurnWorkSessions.value)) {
    for (const card of cards) ids.add(card.session_id)
  }
  return ids
})

const topWorkSessionCards = computed<CompanionConnectedWorkSession[]>(() => {
  void liveWorkSessions.value
  void workSessionsByCompanion.value
  const convId = activeConversation.value?.id ?? null
  const botId = props.companion?.id ?? null
  const cards: CompanionConnectedWorkSession[] = []
  const seen = new Set<string>(inlineRenderedSessionIds.value)
  const fallbackTitle = t('companionCenter.chat.dispatchCardTitle')

  const pushUnique = (
    sessionId: string,
    fallback?: { runId?: string | null; title?: string | null; status?: string | null; summary?: string | null },
  ) => {
    if (!sessionId || seen.has(sessionId)) return
    seen.add(sessionId)
    cards.push(resolveWorkSessionCard(sessionId, fallbackTitle, fallback))
  }

  for (const backflow of workSessionBackflows.value) {
    const matchesConv = Boolean(convId && backflow.conversationId === convId)
    const matchesBot = Boolean(botId && backflow.companionId === botId)
    const isUrgent = backflow.status === 'awaiting_approval' || backflow.status === 'browser_handoff'
    if (matchesConv || (matchesBot && (isUrgent || !backflow.conversationId))) {
      pushUnique(backflow.sessionId, { runId: backflow.runId, status: backflow.status })
    }
  }

  for (const run of Object.values(trackedRuns.value)) {
    if (!run.dispatched_session_id) continue
    pushUnique(run.dispatched_session_id, { runId: run.id, status: run.status })
  }

  for (const row of activity.value) {
    if (!WORK_SESSION_ACTIVITY_KINDS.has(row.kind)) continue
    const matchesConv = Boolean(convId && row.conversation_id === convId)
    const matchesBot = Boolean(botId && row.companion_id === botId)
    if (!matchesConv && !matchesBot) continue
    const payload = row.payload && typeof row.payload === 'object' ? row.payload as Record<string, unknown> : null
    const sessionId = typeof payload?.session_id === 'string' ? payload.session_id : null
    if (!sessionId) continue
    const status = typeof payload?.status === 'string' ? payload.status : null
    if (!matchesConv && status !== 'awaiting_approval' && status !== 'browser_handoff') continue
    pushUnique(sessionId, {
      runId: typeof payload?.run_id === 'string' ? payload.run_id : null,
      title: typeof payload?.session_title === 'string' ? payload.session_title : typeof payload?.title === 'string' ? payload.title : null,
      status,
      summary: row.summary ?? null,
    })
  }

  return cards.slice(0, 6)
})

function onWorkSessionMutated() {
  if (props.companion?.id) void refreshWorkSessions(props.companion.id)
}

const isGroupConversation = computed(() => activeConversation.value?.kind === 'group')

const companionById = computed(() => {
  const map = new Map<string, CompanionSummary>()
  for (const bot of activeCompanions.value) map.set(bot.id, bot)
  if (props.companion) map.set(props.companion.id, props.companion)
  return map
})

/** Active companion members participating in the current conversation. */
const conversationCompanions = computed<CompanionSummary[]>(() => {
  const members = activeConversation.value?.members ?? []
  const result: CompanionSummary[] = []
  const seen = new Set<string>()
  for (const member of members) {
    if (member.member_kind !== 'companion' || member.status !== 'active' || !member.companion_id) continue
    if (seen.has(member.companion_id)) continue
    seen.add(member.companion_id)
    const known = companionById.value.get(member.companion_id)
    if (known) {
      result.push(known)
    } else {
      result.push({
        id: member.companion_id,
        name: member.name || t('companion.title'),
        role: 'autonomous',
        status: 'active',
      } as CompanionSummary)
    }
  }
  if (!result.length && props.companion) result.push(props.companion)
  return result
})

/** Group `@Bot` mention candidates passed into CompanionComposer. */
const groupMentionCandidates = computed<CompanionMentionCandidate[]>(() => {
  if (!isGroupConversation.value) return []
  return conversationCompanions.value.map((bot) => ({
    id: bot.id,
    name: bot.name,
    avatar: bot.avatar ?? null,
    tagline: bot.tagline ?? null,
  }))
})

const headerAvatars = computed(() => {
  if (isGroupConversation.value && conversationCompanions.value.length > 1) {
    return conversationCompanions.value.slice(0, 3)
  }
  const single = props.companion ?? conversationCompanions.value[0] ?? null
  return single ? [single] : []
})

const inviteCandidates = computed(() => {
  const memberIds = new Set(
    (activeConversation.value?.members ?? [])
      .filter((m) => m.member_kind === 'companion' && m.companion_id && m.status === 'active')
      .map((m) => m.companion_id!),
  )
  return autonomousCompanions.value.filter((bot) => !memberIds.has(bot.id))
})

const threadTitle = computed(() => {
  const conv = activeConversation.value
  if (conv?.kind === 'group') return conv.title || t('companion.chat.groupLabel')
  return props.companion?.name ?? t('companion.title')
})

const threadPaused = computed(() => activeConversation.value?.autonomy_paused === true)
const activeSpeaking = computed(() => Boolean(props.companion && stageCues.value[props.companion.id]?.speaking))
const canStopStreaming = computed(() => activeLiveTurns.value.length > 0 || activeSpeaking.value)

function toggleNewTopicMode() {
  newTopicMode.value = !newTopicMode.value
  if (!newTopicMode.value) {
    newTopicTitle.value = ''
  } else {
    composerRef.value?.focus()
  }
}

async function handleComposerSubmit(payload: CompanionComposerSubmitPayload) {
  const body = payload.body.trim()
  const conv = activeConversation.value
  if (!body || !conv || sending.value) return
  sending.value = true
  hopBlockedNotice.value = null
  try {
    const idempotencyKey = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : undefined

    // Explicit topic creation flow (Flow b: "发起新话题")
    if (newTopicMode.value) {
      const title = newTopicTitle.value.trim() || null
      const res = await companionTopicApi.startTopic(conv.id, {
        title,
        body,
        ...(payload.addressedTo.length ? { addressed_to: payload.addressedTo } : {}),
        channel_kind: 'desktop_chat',
      }, idempotencyKey)
      draft.value = ''
      newTopicMode.value = false
      newTopicTitle.value = ''
      if (res.root_message) {
        const idx = messages.value.findIndex((m) => m.id === res.root_message.id)
        if (idx >= 0) {
          messages.value = messages.value.map((m, i) => (i === idx ? res.root_message : m))
        } else {
          messages.value = [...messages.value, res.root_message]
          lastSeq = Math.max(lastSeq, res.root_message.seq)
        }
      }
      for (const run of res.runs ?? []) {
        trackedRuns.value = { ...trackedRuns.value, [run.id]: run }
      }
      const capped = (res.skipped_runs ?? []).find((item) => item.reason === 'hop_depth_limit')
      if (capped) {
        hopBlockedNotice.value = { depth: maxBotHopDepth.value, limit: maxBotHopDepth.value }
      }
      const startedTopicId = typeof res.topic?.id === 'string' ? res.topic.id : ''
      const startedTopicTitle = typeof res.topic?.title === 'string' ? res.topic.title : title
      if (startedTopicId) {
        openTopicDrawer({
          topicId: startedTopicId,
          parentConversationId: conv.id,
          parentConversationKind: conversationKind.value,
          rootMessageId: res.root_message?.id ?? res.topic.root_message_id ?? '',
          title: startedTopicTitle,
          rootMessage: res.root_message ?? null,
          mentionCandidates: groupMentionCandidates.value,
        })
      }
      await scrollToBottom()
      return
    }

    // Standard zero-friction main conversation message
    const res = await companionApi.sendMessage(conv.id, {
      body,
      ...(payload.addressedTo.length ? { addressed_to: payload.addressedTo } : {}),
      channel_kind: 'desktop_chat',
    }, idempotencyKey)
    draft.value = ''
    if (res.message && !messages.value.some((m) => m.id === res.message.id)) {
      messages.value.push(res.message as CompanionTopicMessage)
      lastSeq = Math.max(lastSeq, res.message.seq)
    }
    for (const run of res.runs ?? []) {
      trackedRuns.value = { ...trackedRuns.value, [run.id]: run }
    }
    const capped = (res.skipped_runs ?? []).find((item) => item.reason === 'hop_depth_limit')
    if (capped) {
      hopBlockedNotice.value = { depth: maxBotHopDepth.value, limit: maxBotHopDepth.value }
    }
    await scrollToBottom()
  } catch (error) {
    notify.error(error)
  } finally {
    sending.value = false
  }
}

async function handleReplyInTopic(msg: CompanionMessage) {
  const conv = activeConversation.value
  if (!conv) return
  const existing = extractTopicSummary(msg)
  if (existing) {
    openTopicDrawer({
      topicId: existing.topic_id,
      parentConversationId: conv.id,
      parentConversationKind: conversationKind.value,
      rootMessageId: msg.id,
      title: existing.topic_title,
      rootMessage: msg,
      mentionCandidates: groupMentionCandidates.value,
    })
    return
  }
  if (openingTopicMsgId.value === msg.id) return
  openingTopicMsgId.value = msg.id
  try {
    const res = await companionTopicApi.ensureTopicFromMessage(conv.id, msg.id)
    if (res.root_message) {
      messages.value = messages.value.map((row) => (row.id === msg.id ? res.root_message : row))
    }
    const ensuredTopicId = typeof res.topic?.id === 'string' ? res.topic.id : ''
    const ensuredTopicTitle = typeof res.topic?.title === 'string' ? res.topic.title : null
    if (ensuredTopicId) {
      openTopicDrawer({
        topicId: ensuredTopicId,
        parentConversationId: conv.id,
        parentConversationKind: conversationKind.value,
        rootMessageId: msg.id,
        title: ensuredTopicTitle,
        rootMessage: res.root_message ?? msg,
        mentionCandidates: groupMentionCandidates.value,
      })
    }
  } catch (error) {
    notify.error(error)
  } finally {
    if (openingTopicMsgId.value === msg.id) openingTopicMsgId.value = null
  }
}

function handleOpenTopicSummary(summary: CompanionTopicSummaryView) {
  const conv = activeConversation.value
  if (!conv) return
  const rootMsg = messages.value.find((m) => m.id === summary.rootMessageId) ?? null
  openTopicDrawer({
    topicId: summary.topicId,
    parentConversationId: conv.id,
    parentConversationKind: conversationKind.value,
    rootMessageId: summary.rootMessageId,
    title: summary.title,
    rootMessage: rootMsg,
    mentionCandidates: groupMentionCandidates.value,
  })
}

function handleOpenMirroredTopic(refItem: CompanionMirroredTopicRef) {
  const conv = activeConversation.value
  if (!conv) return
  const rootMsg = messages.value.find((m) => extractTopicSummary(m)?.topic_id === refItem.topicId) ?? null
  openTopicDrawer({
    topicId: refItem.topicId,
    parentConversationId: conv.id,
    parentConversationKind: conversationKind.value,
    rootMessageId: rootMsg?.id ?? refItem.rootMessageId ?? '',
    title: refItem.title,
    rootMessage: rootMsg,
    mentionCandidates: groupMentionCandidates.value,
  })
}

function handleQuoteMessage(payload: { message: CompanionMessage; authorName: string }) {
  const snippet = formatQuotedMessage(payload.authorName, payload.message.body)
  if (!snippet) return
  if (composerRef.value?.insertText) {
    composerRef.value.insertText(snippet)
  } else {
    draft.value = draft.value ? `${draft.value}\n${snippet}` : snippet
  }
  composerRef.value?.focus()
}

function handleStopStreaming() {
  if (speechAvailable.value) {
    try { window.speechSynthesis.cancel() } catch { /* ignore */ }
  }
  const convId = activeConversation.value?.id
  if (convId) {
    const nextTurns = { ...streamingTurns.value }
    let turnsChanged = false
    const speakingBotIds = new Set<string>()
    for (const [runId, turn] of Object.entries(nextTurns)) {
      if (turn.conversationId === convId) {
        if (turn.companionId) speakingBotIds.add(turn.companionId)
        delete nextTurns[runId]
        turnsChanged = true
      }
    }
    if (turnsChanged) streamingTurns.value = nextTurns
    if (props.companion?.id) speakingBotIds.add(props.companion.id)
    if (speakingBotIds.size) {
      const nextCues = { ...stageCues.value }
      let cuesChanged = false
      for (const botId of speakingBotIds) {
        if (nextCues[botId]?.speaking) {
          nextCues[botId] = { ...nextCues[botId]!, speaking: false, updatedAt: Date.now() }
          cuesChanged = true
        }
      }
      if (cuesChanged) stageCues.value = nextCues
    }
    emit('stop', convId)
  }
}

async function decideProposal(payload: { item: CompanionStreamProposalItem; decision: 'approved' | 'denied' }) {
  const { item, decision } = payload
  try {
    if (item.kind === 'mandate') {
      await companionApi.decideMandate(item.companionId, item.id, item.revision, decision)
      mandates.value = mandates.value.filter((m) => m.id !== item.id)
    } else {
      await companionApi.decideRecruitment(item.id, item.revision, decision)
      recruitments.value = recruitments.value.filter((r) => r.id !== item.id)
    }
    dismissProposalNotice(item.id)
    void refreshCompanionCenter()
  } catch (error) {
    notify.error(error)
  }
}

async function togglePause() {
  const conv = activeConversation.value
  if (!conv) return
  try {
    activeConversation.value = await companionApi.pauseConversation(conv.id, !conv.autonomy_paused)
  } catch (error) {
    notify.error(error)
  }
}

async function sendEmote(emote: 'wave' | 'pat') {
  if (!props.companion) return
  try {
    await companionApi.recordEmote(props.companion.id, emote)
  } catch (error) {
    notify.error(error)
  }
}

async function confirmInvite() {
  const conv = activeConversation.value
  const target = inviteTargetId.value
  if (!conv || !target) return
  try {
    const updated = await companionApi.inviteMember(conv.id, {
      companion_id: target,
      share_history: inviteShareHistory.value,
    })
    inviteOpen.value = false
    selectConversation(updated.id)
    activeConversation.value = updated
  } catch (error) {
    notify.error(error)
  }
}

onBeforeUnmount(() => {
  unsubscribeTopicFeed?.()
  unsubscribeTopicFeed = null
  if (speechAvailable.value) {
    try { window.speechSynthesis.cancel() } catch { /* ignore */ }
  }
})
</script>

<template>
  <main class="companion-thread" data-testid="companion-thread-workspace">
    <div v-if="!companion && !conversationId" class="thread-empty-state">
      <Sparkles :size="28" aria-hidden="true" />
      <p>{{ t('companionCenter.noSelection') }}</p>
    </div>

    <template v-else>
      <header class="thread-header">
        <div class="thread-header-left">
          <div
            v-if="headerAvatars.length > 1"
            class="thread-header-avatar-cluster"
            data-testid="thread-header-avatar-cluster"
          >
            <button
              v-for="bot in headerAvatars"
              :key="bot.id"
              type="button"
              class="thread-avatar-btn thread-cluster-avatar"
              :aria-label="bot.name"
              @click="onHeaderAvatarClick(bot.id, $event)"
            >
              <CompanionAvatar
                :companion="bot"
                :live2d-ids="live2dSlugsList"
                :size="24"
                data-testid="thread-header-avatar"
              />
            </button>
          </div>
          <button
            v-else-if="headerAvatars.length === 1"
            type="button"
            class="thread-avatar-btn"
            :aria-label="threadTitle"
            data-testid="thread-header-avatar-btn"
            @click="onHeaderAvatarClick(headerAvatars[0]!.id, $event)"
          >
            <CompanionAvatar
              :companion="headerAvatars[0]"
              :live2d-ids="live2dSlugsList"
              :size="32"
              :alt="threadTitle"
              data-testid="thread-header-avatar"
            />
          </button>
          <div class="thread-title-group">
            <div class="thread-title-row">
              <h2>{{ threadTitle }}</h2>
              <span v-if="activeSpeaking" class="thread-live-pill">{{ t('companionCenter.chat.streaming') }}</span>
              <span v-if="threadPaused" class="thread-paused-pill">{{ t('companionCenter.dutyPaused') }}</span>
            </div>
            <p v-if="companion?.tagline" class="thread-subtitle">
              {{ companion.tagline }}
            </p>
          </div>
        </div>

        <div class="thread-header-actions">
          <!-- Dual chat layout switcher (IM Bubble <-> Discord Workbench Compact) -->
          <button
            type="button"
            class="thread-icon-btn"
            :class="`is-${chatLayout}`"
            :title="chatLayout === 'bubble'
              ? label('companionCenter.chat.switchToCompact', '切换为工作台紧凑模式', 'Switch to compact workbench layout')
              : label('companionCenter.chat.switchToBubble', '切换为气泡对话模式', 'Switch to IM bubble layout')"
            :aria-label="chatLayout === 'bubble'
              ? label('companionCenter.chat.switchToCompact', '切换为工作台紧凑模式', 'Switch to compact workbench layout')
              : label('companionCenter.chat.switchToBubble', '切换为气泡对话模式', 'Switch to IM bubble layout')"
            :data-chat-style="chatLayout"
            data-testid="companion-chat-layout-toggle"
            @click="toggleLayout"
          >
            <MessageSquare v-if="chatLayout === 'bubble'" :size="14" aria-hidden="true" />
            <PanelLeft v-else :size="14" aria-hidden="true" />
          </button>

          <button
            v-if="companion"
            type="button"
            class="thread-icon-btn"
            :title="t('companion.pat')"
            :aria-label="t('companion.pat')"
            data-testid="companion-pat-btn"
            @click="sendEmote('pat')"
          >
            <Hand :size="15" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="thread-icon-btn"
            :title="t(threadPaused ? 'companion.chat.resume' : 'companion.chat.pause')"
            :aria-label="t(threadPaused ? 'companion.chat.resume' : 'companion.chat.pause')"
            @click="togglePause"
          >
            <Play v-if="threadPaused" :size="15" aria-hidden="true" />
            <Pause v-else :size="15" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="thread-icon-btn"
            :title="t('companionCenter.chat.inviteBot')"
            :aria-label="t('companionCenter.chat.inviteBot')"
            :disabled="!inviteCandidates.length"
            data-testid="companion-invite-btn"
            @click="inviteOpen = !inviteOpen; inviteTargetId = inviteCandidates[0]?.id ?? ''"
          >
            <UserPlus :size="15" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="thread-icon-btn"
            :title="t('companionCenter.denvBridge.entryButton')"
            :aria-label="t('companionCenter.denvBridge.entryButton')"
            data-testid="companion-thread-denv-bridge-btn"
            @click="emit('open-denv-bridge')"
          >
            <Server :size="15" aria-hidden="true" />
          </button>
          <button
            v-if="companion"
            type="button"
            class="thread-icon-btn"
            :title="t('companionCenter.editBot')"
            :aria-label="t('companionCenter.editBot')"
            data-testid="companion-thread-edit-btn"
            @click="emit('edit-companion', companion.id)"
          >
            <Settings :size="15" aria-hidden="true" />
          </button>
        </div>
      </header>

      <form v-if="inviteOpen && inviteCandidates.length" class="thread-invite-bar" @submit.prevent="confirmInvite">
        <select v-model="inviteTargetId" class="thread-select">
          <option v-for="bot in inviteCandidates" :key="bot.id" :value="bot.id">{{ bot.name }}</option>
        </select>
        <label class="thread-check">
          <input v-model="inviteShareHistory" type="checkbox" />
          <span>{{ t('companion.chat.shareHistory') }}</span>
        </label>
        <UiButton type="submit" size="sm">{{ t('companion.chat.inviteConfirm') }}</UiButton>
        <button type="button" class="thread-icon-btn" :aria-label="t('common.close')" @click="inviteOpen = false">
          <X :size="14" />
        </button>
      </form>

      <!-- Dual-layout message stream with Markdown, avatars, business cards, and Feishu-style topics -->
      <CompanionMessageStream
        ref="streamRef"
        :messages="orderedMessages"
        :live-turns="activeLiveTurns"
        :layout="chatLayout"
        :loading="loading"
        :companions="activeCompanions"
        :active-companion="companion"
        :message-work-session-map="messageWorkSessionMap"
        :live-turn-work-sessions="liveTurnWorkSessions"
        :pending-proposals="pendingProposals"
        :top-work-session-cards="topWorkSessionCards"
        :recruitment-events="mergedRecruitmentEvents"
        :busy-recruitment-ids="busyRecruitmentIds"
        :hop-blocked-notice="hopBlockedNotice"
        :active-topic-id="activeTopic?.topicId ?? null"
        :live2d-slugs="live2dSlugsList"
        @reply-in-topic="handleReplyInTopic"
        @open-topic="handleOpenTopicSummary"
        @open-mirrored-topic="handleOpenMirroredTopic"
        @quote="handleQuoteMessage"
        @decide-proposal="decideProposal"
        @approval-decided="onWorkSessionMutated"
        @run-cancelled="onWorkSessionMutated"
        @browser-takeover="onWorkSessionMutated"
        @open-avatar="emit('open-avatar', $event)"
        @open-profile="emit('open-profile', $event)"
        @approve-recruitment="handleApproveRecruitment"
        @reject-recruitment="handleRejectRecruitment"
        @undo-recruitment="handleUndoRecruitment"
      />

      <!-- Decoupled Composer aligned with ComposerBar.vue + explicit "发起新话题" entry -->
      <footer class="thread-composer-dock" data-testid="companion-thread-composer">
        <CompanionComposer
          ref="composerRef"
          v-model="draft"
          :placeholder="newTopicMode
            ? label('companionCenter.topic.newTopicBodyPlaceholder', '输入新话题的首条内容…', 'Write the opening message for this topic...')
            : t('companionCenter.chat.placeholder', { name: threadTitle })"
          :disabled="!activeConversation"
          :busy="sending"
          :can-stop="canStopStreaming"
          :mention-candidates="groupMentionCandidates"
          :live2d-ids="live2dSlugsList"
          :show-voice-toggle="true"
          :voice-enabled="voiceEnabled"
          :voice-supported="speechAvailable"
          @submit="handleComposerSubmit"
          @stop="handleStopStreaming"
          @toggle-voice="toggleVoice"
        >
          <template v-if="newTopicMode" #header>
            <div class="new-topic-header-bar" data-testid="companion-new-topic-bar">
              <Hash :size="13" class="new-topic-icon" aria-hidden="true" />
              <input
                v-model="newTopicTitle"
                type="text"
                class="new-topic-title-input"
                :placeholder="label('companionCenter.topic.titleOptionalPlaceholder', '话题标题（可选）…', 'Topic title (optional)...')"
                data-testid="companion-new-topic-title"
                @keydown.esc.prevent="toggleNewTopicMode"
              />
              <button
                type="button"
                class="new-topic-cancel-btn"
                :title="label('common.cancel', '取消新话题', 'Cancel new topic')"
                data-testid="companion-new-topic-cancel"
                @click="toggleNewTopicMode"
              >
                <X :size="13" aria-hidden="true" />
              </button>
            </div>
          </template>

          <template #toolbar-left>
            <button
              type="button"
              class="composer-topic-trigger"
              :class="{ 'is-active': newTopicMode }"
              :disabled="!activeConversation"
              :title="label('companionCenter.topic.startNewTopicTooltip', '发起新话题（可填标题）', 'Start a new topic (optional title)')"
              :aria-label="label('companionCenter.topic.startNewTopic', '新话题', 'New topic')"
              data-testid="companion-start-topic-toggle"
              @click="toggleNewTopicMode"
            >
              <MessageSquarePlus :size="14" aria-hidden="true" />
            </button>
          </template>
        </CompanionComposer>
      </footer>
    </template>
  </main>
</template>

<style scoped>
.companion-thread {
  display: flex; flex-direction: column; min-height: 0; min-width: 0;
  border-radius: var(--radius-island, 12px); border: 1px solid var(--border-card, var(--border-muted));
  background: var(--surface-section); backdrop-filter: var(--material-filter-raised, none);
  box-shadow: var(--shadow-card-subtle, var(--shadow-panel)); overflow: hidden;
}
.thread-empty-state {
  flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px;
  padding: 24px; text-align: center; color: var(--text-muted); font-size: 13px;
}
.thread-header {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 12px 16px; border-bottom: 1px solid var(--border-muted);
}
.thread-header-left { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; }
.thread-header-avatar-cluster {
  display: inline-flex; align-items: center; flex-shrink: 0;
}
.thread-avatar-btn {
  padding: 0; border: 0; background: transparent;
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: 999px; cursor: pointer; flex-shrink: 0;
}
.thread-avatar-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 2px;
}
.thread-cluster-avatar {
  border-radius: 999px;
  box-shadow: 0 0 0 2px var(--surface-section);
}
.thread-cluster-avatar + .thread-cluster-avatar {
  margin-left: -7px;
}
.thread-title-group { min-width: 0; flex: 1; }
.thread-title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.thread-title-row h2 {
  margin: 0; min-width: 0; font-size: 14px; font-weight: 600;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.thread-live-pill, .thread-paused-pill {
  display: inline-flex; align-items: center; flex-shrink: 0; white-space: nowrap;
  padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600;
  border: 1px solid transparent;
}
.thread-live-pill {
  background: color-mix(in srgb, var(--accent-primary) 14%, transparent);
  border-color: color-mix(in srgb, var(--accent-primary) 28%, transparent);
  color: var(--accent-primary);
}
.thread-paused-pill {
  background: color-mix(in srgb, var(--accent-warning, #eab308) 16%, transparent);
  border-color: color-mix(in srgb, var(--accent-warning, #eab308) 30%, transparent);
  color: var(--accent-warning, #eab308);
}
.thread-subtitle {
  margin: 2px 0 0; font-size: 11px; color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.thread-header-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.thread-layout-toggle {
  display: inline-flex; align-items: center; gap: 5px;
  height: 28px; padding: 0 9px; margin-right: 2px;
  border-radius: var(--radius-control, 6px);
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
  color: var(--text-secondary);
  font: inherit; font-size: 11.5px; font-weight: 500;
  white-space: nowrap; flex-shrink: 0; cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.thread-layout-toggle:hover {
  background: var(--surface-hover, var(--surface-raised));
  color: var(--text-primary);
  border-color: color-mix(in srgb, var(--accent-primary) 32%, var(--border-muted));
}
.thread-layout-toggle:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
}
.thread-icon-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; flex-shrink: 0; white-space: nowrap;
  border: 1px solid transparent; border-radius: var(--radius-control, 6px);
  background: transparent; color: var(--text-muted); cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.thread-icon-btn:hover:not(:disabled) { background: var(--surface-raised); color: var(--text-primary); }
.thread-icon-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
  color: var(--text-primary);
}
.thread-icon-btn:disabled { opacity: 0.45; cursor: default; }
.thread-invite-bar {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 8px 16px; background: var(--surface-raised); border-bottom: 1px solid var(--border-muted); font-size: 12px;
}
.thread-select {
  height: 28px; padding: 0 8px; border-radius: var(--radius-control, 6px);
  border: 1px solid var(--border-muted); background: var(--surface-section);
  color: var(--text-primary); font-size: 12px;
}
.thread-select:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
  border-color: var(--accent-primary);
}
.thread-check {
  display: inline-flex; align-items: center; gap: 5px;
  white-space: nowrap; flex-shrink: 0; font-size: 12px; cursor: pointer;
}
.thread-check input[type="checkbox"] {
  width: 14px; height: 14px; min-width: 14px; min-height: 0;
  margin: 0; padding: 0; flex-shrink: 0;
  border: none; border-radius: 3px; background: transparent; box-shadow: none;
  appearance: auto; accent-color: var(--accent-primary); cursor: pointer;
}
.thread-check input[type="checkbox"]:focus {
  border-color: transparent; box-shadow: none;
}
.thread-check input:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
}
.thread-invite-bar :deep(button[type="submit"]) {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  height: 28px; padding: 0 10px; border-radius: var(--radius-control, 6px);
  font-size: 12px; white-space: nowrap; flex-shrink: 0;
}
.thread-composer-dock {
  padding: 10px 14px 12px;
  background: transparent;
}
.new-topic-header-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border-muted);
  background: color-mix(in srgb, var(--accent-primary) 7%, transparent);
}
.new-topic-icon {
  color: var(--accent-primary);
  flex-shrink: 0;
}
.new-topic-title-input {
  flex: 1;
  min-width: 0;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  color: var(--text-primary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  outline: none;
}
.new-topic-title-input:focus {
  border-color: transparent;
  box-shadow: none;
}
.new-topic-title-input::placeholder {
  color: var(--text-muted);
  font-weight: 400;
}
.new-topic-cancel-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.new-topic-cancel-btn:hover {
  background: var(--surface-hover, var(--surface-raised));
  color: var(--text-primary);
}
.composer-topic-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--radius-control, 6px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.composer-topic-trigger:hover:not(:disabled) {
  background: var(--surface-hover, var(--surface-raised));
  color: var(--text-primary);
}
.composer-topic-trigger.is-active {
  background: color-mix(in srgb, var(--accent-primary) 13%, transparent);
  border-color: color-mix(in srgb, var(--accent-primary) 30%, transparent);
  color: var(--accent-primary);
}
.composer-topic-trigger:disabled {
  opacity: 0.45;
  cursor: default;
}
</style>
