<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, Copy, CornerUpRight, Hash, MessageSquarePlus, Quote } from '@lucide/vue'
import MarkdownRender from '@/components/MarkdownRender.vue'
import PersonalAvatar from '@/components/personal/PersonalAvatar.vue'
import CompanionAvatar from './CompanionAvatar.vue'
import CompanionRecruitmentCard from './CompanionRecruitmentCard.vue'
import CompanionTopicSummaryBar from './CompanionTopicSummaryBar.vue'
import CompanionWorkSessionCard from './CompanionWorkSessionCard.vue'
import { formatClock } from '@/lib/conversation/format'
import type {
  CompanionConnectedWorkSession,
  CompanionMessage,
  CompanionRecruitmentEvent,
  CompanionSummary,
} from '@/lib/companionApi'
import {
  messageAlignment,
  type CompanionChatLayout,
} from '@/composables/useCompanionChatLayout'
import type { CompanionTopicSummaryView } from '@/composables/useCompanionTopicView'

export interface CompanionMirroredTopicRef {
  topicId: string
  title: string | null
  rootMessageId?: string | null
}

const props = withDefaults(defineProps<{
  message: CompanionMessage
  layout: CompanionChatLayout
  grouped?: boolean
  authorName: string
  companion?: CompanionSummary | null
  workSessions?: readonly CompanionConnectedWorkSession[]
  recruitmentEvents?: readonly CompanionRecruitmentEvent[]
  busyRecruitmentIds?: Record<string, boolean>
  topicSummary?: CompanionTopicSummaryView | null
  mirroredFromTopic?: CompanionMirroredTopicRef | null
  isActiveTopic?: boolean
  inTopicPanel?: boolean
  isTopicRootAnchor?: boolean
  live2dSlugs?: readonly string[]
}>(), {
  grouped: false,
  companion: null,
  workSessions: () => [],
  recruitmentEvents: () => [],
  busyRecruitmentIds: () => ({}),
  topicSummary: null,
  mirroredFromTopic: null,
  isActiveTopic: false,
  inTopicPanel: false,
  isTopicRootAnchor: false,
})

const emit = defineEmits<{
  'reply-in-topic': [message: CompanionMessage]
  'open-topic': [summary: CompanionTopicSummaryView]
  'open-mirrored-topic': [ref: CompanionMirroredTopicRef]
  quote: [payload: { message: CompanionMessage; authorName: string }]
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

const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null

const isSystem = computed(() => props.message.author_kind === 'system')
const isUser = computed(() => props.message.author_kind === 'user')
const align = computed(() => messageAlignment(props.message, props.layout))
const formattedTime = computed(() =>
  props.message.created_at ? formatClock(props.message.created_at, locale.value) : '',
)

const explicitTopicTitle = computed(() => {
  const fromSummary = props.topicSummary?.title?.trim()
  if (fromSummary) return fromSummary
  const raw = (props.message as Record<string, unknown>).topic_title
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null
})

const isTitledTopicCard = computed(() =>
  Boolean(explicitTopicTitle.value && !props.inTopicPanel),
)

const showTopicSummary = computed(() =>
  Boolean(props.topicSummary && !props.inTopicPanel),
)

const canReplyInTopic = computed(() =>
  !props.inTopicPanel && !isSystem.value,
)

const showQuickActions = computed(() => !isSystem.value)

function label(key: string, zh: string, en: string): string {
  if (te(key)) return t(key)
  return locale.value.startsWith('zh') ? zh : en
}

async function copyMessageBody(): Promise<void> {
  const text = props.message.body ?? ''
  if (!text) return
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    } else {
      const area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.top = '-1000px'
      document.body.appendChild(area)
      try {
        area.select()
        document.execCommand('copy')
      } finally {
        area.remove()
      }
    }
    copied.value = true
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
    }, 1500)
  } catch {
    // Ignore clipboard rejection in restricted contexts.
  }
}

function onBotAvatarClick(event: MouseEvent): void {
  const id = props.message.author_companion_id ?? props.companion?.id ?? null
  if (!id) return
  const target = event.currentTarget as HTMLElement | null
  if (target) {
    emit('open-avatar', { companionId: id, rect: target.getBoundingClientRect() })
  }
}

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
})
</script>

