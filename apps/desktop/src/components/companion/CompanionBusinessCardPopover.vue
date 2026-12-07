<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, MessageSquare, Plus, UserCog, Users, X } from '@lucide/vue'
import { UiButton } from '@/components/ui'
import CompanionAvatar from './CompanionAvatar.vue'
import type { CompanionConversation, CompanionSummary } from '@/lib/companionApi'

export interface BusinessCardAnchorRect {
  top: number
  left: number
  right: number
  bottom: number
  width: number
  height: number
}

const props = withDefaults(defineProps<{
  open: boolean
  companion: CompanionSummary | null
  anchorRect?: BusinessCardAnchorRect | null
  groups?: readonly CompanionConversation[]
  live2dSlugs?: readonly string[]
}>(), {
  anchorRect: null,
  groups: () => [],
  live2dSlugs: () => [],
})

const emit = defineEmits<{
  close: []
  'start-dm': [companion: CompanionSummary]
  'invite-to-group': [payload: { companion: CompanionSummary; conversationId: string | null }]
  'open-profile': [companionId: string]
}>()

const { t } = useI18n()

const cardRef = ref<HTMLElement | null>(null)
const groupPickerOpen = ref(false)
const addedGroupId = ref<string | null>(null)

watch(
  () => [props.open, props.companion?.id] as const,
  () => {
    groupPickerOpen.value = false
    addedGroupId.value = null
  },
)

const dutyState = computed<{ key: string; cls: string }>(() => {
  const bot = props.companion
  if (!bot) return { key: 'companionCenter.dutyOffline', cls: 'is-idle' }
  if (bot.autonomy_paused || bot.current_activity === 'paused') {
    return { key: 'companionCenter.dutyPaused', cls: 'is-paused' }
  }
  if (bot.current_activity === 'thinking' || bot.autonomy_enabled || bot.status === 'active') {
    return { key: 'companionCenter.dutyActive', cls: 'is-active' }
  }
  return { key: 'companionCenter.dutyOffline', cls: 'is-idle' }
})

const availableGroups = computed(() => {
  const botId = props.companion?.id
  if (!botId) return []
  return props.groups.filter((conv) =>
    conv.kind === 'group'
    && !conv.members.some((m) => m.member_kind === 'companion' && m.companion_id === botId && m.status !== 'left'),
  )
})

const cardStyle = computed<Record<string, string>>(() => {
  const rect = props.anchorRect
  if (!rect || typeof window === 'undefined') {
    return { top: '84px', left: '292px' }
  }
  const cardWidth = 300
  const cardHeight = groupPickerOpen.value ? 340 : 210
  const vw = window.innerWidth || 1280
  const vh = window.innerHeight || 800
  const gap = 10

  let left = rect.right + gap
  if (left + cardWidth > vw - 12) {
    left = Math.max(12, rect.left - cardWidth - gap)
  }
  if (left + cardWidth > vw - 12) {
    left = Math.max(12, vw - cardWidth - 12)
  }

  let top = rect.top
  if (top + cardHeight > vh - 12) {
    top = Math.max(12, vh - cardHeight - 12)
  }
  if (top < 12) top = 12

  return {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
  }
})

function onStartDm() {
  if (!props.companion) return
  emit('start-dm', props.companion)
  emit('close')
}

function onOpenProfile() {
  if (!props.companion) return
  emit('open-profile', props.companion.id)
  emit('close')
}

function onGroupButtonClick() {
  if (!props.companion) return
  if (availableGroups.value.length === 0) {
    emit('invite-to-group', { companion: props.companion, conversationId: null })
    emit('close')
    return
  }
  groupPickerOpen.value = !groupPickerOpen.value
}

function selectGroup(conversationId: string | null) {
  if (!props.companion) return
  addedGroupId.value = conversationId
  emit('invite-to-group', { companion: props.companion, conversationId })
  emit('close')
}

