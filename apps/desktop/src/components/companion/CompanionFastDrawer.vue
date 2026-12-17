<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowUpRight,
  ExternalLink,
  Loader2,
  Send,
  Sparkles,
  X,
} from '@lucide/vue'
import {
  companionApi,
  subscribeCompanionEventRelay,
  type CompanionMessage,
} from '@/lib/companionApi'
import {
  activeCompanions,
  mainCompanion,
  selectedCompanion,
  selectedCompanionId,
  selectCompanion,
  useCompanionCenter,
} from '@/lib/companionStore'
import { useCompanionDrawer } from '@/composables/useCompanionDrawer'
import { IntelligentUiStream } from '@/components/intelligentUi'
import { dispatchInlineSpatialExpand, formatUiActionMessage } from '@/lib/intelligentUiActionBridge'
import type { ExpandSpatialEvent, UiActionEvent } from '@/lib/intelligentUi'
import { homeController } from '@/controllers/HomeController'
import { useHostAccess } from '@/lib/hostAccess'

const props = withDefaults(defineProps<{
  boardId?: string | null
}>(), {
  boardId: null,
})

const { t } = useI18n()
const { canAccessBackend } = useHostAccess()
const drawer = useCompanionDrawer()

// Reuse the shared CompanionCenter store so live proposals, companions, and status stay 100% synced.
useCompanionCenter()

const messages = ref<CompanionMessage[]>([])
const activeConversationId = ref<string | null>(null)
const loading = ref(false)
const sending = ref(false)
const draft = ref('')
const loadError = ref('')
const streamEl = ref<HTMLElement | null>(null)
let unsubscribeRelay: (() => void) | undefined

const currentCompanion = computed(() =>
  selectedCompanion.value ?? mainCompanion.value ?? activeCompanions.value[0] ?? null,
)

const contextSummary = computed(() => {
  const parts: string[] = []
  if (homeController.currentProject.value?.name) {
    parts.push(homeController.currentProject.value.name)
  } else {
    parts.push(t('workspaceAxis.freeWorkspace'))
  }
  if (homeController.currentSession.value?.title) {
    parts.push(homeController.currentSession.value.title)
  }
  if (props.boardId) {
    parts.push(props.boardId)
  }
  return parts.join(' · ')
})

const quickPrompts = computed(() => [
  t('workspaceAxis.drawerPromptSummarize'),
  t('workspaceAxis.drawerPromptCanvas'),
  t('workspaceAxis.drawerPromptTodos'),
])

const lastCompanionReply = computed(() => {
  for (let i = messages.value.length - 1; i >= 0; i--) {
    const item = messages.value[i]
    if (item && item.author_kind !== 'user' && item.body?.trim()) {
      return item.body.trim()
    }
  }
  return ''
})

async function scrollToBottom(): Promise<void> {
  await nextTick()
  if (streamEl.value) {
    streamEl.value.scrollTop = streamEl.value.scrollHeight
  }
}

async function resolveConversationId(botId: string): Promise<string> {
  const conv = await companionApi.ensurePrivateConversation(botId)
  activeConversationId.value = conv.id
  return conv.id
}

async function loadMessages(): Promise<void> {
  const bot = currentCompanion.value
  if (!bot || !canAccessBackend.value) {
    messages.value = []
    activeConversationId.value = null
    return
  }
  loading.value = true
  loadError.value = ''
  try {
    const convId = await resolveConversationId(bot.id)
    const list = await companionApi.listMessages(convId, undefined, 30)
    messages.value = Array.isArray(list) ? list : []
    await scrollToBottom()
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

async function sendText(rawText?: string): Promise<void> {
  const bot = currentCompanion.value
  const text = (rawText ?? draft.value).trim()
  if (!bot || !text || sending.value) return
  sending.value = true
  loadError.value = ''
  if (!rawText) draft.value = ''
  try {
    const convId = activeConversationId.value ?? await resolveConversationId(bot.id)
    await companionApi.sendMessage(convId, { body: text })
    await loadMessages()
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err)
    if (!rawText) draft.value = text
  } finally {
    sending.value = false
  }
}

function handleDrawerUiAction(event: UiActionEvent): void {
  void sendText(formatUiActionMessage(event))
}

function handleDrawerExpandSpatial(event: ExpandSpatialEvent): void {
  dispatchInlineSpatialExpand(event)
  drawer.closeDrawer()
}

function promoteToDeepWork(): void {
  const payload = lastCompanionReply.value || draft.value.trim()
  if (!payload) return
  window.dispatchEvent(new CustomEvent('tinadec:live-digest-fill-steer', { detail: { prompt: payload } }))
  drawer.closeDrawer()
}

function handlePopout(): void {
  void drawer.openPopoutWindow({ companionId: currentCompanion.value?.id ?? selectedCompanionId.value })
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && drawer.open.value) {
    drawer.closeDrawer()
  }
}

