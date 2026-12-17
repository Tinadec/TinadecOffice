<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowUp,
  Check,
  Loader2,
  Minimize2,
  PanelRight,
  Pause,
  Play,
  Sparkles,
  Users,
  X,
} from '@lucide/vue'
import CompanionAvatar from '@/components/companion/CompanionAvatar.vue'
import CompanionSchedulePlanTodoPanel from '@/components/companion/CompanionSchedulePlanTodoPanel.vue'
import CompanionStage from '@/components/pets/CompanionStage.vue'
import { IntelligentUiStream } from '@/components/intelligentUi'
import { dispatchInlineSpatialExpand, formatUiActionMessage } from '@/lib/intelligentUiActionBridge'
import type { ExpandSpatialEvent, UiActionEvent } from '@/lib/intelligentUi'
import {
  companionApi,
  subscribeCompanionEventRelay,
  type CompanionAvatar as CompanionAvatarAsset,
  type CompanionConversation,
  type CompanionMessage,
  type CompanionSummary,
} from '@/lib/companionApi'
import {
  activeCompanions,
  dismissProposalNotice,
  groupConversations,
  liveProposals,
  mainCompanion,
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
useCompanionCenter()

const infoDrawerOpen = ref(false)
const live2dAvatars = ref<CompanionAvatarAsset[]>([])
const messages = ref<CompanionMessage[]>([])
const activeConversationId = ref<string | null>(null)
const loadingMessages = ref(false)
const sending = ref(false)
const draft = ref('')
const loadError = ref('')
const actionNotice = ref('')
const streamEl = ref<HTMLElement | null>(null)
let unsubscribeRelay: (() => void) | undefined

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

const stagePetSlug = computed<string | null>(() => {
  const avatar = currentCompanion.value?.avatar?.trim() ?? ''
  if (avatar && live2dSlugs.value.includes(avatar)) return avatar
  return live2dSlugs.value[0] ?? null
})

function isEntryActive(entry: MinimalListEntry): boolean {
  if (entry.kind === 'group') return selectedConversationId.value === entry.id
  return !selectedConversationId.value && currentCompanion.value?.id === entry.id
}

function selectEntry(entry: MinimalListEntry): void {
  if (entry.kind === 'group') {
    selectConversation(entry.id)
    const firstBot = entry.group.members.find((m) => m.member_kind === 'companion' && m.companion_id)
    if (firstBot?.companion_id) selectCompanion(firstBot.companion_id)
  } else {
    selectConversation(null)
    selectCompanion(entry.id)
  }
}

async function scrollToBottom(): Promise<void> {
  await nextTick()
  if (streamEl.value) {
    streamEl.value.scrollTop = streamEl.value.scrollHeight
  }
}

async function loadAvatars(): Promise<void> {
  if (!canAccessBackend.value) return
  try {
    live2dAvatars.value = await companionApi.listCompanionAvatars()
  } catch {
    live2dAvatars.value = []
  }
}

async function loadMessages(): Promise<void> {
  if (!canAccessBackend.value) return
  loadingMessages.value = true
  loadError.value = ''
  try {
    let convId = activeGroup.value?.id ?? null
    if (!convId && currentCompanion.value) {
      const dm = await companionApi.ensurePrivateConversation(currentCompanion.value.id)
      convId = dm.id
    }
    activeConversationId.value = convId
    if (!convId) {
      messages.value = []
      return
    }
    const list = await companionApi.listMessages(convId, undefined, 50)
    messages.value = Array.isArray(list) ? list : []
    await scrollToBottom()
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err)
  } finally {
    loadingMessages.value = false
  }
}

