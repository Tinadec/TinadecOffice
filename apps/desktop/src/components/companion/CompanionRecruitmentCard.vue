<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, Loader2, Sparkles, Undo2, UserCheck, UserCog, UserPlus, X } from '@lucide/vue'
import { UiButton } from '@/components/ui'
import CompanionAvatar from './CompanionAvatar.vue'
import type { CompanionRecruitmentEvent } from '@/lib/companionApi'

const props = withDefaults(defineProps<{
  event: CompanionRecruitmentEvent
  busy?: boolean
  live2dSlugs?: readonly string[]
}>(), {
  busy: false,
  live2dSlugs: () => [],
})

const emit = defineEmits<{
  'open-profile': [companionId: string]
  'open-avatar': [payload: { companionId: string; rect: DOMRect }]
  approve: [event: CompanionRecruitmentEvent]
  reject: [event: CompanionRecruitmentEvent]
  undo: [event: CompanionRecruitmentEvent]
}>()

const { t } = useI18n()

const displayName = computed(() =>
  props.event.target_name || props.event.draft_spec?.name || t('companion.title'),
)

const displayAvatar = computed(() =>
  props.event.target_avatar || props.event.draft_spec?.avatar || null,
)

const displaySummary = computed(() =>
  props.event.role_summary
  || props.event.draft_spec?.role_summary
  || props.event.rationale
  || props.event.draft_spec?.system_prompt
  || '',
)

const isPendingApproval = computed(() => props.event.status === 'pending_approval')
const isAppliedOrApproved = computed(() =>
  props.event.status === 'applied' || props.event.status === 'approved',
)
const canOpenProfile = computed(() =>
  Boolean(props.event.target_companion_id)
  && props.event.status !== 'pending_approval'
  && props.event.status !== 'rejected',
)
const canUndo = computed(() =>
  props.event.can_undo !== false
  && (props.event.status === 'applied' || props.event.status === 'approved'),
)

const badgeInfo = computed<{ label: string; tone: string }>(() => {
  switch (props.event.status) {
    case 'pending_approval':
      return {
        label: props.event.kind === 'pull'
          ? t('companionCenter.recruitment.badgePendingPull')
          : t('companionCenter.recruitment.badgePendingRecruit'),
        tone: 'is-pending',
      }
    case 'approved':
      return { label: t('companionCenter.recruitment.badgeApproved'), tone: 'is-applied' }
    case 'rejected':
      return { label: t('companionCenter.recruitment.badgeRejected'), tone: 'is-muted' }
    case 'undone':
      return { label: t('companionCenter.recruitment.badgeUndone'), tone: 'is-muted' }
    default:
      return {
        label: props.event.kind === 'pull'
          ? t('companionCenter.recruitment.badgePulled')
          : t('companionCenter.recruitment.badgeRecruited'),
        tone: 'is-applied',
      }
  }
})

function onAvatarClick(event: MouseEvent) {
  const id = props.event.target_companion_id
  if (!id || !canOpenProfile.value) return
  const target = event.currentTarget as HTMLElement | null
  if (target) {
    emit('open-avatar', { companionId: id, rect: target.getBoundingClientRect() })
  }
}
</script>

