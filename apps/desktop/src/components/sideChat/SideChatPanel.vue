<script setup lang="ts">
import {
  ArrowUpRight,
  Bot,
  CornerUpLeft,
  GraduationCap,
  HelpCircle,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
  Send,
  Sparkles,
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import CompanionComposer, { type CompanionComposerSubmitPayload } from '@/components/companion/CompanionComposer.vue'
import CompanionMessageStream from '@/components/companion/CompanionMessageStream.vue'
import MarkdownRender from '@/components/MarkdownRender.vue'
import InlineConfirmBar from '@/components/shared/InlineConfirmBar.vue'
import { useNotifications } from '@/composables/useNotifications'
import { homeController } from '@/controllers/HomeController'
import { companionApi, type CompanionConversation, type CompanionMessage } from '@/lib/companionApi'
import {
  companions,
  mainCompanion,
  streamingTurns,
  useCompanionCenter,
} from '@/lib/companionStore'
import { isConfirmSkipped, setConfirmSkipped } from '@/lib/directConfirmState'
import {
  askRunSideQuestion,
  clearPendingSideQuestionTrigger,
  listRunSideQuestions,
  pendingSideQuestionTrigger,
  type SideQuestionItemDto,
} from '@/lib/sideQuestionApi'
import { sessionStorageId } from '@/lib/storageScope'
import { activeDockFocus, type SideChatDockTab } from '@/lib/homeDockSync'
import type { AdvisorConsultationRecord } from '@/lib/conversation/reducer'

type SideChatTab = SideChatDockTab

const { t, te } = useI18n()
const router = useRouter()
const { notify } = useNotifications()
const companionCenter = useCompanionCenter()

function tr(key: string, fallback: string, params?: Record<string, unknown>): string {
  if (te(key)) return params ? String(t(key, params)) : String(t(key))
  if (!params) return fallback
  return fallback.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? ''))
}

const activeTab = ref<SideChatTab>('companion')
const draft = ref('')
const btwDraft = ref('')
const loadingCompanion = ref(false)
const sendingCompanion = ref(false)
const activeConversation = ref<CompanionConversation | null>(null)
const companionMessages = ref<CompanionMessage[]>([])
const companionError = ref<string | null>(null)

// Main-thread forward confirmation (shared InlineConfirmBar)
const pendingMainThreadText = ref<string | null>(null)
const forwardingToMain = ref(false)

// /btw isolated SideQuestion state
const btwItems = ref<SideQuestionItemDto[]>([])
const loadingBtw = ref(false)
const sendingBtw = ref(false)
const btwError = ref<string | null>(null)
let btwPollTimer: ReturnType<typeof setInterval> | null = null

const currentSession = computed(() => homeController.currentSession?.value ?? null)
const currentSessionId = computed(() => homeController.selectedSessionId?.value ?? null)
const latestRunId = computed<string | null>(() => {
  const active = homeController.stoppableRunId?.value
  if (active) return active
  const runs = homeController.runs?.value ?? []
  return runs.length > 0 ? (runs[runs.length - 1]?.id ?? null) : null
})
const currentStorageId = computed(() => (currentSessionId.value ? sessionStorageId(currentSessionId.value) : undefined))

const activeBot = computed(() => mainCompanion.value ?? companions.value[0] ?? null)
const liveCompanionTurns = computed(() => {
  const convId = activeConversation.value?.id
  if (!convId) return []
  return Object.values(streamingTurns.value).filter((turn) => turn.conversationId === convId)
})
const isCompanionStreaming = computed(() => liveCompanionTurns.value.length > 0)
const confirmScopeKey = computed(() => `sidechat-to-main:${currentSessionId.value ?? 'global'}`)

function stopBtwPolling() {
  if (btwPollTimer !== null) {
    clearInterval(btwPollTimer)
    btwPollTimer = null
  }
}

