<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, ChevronDown, ChevronRight, ShieldAlert, Wrench, X } from '@lucide/vue'
import { UiButton } from '@/components/ui'
import MarkdownRender from '@/components/MarkdownRender.vue'
import CompanionAvatar from './CompanionAvatar.vue'
import CompanionMessageItem, { type CompanionMirroredTopicRef } from './CompanionMessageItem.vue'
import CompanionRecruitmentCard from './CompanionRecruitmentCard.vue'
import CompanionWorkSessionCard from './CompanionWorkSessionCard.vue'
import type {
  CompanionConnectedWorkSession,
  CompanionMessage,
  CompanionRecruitmentEvent,
  CompanionSummary,
} from '@/lib/companionApi'
import type { CompanionLiveToolCall, CompanionLiveTurn } from '@/lib/companionStore'
import {
  canGroupCompanionMessages,
  type CompanionChatLayout,
  type CompanionMessageGroupingContext,
} from '@/composables/useCompanionChatLayout'
import type { CompanionTopicSummaryView } from '@/composables/useCompanionTopicView'
import {
  extractMessageTopicSummary,
  extractMirroredTopicRef,
} from '@/lib/companionMessageMeta'

export interface CompanionStreamProposalItem {
  key: string
  kind: 'mandate' | 'recruitment'
  id: string
  companionId: string
  revision: number
  title: string
  summary: string
  dispatchedSessionId?: string | null
}

const props = withDefaults(defineProps<{
  messages: readonly CompanionMessage[]
  liveTurns?: readonly CompanionLiveTurn[]
  layout: CompanionChatLayout
  loading?: boolean
  companions?: readonly CompanionSummary[]
  activeCompanion?: CompanionSummary | null
  messageWorkSessionMap?: Record<string, CompanionConnectedWorkSession[]>
  liveTurnWorkSessions?: Record<string, CompanionConnectedWorkSession[]>
  pendingProposals?: readonly CompanionStreamProposalItem[]
  topWorkSessionCards?: readonly CompanionConnectedWorkSession[]
  recruitmentEvents?: readonly CompanionRecruitmentEvent[]
  busyRecruitmentIds?: Record<string, boolean>
  hopBlockedNotice?: { depth: number; limit: number } | null
  topicSummariesByMsgId?: Record<string, CompanionTopicSummaryView>
  activeTopicId?: string | null
  inTopicPanel?: boolean
  emptyText?: string
  live2dSlugs?: readonly string[]
}>(), {
  liveTurns: () => [],
  loading: false,
  companions: () => [],
  activeCompanion: null,
  messageWorkSessionMap: () => ({}),
  liveTurnWorkSessions: () => ({}),
  pendingProposals: () => [],
  topWorkSessionCards: () => [],
  recruitmentEvents: () => [],
  busyRecruitmentIds: () => ({}),
  hopBlockedNotice: null,
  topicSummariesByMsgId: () => ({}),
  activeTopicId: null,
  inTopicPanel: false,
  emptyText: '',
})

const emit = defineEmits<{
  'reply-in-topic': [message: CompanionMessage]
  'open-topic': [summary: CompanionTopicSummaryView]
  'open-mirrored-topic': [ref: CompanionMirroredTopicRef]
  quote: [payload: { message: CompanionMessage; authorName: string }]
  'decide-proposal': [payload: { item: CompanionStreamProposalItem; decision: 'approved' | 'denied' }]
  'approval-decided': [payload: { sessionId: string; approvalId: string; approved: boolean }]
  'run-cancelled': [payload: { sessionId: string; runId: string }]
  'browser-takeover': [payload: { sessionId: string; runId: string | null; spaceId: string }]
  'open-avatar': [payload: { companionId: string; rect: DOMRect }]
  'open-profile': [companionId: string]
  'approve-recruitment': [event: CompanionRecruitmentEvent]
  'reject-recruitment': [event: CompanionRecruitmentEvent]
  'undo-recruitment': [event: CompanionRecruitmentEvent]
}>()

const { t, te, locale } = useI18n()