watch(
  [() => drawer.open.value, () => currentCompanion.value?.id, canAccessBackend],
  ([isOpen, botId, ready]) => {
    if (isOpen && botId && ready) {
      void loadMessages()
    }
  },
  { immediate: true },
)

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  unsubscribeRelay = subscribeCompanionEventRelay(() => {
    if (drawer.open.value && currentCompanion.value?.id) {
      void loadMessages()
    }
  })
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  unsubscribeRelay?.()
})
</script>

<template>
  <aside
    v-if="drawer.open.value"
    class="companion-fast-drawer"
    role="complementary"
    :aria-label="t('workspaceAxis.drawerTitle')"
    data-testid="companion-fast-drawer"
  >
    <header class="drawer-header">
      <div class="drawer-title-group">
        <Sparkles :size="15" aria-hidden="true" />
        <h2>{{ t('workspaceAxis.drawerTitle') }}</h2>
      </div>
      <div class="drawer-header-actions">
        <button
          type="button"
          class="drawer-icon-btn"
          :title="t('workspaceAxis.popoutCompanion')"
          :aria-label="t('workspaceAxis.popoutCompanion')"
          data-testid="companion-drawer-popout-btn"
          @click="handlePopout"
        >
          <ExternalLink :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="drawer-icon-btn"
          :title="t('common.close')"
          :aria-label="t('common.close')"
          data-testid="companion-drawer-close-btn"
          @click="drawer.closeDrawer()"
        >
          <X :size="14" aria-hidden="true" />
        </button>
      </div>
    </header>

    <div class="drawer-context-strip" data-testid="companion-drawer-context">
      {{ t('workspaceAxis.drawerContext', { context: contextSummary }) }}
    </div>

    <div v-if="activeCompanions.length > 0" class="drawer-roster-strip" data-testid="companion-drawer-roster">
      <button
        v-for="bot in activeCompanions"
        :key="bot.id"
        type="button"
        class="drawer-bot-pill"
        :class="{ 'is-active': currentCompanion?.id === bot.id }"
        :data-companion-id="bot.id"
        @click="selectCompanion(bot.id)"
      >
        <span class="drawer-bot-dot" :class="{ 'is-busy': bot.current_activity && bot.current_activity !== 'idle' }" />
        <span>{{ bot.name }}</span>
      </button>
    </div>

    <div ref="streamEl" class="drawer-messages" data-testid="companion-drawer-messages">
      <div v-if="loading && messages.length === 0" class="drawer-empty">
        <Loader2 :size="16" class="animate-spin" aria-hidden="true" />
      </div>
      <div v-else-if="!currentCompanion" class="drawer-empty">
        {{ t('workspaceAxis.drawerNoCompanion') }}
      </div>
      <div v-else-if="messages.length === 0" class="drawer-empty">
        <p>{{ t('workspaceAxis.drawerEmpty') }}</p>
        <div class="drawer-quick-chips">
          <button
            v-for="prompt in quickPrompts"
            :key="prompt"
            type="button"
            class="drawer-chip"
            @click="sendText(prompt)"
          >
            {{ prompt }}
          </button>
        </div>
      </div>
      <template v-else>
        <div
          v-for="msg in messages"
          :key="msg.id"
          class="drawer-bubble"
          :class="msg.author_kind === 'user' ? 'is-user' : 'is-bot'"
        >
          <p v-if="msg.author_kind === 'user'" class="drawer-bubble-text">{{ msg.body }}</p>
          <IntelligentUiStream
            v-else
            :content="msg.body || ''"
            compact
            @ui-action="handleDrawerUiAction"
            @expand-spatial="handleDrawerExpandSpatial"
          />
        </div>
      </template>
      <p v-if="loadError" class="drawer-error" role="alert">{{ loadError }}</p>
    </div>

    <footer class="drawer-footer">
      <button
        v-if="lastCompanionReply || draft.trim()"
        type="button"
        class="drawer-promote-btn"
        data-testid="companion-drawer-promote-btn"
        @click="promoteToDeepWork"
      >
        <ArrowUpRight :size="13" aria-hidden="true" />
        <span>{{ t('workspaceAxis.drawerPromote') }}</span>
      </button>
      <form class="drawer-composer" @submit.prevent="sendText()">
        <input
          v-model="draft"
          type="text"
          class="drawer-input"
          :disabled="!currentCompanion || sending"
          :placeholder="t('workspaceAxis.drawerPlaceholder', { name: currentCompanion?.name ?? 'Companion' })"
          data-testid="companion-drawer-input"
        />
        <button
          type="submit"
          class="drawer-send-btn"
          :disabled="!currentCompanion || sending || !draft.trim()"
          :aria-label="t('workspaceAxis.drawerSend')"
          data-testid="companion-drawer-send-btn"
        >
          <Loader2 v-if="sending" :size="14" class="animate-spin" aria-hidden="true" />
          <Send v-else :size="14" aria-hidden="true" />
        </button>
      </form>
    </footer>
  </aside>
