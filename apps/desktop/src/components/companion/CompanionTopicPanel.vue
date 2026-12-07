<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowLeft,
  Check,
  Hash,
  Maximize2,
  MessageSquare,
  Minimize2,
  PanelLeft,
  Pencil,
  Send,
  X,
} from '@lucide/vue'
import CompanionComposer, { type CompanionComposerSubmitPayload } from './CompanionComposer.vue'
import CompanionMessageItem from './CompanionMessageItem.vue'
import CompanionMessageStream, { type CompanionStreamProposalItem } from './CompanionMessageStream.vue'
import type { CompanionMentionCandidate } from './companionMentions'
import { useNotifications } from '@/composables/useNotifications'
import type { CompanionChatLayout } from '@/composables/useCompanionChatLayout'
import type { ActiveCompanionTopic } from '@/composables/useCompanionTopicView'
import {
  companionApi,
  type CompanionConnectedWorkSession,
  type CompanionMessage,
  type CompanionRun,
  type CompanionSummary,
} from '@/lib/companionApi'
import {
  companionTopicApi,
  type CompanionTopicConversation,
  type CompanionTopicMessage,
  type CompanionTopicSummaryDto,
} from '@/lib/companionTopicApi'
import {
  activeCompanions,
  dismissProposalNotice,
  liveProposals,
  liveWorkSessions,
  maxBotHopDepth,
  refreshCompanionCenter,
  refreshWorkSessions,
  streamingTurns,
  workSessionBackflows,
  workSessionsByCompanion,
} from '@/lib/companionStore'
import {
  buildMessageWorkSessionMap,
  extractToolCallWorkSessions,
  formatQuotedMessage,
  resolveWorkSessionCard,
} from '@/lib/companionMessageMeta'

const props = withDefaults(defineProps<{
  topic: ActiveCompanionTopic
  mode: 'drawer' | 'focus'
  layout: CompanionChatLayout
  companion?: CompanionSummary | null
  companions?: readonly CompanionSummary[]
  mentionCandidates?: readonly CompanionMentionCandidate[]
  live2dSlugs?: readonly string[]
}>(), {
  companion: null,
  companions: () => [],
  mentionCandidates: () => [],
})

const emit = defineEmits<{
  close: []
  'expand-focus': []
  'dock-right': []
  'toggle-layout': []
  'topic-updated': [summary: CompanionTopicSummaryDto]
  'mirrored-message': [message: CompanionTopicMessage]
}>()

const { t, te, locale } = useI18n()
const { notify } = useNotifications()

const streamRef = ref<InstanceType<typeof CompanionMessageStream> | null>(null)
const composerRef = ref<InstanceType<typeof CompanionComposer> | null>(null)

const topicDetail = ref<CompanionTopicConversation | null>(null)
const rootMessage = ref<CompanionTopicMessage | null>(props.topic.rootMessage ?? null)
const messages = ref<CompanionTopicMessage[]>([])
const trackedRuns = ref<Record<string, CompanionRun>>({})
const draft = ref('')
const alsoSendToMain = ref(false)
const loading = ref(false)
const sending = ref(false)
const hopBlockedNotice = ref<{ depth: number; limit: number } | null>(null)
const editingTitle = ref(false)
const titleDraft = ref('')
const savingTitle = ref(false)

let loadSeq = 0
let lastSeq = 0

function label(key: string, zh: string, en: string): string {
  if (te(key)) return t(key)
  return locale.value.startsWith('zh') ? zh : en
}

const allCompanions = computed<readonly CompanionSummary[]>(() =>
  props.companions.length ? props.companions : activeCompanions.value,
)

const companionsById = computed(() => {
  const map = new Map<string, CompanionSummary>()
  for (const bot of allCompanions.value) map.set(bot.id, bot)
  if (props.companion && !map.has(props.companion.id)) map.set(props.companion.id, props.companion)
  return map
})

const detailTitle = computed<string | null>(() => {
  const raw = topicDetail.value?.title
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null
})

const resolvedTitle = computed(() => {
  if (detailTitle.value) return detailTitle.value
  const fromProp = props.topic.title?.trim()
  if (fromProp) return fromProp
  return label('companionCenter.topic.untitled', '话题讨论', 'Topic')
})

const replyCount = computed(() =>
  Math.max(messages.value.length, topicDetail.value?.reply_count ?? 0),
)

