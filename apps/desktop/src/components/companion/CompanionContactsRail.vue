<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { MessagesSquare, Plus, Search, Server, SlidersHorizontal, Users, X } from '@lucide/vue'
import { UiButton } from '@/components/ui'
import CompanionAvatar, { type CompanionAvatarIdentity } from '@/components/companion/CompanionAvatar.vue'
import { useNotifications } from '@/composables/useNotifications'
import {
  companionApi,
  type CompanionConversation,
  type CompanionSummary,
} from '@/lib/companionApi'
import { attentionCounts } from '@/lib/companionView'
import {
  activity,
  autonomousCompanions,
  groupConversations,
  liveProposals,
  selectedCompanionId,
  selectedConversationId,
  selectCompanion,
  selectConversation,
} from '@/lib/companionStore'

const props = withDefaults(defineProps<{
  collapsed?: boolean
  live2dSlugs?: readonly string[]
}>(), {
  collapsed: false,
})

const emit = defineEmits<{
  'create-companion': []
  'edit-companion': [companionId: string]
  'open-avatar': [payload: { companionId: string; rect: DOMRect }]
  'open-denv-bridge': []
  'select-chat': []
}>()

const { t } = useI18n()
const { notify } = useNotifications()

const filter = ref<'all' | 'bots' | 'groups'>('all')
const searchQuery = ref('')
const groupComposerOpen = ref(false)
const groupTitle = ref('')
const groupMemberIds = ref<string[]>([])
const creatingGroup = ref(false)

const live2dSlugsList = computed(() => [...(props.live2dSlugs ?? [])])

const companionsById = computed(() => {
  const map = new Map<string, CompanionSummary>()
  for (const bot of autonomousCompanions.value) {
    map.set(bot.id, bot)
  }
  return map
})

const attentionByCompanion = computed(() => {
  const counts = attentionCounts(activity.value)
  for (const proposal of liveProposals.value) {
    if (proposal.companionId && proposal.status === 'proposed') {
      counts.set(proposal.companionId, (counts.get(proposal.companionId) ?? 0) + 1)
    }
  }
  return counts
})

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase())

const filteredCompanions = computed(() => {
  const query = normalizedQuery.value
  if (!query) return autonomousCompanions.value
  return autonomousCompanions.value.filter((bot) =>
    bot.name.toLowerCase().includes(query)
    || (bot.tagline?.toLowerCase().includes(query) ?? false),
  )
})

const filteredGroups = computed(() => {
  const query = normalizedQuery.value
  if (!query) return groupConversations.value
  return groupConversations.value.filter((conv) =>
    (conv.title ?? '').toLowerCase().includes(query)
    || conv.members.some((member) => member.display_name.toLowerCase().includes(query)),
  )
})

const showBotsSection = computed(() => filter.value !== 'groups')
const showGroupsSection = computed(() => filter.value !== 'bots' && filteredGroups.value.length > 0)
const hasNoSearchMatches = computed(() => {
  if (!normalizedQuery.value) return false
  const visibleBots = showBotsSection.value ? filteredCompanions.value.length : 0
  const visibleGroups = filter.value !== 'bots' ? filteredGroups.value.length : 0
  return visibleBots === 0 && visibleGroups === 0
})

function pendingCount(companionId: string): number {
  return attentionByCompanion.value.get(companionId) ?? 0
}

function dutyLabel(bot: CompanionSummary): { key: string; cls: string } {
  if (bot.autonomy_paused || bot.current_activity === 'paused') {
    return { key: 'companionCenter.dutyPaused', cls: 'is-paused' }
  }
  if (bot.current_activity === 'thinking' || bot.autonomy_enabled) {
    return { key: 'companionCenter.dutyActive', cls: 'is-active' }
  }
  return { key: 'companionCenter.dutyOffline', cls: 'is-idle' }
}

function isBotActive(bot: CompanionSummary): boolean {
  return selectedCompanionId.value === bot.id && !selectedConversationId.value
}

function isGroupActive(conv: CompanionConversation): boolean {
  return selectedConversationId.value === conv.id
}