const scrollEl = ref<HTMLElement | null>(null)
const expandedToolCalls = ref<Record<string, boolean>>({})

const companionsById = computed(() => {
  const map = new Map<string, CompanionSummary>()
  for (const bot of props.companions) map.set(bot.id, bot)
  if (props.activeCompanion && !map.has(props.activeCompanion.id)) {
    map.set(props.activeCompanion.id, props.activeCompanion)
  }
  return map
})

const userLabel = computed(() => t('companion.chat.you'))

function resolveAuthorCompanion(msg: CompanionMessage): CompanionSummary | null {
  if (msg.author_kind !== 'companion') return null
  if (msg.author_companion_id) {
    return companionsById.value.get(msg.author_companion_id) ?? props.activeCompanion ?? null
  }
  return props.activeCompanion ?? null
}

function resolveAuthorName(msg: CompanionMessage): string {
  if (msg.author_kind === 'user') return userLabel.value
  if (msg.author_kind === 'system') return t('companion.chat.system')
  return msg.author_name
    || resolveAuthorCompanion(msg)?.name
    || t('companion.title')
}

function resolveLiveTurnCompanion(turn: CompanionLiveTurn): CompanionSummary | null {
  if (turn.companionId) {
    return companionsById.value.get(turn.companionId) ?? props.activeCompanion ?? null
  }
  return props.activeCompanion ?? null
}

function resolveLiveTurnName(turn: CompanionLiveTurn): string {
  return resolveLiveTurnCompanion(turn)?.name ?? props.activeCompanion?.name ?? t('companion.title')
}

function resolvedTopicSummary(msg: CompanionMessage): CompanionTopicSummaryView | null {
  const override = props.topicSummariesByMsgId[msg.id]
  if (override) return override
  return extractMessageTopicSummary(msg, companionsById.value, userLabel.value)
}

function hasExplicitTopicTitle(msg: CompanionMessage, summary: CompanionTopicSummaryView | null): boolean {
  if (summary?.title?.trim()) return true
  const raw = (msg as Record<string, unknown>).topic_title
  return typeof raw === 'string' && raw.trim().length > 0
}

const orderedMessages = computed(() =>
  [...props.messages].sort((a, b) => a.seq - b.seq),
)

const recruitmentEventsById = computed(() => {
  const map = new Map<string, CompanionRecruitmentEvent>()
  for (const msg of orderedMessages.value) {
    for (const ev of msg.recruitment_events ?? []) {
      map.set(ev.id, ev)
    }
  }
  for (const ev of props.recruitmentEvents) {
    map.set(ev.id, ev)
  }
  return map
})

const messageRecruitmentMap = computed<Record<string, CompanionRecruitmentEvent[]>>(() => {
  const map: Record<string, CompanionRecruitmentEvent[]> = {}
  const msgIdSet = new Set(orderedMessages.value.map((m) => m.id))
  for (const ev of recruitmentEventsById.value.values()) {
    if (ev.message_id && msgIdSet.has(ev.message_id)) {
      ;(map[ev.message_id] ??= []).push(ev)
    }
  }
  for (const msg of orderedMessages.value) {
    if (!msg.recruitment_events?.length) continue
    const list = (map[msg.id] ??= [])
    const seen = new Set(list.map((e) => e.id))
    for (const ev of msg.recruitment_events) {
      const latest = recruitmentEventsById.value.get(ev.id) ?? ev
      if (!seen.has(latest.id)) {
        seen.add(latest.id)
        list.push(latest)
      }
    }
  }
  return map
})

const standaloneRecruitmentEvents = computed<CompanionRecruitmentEvent[]>(() => {
  const attachedIds = new Set<string>()
  for (const list of Object.values(messageRecruitmentMap.value)) {
    for (const ev of list) attachedIds.add(ev.id)
  }
  return [...recruitmentEventsById.value.values()]
    .filter((ev) => !attachedIds.has(ev.id))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
})