</template>

<style scoped>
.companion-fast-drawer {
  position: fixed;
  top: 46px;
  right: 12px;
  bottom: 12px;
  width: min(360px, calc(100vw - 24px));
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid var(--border-card, rgba(148, 163, 184, 0.28));
  background: color-mix(in srgb, var(--surface-raised, #ffffff) 94%, transparent);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  box-shadow: 0 18px 42px rgba(15, 23, 42, 0.2);
  color: var(--text-primary);
  z-index: 45;
  overflow: hidden;
}

.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
}

.drawer-title-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--accent-primary, #2563eb);
}

.drawer-title-group h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.drawer-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.drawer-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.drawer-icon-btn:hover {
  background: color-mix(in srgb, var(--surface-section, rgba(148, 163, 184, 0.2)) 80%, transparent);
  color: var(--text-primary);
}

.drawer-context-strip {
  padding: 6px 12px;
  font-size: 11px;
  color: var(--text-secondary);
  background: color-mix(in srgb, var(--surface-section, rgba(148, 163, 184, 0.12)) 70%, transparent);
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.14));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.drawer-roster-strip {
  display: flex;
  gap: 6px;
  padding: 8px 12px;
  overflow-x: auto;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.14));
}

.drawer-bot-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-card, rgba(148, 163, 184, 0.28));
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
}

.drawer-bot-pill.is-active {
  border-color: var(--accent-primary, #2563eb);
  background: color-mix(in srgb, var(--accent-primary, #2563eb) 12%, transparent);
  color: var(--accent-primary, #2563eb);
  font-weight: 600;
}

.drawer-bot-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #10b981;
}

.drawer-bot-dot.is-busy {
  background: #f59e0b;
}

.drawer-messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.drawer-empty {
  margin: auto 0;
  text-align: center;
  font-size: 12px;
  color: var(--text-secondary);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.drawer-quick-chips {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
}

.drawer-chip {
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-card, rgba(148, 163, 184, 0.28));
  background: var(--surface-section, rgba(148, 163, 184, 0.1));
  color: var(--text-primary);
  font-size: 11px;
  cursor: pointer;
}

.drawer-chip:hover {
  border-color: var(--accent-primary, #2563eb);
}

.drawer-bubble {
  max-width: 88%;
  padding: 8px 10px;
  border-radius: 10px;
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
}

.drawer-bubble.is-user {
  align-self: flex-end;
  background: color-mix(in srgb, var(--accent-primary, #2563eb) 16%, transparent);
  color: var(--text-primary);
}

.drawer-bubble.is-bot {
  align-self: flex-start;
  background: var(--surface-section, rgba(148, 163, 184, 0.14));
  color: var(--text-primary);
}

.drawer-bubble-text {
  margin: 0;
}

.drawer-error {
  margin: 4px 0 0;
  font-size: 11px;
  color: var(--accent-danger, #ef4444);
}

.drawer-footer {
  padding: 8px 10px 10px;
  border-top: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.drawer-promote-btn {
  align-self: flex-end;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, var(--accent-primary, #2563eb) 36%, transparent);
  background: color-mix(in srgb, var(--accent-primary, #2563eb) 10%, transparent);
  color: var(--accent-primary, #2563eb);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.drawer-composer {
  display: flex;
  align-items: center;
  gap: 6px;
}

.drawer-input {
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--border-card, rgba(148, 163, 184, 0.3));
  background: var(--surface-base, transparent);
  color: var(--text-primary);
  font-size: 12px;
}

.drawer-send-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: 8px;
  background: var(--accent-primary, #2563eb);
  color: #ffffff;
  cursor: pointer;
}

.drawer-send-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