<template>
  <article
    class="companion-msg-row"
    :class="[
      `is-${message.author_kind}`,
      `layout-${layout}`,
      `align-${align}`,
      {
        'is-grouped': grouped,
        'is-titled-topic': isTitledTopicCard,
        'is-topic-root': Boolean(topicSummary) && !inTopicPanel,
        'is-topic-anchor': isTopicRootAnchor,
      },
    ]"
    :data-msg-id="message.id"
    :data-seq="message.seq"
    :data-layout="layout"
    :data-align="align"
    :data-grouped="grouped ? 'true' : 'false'"
    data-testid="companion-message-row"
  >
    <!-- System notice -->
    <template v-if="isSystem">
      <div class="msg-system-pill">
        <MarkdownRender :content="message.body" />
        <div v-if="workSessions.length" class="msg-work-sessions">
          <CompanionWorkSessionCard
            v-for="ws in workSessions"
            :key="ws.session_id"
            :session="ws"
            compact
            @approval-decided="emit('approval-decided', $event)"
            @run-cancelled="emit('run-cancelled', $event)"
            @browser-takeover="emit('browser-takeover', $event)"
          />
        </div>
      </div>
    </template>

    <!-- User / Bot message (shared skeleton for both bubble & compact modes) -->
    <template v-else>
      <div class="msg-avatar-col">
        <template v-if="!grouped">
          <PersonalAvatar
            v-if="isUser"
            :size="30"
            :alt="authorName"
            data-testid="companion-message-user-avatar"
          />
          <button
            v-else
            type="button"
            class="msg-avatar-btn"
            :aria-label="authorName"
            data-testid="companion-message-bot-avatar-btn"
            @click="onBotAvatarClick"
          >
            <CompanionAvatar
              :companion="companion"
              :companion-id="message.author_companion_id ?? null"
              :name="authorName"
              :live2d-ids="live2dSlugs"
              :size="30"
              data-testid="companion-message-bot-avatar"
            />
          </button>
        </template>
        <time v-else-if="formattedTime" class="msg-grouped-time" aria-hidden="true">
          {{ formattedTime }}
        </time>
      </div>

      <div class="msg-content-col">
        <header class="msg-author-header" data-testid="msg-author-header">
          <strong class="msg-author-name">{{ authorName }}</strong>
          <time v-if="formattedTime" class="msg-time">{{ formattedTime }}</time>
          <span v-if="isTopicRootAnchor" class="msg-anchor-badge">
            {{ label('companionCenter.topic.rootAnchor', '话题发起', 'Topic root') }}
          </span>
        </header>

        <!-- Mirrored message indicator (also_send_to_main) -->
        <button
          v-if="mirroredFromTopic && !inTopicPanel"
          type="button"
          class="msg-mirror-link"
          data-testid="msg-mirrored-topic-link"
          @click="emit('open-mirrored-topic', mirroredFromTopic)"
        >
          <CornerUpRight :size="12" aria-hidden="true" />
          <span>
            {{
              mirroredFromTopic.title
                ? label('companionCenter.topic.fromNamedTopic', `来自话题「${mirroredFromTopic.title}」`, `From topic "${mirroredFromTopic.title}"`)
                : label('companionCenter.topic.fromTopic', '来自话题讨论', 'From topic discussion')
            }}
          </span>
        </button>

        <div
          class="msg-surface"
          :class="[
            layout === 'compact' ? 'variant-ghost' : (isUser ? 'variant-self' : 'variant-peer'),
            { 'is-topic-card': isTitledTopicCard },
          ]"
          :data-variant="layout === 'compact' ? 'ghost' : (isUser ? 'accent' : 'neutral')"
          data-testid="msg-bubble-surface"
        >
          <!-- Explicit named topic header (Feishu-style topic card header) -->
          <div
            v-if="explicitTopicTitle && (!inTopicPanel || isTopicRootAnchor)"
            class="msg-topic-title-banner"
            data-testid="msg-topic-title"
          >
            <Hash :size="13" class="msg-topic-hash" aria-hidden="true" />
            <strong class="msg-topic-title-text">{{ explicitTopicTitle }}</strong>
          </div>

          <div class="msg-markdown-wrap" data-testid="msg-markdown-body">
            <MarkdownRender :content="message.body" />
          </div>

          <div v-if="workSessions.length" class="msg-work-sessions">
            <CompanionWorkSessionCard
              v-for="ws in workSessions"
              :key="ws.session_id"
              :session="ws"
              compact
              @approval-decided="emit('approval-decided', $event)"
              @run-cancelled="emit('run-cancelled', $event)"
              @browser-takeover="emit('browser-takeover', $event)"
            />
          </div>

          <div v-if="recruitmentEvents.length" class="msg-recruitment-cards" data-testid="msg-recruitment-cards">
            <CompanionRecruitmentCard
              v-for="ev in recruitmentEvents"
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

          <!-- Embedded summary bar inside Feishu-style titled topic card in bubble mode -->
          <CompanionTopicSummaryBar
            v-if="showTopicSummary && isTitledTopicCard && layout === 'bubble' && topicSummary"
            :summary="topicSummary"
            :layout="layout"
            :active="isActiveTopic"
            :live2d-slugs="live2dSlugs"
            embedded
            @open="emit('open-topic', $event)"
          />
        </div>

        <!-- Topic summary bar underneath normal bubble OR compact left-guide line -->
        <div
          v-if="showTopicSummary && !(isTitledTopicCard && layout === 'bubble') && topicSummary"
          class="msg-topic-summary-wrap"
          :class="`is-${layout}`"
        >
          <CompanionTopicSummaryBar
            :summary="topicSummary"
            :layout="layout"
            :active="isActiveTopic"
            :live2d-slugs="live2dSlugs"
            @open="emit('open-topic', $event)"
          />
        </div>
      </div>

      <!-- Hover quick-action toolbar -->
      <div
        v-if="showQuickActions"
        class="msg-quick-actions"
        role="toolbar"
        :aria-label="label('companionCenter.chat.messageActions', '消息操作', 'Message actions')"
        data-testid="msg-quick-actions"
      >
        <button
          v-if="canReplyInTopic"
          type="button"
          class="msg-action-btn"
          :title="label('companionCenter.topic.replyInTopic', '在话题中回复', 'Reply in topic')"
          data-testid="msg-action-reply-topic"
          @click="emit('reply-in-topic', message)"
        >
          <MessageSquarePlus :size="13" aria-hidden="true" />
          <span class="msg-action-label">{{ label('companionCenter.topic.replyInTopicShort', '话题回复', 'Topic') }}</span>
        </button>

        <button
          type="button"
          class="msg-action-btn"
          :title="label('companionCenter.chat.quoteMessage', '引用', 'Quote')"
          data-testid="msg-action-quote"
          @click="emit('quote', { message, authorName })"
        >
          <Quote :size="13" aria-hidden="true" />
        </button>

        <button
          type="button"
          class="msg-action-btn"
          :class="{ 'is-copied': copied }"
          :title="copied ? label('chat.markdownCopied', '已复制', 'Copied') : label('chat.markdownCopy', '复制', 'Copy')"
          data-testid="msg-action-copy"
          @click="copyMessageBody"
        >
          <Check v-if="copied" :size="13" aria-hidden="true" />
          <Copy v-else :size="13" aria-hidden="true" />
        </button>
      </div>
    </template>
  </article>
