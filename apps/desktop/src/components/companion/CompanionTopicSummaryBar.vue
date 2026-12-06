<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronRight, MessageSquareText } from '@lucide/vue'
import CompanionAvatar from './CompanionAvatar.vue'
import PersonalAvatar from '@/components/personal/PersonalAvatar.vue'
import { formatClock } from '@/lib/conversation/format'
import type { CompanionChatLayout } from '@/composables/useCompanionChatLayout'
import type { CompanionTopicSummaryView } from '@/composables/useCompanionTopicView'

const props = withDefaults(defineProps<{
  summary: CompanionTopicSummaryView
  layout?: CompanionChatLayout
  active?: boolean
  embedded?: boolean
  live2dSlugs?: readonly string[]
}>(), {
  layout: 'bubble',
  active: false,
  embedded: false,
})

const emit = defineEmits<{
  open: [summary: CompanionTopicSummaryView]
}>()

const { t, te, locale } = useI18n()

const visibleParticipants = computed(() => props.summary.participants.slice(0, 4))
const extraParticipantsCount = computed(() => Math.max(0, props.summary.participants.length - 4))

const replyCountLabel = computed(() => {
  const count = Math.max(0, props.summary.replyCount)
  if (te('companionCenter.topic.replyCount')) {
    return t('companionCenter.topic.replyCount', { count })
  }
  return locale.value.startsWith('zh') ? `${count} 条回复` : `${count} ${count === 1 ? 'reply' : 'replies'}`
})

const openHintLabel = computed(() => {
  if (te('companionCenter.topic.openTopic')) return t('companionCenter.topic.openTopic')
  return locale.value.startsWith('zh') ? '查看话题' : 'View topic'
})

const formattedTime = computed(() =>
  props.summary.lastReplyAt ? formatClock(props.summary.lastReplyAt, locale.value) : '',
)

const previewText = computed(() => (props.summary.lastReplyPreview ?? '').trim().replace(/\s+/g, ' '))
</script>

<template>
  <button
    type="button"
    class="topic-summary-bar"
    :class="[
      `is-${layout}`,
      { 'is-active': active, 'is-embedded': embedded },
    ]"
    :data-topic-id="summary.topicId"
    :data-layout="layout"
    :aria-label="`${summary.title || openHintLabel} · ${replyCountLabel}`"
    data-testid="companion-topic-summary-bar"
    @click="emit('open', summary)"
  >
    <span v-if="layout === 'compact' && !embedded" class="topic-guide-elbow" aria-hidden="true" />

    <span v-if="visibleParticipants.length" class="topic-avatar-cluster" data-testid="topic-participant-cluster">
      <span
        v-for="(participant, index) in visibleParticipants"
        :key="`${participant.kind}:${participant.companionId ?? participant.name}:${index}`"
        class="topic-avatar-slot"
        :title="participant.name"
      >
        <PersonalAvatar
          v-if="participant.kind === 'user'"
          :size="18"
          :alt="participant.name"
        />
        <CompanionAvatar
          v-else
          :companion-id="participant.companionId ?? null"
          :name="participant.name"
          :avatar="participant.avatar ?? null"
          :live2d-ids="live2dSlugs"
          :size="18"
          rounded="circle"
        />
      </span>
      <span v-if="extraParticipantsCount > 0" class="topic-avatar-more">
        +{{ extraParticipantsCount }}
      </span>
    </span>
    <MessageSquareText v-else :size="13" class="topic-fallback-icon" aria-hidden="true" />

    <span class="topic-reply-count" data-testid="topic-reply-count">{{ replyCountLabel }}</span>

    <span v-if="previewText" class="topic-last-preview" data-testid="topic-last-preview">
      {{ previewText }}
    </span>

    <time v-if="formattedTime" class="topic-last-time" data-testid="topic-last-time">
      {{ formattedTime }}
    </time>

    <ChevronRight :size="13" class="topic-chevron" aria-hidden="true" />
  </button>
</template>

<style scoped>
.topic-summary-bar {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  min-width: 0;
  padding: 5px 9px;
  border-radius: var(--radius-control, 8px);
  border: 1px solid var(--border-muted);
  background: color-mix(in srgb, var(--surface-raised) 86%, var(--surface-section));
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 1.3;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.topic-summary-bar:hover {
  background: var(--surface-hover, var(--surface-raised));
  border-color: color-mix(in srgb, var(--accent-primary) 34%, var(--border-muted));
  color: var(--text-primary);
}

.topic-summary-bar:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
}

.topic-summary-bar.is-active {
  background: color-mix(in srgb, var(--accent-primary) 12%, var(--surface-raised));
  border-color: color-mix(in srgb, var(--accent-primary) 42%, var(--border-muted));
  color: var(--text-primary);
}

.topic-summary-bar.is-bubble {
  border-radius: 999px;
  padding: 4px 10px 4px 7px;
}

.topic-summary-bar.is-embedded {
  display: flex;
  width: 100%;
  border-radius: 0 0 calc(var(--radius-card, 10px) - 1px) calc(var(--radius-card, 10px) - 1px);
  border: none;
  border-top: 1px solid var(--border-muted);
  background: color-mix(in srgb, var(--surface-section) 60%, transparent);
  padding: 6px 10px;
}

.topic-summary-bar.is-compact:not(.is-embedded) {
  display: flex;
  width: fit-content;
  margin-top: 4px;
  padding: 5px 10px;
  border-color: transparent;
  background: color-mix(in srgb, var(--surface-raised) 68%, transparent);
}

.topic-summary-bar.is-compact:not(.is-embedded):hover {
  border-color: var(--border-muted);
  background: var(--surface-raised);
}

.topic-guide-elbow {
  position: absolute;
  left: -14px;
  top: -8px;
  width: 12px;
  height: 22px;
  border-left: 2px solid color-mix(in srgb, var(--accent-primary) 32%, var(--border-muted));
  border-bottom: 2px solid color-mix(in srgb, var(--accent-primary) 32%, var(--border-muted));
  border-bottom-left-radius: 6px;
  pointer-events: none;
}

.topic-avatar-cluster {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.topic-avatar-slot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  box-shadow: 0 0 0 1.5px var(--surface-section);
}

.topic-avatar-slot + .topic-avatar-slot {
  margin-left: -5px;
}

.topic-avatar-more {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  margin-left: -4px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--surface-raised);
  border: 1px solid var(--border-muted);
  font-size: 10px;
  font-weight: 600;
  color: var(--text-muted);
}

.topic-fallback-icon {
  color: var(--accent-primary);
  flex-shrink: 0;
}

.topic-reply-count {
  color: var(--accent-primary);
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

.topic-last-preview {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-muted);
}

.topic-last-time {
  flex-shrink: 0;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.topic-chevron {
  flex-shrink: 0;
  color: var(--text-muted);
  transition: transform 120ms ease, color 120ms ease;
}

.topic-summary-bar:hover .topic-chevron {
  transform: translateX(1px);
  color: var(--accent-primary);
}
</style>