function groupMemberNames(conv: CompanionConversation): string {
  return conv.members
    .filter((member) => member.member_kind === 'companion')
    .map((member) => member.display_name)
    .join(', ')
}

function groupMemberAvatars(conv: CompanionConversation): CompanionAvatarIdentity[] {
  const seen = new Set<string>()
  const avatars: CompanionAvatarIdentity[] = []
  for (const member of conv.members) {
    if (member.member_kind !== 'companion' || !member.companion_id || seen.has(member.companion_id)) continue
    seen.add(member.companion_id)
    const bot = companionsById.value.get(member.companion_id)
    avatars.push(bot ?? { id: member.companion_id, name: member.display_name, avatar: null })
    if (avatars.length >= 4) break
  }
  return avatars
}

function botTooltip(bot: CompanionSummary): string {
  const pending = pendingCount(bot.id)
  return [
    bot.name,
    pending > 0 ? t('companionCenter.pendingBadge', { count: pending }) : '',
    t(dutyLabel(bot).key),
  ].filter(Boolean).join(' · ')
}

function groupTooltip(conv: CompanionConversation): string {
  return [conv.title, groupMemberNames(conv)].filter(Boolean).join(' · ')
}

function chooseBot(bot: CompanionSummary) {
  selectCompanion(bot.id)
  selectConversation(null)
  emit('select-chat')
}

function chooseGroup(conv: CompanionConversation) {
  selectConversation(conv.id)
  const firstBot = conv.members.find((m) => m.member_kind === 'companion' && m.companion_id)
  if (firstBot?.companion_id) selectCompanion(firstBot.companion_id)
  emit('select-chat')
}

function onAvatarClick(botId: string, event: MouseEvent) {
  const target = event.currentTarget as HTMLElement | null
  if (target) {
    emit('open-avatar', { companionId: botId, rect: target.getBoundingClientRect() })
  }
}

function toggleGroupMember(id: string) {
  if (groupMemberIds.value.includes(id)) {
    groupMemberIds.value = groupMemberIds.value.filter((item) => item !== id)
  } else {
    groupMemberIds.value = [...groupMemberIds.value, id]
  }
}

async function submitGroup() {
  if (creatingGroup.value || groupMemberIds.value.length < 1) return
  const primaryId = groupMemberIds.value[0]!
  creatingGroup.value = true
  try {
    const conv = await companionApi.createGroupConversation(primaryId, {
      title: groupTitle.value.trim() || undefined,
      companion_ids: groupMemberIds.value,
    })
    groupTitle.value = ''
    groupMemberIds.value = []
    groupComposerOpen.value = false
    selectCompanion(primaryId)
    selectConversation(conv.id)
  } catch (error) {
    notify.error(error)
  } finally {
    creatingGroup.value = false
  }
}
</script>