const replyCountLabel = computed(() => {
  const count = replyCount.value
  if (te('companionCenter.topic.replyCount')) {
    return t('companionCenter.topic.replyCount', { count })
  }
  return locale.value.startsWith('zh') ? `${count} 条回复` : `${count} ${count === 1 ? 'reply' : 'replies'}`
})

const rootAuthorCompanion = computed<CompanionSummary | null>(() => {
  const msg = rootMessage.value
  if (!msg || msg.author_kind !== 'companion') return null
  if (msg.author_companion_id) {
    return companionsById.value.get(msg.author_companion_id) ?? props.companion ?? null
  }
  return props.companion ?? null
})

const rootAuthorName = computed(() => {
  const msg = rootMessage.value
  if (!msg) return ''
  if (msg.author_kind === 'user') return t('companion.chat.you')
  if (msg.author_kind === 'system') return t('companion.chat.system')
  return msg.author_name || rootAuthorCompanion.value?.name || t('companion.title')
})

const activeLiveTurns = computed(() => {
  const tid = props.topic.topicId
  if (!tid) return []
  return Object.values(streamingTurns.value).filter((turn) => turn.conversationId === tid)
})

const messageWorkSessionMap = computed<Record<string, CompanionConnectedWorkSession[]>>(() => {
  void liveWorkSessions.value
  void workSessionsByCompanion.value
  return buildMessageWorkSessionMap(messages.value, t('companionCenter.chat.dispatchCardTitle'))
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

const topWorkSessionCards = computed<CompanionConnectedWorkSession[]>(() => {
  void liveWorkSessions.value
  void workSessionsByCompanion.value
  const tid = props.topic.topicId
  const seen = new Set<string>()
  for (const cards of Object.values(messageWorkSessionMap.value)) {
    for (const c of cards) seen.add(c.session_id)
  }
  for (const cards of Object.values(liveTurnWorkSessions.value)) {
    for (const c of cards) seen.add(c.session_id)
  }
  const cards: CompanionConnectedWorkSession[] = []
  const fallbackTitle = t('companionCenter.chat.dispatchCardTitle')
  for (const backflow of workSessionBackflows.value) {
    if (backflow.conversationId !== tid || seen.has(backflow.sessionId)) continue
    seen.add(backflow.sessionId)
    cards.push(resolveWorkSessionCard(backflow.sessionId, fallbackTitle, {
      runId: backflow.runId,
      status: backflow.status,
    }))
  }
  for (const run of Object.values(trackedRuns.value)) {
    if (!run.dispatched_session_id || seen.has(run.dispatched_session_id)) continue
    seen.add(run.dispatched_session_id)
    cards.push(resolveWorkSessionCard(run.dispatched_session_id, fallbackTitle, {
      runId: run.id,
      status: run.status,
    }))
  }
  return cards.slice(0, 4)
})

const pendingProposals = computed<CompanionStreamProposalItem[]>(() => {
  const tid = props.topic.topicId
  return liveProposals.value
    .filter((live) => live.status === 'proposed' && live.conversationId === tid)
    .map((live) => ({
      key: `${live.kind}:${live.proposalId}`,
      kind: live.kind,
      id: live.proposalId,
      companionId: live.companionId ?? props.companion?.id ?? '',
      revision: 0,
      title: live.action ?? t('companionCenter.chat.proposalTitle'),
      summary: live.summary ?? live.action ?? '',
    }))
})

function synthesizeSummary(): CompanionTopicSummaryDto {
  const last = messages.value[messages.value.length - 1] ?? null
  const participants = new Map<string, { companion_id: string; name: string; avatar: string | null }>()
  for (const existing of topicDetail.value?.participant_companions ?? []) {
    participants.set(existing.companion_id, existing)
  }
  for (const msg of messages.value) {
    if (msg.author_kind !== 'companion' || !msg.author_companion_id) continue
    if (participants.has(msg.author_companion_id)) continue
    const bot = companionsById.value.get(msg.author_companion_id)
    participants.set(msg.author_companion_id, {
      companion_id: msg.author_companion_id,
      name: msg.author_name || bot?.name || msg.author_companion_id,
      avatar: bot?.avatar ?? null,
    })
  }
  return {
    topic_id: props.topic.topicId,
    parent_conversation_id: props.topic.parentConversationId,
    root_message_id: props.topic.rootMessageId,
    topic_title: detailTitle.value ?? props.topic.title ?? null,
    reply_count: replyCount.value,
    participant_companions: [...participants.values()],
    last_reply_preview: last?.body?.trim().slice(0, 120) ?? topicDetail.value?.last_reply_preview ?? null,
    last_reply_at: last?.created_at ?? topicDetail.value?.last_reply_at ?? null,
  }
}

async function scrollToBottom(): Promise<void> {
  await nextTick()
  await streamRef.value?.scrollToBottom()
}

async function loadTopic(): Promise<void> {
  const tid = props.topic.topicId
  if (!tid) return
  const seq = ++loadSeq
  loading.value = true
  hopBlockedNotice.value = null
  editingTitle.value = false
  rootMessage.value = props.topic.rootMessage ?? null
  try {
    const [detail, rows] = await Promise.all([
      companionTopicApi.getTopic(tid).catch(() => null),
      companionTopicApi.listTopicMessages(tid, undefined, 200),
    ])
    if (seq !== loadSeq) return
    topicDetail.value = detail
    if (detail?.root_message) {
      rootMessage.value = detail.root_message
    }
    messages.value = Array.isArray(rows) ? rows : []
    lastSeq = messages.value.reduce((max, row) => Math.max(max, row.seq), 0)
    await scrollToBottom()
  } catch (error) {
    if (seq === loadSeq) notify.error(error)
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(
  () => props.topic.topicId,
  () => {
    void loadTopic()
  },
  { immediate: true },
)

watch(
  () => props.topic.rootMessage,
  (nextRoot) => {
    if (nextRoot && !rootMessage.value) {
      rootMessage.value = nextRoot
    }
  },
)

async function catchUpMessages(): Promise<void> {
  const tid = props.topic.topicId
  if (!tid) return
  try {
    const fresh = await companionTopicApi.listTopicMessages(tid, lastSeq || undefined, 200)
    if (!fresh.length || props.topic.topicId !== tid) return
    const known = new Set(messages.value.map((m) => m.id))
    let added = false
    for (const row of fresh) {
      if (!known.has(row.id)) {
        messages.value.push(row)
        added = true
      }
      if (row.seq > lastSeq) lastSeq = row.seq
    }
    if (added) {
      emit('topic-updated', synthesizeSummary())
      await scrollToBottom()
    }
  } catch {
    // Silent background sync.
  }
}

watch(
  () => Object.keys(streamingTurns.value).length,
  (next, prev) => {
    if (next < prev) void catchUpMessages()
  },
)

watch(
  () => activeLiveTurns.value.map((turn) => turn.body).join('\u0000'),
  () => {
    void scrollToBottom()
  },
)

async function sendTopicReply(payload: CompanionComposerSubmitPayload): Promise<void> {
  const body = payload.body.trim()
  const tid = props.topic.topicId
  if (!body || !tid || sending.value) return
  sending.value = true
  hopBlockedNotice.value = null
  const mirror = alsoSendToMain.value
  try {
    const idempotencyKey = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : undefined
    const res = await companionTopicApi.sendTopicMessage(tid, {
      body,
      addressed_to: payload.addressedTo.length ? payload.addressedTo : undefined,
      channel_kind: 'desktop_chat',
      also_send_to_main: mirror,
    }, idempotencyKey)
    draft.value = ''
    if (mirror) alsoSendToMain.value = false
    if (res.message && !messages.value.some((m) => m.id === res.message.id)) {
      messages.value.push(res.message)
      lastSeq = Math.max(lastSeq, res.message.seq)
    }
    for (const run of res.runs ?? []) {
      trackedRuns.value = { ...trackedRuns.value, [run.id]: run }
    }
    const capped = (res.skipped_runs ?? []).find((item) => item.reason === 'hop_depth_limit')
    if (capped) {
      hopBlockedNotice.value = { depth: maxBotHopDepth.value, limit: maxBotHopDepth.value }
    }
    if (res.topic_summary) {
      emit('topic-updated', res.topic_summary)
    } else {
      emit('topic-updated', synthesizeSummary())
    }
    if (res.mirrored_message) {
      emit('mirrored-message', res.mirrored_message)
    }
    await scrollToBottom()
  } catch (error) {
    notify.error(error)
  } finally {
    sending.value = false
  }
}

async function stopActiveRuns(): Promise<void> {
  const runIds = activeLiveTurns.value.map((turn) => turn.runId).filter(Boolean)
  for (const runId of runIds) {
    try {
      await companionApi.cancelRun(runId)
    } catch {
      // Best-effort cancellation.
    }
  }
}

function startEditTitle(): void {
  titleDraft.value = detailTitle.value ?? props.topic.title ?? ''
  editingTitle.value = true
}

async function saveTitle(): Promise<void> {
  if (savingTitle.value) return
  savingTitle.value = true
  const trimmed = titleDraft.value.trim()
  try {
    const updated = await companionTopicApi.updateTopicTitle(props.topic.topicId, trimmed || null)
    topicDetail.value = updated
    editingTitle.value = false
    const updatedId = typeof updated.id === 'string' && updated.id ? updated.id : props.topic.topicId
    const updatedTitle = typeof updated.title === 'string' ? updated.title : null
    emit('topic-updated', {
      topic_id: updatedId,
      parent_conversation_id: updated.parent_conversation_id ?? props.topic.parentConversationId,
      root_message_id: updated.root_message_id ?? props.topic.rootMessageId,
      topic_title: updatedTitle,
      reply_count: updated.reply_count ?? replyCount.value,
      participant_companions: updated.participant_companions ?? [],
      last_reply_preview: updated.last_reply_preview ?? null,
      last_reply_at: updated.last_reply_at ?? null,
    })
  } catch (error) {
    notify.error(error)
  } finally {
    savingTitle.value = false
  }
}

function onQuoteMessage(payload: { message: CompanionMessage; authorName: string }): void {
  const snippet = formatQuotedMessage(payload.authorName, payload.message.body)
  if (!snippet) return
  if (composerRef.value?.insertText) {
    composerRef.value.insertText(snippet)
  } else {
    draft.value = draft.value ? `${draft.value}\n${snippet}` : snippet
  }
  composerRef.value?.focus()
}

async function onDecideProposal(payload: { item: CompanionStreamProposalItem; decision: 'approved' | 'denied' }): Promise<void> {
  try {
    if (payload.item.kind === 'mandate') {
      await companionApi.decideMandate(payload.item.companionId, payload.item.id, payload.item.revision, payload.decision)
    } else {
      await companionApi.decideRecruitment(payload.item.id, payload.item.revision, payload.decision)
    }
    dismissProposalNotice(payload.item.id)
    void refreshCompanionCenter()
  } catch (error) {
    notify.error(error)
  }
}

function onWorkSessionMutated(): void {
  if (props.companion?.id) void refreshWorkSessions(props.companion.id)
}
</script>

<template>
  <section
    class="companion-topic-panel"
    :class="`mode-${mode}`"
    :data-mode="mode"
    :data-topic-id="topic.topicId"
    data-testid="companion-topic-panel"
  >
    <!-- Header -->
    <header class="topic-panel-header">
      <div class="topic-header-left">
        <button
          v-if="mode === 'focus'"
          type="button"
          class="topic-icon-btn"
          :title="label('companionCenter.topic.backToMain', '返回主对话', 'Back to chat')"
          :aria-label="label('companionCenter.topic.backToMain', '返回主对话', 'Back to chat')"
          data-testid="topic-back-main-btn"
          @click="emit('close')"
        >
          <ArrowLeft :size="14" aria-hidden="true" />
        </button>

        <form v-if="editingTitle" class="topic-title-editor" @submit.prevent="saveTitle">
          <input
            v-model="titleDraft"
            type="text"
            class="topic-title-input"
            :placeholder="label('companionCenter.topic.titlePlaceholder', '输入话题标题…', 'Topic title...')"
            data-testid="topic-title-input"
            @keydown.esc.prevent="editingTitle = false"
          />
          <button type="submit" class="topic-icon-btn" :disabled="savingTitle" :title="label('common.save', '保存', 'Save')" :aria-label="label('common.save', '保存', 'Save')">
            <Check :size="13" aria-hidden="true" />
          </button>
          <button type="button" class="topic-icon-btn" :title="label('common.cancel', '取消', 'Cancel')" :aria-label="label('common.cancel', '取消', 'Cancel')" @click="editingTitle = false">
            <X :size="13" aria-hidden="true" />
          </button>
        </form>

        <div v-else class="topic-title-group">
          <Hash :size="14" class="topic-header-icon" aria-hidden="true" />
          <h3 class="topic-header-title" :title="resolvedTitle" data-testid="topic-panel-title">
            {{ resolvedTitle }}
          </h3>
          <span class="topic-header-count" data-testid="topic-panel-reply-count">{{ replyCountLabel }}</span>
          <button
            type="button"
            class="topic-icon-btn is-subtle"
            :title="label('companionCenter.topic.editTitle', '编辑话题标题', 'Edit topic title')"
            :aria-label="label('companionCenter.topic.editTitle', '编辑话题标题', 'Edit topic title')"
            data-testid="topic-edit-title-btn"
            @click="startEditTitle"
          >
            <Pencil :size="12" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div class="topic-header-actions">
        <!-- Layout toggle in focus mode -->
        <button
          v-if="mode === 'focus'"
          type="button"
          class="topic-icon-btn"
          :title="layout === 'bubble'
            ? label('companionCenter.chat.switchToCompact', '切换为工作台紧凑模式', 'Switch to compact workbench layout')
            : label('companionCenter.chat.switchToBubble', '切换为气泡对话模式', 'Switch to IM bubble layout')"
          :aria-label="layout === 'bubble'
            ? label('companionCenter.chat.switchToCompact', '切换为工作台紧凑模式', 'Switch to compact workbench layout')
            : label('companionCenter.chat.switchToBubble', '切换为气泡对话模式', 'Switch to IM bubble layout')"
          data-testid="topic-layout-toggle"
          @click="emit('toggle-layout')"
        >
          <MessageSquare v-if="layout === 'bubble'" :size="14" aria-hidden="true" />
          <PanelLeft v-else :size="14" aria-hidden="true" />
        </button>

        <!-- Drawer mode: expand to center focus -->
        <button
          v-if="mode === 'drawer'"
          type="button"
          class="topic-icon-btn"
          :title="label('companionCenter.topic.expandFocus', '放大到中间聚焦', 'Expand to center focus')"
          :aria-label="label('companionCenter.topic.expandFocus', '放大到中间聚焦', 'Expand to center focus')"
          data-testid="topic-expand-focus-btn"
          @click="emit('expand-focus')"
        >
          <Maximize2 :size="14" aria-hidden="true" />
        </button>

        <!-- Focus mode: dock back to right -->
        <button
          v-else
          type="button"
          class="topic-icon-btn"
          :title="label('companionCenter.topic.dockRight', '收回到右侧', 'Dock to right panel')"
          :aria-label="label('companionCenter.topic.dockRight', '收回到右侧', 'Dock to right panel')"
          data-testid="topic-dock-right-btn"
          @click="emit('dock-right')"
        >
          <Minimize2 :size="14" aria-hidden="true" />
        </button>

        <button
          type="button"
          class="topic-icon-btn"
          :title="t('common.close')"
          :aria-label="t('common.close')"
          data-testid="topic-close-btn"
          @click="emit('close')"
        >
          <X :size="14" aria-hidden="true" />
        </button>
      </div>
    </header>

    <!-- Context-isolated topic message stream -->
    <CompanionMessageStream
      ref="streamRef"
      :messages="messages"
      :live-turns="activeLiveTurns"
      :layout="layout"
      :loading="loading"
      :companions="allCompanions"
      :active-companion="companion"
      :message-work-session-map="messageWorkSessionMap"
      :live-turn-work-sessions="liveTurnWorkSessions"
      :pending-proposals="pendingProposals"
      :top-work-session-cards="topWorkSessionCards"
      :hop-blocked-notice="hopBlockedNotice"
      :live2d-slugs="live2dSlugs"
      :empty-text="label('companionCenter.topic.noReplies', '还没有话题回复，发一条消息开始独立上下文讨论。', 'No topic replies yet. Start a context-isolated discussion below.')"
      in-topic-panel
      @quote="onQuoteMessage"
      @decide-proposal="onDecideProposal"
      @approval-decided="onWorkSessionMutated"
      @run-cancelled="onWorkSessionMutated"
      @browser-takeover="onWorkSessionMutated"
    >
      <template #before-messages>
        <div v-if="rootMessage" class="topic-root-anchor" data-testid="topic-root-anchor">
          <CompanionMessageItem
            :message="rootMessage"
            :layout="layout"
            :author-name="rootAuthorName"
            :companion="rootAuthorCompanion"
            :live2d-slugs="live2dSlugs"
            in-topic-panel
            is-topic-root-anchor
            @quote="onQuoteMessage"
          />
          <div class="topic-divider">
            <span>{{ replyCountLabel }}</span>
          </div>
        </div>
      </template>
    </CompanionMessageStream>

    <!-- Topic composer reusing CompanionComposer with also_send_to_main toggle -->
    <div class="topic-composer-wrap">
      <CompanionComposer
        ref="composerRef"
        v-model="draft"
        :placeholder="label('companionCenter.topic.replyPlaceholder', '在话题中回复…（上下文独立）', 'Reply in topic... (isolated context)')"
        :busy="sending"
        :can-stop="activeLiveTurns.length > 0"
        :mention-candidates="mentionCandidates"
        :live2d-ids="live2dSlugs"
        :max-rows-height="160"
        @submit="sendTopicReply"
        @stop="stopActiveRuns"
      >
        <template #toolbar-left>
          <label
            class="topic-mirror-toggle"
            :class="{ 'is-checked': alsoSendToMain }"
            data-testid="topic-also-send-main-label"
          >
            <input
              v-model="alsoSendToMain"
              type="checkbox"
              data-testid="topic-also-send-main"
            />
            <Send :size="11" aria-hidden="true" />
            <span>{{ label('companionCenter.topic.alsoSendToMain', '同时发送到主对话', 'Also send to main') }}</span>
          </label>
        </template>
      </CompanionComposer>
    </div>
  </section>
</template>

<style scoped>
.companion-topic-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  height: 100%;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-muted));
  background: var(--surface-section);
  backdrop-filter: var(--material-filter-raised, none);
  box-shadow: var(--shadow-card-subtle, var(--shadow-panel));
  overflow: hidden;
}

.topic-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-muted);
  flex-shrink: 0;
  min-width: 0;
}