async function sendDraft(overrideText?: string): Promise<void> {
  const text = (overrideText ?? draft.value).trim()
  if (!text || sending.value) return
  sending.value = true
  loadError.value = ''
  if (!overrideText) draft.value = ''
  try {
    let convId = activeConversationId.value
    if (!convId && currentCompanion.value) {
      const dm = await companionApi.ensurePrivateConversation(currentCompanion.value.id)
      convId = dm.id
      activeConversationId.value = convId
    }
    if (!convId) return
    await companionApi.sendMessage(convId, { body: text })
    await loadMessages()
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err)
    if (!overrideText) draft.value = text
  } finally {
    sending.value = false
  }
}

function handleComposerKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void sendDraft()
  }
}

async function handleProposalDecision(proposalId: string, approved: boolean): Promise<void> {
  const proposal = relevantProposals.value.find((item) => item.proposalId === proposalId)
  dismissProposalNotice(proposalId)
  const label = proposal?.action || proposal?.summary || t('workspaceAxis.companionProposalLabel')
  const verb = approved ? t('workspaceAxis.proposalApprovedNotice') : t('workspaceAxis.proposalDismissedNotice')
  actionNotice.value = `${verb}: ${label}`
  if (activeConversationId.value && proposal) {
    await sendDraft(
      approved
        ? `[ui.action:approve_proposal] ${label} (${proposal.proposalId})`
        : `[ui.action:dismiss_proposal] ${label} (${proposal.proposalId})`,
    ).catch(() => undefined)
  }
}

async function handleCompanionUiAction(event: UiActionEvent): Promise<void> {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tinadec:companion-ui-action', { detail: event }))
  }
  const formatted = formatUiActionMessage(event)
  actionNotice.value = formatted
  if (activeConversationId.value) {
    await sendDraft(formatted).catch(() => undefined)
  }
}

function handleCompanionExpandSpatial(event: ExpandSpatialEvent): void {
  dispatchInlineSpatialExpand(event)
  if (typeof window !== 'undefined') {
    const host = window.tinadec?.companion as
      | { openMainSurface?: (payload: { target: 'session'; sessionId?: string }) => Promise<unknown> }
      | undefined
    if (typeof host?.openMainSurface === 'function') {
      void host.openMainSurface({ target: 'session' }).catch(() => undefined)
    }
  }
}

async function toggleAutonomyPause(): Promise<void> {
  const bot = currentCompanion.value
  if (!bot) return
  try {
    const detail = await companionApi.getCompanion(bot.id)
    await companionApi.patchCompanion(bot.id, detail.revision, {
      autonomy: { paused: !bot.autonomy_paused },
    })
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err)
  }
}

watch(
  () => props.initialCompanionId,
  (id) => {
    if (id) selectCompanion(id)
  },
  { immediate: true },
)

watch(
  [activeCompanions, mainCompanion],
  ([bots, main]) => {
    if (!selectedCompanionId.value && bots.length > 0) {
      selectCompanion((main ?? bots[0]!).id)
    }
  },
  { immediate: true },
)

watch(
  [() => currentCompanion.value?.id, () => activeGroup.value?.id, canAccessBackend],
  ([, , ready]) => {
    if (ready) {
      void loadMessages()
    }
  },
  { immediate: true },
)

onMounted(() => {
  void loadAvatars()
  unsubscribeRelay = subscribeCompanionEventRelay(() => {
    void loadMessages()
  })
})

onBeforeUnmount(() => {
  unsubscribeRelay?.()
})
</script>