function ensureBtwPolling() {
  const hasRunning = btwItems.value.some((item) => !item.answer && item.status !== 'completed' && item.status !== 'failed' && item.status !== 'cancelled')
  if (!hasRunning) {
    stopBtwPolling()
    return
  }
  if (btwPollTimer !== null) return
  btwPollTimer = setInterval(() => {
    void refreshSideQuestions(true)
  }, 1800)
}

async function loadCompanionConversation() {
  const bot = activeBot.value
  if (!bot) return
  loadingCompanion.value = true
  companionError.value = null
  try {
    const conv = await companionApi.ensurePrivateConversation(bot.id)
    activeConversation.value = conv
    const msgs = await companionApi.listMessages(conv.id, undefined, 120)
    companionMessages.value = msgs
  } catch (err) {
    companionError.value = err instanceof Error ? err.message : tr('sideChat.loadFailed', '加载全局代理对话失败')
  } finally {
    loadingCompanion.value = false
  }
}

async function refreshCompanionMessages() {
  const conv = activeConversation.value
  if (!conv) return
  try {
    const msgs = await companionApi.listMessages(conv.id, undefined, 120)
    companionMessages.value = msgs
  } catch {
    // Non-fatal background refresh
  }
}

async function handleCompanionSubmit(payload: CompanionComposerSubmitPayload) {
  const text = payload.body.trim()
  if (!text) return

  // Typing `/btw <question>` inside the unified side-chat composer routes straight to isolated SideQuestionService
  if (/^\/btw(?:\s+|$)/i.test(text)) {
    const q = text.replace(/^\/btw\s*/i, '').trim()
    draft.value = ''
    activeTab.value = 'btw'
    if (q) {
      await submitSideQuestion(q)
    }
    return
  }

  if (!activeConversation.value && activeBot.value) {
    await loadCompanionConversation()
  }
  const conv = activeConversation.value
  if (!conv) {
    companionError.value = tr('sideChat.noCompanion', '尚未配置全局代理，请先在伙伴中心启用一个伙伴')
    return
  }

  sendingCompanion.value = true
  companionError.value = null
  try {
    const res = await companionApi.sendMessage(
      conv.id,
      {
        body: text,
        ...(payload.addressedTo.length ? { addressed_to: payload.addressedTo } : {}),
        channel_kind: 'desktop_chat',
      },
      `sidechat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    )
    draft.value = ''
    if (res.message && !companionMessages.value.some((m) => m.id === res.message!.id)) {
      companionMessages.value = [...companionMessages.value, res.message]
    }
  } catch (err) {
    companionError.value = err instanceof Error ? err.message : tr('sideChat.sendFailed', '发送失败')
  } finally {
    sendingCompanion.value = false
  }
}

function requestForwardToMain(text?: string) {
  const candidate = (text ?? draft.value).trim()
    || [...companionMessages.value].reverse().find((m) => m.author_kind !== 'user')?.body?.trim()
    || ''
  if (!candidate) {
    notify.info(tr('sideChat.nothingToForward', '请先输入要发给主线程的内容，或等待侧边代理回复'))
    return
  }
  if (isConfirmSkipped(confirmScopeKey.value)) {
    void executeForwardToMain(candidate)
    return
  }
  pendingMainThreadText.value = candidate
}

function handleConfirmForward(skipNext: boolean) {
  const text = pendingMainThreadText.value
  pendingMainThreadText.value = null
  if (skipNext) setConfirmSkipped(confirmScopeKey.value, true)
  if (text) void executeForwardToMain(text)
}

async function executeForwardToMain(text: string) {
  forwardingToMain.value = true
  try {
    homeController.updateDraft(text)
    await homeController.sendMessage({
      dispatch_mode: homeController.stoppableRunId?.value ? 'parallel' : 'queued',
      target_run_id: null,
    })
    if (draft.value.trim() === text) draft.value = ''
    notify.success(tr('sideChat.forwardedToMain', '已发送到主线程'))
  } catch (err) {
    notify.error(err instanceof Error ? err.message : tr('sideChat.forwardFailed', '发送到主线程失败'))
  } finally {
    forwardingToMain.value = false
  }
}

async function refreshSideQuestions(silent = false) {
  const runId = latestRunId.value
  if (!runId) {
    btwItems.value = []
    stopBtwPolling()
    return
  }
  if (!silent) loadingBtw.value = true
  try {
    const res = await listRunSideQuestions(runId, { storageId: currentStorageId.value })
    btwItems.value = res.items ?? []
    ensureBtwPolling()
  } catch (err) {
    if (!silent) {
      btwError.value = err instanceof Error ? err.message : tr('sideChat.btwLoadFailed', '读取旁路问答失败')
    }
  } finally {
    if (!silent) loadingBtw.value = false
  }
}

async function submitSideQuestion(questionText?: string) {
  const q = (questionText ?? btwDraft.value).trim()
  if (!q) return
  const runId = latestRunId.value
  if (!runId) {
    btwError.value = tr('sideChat.btwRequiresRun', '请先在主线程发起一次对话后再使用 /btw')
    notify.warning(btwError.value)
    return
  }

  sendingBtw.value = true
  btwError.value = null
  try {
    const res = await askRunSideQuestion(runId, q, { storageId: currentStorageId.value })
    if (!questionText) btwDraft.value = ''
    const nowIso = new Date().toISOString()
    if (!btwItems.value.some((item) => item.run_id === res.run_id)) {
      btwItems.value = [
        ...btwItems.value,
        {
          run_id: res.run_id,
          parent_run_id: res.parent_run_id,
          status: 'running',
          question: q,
          answer: null,
          created_at: nowIso,
          updated_at: nowIso,
        },
      ]
    }
    ensureBtwPolling()
  } catch (err) {
    btwError.value = err instanceof Error ? err.message : tr('sideChat.btwFailed', '/btw 提问失败')
  } finally {
    sendingBtw.value = false
  }
}

function onBtwKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void submitSideQuestion()
  }
}

function openCompanionCenter() {
  void router.push({ name: 'companion-center' })
}

watch(
  () => activeBot.value?.id,
  (botId) => {
    if (botId) void loadCompanionConversation()
  },
  { immediate: true },
)

// When a live streaming turn finishes, pull persisted messages from the same store
watch(
  () => liveCompanionTurns.value.length,
  (len, prev) => {
    if (prev > 0 && len === 0) void refreshCompanionMessages()
  },
)

watch(
  () => latestRunId.value,
  () => {
    btwError.value = null
    void refreshSideQuestions()
  },
  { immediate: true },
)

watch(
  () => pendingSideQuestionTrigger.value?.nonce,
  async () => {
    const trigger = pendingSideQuestionTrigger.value
    if (!trigger) return
    clearPendingSideQuestionTrigger(trigger.nonce)
    activeTab.value = 'btw'
    if (trigger.question) {
      await submitSideQuestion(trigger.question)
    }
  },
  { immediate: true },
)

const advisorSpaceOptions = computed(() => homeController.currentSession.value?.space_options ?? null)

const advisorConsultations = computed<AdvisorConsultationRecord[]>(() => {
  const feed = homeController.conversationFeed
  if (!feed) return []
  void feed.revision.value
  const list: AdvisorConsultationRecord[] = []
  for (const runActivity of feed.state.value.runs.values()) {
    list.push(...runActivity.advisorConsultations)
  }
  return list.sort((a, b) => b.seq - a.seq)
})

const configuredAdvisorModel = computed<string | null>(
  () => advisorSpaceOptions.value?.advisor_model?.model?.trim() || null,
)

function advisorSourceLabel(source: string | null): string {
  switch (source) {
    case 'advisor_model':
      return tr('sideChat.advisorSourceExplicit', '指定模型')
    case 'advisor_route':
      return tr('sideChat.advisorSourceRoute', '顾问路由')
    case 'chat_fallback':
      return tr('sideChat.advisorSourceFallback', '默认回退')
    default:
      return source || tr('sideChat.advisorSourceRoute', '顾问路由')
  }
}

function onFocusSideChatEvent(event: Event): void {
  const detail = (event as CustomEvent<{ tab?: SideChatDockTab | null }>).detail
  if (detail?.tab) {
    activeTab.value = detail.tab
  }
}

watch(
  () => activeDockFocus.value?.nonce,
  () => {
    const focus = activeDockFocus.value
    if (!focus || focus.card !== 'side-chat') return
    if (focus.sideChatTab) {
      activeTab.value = focus.sideChatTab
    }
  },
  { immediate: true },
)

onMounted(() => {
  void companionCenter.refresh()
  if (typeof window !== 'undefined') {
    window.addEventListener('tinadec:focus-side-chat', onFocusSideChatEvent as EventListener)
  }
})

onBeforeUnmount(() => {
  stopBtwPolling()
  if (typeof window !== 'undefined') {
    window.removeEventListener('tinadec:focus-side-chat', onFocusSideChatEvent as EventListener)
  }
})
</script>

<template>
  <section class="side-chat-panel" data-testid="side-chat-panel">
    <!-- Top Mode Switcher & Context Bar -->
    <header class="side-chat__header">
      <div class="side-chat__tabs" role="tablist">
        <button
          type="button"
          role="tab"
          class="side-chat__tab"
          :class="{ 'is-active': activeTab === 'companion' }"
          :aria-selected="activeTab === 'companion'"
          data-testid="side-chat-tab-companion"
          @click="activeTab = 'companion'"
        >
          <Sparkles :size="12" aria-hidden="true" />
          <span>{{ tr('sideChat.tabCompanion', '全局代理') }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="side-chat__tab"
          :class="{ 'is-active': activeTab === 'btw' }"
          :aria-selected="activeTab === 'btw'"
          data-testid="side-chat-tab-btw"
          @click="activeTab = 'btw'"
        >
          <HelpCircle :size="12" aria-hidden="true" />
          <span>/btw</span>
          <span v-if="btwItems.length > 0" class="side-chat__badge">{{ btwItems.length }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="side-chat__tab"
          :class="{ 'is-active': activeTab === 'advisor' }"
          :aria-selected="activeTab === 'advisor'"
          data-testid="side-chat-tab-advisor"
          @click="activeTab = 'advisor'"
        >
          <GraduationCap :size="12" aria-hidden="true" />
          <span>{{ t('sideChat.tabAdvisor') }}</span>
          <span v-if="advisorConsultations.length > 0" class="side-chat__badge">{{ advisorConsultations.length }}</span>
        </button>
      </div>

      <div class="side-chat__header-actions">
        <button
          type="button"
          class="side-chat__icon-btn"
          :title="tr('sideChat.forwardAction', '发送到主线程')"
          data-testid="side-chat-forward-btn"
          @click="requestForwardToMain()"
        >
          <CornerUpLeft :size="12" aria-hidden="true" />
          <span>{{ tr('sideChat.toMain', '发往主线程') }}</span>
        </button>
        <button
          type="button"
          class="side-chat__icon-btn is-compact"
          :title="tr('space.companionCenter', '伙伴中心')"
          data-testid="side-chat-open-center"
          @click="openCompanionCenter"
        >
          <ArrowUpRight :size="13" aria-hidden="true" />
        </button>
      </div>
    </header>

    <!-- Main-thread context pill -->
    <div v-if="currentSession" class="side-chat__context-bar" data-testid="side-chat-context-bar">
      <Bot :size="11" aria-hidden="true" />
      <span class="side-chat__context-title">{{ currentSession.title || tr('chat.untitled', '当前会话') }}</span>
      <span v-if="latestRunId" class="side-chat__context-tag">{{ tr('sideChat.linked', '已关联') }}</span>
    </div>

    <!-- Unified Lightweight Inline Confirmation Bar for Forwarding to Main Thread -->
    <div v-if="pendingMainThreadText" class="side-chat__confirm-wrap">
      <InlineConfirmBar
        :title="tr('sideChat.confirmMainTitle', '发送到主线程对话？')"
        :detail="pendingMainThreadText"
        :busy="forwardingToMain"
        @confirm="handleConfirmForward"
        @cancel="pendingMainThreadText = null"
      />
    </div>

    <!-- TAB 1: Persistent Global Companion (Reusing CompanionMessageStream + CompanionComposer) -->
    <template v-if="activeTab === 'companion'">
      <p v-if="companionError" class="side-chat__error" role="alert">{{ companionError }}</p>

      <div class="side-chat__stream">
        <CompanionMessageStream
          :messages="companionMessages"
          :live-turns="liveCompanionTurns"
          layout="compact"
          :loading="loadingCompanion"
          :companions="companions"
          :active-companion="activeBot"
          :empty-text="tr('sideChat.companionEmpty', '随时在这里与全局代理讨论、查看主线程或子代理进度，或输入 /btw 进行隔离只读快问')"
        />
      </div>

      <div class="side-chat__composer">
        <CompanionComposer
          v-model="draft"
          :busy="sendingCompanion"
          :can-stop="isCompanionStreaming"
          :placeholder="tr('sideChat.companionPlaceholder', '问全局代理，或输入 /btw 进行旁路快问…')"
          :max-rows-height="120"
          @submit="handleCompanionSubmit"
        />
      </div>
    </template>

    <!-- TAB 2: Isolated Read-Only /btw Side Questions (Backed by SideQuestionService) -->
    <template v-else-if="activeTab === 'btw'">
      <div class="side-chat__btw-body" data-testid="side-chat-btw-list">
        <div v-if="!latestRunId" class="side-chat__empty" data-testid="side-chat-btw-no-run">
          <HelpCircle :size="20" aria-hidden="true" />
          <p>{{ tr('sideChat.btwRequiresRun', '请先在主线程发起一次对话后再使用 /btw') }}</p>
        </div>

        <template v-else>
          <div class="side-chat__btw-toolbar">
            <span class="side-chat__btw-note">
              {{ tr('sideChat.btwNote', '基于当前 Run 冻结配置的只读隔离问答，不修改主线程状态') }}
            </span>
            <button
              type="button"
              class="side-chat__refresh-btn"
              :disabled="loadingBtw"
              @click="refreshSideQuestions(false)"
            >
              <RefreshCw :size="11" :class="{ 'is-spin': loadingBtw }" aria-hidden="true" />
            </button>
          </div>

          <p v-if="btwError" class="side-chat__error" role="alert">{{ btwError }}</p>

          <div v-if="btwItems.length === 0 && !loadingBtw" class="side-chat__empty">
            <MessageSquarePlus :size="18" aria-hidden="true" />
            <p>{{ tr('sideChat.btwEmpty', '输入问题发起一次隔离的 /btw 旁路问答') }}</p>
          </div>

          <article
            v-for="item in btwItems"
            :key="item.run_id"
            class="side-chat__btw-card"
            data-testid="side-chat-btw-item"
          >
            <header class="side-chat__btw-q">
              <span class="side-chat__btw-pill">/btw</span>
              <span class="side-chat__btw-qtext">{{ item.question }}</span>
            </header>
            <div v-if="item.answer" class="side-chat__btw-a">
              <MarkdownRender :content="item.answer" />
              <div class="side-chat__btw-card-actions">
                <button
                  type="button"
                  class="side-chat__mini-btn"
                  @click="requestForwardToMain(item.answer)"
                >
                  <CornerUpLeft :size="11" aria-hidden="true" />
                  <span>{{ tr('sideChat.toMain', '发往主线程') }}</span>
                </button>
              </div>
            </div>
            <div v-else class="side-chat__btw-pending">
              <Loader2 :size="12" class="is-spin" aria-hidden="true" />
              <span>{{ tr('sideChat.btwThinking', '正在基于当前上下文只读分析…') }}</span>
            </div>
          </article>
        </template>
      </div>

      <div class="side-chat__btw-composer">
        <textarea
          v-model="btwDraft"
          rows="2"
          class="side-chat__btw-input"
          :disabled="!latestRunId || sendingBtw"
          :placeholder="latestRunId
            ? tr('sideChat.btwPlaceholder', '输入 /btw 旁路问题… (Enter 发送)')
            : tr('sideChat.btwRequiresRun', '请先在主线程发起一次对话后再使用 /btw')"
          data-testid="side-chat-btw-input"
          @keydown="onBtwKeydown"
        />
        <button
          type="button"
          class="side-chat__btw-send"
          :disabled="!latestRunId || !btwDraft.trim() || sendingBtw"
          data-testid="side-chat-btw-send"
          @click="submitSideQuestion()"
        >
          <Loader2 v-if="sendingBtw" :size="13" class="is-spin" aria-hidden="true" />
          <Send v-else :size="13" aria-hidden="true" />
          <span>{{ tr('teammateControl.send', '发送') }}</span>
        </button>
      </div>
    </template>

    <!-- TAB 3: Assistant Advisor Consultations (consult_advisor timeline) -->
    <template v-else>
      <div class="side-chat__advisor-pane" data-testid="side-chat-advisor-pane">
        <div class="side-chat__advisor-status">
          <GraduationCap :size="13" aria-hidden="true" />
          <span class="side-chat__advisor-model">
            {{
              configuredAdvisorModel
                ? t('sideChat.advisorModelNamed', { model: configuredAdvisorModel })
                : advisorSpaceOptions?.advisor_enabled
                  ? t('sideChat.advisorRouteDefault')
                  : t('sideChat.advisorDisabled')
            }}
          </span>
        </div>

        <div v-if="advisorConsultations.length === 0" class="side-chat__advisor-empty">
          {{ t('sideChat.advisorEmpty') }}
        </div>

        <div v-else class="side-chat__advisor-list">
          <article
            v-for="item in advisorConsultations"
            :key="item.id"
            class="side-chat__advisor-card"
            data-testid="side-chat-advisor-card"
          >
            <div class="side-chat__advisor-card-head">
              <strong class="side-chat__advisor-card-model">{{ item.model || 'advisor' }}</strong>
              <span class="side-chat__advisor-source">{{ advisorSourceLabel(item.source) }}</span>
            </div>
            <div v-if="item.question" class="side-chat__advisor-block">
              <span class="side-chat__advisor-label">{{ t('sideChat.advisorQuestion') }}</span>
              <p class="side-chat__advisor-text">{{ item.question }}</p>
            </div>
            <div v-if="item.advicePreview" class="side-chat__advisor-block is-advice">
              <span class="side-chat__advisor-label">{{ t('sideChat.advisorAdvice') }}</span>
              <p class="side-chat__advisor-text">{{ item.advicePreview }}</p>
            </div>
          </article>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.side-chat-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--surface-canvas, var(--bg-primary));
  color: var(--text-primary);
}
.side-chat__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-muted);
  flex-shrink: 0;
}
.side-chat__tabs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px;
  border-radius: 8px;
  background: var(--surface-section);
}
.side-chat__tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.side-chat__tab.is-active {
  background: var(--surface-raised);
  color: var(--text-primary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}
.side-chat__badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 15px;
  padding: 0 4px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent-primary) 16%, transparent);
  color: var(--accent-primary);
  font-size: 10px;
}
.side-chat__header-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.side-chat__icon-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border-muted);
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.side-chat__icon-btn.is-compact { padding: 0 6px; }
.side-chat__icon-btn:hover { background: var(--surface-hover); color: var(--text-primary); }
.side-chat__context-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--border-muted);
  background: var(--surface-section);
  color: var(--text-muted);
  font-size: 11px;
  flex-shrink: 0;
}
.side-chat__context-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
}
.side-chat__context-tag {
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent-success) 14%, transparent);
  color: var(--accent-success);
  font-size: 10px;
  font-weight: 600;
}
.side-chat__confirm-wrap {
  padding: 8px 10px 0;
  flex-shrink: 0;
}
.side-chat__error {
  margin: 8px 10px 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--accent-danger) 10%, transparent);
  color: var(--accent-danger);
  font-size: 11.5px;
}
.side-chat__stream {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.side-chat__composer {
  flex-shrink: 0;
  padding: 8px 10px 10px;
  border-top: 1px solid var(--border-muted);
}
.side-chat__btw-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.side-chat__btw-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--text-muted);
}
.side-chat__refresh-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 1px solid var(--border-muted);
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.side-chat__empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  text-align: center;
  color: var(--text-muted);
  font-size: 12px;
  padding: 24px 12px;
}
.side-chat__empty p { margin: 0; }
.side-chat__btw-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid var(--border-card);
  background: var(--surface-raised);
}
.side-chat__btw-q {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
}
.side-chat__btw-pill {
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent-primary) 14%, transparent);
  color: var(--accent-primary);
  font-family: var(--font-mono);
  font-size: 10px;
  flex-shrink: 0;
}
.side-chat__btw-qtext { overflow-wrap: anywhere; }
.side-chat__btw-a {
  font-size: 12px;
  padding-top: 6px;
  border-top: 1px solid var(--border-muted);
}
.side-chat__btw-card-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 6px;
}
.side-chat__mini-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--border-muted);
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}
.side-chat__mini-btn:hover { background: var(--surface-hover); color: var(--text-primary); }
.side-chat__btw-pending {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
}
.side-chat__btw-composer {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 8px 10px 10px;
  border-top: 1px solid var(--border-muted);
  background: var(--surface-section);
  flex-shrink: 0;
}
.side-chat__btw-input {
  flex: 1;
  min-width: 0;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--border-input, var(--border-default));
  background: var(--bg-input, var(--surface-raised));
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.4;
  resize: none;
  outline: none;
}
.side-chat__btw-input:focus { border-color: var(--accent-primary); }
.side-chat__btw-send {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 11px;
  border: 0;
  border-radius: 8px;
  background: var(--accent-primary);
  color: var(--text-on-accent, #fff);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
}
.side-chat__btw-send:disabled { opacity: 0.5; cursor: not-allowed; }
.side-chat__advisor-pane {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.side-chat__advisor-status {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-secondary);
  font-size: 11px;
  color: var(--text-secondary);
}
.side-chat__advisor-model {
  font-weight: 500;
  color: var(--text-primary);
}
.side-chat__advisor-empty {
  padding: 12px;
  border-radius: 8px;
  border: 1px dashed var(--border-subtle);
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-muted);
}
.side-chat__advisor-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.side-chat__advisor-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-secondary);
}
.side-chat__advisor-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.side-chat__advisor-card-model {
  font-size: 12px;
  color: var(--text-primary);
}
.side-chat__advisor-source {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, #a371f7 16%, transparent);
  color: #a371f7;
  font-weight: 600;
}
.side-chat__advisor-block {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--bg-primary);
}
.side-chat__advisor-block.is-advice {
  border-left: 2px solid #a371f7;
}
.side-chat__advisor-label {
  font-size: 10px;
  font-weight: 600;
  color: var(--text-muted);
}
.side-chat__advisor-text {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
}
.is-spin { animation: side-chat-spin 1s linear infinite; }
@keyframes side-chat-spin { to { transform: rotate(360deg); } }
</style>