</template>

<style scoped>
.companion-msg-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
  max-width: 100%;
  border-radius: var(--radius-control, 8px);
}

/* ── System message ── */
.companion-msg-row.is-system {
  justify-content: center;
  padding: 2px 0;
}

.msg-system-pill {
  max-width: 84%;
  padding: 5px 12px;
  border-radius: var(--radius-control, 8px);
  border: 1px solid var(--border-muted);
  background: color-mix(in srgb, var(--surface-raised) 70%, transparent);
  color: var(--text-muted);
  font-size: 12px;
  text-align: center;
}

/* ── Bubble (IM) mode ── */
.companion-msg-row.layout-bubble {
  padding: 2px 0;
}

.companion-msg-row.layout-bubble.align-end {
  flex-direction: row-reverse;
}

.companion-msg-row.layout-bubble .msg-content-col {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  max-width: min(78%, 680px);
  min-width: 0;
}

.companion-msg-row.layout-bubble.align-end .msg-content-col {
  align-items: flex-end;
}

.companion-msg-row.layout-bubble.align-end .msg-author-header {
  flex-direction: row-reverse;
}

/* ── Compact (Discord / Workbench) mode ── */
.companion-msg-row.layout-compact {
  padding: 5px 10px;
  transition: background-color 100ms ease;
}

.companion-msg-row.layout-compact:hover {
  background: color-mix(in srgb, var(--surface-hover, var(--surface-raised)) 55%, transparent);
}

.companion-msg-row.layout-compact.is-grouped {
  padding-top: 2px;
  padding-bottom: 2px;
}

.companion-msg-row.layout-compact.is-grouped .msg-author-header {
  display: none;
}

.companion-msg-row.layout-compact .msg-content-col {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: stretch;
}

/* ── Avatar column ── */
.msg-avatar-col {
  width: 30px;
  flex: 0 0 30px;
  display: flex;
  justify-content: center;
  padding-top: 2px;
}

.msg-avatar-btn {
  padding: 0;
  border: 0;
  background: transparent;
  border-radius: 8px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.msg-avatar-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 2px;
}

.msg-recruitment-cards {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
}

.msg-grouped-time {
  font-size: 10px;
  line-height: 20px;
  color: var(--text-muted);
  opacity: 0;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  transition: opacity 100ms ease;
}

.companion-msg-row.layout-compact.is-grouped:hover .msg-grouped-time {
  opacity: 0.85;
}