.companion-topic-panel.mode-focus .topic-panel-header {
  padding: 11px 16px;
}

.topic-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.topic-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border-radius: var(--radius-control, 6px);
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
  color: var(--text-primary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  flex-shrink: 0;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.topic-back-btn:hover {
  background: var(--surface-hover, var(--surface-raised));
  border-color: color-mix(in srgb, var(--accent-primary) 34%, var(--border-muted));
}

.topic-title-group {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.topic-header-icon {
  color: var(--accent-primary);
  flex-shrink: 0;
}

.topic-header-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.topic-header-count {
  flex-shrink: 0;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--surface-raised);
  border: 1px solid var(--border-muted);
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.topic-title-editor {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 0;
}

.topic-title-input {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--radius-control, 6px);
  border: 1px solid var(--accent-primary);
  background: var(--surface-input, var(--surface-raised));
  color: var(--text-primary);
  font: inherit;
  font-size: 12.5px;
}

.topic-header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.topic-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 1px solid transparent;
  border-radius: var(--radius-control, 6px);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 120ms ease, color 120ms ease;
}

.topic-icon-btn.is-subtle {
  width: 22px;
  height: 22px;
  opacity: 0.7;
}

.topic-icon-btn:hover:not(:disabled) {
  background: var(--surface-raised);
  color: var(--text-primary);
  opacity: 1;
}