const renderedRows = computed(() => {
  const list = orderedMessages.value
  const contexts: CompanionMessageGroupingContext[] = list.map((msg) => {
    const summary = props.inTopicPanel ? null : resolvedTopicSummary(msg)
    const workSessions = props.messageWorkSessionMap[msg.id] ?? []
    const recEvents = messageRecruitmentMap.value[msg.id] ?? []
    return {
      hasTopicSummary: Boolean(summary),
      hasTopicTitle: !props.inTopicPanel && hasExplicitTopicTitle(msg, summary),
      hasWorkSessions: workSessions.length > 0 || recEvents.length > 0,
    }
  })

  return list.map((msg, index) => {
    const summary = props.inTopicPanel ? null : resolvedTopicSummary(msg)
    const workSessions = props.messageWorkSessionMap[msg.id] ?? []
    const recEvents = messageRecruitmentMap.value[msg.id] ?? []
    const grouped = index > 0
      ? canGroupCompanionMessages(list[index - 1], msg, props.layout, contexts[index - 1], contexts[index])
      : false
    return {
      message: msg,
      authorName: resolveAuthorName(msg),
      companion: resolveAuthorCompanion(msg),
      workSessions,
      recruitmentEvents: recEvents,
      topicSummary: summary,
      mirroredFromTopic: props.inTopicPanel ? null : extractMirroredTopicRef(msg),
      grouped,
    }
  })
})

function onLiveAvatarClick(turn: CompanionLiveTurn, event: MouseEvent): void {
  const id = turn.companionId ?? props.activeCompanion?.id ?? null
  if (!id) return
  const target = event.currentTarget as HTMLElement | null
  if (target) {
    emit('open-avatar', { companionId: id, rect: target.getBoundingClientRect() })
  }
}

function toggleToolCall(runId: string, callId: string): void {
  const key = `${runId}:${callId}`
  expandedToolCalls.value = {
    ...expandedToolCalls.value,
    [key]: !expandedToolCalls.value[key],
  }
}

function isToolCallExpanded(runId: string, callId: string): boolean {
  return Boolean(expandedToolCalls.value[`${runId}:${callId}`])
}

function toolCallStatusLabel(call: CompanionLiveToolCall): string {
  if (call.status === 'completed') return locale.value.startsWith('zh') ? '已完成' : 'done'
  if (call.status === 'failed') return locale.value.startsWith('zh') ? '失败' : 'failed'
  return locale.value.startsWith('zh') ? '执行中' : 'running'
}

function hasToolCallDetails(call: CompanionLiveToolCall): boolean {
  return Boolean(call.argumentsPreview?.trim() || call.resultPreview?.trim())
}

const resolvedEmptyText = computed(() => {
  if (props.emptyText) return props.emptyText
  return t('companion.chat.noMessages')
})

function label(key: string, zh: string, en: string): string {
  if (te(key)) return t(key)
  return locale.value.startsWith('zh') ? zh : en
}

async function scrollToBottom(): Promise<void> {
  await nextTick()
  const el = scrollEl.value
  if (el) el.scrollTop = el.scrollHeight
}

defineExpose({
  scrollEl,
  scrollToBottom,
})
</script>