<template>
  <section
    class="cmw-shell"
    role="region"
    :aria-label="t('workspaceAxis.companionMinimalTitle')"
    data-testid="companion-minimal-workspace"
  >
    <!-- Left Pane: Minimal uncluttered list (Avatar + Name + Brief Preview + 1 minimal status dot) -->
    <aside class="cmw-sidebar" data-testid="companion-minimal-sidebar">
      <header class="cmw-sidebar-head">
        <span class="cmw-sidebar-title">{{ t('workspaceAxis.companionMinimalTitle') }}</span>
        <button
          v-if="showBackToCompact"
          type="button"
          class="cmw-icon-btn"
          :title="t('workspaceAxis.controlWindowBackCompact')"
          :aria-label="t('workspaceAxis.controlWindowBackCompact')"
          data-testid="companion-back-compact-btn"
          @click="emit('back-compact')"
        >
          <Minimize2 :size="14" aria-hidden="true" />
        </button>
      </header>

      <nav class="cmw-list" data-testid="companion-minimal-list">
        <p v-if="listEntries.length === 0" class="cmw-list-empty">
          {{ t('workspaceAxis.drawerNoCompanion') }}
        </p>

        <button
          v-for="entry in listEntries"
          :key="entry.key"
          type="button"
          class="cmw-row"
          :class="{ 'is-active': isEntryActive(entry) }"
          :aria-current="isEntryActive(entry) ? 'true' : undefined"
          data-testid="companion-minimal-item"
          :data-companion-id="entry.id"
          @click="selectEntry(entry)"
        >
          <div class="cmw-row-avatar">
            <CompanionAvatar
              v-if="entry.kind === 'bot'"
              :companion="entry.bot"
              :live2d-ids="live2dSlugs"
              :size="30"
            />
            <span v-else class="cmw-group-avatar">
              <Users :size="14" aria-hidden="true" />
            </span>
          </div>

          <div class="cmw-row-meta">
            <span class="cmw-row-name">{{ entry.name }}</span>
            <span class="cmw-row-preview">{{ entry.preview }}</span>
          </div>

          <span
            class="cmw-status-dot"
            :class="`is-${entry.status}`"
            :data-status="entry.status"
            data-testid="companion-status-dot"
            aria-hidden="true"
          />
        </button>
      </nav>
    </aside>

    <!-- Right Pane: Focused Conversation Stream + Minimal Composer + Optional Info Drawer -->
    <main class="cmw-main">
      <header class="cmw-main-head">
        <div class="cmw-main-identity">
          <CompanionAvatar
            v-if="currentCompanion && !activeGroup"
            :companion="currentCompanion"
            :live2d-ids="live2dSlugs"
            :size="24"
          />
          <span v-else class="cmw-group-avatar cmw-group-avatar--sm">
            <Users :size="12" aria-hidden="true" />
          </span>
          <h1 class="cmw-main-name">{{ headerName }}</h1>
          <span class="cmw-main-status">
            <span class="cmw-status-dot" :class="`is-${headerStatus}`" aria-hidden="true" />
            <span>{{ headerStatusLabel }}</span>
          </span>
        </div>

        <!-- ONE restrained optional info-drawer icon (hidden by default) -->
        <button
          type="button"
          class="cmw-icon-btn"
          :class="{ 'is-active': infoDrawerOpen }"
          :aria-expanded="infoDrawerOpen"
          :title="t('workspaceAxis.companionInfoDrawerToggle')"
          :aria-label="t('workspaceAxis.companionInfoDrawerToggle')"
          data-testid="companion-info-drawer-toggle"
          @click="infoDrawerOpen = !infoDrawerOpen"
        >
          <PanelRight :size="16" aria-hidden="true" />
        </button>
      </header>

      <div class="cmw-content-body">
        <div class="cmw-stream-column">
          <div ref="streamEl" class="cmw-stream" data-testid="companion-minimal-stream">
            <div class="cmw-stream-inner">
              <div v-if="loadingMessages && messages.length === 0" class="cmw-stream-state">
                <Loader2 :size="18" class="animate-spin" aria-hidden="true" />
              </div>

              <div v-else-if="messages.length === 0 && relevantProposals.length === 0" class="cmw-stream-empty">
                <Sparkles :size="20" class="cmw-empty-icon" aria-hidden="true" />
                <p class="cmw-empty-title">{{ headerName }}</p>
                <p class="cmw-empty-sub">{{ t('workspaceAxis.drawerEmpty') }}</p>
              </div>

              <!-- Messages -->
              <article
                v-for="msg in messages"
                :key="msg.id"
                class="cmw-msg"
                :class="msg.author_kind === 'user' ? 'is-user' : 'is-companion'"
                data-testid="companion-minimal-message"
              >
                <div v-if="msg.author_kind === 'user'" class="cmw-user-bubble">
                  <p class="cmw-user-text">{{ msg.body }}</p>
                </div>
                <div v-else class="cmw-bot-turn">
                  <div class="cmw-bot-body">
                    <IntelligentUiStream
                      :content="msg.body || ''"
                      compact
                      @ui-action="handleCompanionUiAction"
                      @expand-spatial="handleCompanionExpandSpatial"
                    />
                  </div>
                  <time v-if="msg.created_at" class="cmw-msg-time">
                    {{ formatClock(msg.created_at, locale) }}
                  </time>
                </div>
              </article>

              <!-- Contextual Inline Proposals (appear inline ONLY when pending) -->
              <div
                v-for="proposal in relevantProposals"
                :key="proposal.proposalId"
                class="cmw-inline-card"
                data-testid="companion-inline-proposal"
              >
                <div class="cmw-inline-card-head">
                  <span class="cmw-inline-card-dot" aria-hidden="true" />
                  <span class="cmw-inline-card-title">{{ proposal.action || t('workspaceAxis.companionProposalLabel') }}</span>
                </div>
                <p v-if="proposal.summary" class="cmw-inline-card-body">{{ proposal.summary }}</p>
                <div class="cmw-inline-card-actions">
                  <button
                    type="button"
                    class="cmw-card-btn is-primary"
                    data-testid="companion-proposal-approve"
                    @click="handleProposalDecision(proposal.proposalId, true)"
                  >
                    <Check :size="13" aria-hidden="true" />
                    <span>{{ t('workspaceAxis.approveAction') }}</span>
                  </button>
                  <button
                    type="button"
                    class="cmw-card-btn"
                    data-testid="companion-proposal-dismiss"
                    @click="handleProposalDecision(proposal.proposalId, false)"
                  >
                    <X :size="13" aria-hidden="true" />
                    <span>{{ t('workspaceAxis.dismissAction') }}</span>
                  </button>
                </div>
              </div>

              <p v-if="actionNotice" class="cmw-action-notice" role="status">{{ actionNotice }}</p>
              <p v-if="loadError" class="cmw-error-notice" role="alert">{{ loadError }}</p>
            </div>
          </div>

          <!-- Minimal Focused Bottom Composer -->
          <footer class="cmw-composer-wrap">
            <form class="cmw-composer" @submit.prevent="sendDraft()">
              <textarea
                v-model="draft"
                rows="1"
                class="cmw-composer-input"
                :placeholder="t('workspaceAxis.drawerPlaceholder', { name: headerName })"
                :disabled="sending"
                data-testid="companion-minimal-input"
                @keydown="handleComposerKeydown"
              />
              <button
                type="submit"
                class="cmw-send-btn"
                :disabled="sending || !draft.trim()"
                :aria-label="t('workspaceAxis.drawerSend')"
                data-testid="companion-minimal-send"
              >
                <Loader2 v-if="sending" :size="15" class="animate-spin" aria-hidden="true" />
                <ArrowUp v-else :size="15" aria-hidden="true" />
              </button>
            </form>
          </footer>
        </div>

        <!-- Optional Details & Live2D Stage Info Drawer (hidden by default) -->
        <aside
          v-if="infoDrawerOpen"
          class="cmw-info-drawer"
          role="complementary"
          :aria-label="t('workspaceAxis.companionInfoDrawerToggle')"
          data-testid="companion-info-drawer"
        >
          <div class="cmw-drawer-section">
            <div class="cmw-drawer-head">
              <h2>{{ headerName }}</h2>
              <button
                type="button"
                class="cmw-icon-btn"
                :aria-label="t('common.close')"
                @click="infoDrawerOpen = false"
              >
                <X :size="14" aria-hidden="true" />
              </button>
            </div>
            <p v-if="currentCompanion?.tagline" class="cmw-drawer-tagline">
              {{ currentCompanion.tagline }}
            </p>
            <button
              v-if="currentCompanion"
              type="button"
              class="cmw-drawer-autonomy-btn"
              data-testid="companion-drawer-autonomy-toggle"
              @click="toggleAutonomyPause"
            >
              <Play v-if="currentCompanion.autonomy_paused" :size="13" aria-hidden="true" />
              <Pause v-else :size="13" aria-hidden="true" />
              <span>
                {{
                  currentCompanion.autonomy_paused
                    ? t('workspaceAxis.controlWindowAutonomyPaused')
                    : t('workspaceAxis.controlWindowAutonomyActive')
                }}
              </span>
            </button>
          </div>

          <div v-if="stagePetSlug" class="cmw-drawer-section cmw-drawer-stage">
            <CompanionStage
              :pet-slug="stagePetSlug"
              :state="stageState"
              :speaking="speaking"
              :emotion="emotion"
              :height="200"
              :alt="headerName"
            />
          </div>

          <div v-if="currentCompanion" class="cmw-drawer-section cmw-drawer-schedules">
            <CompanionSchedulePlanTodoPanel
              :companion="currentCompanion"
              :active-conversation-id="activeConversationId"
            />
          </div>
        </aside>
      </div>
    </main>
  </section>