<template>
  <article
    class="recruitment-card"
    :class="[`status-${event.status}`, `kind-${event.kind}`]"
    :data-status="event.status"
    :data-kind="event.kind"
    :data-testid="`companion-recruitment-card-${event.id}`"
    data-recruitment-card="true"
  >
    <div class="recruitment-card-main">
      <button
        type="button"
        class="recruitment-avatar-btn"
        :disabled="!canOpenProfile"
        :aria-label="displayName"
        @click="onAvatarClick"
      >
        <CompanionAvatar
          :companion-id="event.target_companion_id"
          :name="displayName"
          :avatar="displayAvatar"
          :live2d-ids="live2dSlugs"
          :size="36"
          :alt="displayName"
        />
      </button>

      <div class="recruitment-copy">
        <div class="recruitment-title-row">
          <strong class="recruitment-name" data-testid="recruitment-target-name">{{ displayName }}</strong>
          <span class="recruitment-badge" :class="badgeInfo.tone" data-testid="recruitment-status-badge">
            <UserPlus v-if="event.kind === 'pull'" :size="11" aria-hidden="true" />
            <Sparkles v-else-if="isPendingApproval" :size="11" aria-hidden="true" />
            <UserCheck v-else :size="11" aria-hidden="true" />
            <span>{{ badgeInfo.label }}</span>
          </span>
          <span v-if="event.actor_name" class="recruitment-actor">
            {{ t('companionCenter.recruitment.byActor', { actor: event.actor_name }) }}
          </span>
        </div>

        <p v-if="displaySummary" class="recruitment-summary" data-testid="recruitment-summary">
          {{ displaySummary }}
        </p>

        <p
          v-if="isPendingApproval && event.draft_spec?.system_prompt && event.draft_spec.system_prompt !== displaySummary"
          class="recruitment-draft-prompt"
          data-testid="recruitment-draft-prompt"
        >
          {{ event.draft_spec.system_prompt }}
        </p>
      </div>
    </div>

    <div class="recruitment-actions">
      <template v-if="isPendingApproval">
        <UiButton
          size="sm"
          class="recruitment-action-btn"
          :disabled="busy"
          data-testid="recruitment-approve-btn"
          @click="emit('approve', event)"
        >
          <Loader2 v-if="busy" :size="12" class="animate-spin" aria-hidden="true" />
          <Check v-else :size="12" aria-hidden="true" />
          <span>{{ t('companionCenter.recruitment.approve') }}</span>
        </UiButton>
        <UiButton
          size="sm"
          variant="outline"
          class="recruitment-action-btn"
          :disabled="busy"
          data-testid="recruitment-reject-btn"
          @click="emit('reject', event)"
        >
          <X :size="12" aria-hidden="true" />
          <span>{{ t('companionCenter.recruitment.reject') }}</span>
        </UiButton>
      </template>

      <template v-else-if="isAppliedOrApproved">
        <UiButton
          v-if="canOpenProfile && event.target_companion_id"
          size="sm"
          variant="outline"
          class="recruitment-action-btn"
          data-testid="recruitment-view-profile-btn"
          @click="emit('open-profile', event.target_companion_id!)"
        >
          <UserCog :size="12" aria-hidden="true" />
          <span>{{ t('companionCenter.recruitment.viewProfile') }}</span>
        </UiButton>
        <UiButton
          v-if="canUndo"
          size="sm"
          variant="ghost"
          class="recruitment-action-btn recruitment-undo-btn"
          :disabled="busy"
          data-testid="recruitment-undo-btn"
          @click="emit('undo', event)"
        >
          <Loader2 v-if="busy" :size="12" class="animate-spin" aria-hidden="true" />
          <Undo2 v-else :size="12" aria-hidden="true" />
          <span>{{ t('companionCenter.recruitment.undo') }}</span>
        </UiButton>
      </template>
    </div>
  </article>
</template>

<style scoped>
.recruitment-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 13px;
  border-radius: var(--radius-card, 10px);
  border: 1px solid var(--border-card, var(--border-muted));
  background: var(--surface-raised);
  color: var(--text-primary);
  min-width: 0;
}

.recruitment-card.status-pending_approval {
  border-color: color-mix(in srgb, var(--accent-primary) 26%, var(--border-muted));
  background: color-mix(in srgb, var(--bg-overlay, #ffffff) 96%, transparent);
}

.recruitment-card.status-rejected,
.recruitment-card.status-undone {
  opacity: 0.72;
}

.recruitment-card-main {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  flex: 1;
  min-width: 200px;
}

.recruitment-avatar-btn {
  padding: 0;
  border: 0;
  background: transparent;
  border-radius: 10px;
  flex-shrink: 0;
  cursor: pointer;
}

.recruitment-avatar-btn:disabled {
  cursor: default;
}

.recruitment-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.recruitment-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.recruitment-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.recruitment-badge {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 500;
  border: 1px solid var(--border-muted);
  background: var(--surface-section);
  color: var(--text-secondary);
}

.recruitment-badge :deep(svg) {
  flex-shrink: 0;
}

.recruitment-badge.is-pending {
  color: var(--text-primary);
  border-color: color-mix(in srgb, var(--accent-warning, #eab308) 42%, var(--border-muted));
}

.recruitment-badge.is-applied {
  color: var(--text-primary);
  border-color: color-mix(in srgb, var(--accent-primary) 24%, var(--border-muted));
}

.recruitment-actor {
  font-size: 11px;
  color: var(--text-muted);
}

.recruitment-summary {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-secondary);
}

.recruitment-draft-prompt {
  margin: 2px 0 0;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-muted);
  background: var(--surface-section);
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.recruitment-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.recruitment-action-btn {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  height: 28px;
  font-size: 12px;
}

.recruitment-action-btn :deep(svg) {
  flex-shrink: 0;
}

.recruitment-undo-btn {
  color: var(--text-secondary);
}
</style>