/* ── Author header ── */
.msg-author-header {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
  margin-bottom: 3px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.msg-author-name {
  font-weight: 600;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.companion-msg-row.layout-compact .msg-author-name {
  color: var(--text-primary);
  font-size: 12.5px;
}

.msg-time {
  flex-shrink: 0;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.msg-anchor-badge {
  display: inline-flex;
  align-items: center;
  padding: 0 6px;
  height: 18px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  background: color-mix(in srgb, var(--accent-primary) 14%, transparent);
  color: var(--accent-primary);
}

/* ── Mirrored topic link ── */
.msg-mirror-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 4px;
  padding: 2px 7px;
  border: 1px solid color-mix(in srgb, var(--accent-primary) 26%, var(--border-muted));
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent-primary) 8%, transparent);
  color: var(--accent-primary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  max-width: 100%;
}

.msg-mirror-link:hover {
  background: color-mix(in srgb, var(--accent-primary) 14%, transparent);
}

.msg-mirror-link span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── Message surface (bubble vs ghost) ── */
.msg-surface {
  min-width: 0;
  max-width: 100%;
}

.msg-surface.variant-peer {
  padding: 8px 12px;
  border-radius: 4px 12px 12px 12px;
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
}

.msg-surface.variant-self {
  padding: 8px 12px;
  border-radius: 12px 4px 12px 12px;
  border: 1px solid color-mix(in srgb, var(--accent-primary) 28%, var(--border-muted));
  background: color-mix(in srgb, var(--accent-primary) 13%, var(--surface-raised));
}

.msg-surface.variant-ghost {
  padding: 0;
  border: none;
  background: transparent;
}

/* Feishu-style explicit named topic card */
.msg-surface.is-topic-card.variant-peer,
.msg-surface.is-topic-card.variant-self {
  padding: 0;
  border-radius: var(--radius-card, 10px);
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--accent-primary) 30%, var(--border-card, var(--border-muted)));
  background: var(--surface-raised);
}

.msg-surface.is-topic-card.variant-peer .msg-markdown-wrap,
.msg-surface.is-topic-card.variant-self .msg-markdown-wrap {
  padding: 8px 12px 10px;
}

.msg-surface.is-topic-card.variant-peer .msg-work-sessions,
.msg-surface.is-topic-card.variant-self .msg-work-sessions {
  padding: 0 12px 10px;
}

.msg-topic-title-banner {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 11px;
  border-bottom: 1px solid var(--border-muted);
  background: color-mix(in srgb, var(--accent-primary) 9%, var(--surface-section));
  color: var(--text-primary);
  font-size: 12.5px;
}

.msg-surface.variant-ghost .msg-topic-title-banner {
  display: inline-flex;
  padding: 3px 9px;
  margin-bottom: 5px;
  border-radius: var(--radius-control, 6px);
  border: 1px solid color-mix(in srgb, var(--accent-primary) 26%, var(--border-muted));
}

.msg-topic-hash {
  color: var(--accent-primary);
  flex-shrink: 0;
}

.msg-topic-title-text {
  font-weight: 600;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── Markdown sizing inside companion messages ── */
.msg-markdown-wrap {
  min-width: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.msg-markdown-wrap :deep(.markdown-body) {
  font-size: 13px;
  line-height: 1.55;
}

.msg-markdown-wrap :deep(.markdown-prose > p:first-child) {
  margin-top: 0;
}

.msg-markdown-wrap :deep(.markdown-prose > p:last-child) {
  margin-bottom: 0;
}

.msg-work-sessions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
  min-width: 0;
}

/* ── Topic summary bar positioning ── */
.msg-topic-summary-wrap {
  margin-top: 6px;
  max-width: 100%;
}

.msg-topic-summary-wrap.is-compact {
  margin-left: 12px;
  padding-left: 4px;
}

/* ── Hover quick-action toolbar ── */
.msg-quick-actions {
  position: absolute;
  top: -10px;
  right: 8px;
  z-index: 4;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 4px;
  border-radius: var(--radius-control, 8px);
  border: 1px solid var(--border-card, var(--border-muted));
  background: var(--surface-section);
  box-shadow: var(--shadow-card-subtle, 0 2px 8px rgba(0, 0, 0, 0.12));
  opacity: 0;
  pointer-events: none;
  transform: translateY(2px);
  transition: opacity 110ms ease, transform 110ms ease;
}

.companion-msg-row.layout-bubble.align-end .msg-quick-actions {
  right: auto;
  left: 8px;
}

.companion-msg-row:hover .msg-quick-actions,
.companion-msg-row:focus-within .msg-quick-actions {
  opacity: 1;
  pointer-events: auto;
  transform: translateY(0);
}

.msg-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 24px;
  min-width: 24px;
  padding: 0 6px;
  border: none;
  border-radius: calc(var(--radius-control, 8px) - 2px);
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 100ms ease, color 100ms ease;
}

.msg-action-btn:hover {
  background: var(--surface-hover, var(--surface-raised));
  color: var(--text-primary);
}

.msg-action-btn.is-copied {
  color: var(--accent-success, #22c55e);
}

.msg-action-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
}

.msg-action-label {
  font-weight: 500;
}
</style>