<template>
  <div
    class="companion-rail-body"
    :class="{ 'companion-rail-body--collapsed': collapsed }"
    data-testid="companion-contacts-rail"
  >
    <!-- Collapsed avatar rail (mirrors DS-Bot narrow rail ergonomics) -->
    <template v-if="collapsed">
      <div class="rail-collapsed-top">
        <button
          type="button"
          class="rail-collapsed-create-btn"
          :title="t('companionCenter.createBot')"
          :aria-label="t('companionCenter.createBot')"
          data-testid="companion-create-btn"
          @click="emit('create-companion')"
        >
          <Plus :size="15" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="rail-collapsed-create-btn"
          :title="t('companionCenter.denvBridge.entryButton')"
          :aria-label="t('companionCenter.denvBridge.entryButton')"
          data-testid="companion-denv-bridge-btn"
          @click="emit('open-denv-bridge')"
        >
          <Server :size="15" aria-hidden="true" />
        </button>
      </div>

      <div class="companion-rail-scroll companion-rail-scroll--collapsed" data-testid="companion-contacts-list">
        <button
          v-for="bot in autonomousCompanions"
          :key="bot.id"
          type="button"
          class="rail-collapsed-item"
          :class="{ active: isBotActive(bot) }"
          :aria-current="isBotActive(bot) ? 'page' : undefined"
          :aria-label="botTooltip(bot)"
          :title="botTooltip(bot)"
          data-testid="companion-contact-bot"
          @click="chooseBot(bot)"
        >
          <CompanionAvatar :companion="bot" :live2d-ids="live2dSlugsList" :size="34" />
          <span class="rail-duty-dot rail-duty-dot--collapsed" :class="dutyLabel(bot).cls" aria-hidden="true" />
          <span
            v-if="pendingCount(bot.id) > 0"
            class="rail-collapsed-badge"
            data-testid="companion-rail-unread"
            aria-hidden="true"
          >{{ pendingCount(bot.id) > 9 ? '9+' : pendingCount(bot.id) }}</span>
        </button>

        <div
          v-if="autonomousCompanions.length > 0 && groupConversations.length > 0"
          class="rail-collapsed-divider"
          role="separator"
        />

        <button
          v-for="conv in groupConversations"
          :key="conv.id"
          type="button"
          class="rail-collapsed-item rail-collapsed-item--group"
          :class="{ active: isGroupActive(conv) }"
          :aria-current="isGroupActive(conv) ? 'page' : undefined"
          :aria-label="groupTooltip(conv)"
          :title="groupTooltip(conv)"
          data-testid="companion-contact-group"
          @click="chooseGroup(conv)"
        >
          <span class="rail-group-avatar rail-group-avatar--collapsed">
            <template v-if="groupMemberAvatars(conv).length === 1">
              <CompanionAvatar :companion="groupMemberAvatars(conv)[0]" :live2d-ids="live2dSlugsList" :size="26" />
            </template>
            <span v-else-if="groupMemberAvatars(conv).length > 1" class="rail-group-collage">
              <CompanionAvatar
                v-for="member in groupMemberAvatars(conv)"
                :key="member.id ?? member.name ?? ''"
                :companion="member"
                :live2d-ids="live2dSlugsList"
                :size="13"
              />
            </span>
            <MessagesSquare v-else :size="15" aria-hidden="true" />
          </span>
        </button>
      </div>
    </template>

    <!-- Expanded contacts & groups list -->
    <template v-else>
      <div class="companion-rail-actions">
        <div class="rail-primary-row">
          <UiButton
            size="sm"
            class="companion-create-btn"
            data-testid="companion-create-btn"
            @click="emit('create-companion')"
          >
            <Plus :size="14" aria-hidden="true" />
            <span>{{ t('companionCenter.createBot') }}</span>
          </UiButton>
          <button
            type="button"
            class="rail-denv-btn"
            :title="t('companionCenter.denvBridge.entryButton')"
            :aria-label="t('companionCenter.denvBridge.entryButton')"
            data-testid="companion-denv-bridge-btn"
            @click="emit('open-denv-bridge')"
          >
            <Server :size="14" aria-hidden="true" />
          </button>
        </div>

        <div class="rail-search-wrap">
          <Search :size="13" class="rail-search-icon" aria-hidden="true" />
          <input
            v-model="searchQuery"
            type="text"
            class="rail-search-input"
            :placeholder="t('sidebar.search')"
            :aria-label="t('sidebar.search')"
            data-testid="companion-rail-search"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="rail-search-clear"
            :aria-label="t('palette.clear')"
            :title="t('palette.clear')"
            @click="searchQuery = ''"
          >
            <X :size="12" aria-hidden="true" />
          </button>
        </div>

        <div class="companion-rail-filters">
          <button
            type="button"
            class="rail-filter-pill"
            :class="{ active: filter === 'all' }"
            @click="filter = 'all'"
          >{{ t('companionCenter.filterAll') }}</button>
          <button
            type="button"
            class="rail-filter-pill"
            :class="{ active: filter === 'bots' }"
            @click="filter = 'bots'"
          >{{ t('companionCenter.filterBots') }}</button>
          <button
            type="button"
            class="rail-filter-pill"
            :class="{ active: filter === 'groups' }"
            @click="filter = 'groups'"
          >{{ t('companionCenter.filterGroups') }}</button>
          <button
            type="button"
            class="rail-group-btn"
            :title="t('companionCenter.newGroup')"
            :aria-label="t('companionCenter.newGroup')"
            data-testid="companion-new-group-btn"
            @click="groupComposerOpen = !groupComposerOpen"
          >
            <MessagesSquare :size="13" aria-hidden="true" />
          </button>
        </div>
      </div>

      <form
        v-if="groupComposerOpen"
        class="rail-group-form"
        data-testid="companion-group-form"
        @submit.prevent="submitGroup"
      >
        <input v-model="groupTitle" class="rail-input" :placeholder="t('companionCenter.groupTitlePlaceholder')" />
        <p class="rail-subhead">{{ t('companionCenter.groupMembersLabel') }}</p>
        <div class="rail-member-checks">
          <label v-for="bot in autonomousCompanions" :key="bot.id" class="rail-member-check">
            <input type="checkbox" :checked="groupMemberIds.includes(bot.id)" @change="toggleGroupMember(bot.id)" />
            <span>{{ bot.name }}</span>
          </label>
        </div>
        <UiButton type="submit" size="sm" :disabled="creatingGroup || groupMemberIds.length === 0">
          {{ t('companionCenter.createGroupSubmit') }}
        </UiButton>
      </form>

      <div class="companion-rail-scroll" data-testid="companion-contacts-list">
        <div v-if="showBotsSection" class="rail-section">
          <div
            v-for="bot in filteredCompanions"
            :key="bot.id"
            role="button"
            tabindex="0"
            class="rail-contact"
            :class="{ active: isBotActive(bot) }"
            :aria-current="isBotActive(bot) ? 'page' : undefined"
            data-testid="companion-contact-bot"
            @click="chooseBot(bot)"
            @keydown.enter.prevent="chooseBot(bot)"
            @keydown.space.prevent="chooseBot(bot)"
          >
            <button
              type="button"
              class="rail-avatar-wrap rail-avatar-trigger"
              :aria-label="bot.name"
              data-testid="companion-contact-avatar-btn"
              @click.stop="onAvatarClick(bot.id, $event)"
            >
              <CompanionAvatar :companion="bot" :live2d-ids="live2dSlugsList" :size="32" />
              <span class="rail-duty-dot" :class="dutyLabel(bot).cls" :title="t(dutyLabel(bot).key)" />
            </button>
            <div class="rail-contact-copy">
              <div class="rail-contact-row">
                <strong class="rail-contact-name">{{ bot.name }}</strong>
                <span v-if="pendingCount(bot.id) > 0" class="rail-badge">
                  {{ t('companionCenter.pendingBadge', { count: pendingCount(bot.id) }) }}
                </span>
              </div>
              <span class="rail-contact-sub">{{ bot.tagline || t(dutyLabel(bot).key) }}</span>
            </div>
            <button
              type="button"
              class="rail-edit-btn"
              :aria-label="t('companionCenter.editBot')"
              :title="t('companionCenter.editBot')"
              data-testid="companion-contact-edit"
              @click.stop="emit('edit-companion', bot.id)"
            >
              <SlidersHorizontal :size="13" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div v-if="showGroupsSection" class="rail-section">
          <div class="rail-section-label">
            <Users :size="12" aria-hidden="true" />
            <span>{{ t('companionCenter.filterGroups') }}</span>
          </div>
          <button
            v-for="conv in filteredGroups"
            :key="conv.id"
            type="button"
            class="rail-contact"
            :class="{ active: isGroupActive(conv) }"
            :aria-current="isGroupActive(conv) ? 'page' : undefined"
            data-testid="companion-contact-group"
            @click="chooseGroup(conv)"
          >
            <div class="rail-group-avatar">
              <template v-if="groupMemberAvatars(conv).length === 1">
                <CompanionAvatar :companion="groupMemberAvatars(conv)[0]" :live2d-ids="live2dSlugsList" :size="24" />
              </template>
              <span v-else-if="groupMemberAvatars(conv).length > 1" class="rail-group-collage">
                <CompanionAvatar
                  v-for="member in groupMemberAvatars(conv)"
                  :key="member.id ?? member.name ?? ''"
                  :companion="member"
                  :live2d-ids="live2dSlugsList"
                  :size="12"
                />
              </span>
              <MessagesSquare v-else :size="15" aria-hidden="true" />
            </div>
            <div class="rail-contact-copy">
              <strong class="rail-contact-name">{{ conv.title }}</strong>
              <span class="rail-contact-sub">{{ groupMemberNames(conv) }}</span>
            </div>
          </button>
        </div>

        <p v-if="hasNoSearchMatches" class="rail-empty" data-testid="companion-rail-empty">
          {{ t('sidebar.noResults') }}
        </p>
      </div>
    </template>
  </div>