<template>
  <div class="companion-stream-shell" :data-chat-style="layout" data-testid="companion-message-stream">
    <!-- Pending inline autonomy proposals & live work-session cards -->
    <div
      v-if="pendingProposals.length || topWorkSessionCards.length"
      class="stream-inline-cards"
      data-testid="companion-thread-work-sessions"
    >
      <div
        v-for="proposal in pendingProposals"
        :key="proposal.key"
        class="inline-proposal-card"
        data-testid="companion-proposal-card"
      >
        <ShieldAlert :size="15" class="proposal-icon" aria-hidden="true" />
        <div class="inline-card-copy">
          <strong>{{ t('companionCenter.chat.proposalTitle') }} · {{ proposal.title }}</strong>
          <p>{{ proposal.summary }}</p>
        </div>
        <div class="inline-card-actions">
          <UiButton
            size="sm"
            variant="default"
            data-testid="proposal-approve-btn"
            @click="emit('decide-proposal', { item: proposal, decision: 'approved' })"
          >
            <Check :size="13" aria-hidden="true" />
            <span>{{ t('companionCenter.chat.approve') }}</span>
          </UiButton>
          <UiButton
            size="sm"
            variant="outline"
            data-testid="proposal-deny-btn"
            @click="emit('decide-proposal', { item: proposal, decision: 'denied' })"
          >
            <X :size="13" aria-hidden="true" />
            <span>{{ t('companionCenter.chat.deny') }}</span>
          </UiButton>
        </div>
      </div>

      <CompanionWorkSessionCard
        v-for="ws in topWorkSessionCards"
        :key="ws.session_id"
        :session="ws"
        compact
        @approval-decided="emit('approval-decided', $event)"
        @run-cancelled="emit('run-cancelled', $event)"
        @browser-takeover="emit('browser-takeover', $event)"
      />
    </div>

    <!-- Scrollable message stream -->
    <div
      ref="scrollEl"
      class="stream-messages"
      :class="`layout-${layout}`"
      role="log"
      aria-live="polite"
      :data-chat-style="layout"
      data-testid="companion-message-log"
    >
      <slot name="before-messages" />

      <p v-if="loading" class="stream-status">{{ t('companion.chat.loading') }}</p>
      <p v-else-if="!renderedRows.length && !liveTurns.length && !standaloneRecruitmentEvents.length" class="stream-status">
        {{ resolvedEmptyText }}
      </p>

      <CompanionMessageItem
        v-for="row in renderedRows"
        :key="row.message.id"
        :message="row.message"
        :layout="layout"
        :grouped="row.grouped"
        :author-name="row.authorName"
        :companion="row.companion"
        :work-sessions="row.workSessions"
        :recruitment-events="row.recruitmentEvents"
        :busy-recruitment-ids="busyRecruitmentIds"
        :topic-summary="row.topicSummary"
        :mirrored-from-topic="row.mirroredFromTopic"
        :is-active-topic="Boolean(activeTopicId && row.topicSummary?.topicId === activeTopicId)"
        :in-topic-panel="inTopicPanel"
        :live2d-slugs="live2dSlugs"
        @reply-in-topic="emit('reply-in-topic', $event)"
        @open-topic="emit('open-topic', $event)"
        @open-mirrored-topic="emit('open-mirrored-topic', $event)"
        @quote="emit('quote', $event)"
        @approval-decided="emit('approval-decided', $event)"
        @run-cancelled="emit('run-cancelled', $event)"
        @browser-takeover="emit('browser-takeover', $event)"
        @open-avatar="emit('open-avatar', $event)"
        @open-profile="emit('open-profile', $event)"
        @approve-recruitment="emit('approve-recruitment', $event)"
        @reject-recruitment="emit('reject-recruitment', $event)"
        @undo-recruitment="emit('undo-recruitment', $event)"
      />

      <!-- Autonomous recruitment / pull-in notification & approval cards in the stream -->
      <div
        v-if="standaloneRecruitmentEvents.length"
        class="stream-recruitment-list"
        data-testid="stream-recruitment-cards"
      >
        <CompanionRecruitmentCard
          v-for="ev in standaloneRecruitmentEvents"
          :key="ev.id"
          :event="ev"
          :busy="Boolean(busyRecruitmentIds[ev.id])"
          :live2d-slugs="live2dSlugs"
          @open-profile="emit('open-profile', $event)"
          @open-avatar="emit('open-avatar', $event)"
          @approve="emit('approve-recruitment', $event)"
          @reject="emit('reject-recruitment', $event)"
          @undo="emit('undo-recruitment', $event)"
        />
      </div>

      <!-- Real-time SSE streamed assistant replies + collapsible tool-call blocks -->
      <article
        v-for="turn in liveTurns"
        :key="turn.runId"
        class="stream-live-row"
        :class="`layout-${layout}`"
        data-testid="companion-streaming-bubble"
      >
        <div class="live-avatar-col">
          <button
            type="button"
            class="live-avatar-btn"
            :aria-label="resolveLiveTurnName(turn)"
            @click="onLiveAvatarClick(turn, $event)"
          >
            <CompanionAvatar
              :companion="resolveLiveTurnCompanion(turn)"
              :companion-id="turn.companionId"
              :name="resolveLiveTurnName(turn)"
              :live2d-ids="live2dSlugs"
              :size="30"
              data-testid="companion-streaming-bot-avatar"
            />
          </button>
        </div>

        <div class="live-content-col">
          <header class="live-author-header">
            <strong>{{ resolveLiveTurnName(turn) }}</strong>
            <span class="streaming-badge">{{ t('companionCenter.chat.streaming') }}</span>
          </header>

          <div
            class="live-surface"
            :class="layout === 'compact' ? 'variant-ghost' : 'variant-peer'"
            :data-variant="layout === 'compact' ? 'ghost' : 'neutral'"
          >
            <!-- Collapsible tool-call blocks -->
            <div v-if="turn.toolCalls.length" class="live-tool-list" data-testid="streaming-tool-calls">
              <div
                v-for="call in turn.toolCalls"
                :key="call.callId"
                class="tool-call-block"
                :class="`is-${call.status}`"
                data-testid="collapsible-tool-call"
              >
                <button
                  type="button"
                  class="tool-call-trigger"
                  :aria-expanded="isToolCallExpanded(turn.runId, call.callId)"
                  :disabled="!hasToolCallDetails(call)"
                  @click="hasToolCallDetails(call) && toggleToolCall(turn.runId, call.callId)"
                >
                  <component
                    :is="isToolCallExpanded(turn.runId, call.callId) ? ChevronDown : ChevronRight"
                    v-if="hasToolCallDetails(call)"
                    :size="12"
                    class="tool-chevron"
                    aria-hidden="true"
                  />
                  <Wrench :size="11" class="tool-wrench" aria-hidden="true" />
                  <span class="tool-name">{{ t('companionCenter.chat.toolCalling', { tool: call.toolName }) }}</span>
                  <span class="tool-status-chip">{{ toolCallStatusLabel(call) }}</span>
                </button>

                <div
                  v-if="hasToolCallDetails(call) && isToolCallExpanded(turn.runId, call.callId)"
                  class="tool-call-details"
                  data-testid="tool-call-details"
                >
                  <div v-if="call.argumentsPreview" class="tool-detail-section">
                    <span class="tool-detail-label">{{ label('companionCenter.chat.toolArgs', '参数', 'Arguments') }}</span>
                    <pre class="tool-detail-pre">{{ call.argumentsPreview }}</pre>
                  </div>
                  <div v-if="call.resultPreview" class="tool-detail-section">
                    <span class="tool-detail-label">{{ label('companionCenter.chat.toolResult', '结果', 'Result') }}</span>
                    <pre class="tool-detail-pre">{{ call.resultPreview }}</pre>
                  </div>
                </div>
              </div>
            </div>

            <div v-if="liveTurnWorkSessions[turn.runId]?.length" class="live-work-sessions">
              <CompanionWorkSessionCard
                v-for="ws in liveTurnWorkSessions[turn.runId]"
                :key="ws.session_id"
                :session="ws"
                compact
                @approval-decided="emit('approval-decided', $event)"
                @run-cancelled="emit('run-cancelled', $event)"
                @browser-takeover="emit('browser-takeover', $event)"
              />
            </div>

            <div v-if="turn.body" class="live-markdown-wrap">
              <MarkdownRender :content="turn.body" streaming />
            </div>
          </div>
        </div>
      </article>

      <p v-if="hopBlockedNotice" class="stream-hop-notice" role="status" data-testid="companion-hop-notice">
        {{ t('companionCenter.chat.hopBlocked', hopBlockedNotice) }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.companion-stream-shell {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.stream-inline-cards {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 16px 0;
  flex-shrink: 0;
}

.stream-recruitment-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 4px 0;
}

.live-avatar-btn {
  padding: 0;
  border: 0;
  background: transparent;
  border-radius: 8px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.inline-proposal-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: var(--radius-card, 10px);
  border: 1px solid var(--border-card, var(--border-muted));
  background: var(--surface-raised);
  font-size: 12px;
  min-width: 0;
}

.proposal-icon {
  color: var(--accent-warning, #eab308);
  flex-shrink: 0;
}

.inline-card-copy {
  flex: 1;
  min-width: 0;
}

.inline-card-copy strong {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.inline-card-copy p {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.inline-card-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.inline-card-actions :deep(button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--radius-control, 6px);
  font-size: 12px;
  white-space: nowrap;
  flex-shrink: 0;
}

.stream-messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.stream-messages.layout-bubble {
  padding: 16px 16px 18px;
  gap: 12px;
}

.stream-messages.layout-compact {
  padding: 12px 10px 16px;
  gap: 2px;
}

.stream-status,
.stream-hop-notice {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  text-align: center;
  padding: 8px 10px;
  font-variant-numeric: tabular-nums;
}

.stream-hop-notice {
  border-radius: var(--radius-control, 8px);
  border: 1px solid color-mix(in srgb, var(--accent-warning, #eab308) 28%, transparent);
  background: color-mix(in srgb, var(--accent-warning, #eab308) 10%, transparent);
}

/* ── Live streaming turn ── */
.stream-live-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}

.stream-live-row.layout-compact {
  padding: 5px 10px;
}

.live-avatar-col {
  width: 30px;
  flex: 0 0 30px;
  display: flex;
  justify-content: center;
  padding-top: 2px;
}

.live-content-col {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  min-width: 0;
  flex: 1;
}

.stream-live-row.layout-bubble .live-content-col {
  max-width: min(78%, 680px);
  flex: 0 1 auto;
}

.live-author-header {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 3px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.live-author-header strong {
  color: var(--text-secondary);
  font-weight: 600;
}

.stream-live-row.layout-compact .live-author-header strong {
  color: var(--text-primary);
  font-size: 12.5px;
}

.streaming-badge {
  color: var(--accent-primary);
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.live-surface {
  min-width: 0;
  max-width: 100%;
}

.live-surface.variant-peer {
  padding: 8px 12px;
  border-radius: 4px 12px 12px 12px;
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
}

.live-surface.variant-ghost {
  padding: 0;
  border: none;
  background: transparent;
  width: 100%;
}

.live-tool-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-bottom: 6px;
}

.tool-call-block {
  border-radius: var(--radius-control, 8px);
  border: 1px solid color-mix(in srgb, var(--accent-primary) 22%, var(--border-muted));
  background: color-mix(in srgb, var(--accent-primary) 7%, var(--surface-section));
  overflow: hidden;
}

.tool-call-block.is-failed {
  border-color: color-mix(in srgb, var(--accent-danger, #ef4444) 32%, var(--border-muted));
  background: color-mix(in srgb, var(--accent-danger, #ef4444) 8%, var(--surface-section));
}

.tool-call-trigger {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  padding: 4px 8px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}

.tool-call-trigger:disabled {
  cursor: default;
}

.tool-chevron,
.tool-wrench {
  color: var(--accent-primary);
  flex-shrink: 0;
}

.tool-call-block.is-failed .tool-wrench {
  color: var(--accent-danger, #ef4444);
}

.tool-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.tool-status-chip {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: color-mix(in srgb, var(--surface-raised) 80%, transparent);
  color: var(--text-muted);
}

.tool-call-details {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 8px 8px;
  border-top: 1px solid var(--border-muted);
  background: color-mix(in srgb, var(--surface-section) 80%, transparent);
}

.tool-detail-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tool-detail-label {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-muted);
}

.tool-detail-pre {
  margin: 0;
  padding: 5px 7px;
  border-radius: 6px;
  background: var(--surface-raised);
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.4;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 140px;
  overflow-y: auto;
}

.live-work-sessions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 6px;
}

.live-markdown-wrap {
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-primary);
}

.live-markdown-wrap :deep(.markdown-body) {
  font-size: 13px;
  line-height: 1.55;
}

.live-markdown-wrap :deep(.markdown-prose > p:first-child) {
  margin-top: 0;
}

.live-markdown-wrap :deep(.markdown-prose > p:last-child) {
  margin-bottom: 0;
}
</style>