</template>

<style scoped>
.cmw-shell {
  display: grid;
  grid-template-columns: 256px minmax(0, 1fr);
  width: 100%;
  height: 100vh;
  overflow: hidden;
  background: var(--bg-primary, var(--surface-base));
  color: var(--text-primary);
}

.cmw-sidebar {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  background: var(--surface-sidebar, color-mix(in srgb, var(--bg-secondary, var(--surface-raised)) 68%, var(--bg-primary, transparent)));
  border-right: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.14));
}

.cmw-sidebar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 48px;
  padding: 0 14px;
  flex-shrink: 0;
  -webkit-app-region: drag;
}

.cmw-sidebar-title {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}

.cmw-list {
  flex: 1;
  overflow-y: auto;
  padding: 6px 8px 14px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cmw-list-empty {
  margin: 24px 10px;
  font-size: 12px;
  color: var(--text-secondary);
}

.cmw-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border-radius: 9px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease;
}

.cmw-row:hover {
  background: var(--surface-hover, rgba(127, 127, 127, 0.08));
}

.cmw-row.is-active {
  background: var(--surface-active, rgba(127, 127, 127, 0.13));
}

.cmw-row-avatar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
}

.cmw-group-avatar {
  width: 30px;
  height: 30px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--accent-primary, #2563eb) 14%, transparent);
  color: var(--accent-primary, #2563eb);
}

.cmw-group-avatar--sm {
  width: 24px;
  height: 24px;
}

.cmw-row-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.cmw-row-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cmw-row-preview {
  font-size: 11.5px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cmw-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
}

.cmw-status-dot.is-idle {
  background: color-mix(in srgb, var(--text-muted, #94a3b8) 45%, transparent);
}

.cmw-status-dot.is-running {
  background: #10b981;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.18);
}

.cmw-status-dot.is-pending {
  background: #f59e0b;
  box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.18);
}

.cmw-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  overflow: hidden;
}

.cmw-main-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 48px;
  padding: 0 18px;
  border-bottom: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.14));
  flex-shrink: 0;
  -webkit-app-region: drag;
}