function onKeydown(event: KeyboardEvent) {
  if (!props.open) return
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!props.open) return
  const target = event.target as Node | null
  if (cardRef.value && target && cardRef.value.contains(target)) return
  emit('close')
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open && companion"
      ref="cardRef"
      class="business-card-island"
      role="dialog"
      aria-modal="false"
      :aria-label="companion.name"
      :style="cardStyle"
      data-testid="companion-business-card"
    >
      <header class="card-head">
        <div class="card-avatar-wrap">
          <CompanionAvatar
            :companion="companion"
            :live2d-ids="live2dSlugs"
            :size="46"
            :alt="companion.name"
          />
          <span class="card-status-dot" :class="dutyState.cls" aria-hidden="true" />
        </div>
        <div class="card-identity">
          <div class="card-name-row">
            <strong class="card-name" data-testid="business-card-name">{{ companion.name }}</strong>
            <span class="card-status-pill" :class="dutyState.cls" data-testid="business-card-status">
              {{ t(dutyState.key) }}
            </span>
          </div>
          <p class="card-bio" data-testid="business-card-bio">
            {{ companion.tagline || t('companionCenter.businessCard.noBio') }}
          </p>
        </div>
        <button
          type="button"
          class="card-close-btn"
          :title="t('common.close')"
          :aria-label="t('common.close')"
          data-testid="business-card-close"
          @click="emit('close')"
        >
          <X :size="14" aria-hidden="true" />
        </button>
      </header>

      <div class="card-actions">
        <UiButton
          size="sm"
          class="card-action-btn"
          data-testid="business-card-dm-btn"
          @click="onStartDm"
        >
          <MessageSquare :size="13" aria-hidden="true" />
          <span>{{ t('companionCenter.businessCard.startDm') }}</span>
        </UiButton>

        <UiButton
          size="sm"
          variant="outline"
          class="card-action-btn"
          data-testid="business-card-group-btn"
          @click="onGroupButtonClick"
        >
          <Users :size="13" aria-hidden="true" />
          <span>{{ t('companionCenter.businessCard.inviteToGroup') }}</span>
        </UiButton>

        <UiButton
          size="sm"
          variant="outline"
          class="card-action-btn card-action-btn--full"
          data-testid="business-card-profile-btn"
          @click="onOpenProfile"
        >
          <UserCog :size="13" aria-hidden="true" />
          <span>{{ t('companionCenter.businessCard.openProfile') }}</span>
        </UiButton>
      </div>

      <div v-if="groupPickerOpen" class="card-group-picker" data-testid="business-card-group-picker">
        <span class="card-group-label">{{ t('companionCenter.businessCard.selectGroupTitle') }}</span>
        <div class="card-group-list">
          <button
            v-for="conv in availableGroups"
            :key="conv.id"
            type="button"
            class="card-group-item"
            :data-testid="`business-card-group-option-${conv.id}`"
            @click="selectGroup(conv.id)"
          >
            <span class="card-group-title">{{ conv.title || t('companionCenter.filterGroups') }}</span>
            <Check v-if="addedGroupId === conv.id" :size="13" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="card-group-item card-group-item--new"
            data-testid="business-card-new-group-option"
            @click="selectGroup(null)"
          >
            <Plus :size="13" aria-hidden="true" />
            <span>{{ t('companionCenter.businessCard.newGroupWithBot') }}</span>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.business-card-island {
  position: fixed;
  z-index: 95;
  width: 300px;
  max-width: calc(100vw - 24px);
  padding: 14px;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-muted));
  background: color-mix(in srgb, var(--bg-overlay, #ffffff) 96%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  box-shadow: 0 14px 36px rgb(0 0 0 / 18%), 0 2px 8px rgb(0 0 0 / 8%);
  color: var(--text-primary);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.card-head {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  min-width: 0;
}

.card-avatar-wrap {
  position: relative;
  flex-shrink: 0;
}

.card-status-dot {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 11px;
  height: 11px;
  border-radius: 999px;
  border: 2px solid var(--bg-overlay, #ffffff);
  background: var(--text-muted);
}

.card-status-dot.is-active {
  background: var(--accent-success, #22c55e);
}

.card-status-dot.is-paused {
  background: var(--accent-warning, #eab308);
}

.card-identity {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.card-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.card-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-status-pill {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  white-space: nowrap;
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 500;
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
  color: var(--text-secondary);
}

.card-status-pill.is-active {
  color: var(--text-primary);
  border-color: color-mix(in srgb, var(--accent-success, #22c55e) 35%, var(--border-muted));
}

.card-status-pill.is-paused {
  color: var(--accent-warning, #eab308);
  border-color: color-mix(in srgb, var(--accent-warning, #eab308) 35%, var(--border-muted));
}

.card-bio {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.card-close-btn {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.card-close-btn:hover {
  background: var(--surface-hover, var(--surface-raised));
  color: var(--text-primary);
}

.card-close-btn :deep(svg) {
  flex-shrink: 0;
}

.card-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.card-action-btn {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: center;
  gap: 5px;
  white-space: nowrap;
  height: 30px;
  font-size: 12px;
}

.card-action-btn :deep(svg) {
  flex-shrink: 0;
}

.card-action-btn--full {
  grid-column: 1 / -1;
}

.card-group-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--border-muted);
}

.card-group-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}

.card-group-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 128px;
  overflow-y: auto;
}

.card-group-item {
  display: inline-flex;
  flex: 0 0 auto;
  flex-shrink: 0;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}

.card-group-item:hover {
  background: var(--surface-hover, var(--surface-raised));
  border-color: var(--border-muted);
}

.card-group-item--new {
  justify-content: flex-start;
  color: var(--text-secondary);
}

.card-group-item :deep(svg) {
  flex-shrink: 0;
}

.card-group-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