.topic-icon-btn:focus-visible,
.topic-pill-btn:focus-visible,
.topic-back-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
}

.topic-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--border-muted);
  border-radius: var(--radius-control, 6px);
  background: var(--surface-raised);
  color: var(--text-secondary);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.topic-pill-btn:hover {
  background: var(--surface-hover, var(--surface-raised));
  color: var(--text-primary);
  border-color: color-mix(in srgb, var(--accent-primary) 30%, var(--border-muted));
}

.topic-root-anchor {
  padding: 10px 10px 4px;
  margin-bottom: 4px;
  border-radius: var(--radius-card, 10px);
  border: 1px solid var(--border-muted);
  background: color-mix(in srgb, var(--surface-raised) 62%, transparent);
}

.topic-divider {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border-muted);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}

.topic-composer-wrap {
  padding: 8px 12px 12px;
  border-top: 1px solid var(--border-muted);
  background: color-mix(in srgb, var(--surface-raised) 40%, transparent);
  flex-shrink: 0;
}

.topic-mirror-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--radius-control, 6px);
  border: 1px solid transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.topic-mirror-toggle:hover {
  background: var(--surface-hover, var(--surface-raised));
  color: var(--text-primary);
}

.topic-mirror-toggle.is-checked {
  background: color-mix(in srgb, var(--accent-primary) 12%, transparent);
  border-color: color-mix(in srgb, var(--accent-primary) 28%, transparent);
  color: var(--accent-primary);
  font-weight: 500;
}

.topic-mirror-toggle input[type="checkbox"] {
  width: 13px;
  height: 13px;
  min-width: 13px;
  min-height: 0;
  margin: 0;
  padding: 0;
  flex-shrink: 0;
  border: none;
  border-radius: 3px;
  background: transparent;
  box-shadow: none;
  appearance: auto;
  accent-color: var(--accent-primary);
  cursor: pointer;
}

.topic-mirror-toggle input[type="checkbox"]:focus {
  border-color: transparent;
  box-shadow: none;
}

.topic-mirror-toggle input[type="checkbox"]:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
}
</style>