</template>

<style scoped>
.companion-rail-body {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

.companion-rail-actions {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 2px 10px 8px;
  flex-shrink: 0;
}

.rail-primary-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.companion-create-btn {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  height: 32px;
  min-height: 32px;
  padding: 0 12px;
  border-radius: var(--radius-control, 8px);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.rail-denv-btn {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border: 1px solid var(--border-muted);
  border-radius: var(--radius-control, 8px);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.rail-denv-btn:hover {
  background: var(--surface-raised);
  color: var(--text-primary);
}

.rail-denv-btn :deep(svg) {
  flex-shrink: 0;
}

.rail-avatar-trigger {
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.companion-create-btn :deep(svg) {
  flex-shrink: 0;
}

.companion-create-btn > span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rail-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
}

.rail-search-icon {
  position: absolute;
  left: 8px;
  color: var(--text-muted);
  pointer-events: none;
}

.rail-search-input {
  width: 100%;
  height: 28px;
  padding: 0 24px 0 26px;
  box-sizing: border-box;
  border-radius: var(--radius-control, 6px);
  border: 1px solid var(--border-muted);
  background: var(--surface-input, var(--surface-raised));
  color: var(--text-primary);
  font-size: 12px;
}

.rail-search-input::placeholder {
  color: var(--text-muted);
}

.rail-search-input:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
  border-color: var(--accent-primary);
}

.rail-search-clear {
  position: absolute;
  right: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.rail-search-clear:hover {
  color: var(--text-primary);
  background: var(--surface-hover, var(--surface-raised));
}

.companion-rail-filters {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.rail-filter-pill {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 6px;
  border: 1px solid var(--border-muted);
  border-radius: var(--radius-control, 6px);
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.rail-filter-pill:hover {
  color: var(--text-primary);
  background: var(--surface-hover, var(--surface-raised));
}

.rail-filter-pill:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
  color: var(--text-primary);
}

.rail-filter-pill.active {
  background: var(--surface-raised);
  color: var(--text-primary);
  border-color: var(--border-card);
  font-weight: 600;
}

.rail-group-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  white-space: nowrap;
  border: 1px solid var(--border-muted);
  border-radius: var(--radius-control, 6px);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.rail-group-btn:hover {
  color: var(--text-primary);
  background: var(--surface-raised);
}

.rail-group-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
  color: var(--text-primary);
}

.rail-group-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 10px 8px;
  padding: 8px;
  border-radius: var(--radius-card, 10px);
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
  flex-shrink: 0;
}

.rail-group-form :deep(button[type="submit"]) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border-radius: var(--radius-control, 6px);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.rail-input {
  width: 100%;
  height: 30px;
  padding: 0 8px;
  box-sizing: border-box;
  border-radius: var(--radius-control, 6px);
  border: 1px solid var(--border-muted);
  background: var(--surface-input, var(--surface-section));
  color: var(--text-primary);
  font-size: 12px;
}

.rail-input:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
  border-color: var(--accent-primary);
}

.rail-subhead {
  margin: 0;
  font-size: 11px;
  color: var(--text-muted);
}

.rail-member-checks {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 96px;
  overflow-y: auto;
}

.rail-member-check {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  cursor: pointer;
  min-width: 0;
}

.rail-member-check span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rail-member-check input[type="checkbox"] {
  width: 14px;
  height: 14px;
  min-width: 14px;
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

.rail-member-check input[type="checkbox"]:focus {
  border-color: transparent;
  box-shadow: none;
}

.rail-member-check input:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 2px;
}

.companion-rail-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 8px 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rail-section {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.rail-section-label {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 6px 2px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}

.rail-contact {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 8px;
  box-sizing: border-box;
  border: 1px solid transparent;
  border-radius: var(--radius-card, 10px);
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  min-width: 0;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.rail-contact:hover {
  background: color-mix(in srgb, var(--surface-raised) 70%, transparent);
}

.rail-contact:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: -1px;
}

.rail-contact.active {
  background: var(--surface-selected, var(--surface-raised));
  border-color: var(--border-card-active, var(--border-card));
}

.rail-avatar-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.rail-duty-dot {
  position: absolute;
  right: -1px;
  bottom: -1px;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  border: 1.5px solid var(--surface-section);
  background: var(--text-muted);
}

.rail-duty-dot.is-active {
  background: var(--accent-success, #22c55e);
}

.rail-duty-dot.is-paused {
  background: var(--accent-warning, #eab308);
}

.rail-group-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--accent-primary) 22%, transparent);
  background: color-mix(in srgb, var(--accent-primary) 10%, transparent);
  color: var(--accent-primary);
  flex-shrink: 0;
  overflow: hidden;
}

.rail-group-avatar--collapsed {
  width: 34px;
  height: 34px;
  border-radius: 9px;
}

.rail-group-collage {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  place-items: center;
  gap: 1px;
  width: 28px;
  height: 28px;
}

.rail-contact-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rail-contact-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.rail-contact-name {
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rail-contact-sub {
  min-width: 0;
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rail-badge {
  flex-shrink: 0;
  white-space: nowrap;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent-warning, #f59e0b) 30%, transparent);
  background: color-mix(in srgb, var(--accent-warning, #f59e0b) 16%, transparent);
  color: var(--accent-warning, #f59e0b);
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.rail-edit-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  border: 1px solid transparent;
  border-radius: var(--radius-control, 6px);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  opacity: 0.72;
}

.rail-edit-btn:hover {
  opacity: 1;
  background: var(--bg-hover, var(--surface-hover));
  color: var(--text-primary);
}

.rail-edit-btn:focus-visible {
  opacity: 1;
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
  color: var(--text-primary);
}

.rail-empty {
  margin: 12px 6px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}

/* ---- Collapsed avatar rail ---- */
.rail-collapsed-top {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2px 4px 6px;
  flex-shrink: 0;
}

.rail-collapsed-create-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 30px;
  padding: 0;
  border: 1px solid var(--border-muted);
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.rail-collapsed-create-btn:hover {
  color: var(--text-primary);
  background: var(--surface-hover, var(--surface-raised));
  border-color: var(--border-card);
}

.rail-collapsed-create-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
}

.companion-rail-scroll--collapsed {
  align-items: center;
  padding: 2px 4px 8px;
  gap: 6px;
}

.rail-collapsed-item {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  padding: 0;
  flex-shrink: 0;
  border: 1px solid transparent;
  border-radius: 12px;
  background: transparent;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, transform 120ms ease;
}

.rail-collapsed-item:hover {
  background: var(--surface-hover, var(--surface-raised));
}

.rail-collapsed-item:active {
  transform: scale(0.95);
}

.rail-collapsed-item:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
}

.rail-collapsed-item.active {
  background: var(--surface-selected, var(--surface-raised));
  border-color: var(--border-card-active, var(--border-card));
}

.rail-duty-dot--collapsed {
  right: 3px;
  bottom: 3px;
}

.rail-collapsed-badge {
  position: absolute;
  top: 2px;
  right: 2px;
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--accent-warning, #f59e0b);
  color: #ffffff;
  font-size: 9px;
  font-weight: 700;
  line-height: 15px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 0 0 1.5px var(--surface-section);
}

.rail-collapsed-divider {
  width: 24px;
  height: 1px;
  margin: 2px 0;
  background: var(--border-muted);
  flex-shrink: 0;
}

@media (prefers-reduced-motion: reduce) {
  .rail-filter-pill,
  .rail-group-btn,
  .rail-contact,
  .rail-collapsed-create-btn,
  .rail-collapsed-item {
    transition: none;
    transform: none;
  }
}
</style>