.cmw-main-identity {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.cmw-main-name {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cmw-main-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.cmw-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  -webkit-app-region: no-drag;
  transition: background-color 120ms ease, color 120ms ease;
}

.cmw-icon-btn:hover {
  background: var(--surface-hover, rgba(127, 127, 127, 0.1));
  color: var(--text-primary);
}

.cmw-icon-btn.is-active {
  background: var(--surface-active, rgba(127, 127, 127, 0.14));
  color: var(--text-primary);
}

.cmw-content-body {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.cmw-stream-column {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  height: 100%;
}

.cmw-stream {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 24px 20px 12px;
}

.cmw-stream-inner {
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.cmw-stream-state,
.cmw-stream-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 72px 16px;
  text-align: center;
  color: var(--text-secondary);
  gap: 8px;
}

.cmw-empty-icon {
  color: var(--text-muted);
}

.cmw-empty-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.cmw-empty-sub {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.cmw-msg.is-user {
  display: flex;
  justify-content: flex-end;
}

.cmw-user-bubble {
  max-width: 78%;
  padding: 10px 14px;
  border-radius: 14px 14px 4px 14px;
  background: var(--surface-muted, color-mix(in srgb, var(--text-primary) 7%, transparent));
  color: var(--text-primary);
}

.cmw-user-text {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.cmw-bot-turn {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.cmw-bot-body {
  font-size: 14px;
  line-height: 1.65;
  color: var(--text-primary);
}

.cmw-msg-time {
  font-size: 11px;
  color: var(--text-muted, var(--text-secondary));
  font-variant-numeric: tabular-nums;
}

.cmw-inline-card {
  padding: 13px 15px;
  border-radius: 11px;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.18));
  background: var(--surface-raised, color-mix(in srgb, var(--bg-secondary, transparent) 75%, transparent));
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cmw-inline-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.cmw-inline-card-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #f59e0b;
  flex-shrink: 0;
}

.cmw-inline-card-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.cmw-inline-card-body {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.cmw-inline-card-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 2px;
}

.cmw-card-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 11px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.22));
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.cmw-card-btn:hover {
  background: var(--surface-hover, rgba(127, 127, 127, 0.1));
}

.cmw-card-btn.is-primary {
  border-color: transparent;
  background: var(--text-primary);
  color: var(--bg-primary, #ffffff);
}

.cmw-action-notice {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.cmw-error-notice {
  margin: 0;
  font-size: 12px;
  color: var(--accent-danger, #ef4444);
}

.cmw-composer-wrap {
  padding: 10px 20px 18px;
  flex-shrink: 0;
}

.cmw-composer {
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 8px 10px 8px 14px;
  border-radius: 14px;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.22));
  background: var(--surface-raised, var(--bg-secondary, transparent));
  transition: border-color 140ms ease, box-shadow 140ms ease;
}

.cmw-composer:focus-within {
  border-color: color-mix(in srgb, var(--text-primary) 35%, transparent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--text-primary) 6%, transparent);
}

.cmw-composer-input {
  flex: 1;
  min-height: 24px;
  max-height: 140px;
  padding: 4px 0;
  border: 0;
  outline: none;
  resize: none;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 13.5px;
  line-height: 1.5;
}

.cmw-composer-input::placeholder {
  color: var(--text-muted, var(--text-secondary));
}

.cmw-send-btn {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  border: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--text-primary);
  color: var(--bg-primary, #ffffff);
  cursor: pointer;
  flex-shrink: 0;
  transition: opacity 120ms ease;
}

.cmw-send-btn:disabled {
  opacity: 0.32;
  cursor: not-allowed;
}

.cmw-info-drawer {
  width: 300px;
  flex-shrink: 0;
  border-left: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.14));
  background: var(--surface-sidebar, color-mix(in srgb, var(--bg-secondary, transparent) 55%, var(--bg-primary, transparent)));
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.cmw-drawer-section {
  padding: 14px 16px;
  border-bottom: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.12));
}

.cmw-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cmw-drawer-head h2 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
}

.cmw-drawer-tagline {
  margin: 6px 0 12px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.cmw-drawer-autonomy-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.2));
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
  cursor: pointer;
}

.cmw-drawer-stage {
  display: flex;
  justify-content: center;
}

.cmw-drawer-schedules {
  border-bottom: 0;
}
</style>
