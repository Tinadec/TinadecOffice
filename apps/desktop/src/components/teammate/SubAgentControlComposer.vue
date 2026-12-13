<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Pause,
  Play,
  Send,
  X,
  Zap,
} from '@lucide/vue'
import InlineConfirmBar from '@/components/shared/InlineConfirmBar.vue'
import { homeController } from '@/controllers/HomeController'
import { ApiError } from '@/lib/apiError'
import { isConfirmSkipped, setConfirmSkipped } from '@/lib/directConfirmState'
import {
  listRunTeammates,
  normalizeTeammateHandle,
  normalizeTeammateStatusKind,
  pauseRunTeammate,
  resumeRunTeammate,
  steerRunTeammate,
  type TeammateControlStateReceiptDto,
  type TeammateNormalizedStatus,
  type TeammateSteerReceiptDto,
} from '@/lib/teammateControlApi'

const props = withDefaults(defineProps<{
  runId?: string | null
  handle?: string | null
  displayName?: string | null
  status?: string | null
  paused?: boolean
  taskSummary?: string | null
  thought?: string | null
  role?: string | null
  storageId?: string
  initialDraft?: string
  autoFetchStatus?: boolean
  /** Compact docked bar inside SubAgentsPanel/SubAgentCard vs full floating header card. */
  variant?: 'dock' | 'popover'
  /** Show lightweight inline confirmation bar before sending. */
  confirmBeforeSend?: boolean
  /** Optional session id for per-session skip-confirmation memory. */
  sessionId?: string | null
  /** Active flag (used by popover mode to hydrate & focus when opened). */
  active?: boolean
}>(), {
  runId: '',
  handle: '',
  displayName: null,
  status: null,
  paused: false,
  taskSummary: null,
  thought: null,
  role: null,
  storageId: undefined,
  initialDraft: '',
  autoFetchStatus: true,
  variant: 'dock',
  confirmBeforeSend: true,
  sessionId: null,
  active: true,
})

const emit = defineEmits<{
  close: []
  steered: [receipt: TeammateSteerReceiptDto]
  paused: [receipt: TeammateControlStateReceiptDto]
  resumed: [receipt: TeammateControlStateReceiptDto]
  'status-change': [payload: { handle: string; status: string; paused: boolean }]
  error: [message: string]
}>()

const { t, te } = useI18n()

function tr(key: string, fallback: string, params?: Record<string, unknown>): string {
  if (te(key)) return params ? String(t(key, params)) : String(t(key))
  if (!params) return fallback
  return fallback.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? ''))
}

const inputRef = ref<HTMLTextAreaElement | null>(null)
const draft = ref(props.initialDraft ?? '')
const urgent = ref(true)
const sending = ref(false)
const togglingPause = ref(false)
const confirmingMessage = ref<string | null>(null)
const feedback = ref<{ kind: 'success' | 'error'; text: string } | null>(null)

const syncedStatus = ref<string | null>(null)
const syncedPaused = ref<boolean | null>(null)
const syncedTaskSummary = ref<string | null>(null)
const syncedPendingCount = ref<number>(0)

let fetchAbort: AbortController | null = null
let feedbackTimer: ReturnType<typeof setTimeout> | null = null

const normalizedHandle = computed(() => normalizeTeammateHandle(props.handle ?? ''))
const resolvedRunId = computed(() => (props.runId ?? '').trim())
const resolvedSessionId = computed(() => props.sessionId ?? homeController?.selectedSessionId?.value ?? 'default')
const confirmScopeKey = computed(() => `subagent-steer:${resolvedSessionId.value}`)

const resolvedDisplayName = computed(() => {
  const name = props.displayName?.trim()
  return name || normalizedHandle.value || tr('teammateControl.title', 'Teammate')
})
const showSubHandle = computed(() => {
  const handle = normalizedHandle.value
  return Boolean(handle && resolvedDisplayName.value.toLowerCase() !== handle.toLowerCase())
})

const effectivePaused = computed<boolean>(() => {
  if (syncedPaused.value !== null) return syncedPaused.value
  if (props.paused) return true
  const s = (syncedStatus.value ?? props.status ?? '').trim().toLowerCase()
  return s === 'paused' || s === 'suspended'
})

const effectiveRawStatus = computed<string>(() => {
  if (effectivePaused.value) return 'paused'
  return syncedStatus.value ?? props.status ?? 'waiting'
})

const statusKind = computed<TeammateNormalizedStatus>(() =>
  normalizeTeammateStatusKind(effectiveRawStatus.value, effectivePaused.value),
)

const statusLabel = computed(() => {
  const map: Record<TeammateNormalizedStatus, string> = {
    running: tr('teammateControl.status.running', 'Running'),
    paused: tr('teammateControl.status.paused', 'Paused'),
    idle: tr('teammateControl.status.idle', 'Standby'),
    awaiting_approval: tr('teammateControl.status.awaiting_approval', 'Awaiting approval'),
    completed: tr('teammateControl.status.idle', 'Standby'),
    failed: tr('teammateControl.status.failed', 'Failed'),
    queued: tr('teammateControl.status.queued', 'Queued'),
  }
  return map[statusKind.value]
})

const resolvedTaskSummary = computed(() => {
  const candidates = [syncedTaskSummary.value, props.taskSummary, props.thought]
  for (const item of candidates) {
    const clean = item?.replace(/\s+/g, ' ').trim()
    if (clean) return clean
  }
  return ''
})

const canControl = computed(() => Boolean(resolvedRunId.value && normalizedHandle.value))
const canSend = computed(() => canControl.value && draft.value.trim().length > 0 && !sending.value)

function clearFeedbackTimer() {
  if (feedbackTimer !== null) {
    clearTimeout(feedbackTimer)
    feedbackTimer = null
  }
}

function setFeedback(kind: 'success' | 'error', text: string, autoClearMs = 3600) {
  clearFeedbackTimer()
  feedback.value = { kind, text }
  if (kind === 'success' && autoClearMs > 0) {
    feedbackTimer = setTimeout(() => {
      feedback.value = null
      feedbackTimer = null
    }, autoClearMs)
  }
}

function resizeTextarea() {
  const el = inputRef.value
  if (!el) return
  el.style.height = 'auto'
  const nextHeight = Math.min(96, Math.max(32, el.scrollHeight || 32))
  el.style.height = `${nextHeight}px`
}

async function hydrateTeammateStatus() {
  fetchAbort?.abort()
  fetchAbort = null
  if (!props.autoFetchStatus || !props.active || !canControl.value) return
  const runId = resolvedRunId.value
  const handle = normalizedHandle.value.toLowerCase()
  const controller = new AbortController()
  fetchAbort = controller
  try {
    const teammates = await listRunTeammates(runId, {
      signal: controller.signal,
      storageId: props.storageId,
    })
    if (controller.signal.aborted) return
    const hit = teammates.find((item) => normalizeTeammateHandle(item.handle).toLowerCase() === handle)
    if (!hit) return
    syncedStatus.value = hit.status
    syncedPaused.value = hit.paused
    syncedPendingCount.value = hit.pending_steer_count
    const summary = hit.current_task_title || hit.latest_summary || null
    if (summary) syncedTaskSummary.value = summary
  } catch {
    // Silent fallback: props remain authoritative when live fetch is unavailable.
  } finally {
    if (fetchAbort === controller) fetchAbort = null
  }
}

function requestSendSteer() {
  if (!canSend.value) return
  const message = draft.value.trim()
  if (!message) return
  if (props.confirmBeforeSend && !isConfirmSkipped(confirmScopeKey.value)) {
    confirmingMessage.value = message
    return
  }
  void executeSendSteer(message)
}

function handleConfirmSend(skipNext: boolean) {
  const message = confirmingMessage.value
  confirmingMessage.value = null
  if (skipNext) setConfirmSkipped(confirmScopeKey.value, true)
  if (message) void executeSendSteer(message)
}

function handleCancelConfirm() {
  confirmingMessage.value = null
  void nextTick(() => inputRef.value?.focus())
}

function isRunNotActiveError(err: unknown): boolean {
  if (err instanceof ApiError) {
    if (err.code === 'RUN_NOT_ACTIVE') return true
    if (err.status === 409 && /already terminal|RUN_NOT_ACTIVE/i.test(err.message)) return true
  }
  return false
}

async function executeSendSteer(message: string) {
  if (!canControl.value || sending.value) return
  sending.value = true
  feedback.value = null
  try {
    const receipt = await steerRunTeammate(
      resolvedRunId.value,
      normalizedHandle.value,
      { message, urgent: urgent.value },
      { storageId: props.storageId },
    )
    draft.value = ''
    syncedStatus.value = receipt.status
    syncedPaused.value = receipt.paused
    syncedPendingCount.value = receipt.pending_steer_count
    void nextTick(resizeTextarea)

    const text = receipt.woken || receipt.delivery_mode === 'woken'
      ? tr('teammateControl.deliveredWoken', '已送达并唤醒该子代理继续执行')
      : receipt.delivery_mode === 'queued_while_paused'
        ? tr('teammateControl.deliveredQueuedPaused', '已入队 — 恢复后立即执行')
        : tr('teammateControl.delivered', '已送达 — 将在下一轮前注入')
    setFeedback('success', text)
    emit('steered', receipt)
    emit('status-change', {
      handle: receipt.handle,
      status: receipt.status,
      paused: receipt.paused,
    })
  } catch (err) {
    // If the parent run itself has settled, seamlessly continue via a targeted follow-up turn
    // so the user can always keep talking to any sub-agent without hitting a dead end.
    if (isRunNotActiveError(err) && typeof homeController?.sendMessage === 'function') {
      try {
        const directedText = `@${normalizedHandle.value} ${message}`
        homeController.updateDraft(directedText)
        await homeController.sendMessage({ dispatch_mode: 'queued', target_run_id: null })
        draft.value = ''
        void nextTick(resizeTextarea)
        setFeedback('success', tr('teammateControl.deliveredContinued', '已唤醒并继续与 @{handle} 对话', { handle: normalizedHandle.value }))
        return
      } catch (followUpErr) {
        const followMsg = followUpErr instanceof Error && followUpErr.message
          ? followUpErr.message
          : tr('teammateControl.actionFailed', '控制指令发送失败')
        setFeedback('error', followMsg, 0)
        emit('error', followMsg)
        return
      }
    }
    const msg = err instanceof Error && err.message
      ? err.message
      : tr('teammateControl.actionFailed', '控制指令发送失败')
    setFeedback('error', msg, 0)
    emit('error', msg)
  } finally {
    sending.value = false
  }
}

async function handleTogglePause() {
  if (!canControl.value || togglingPause.value) return
  const willPause = !effectivePaused.value
  togglingPause.value = true
  feedback.value = null
  try {
    const receipt = willPause
      ? await pauseRunTeammate(resolvedRunId.value, normalizedHandle.value, { storageId: props.storageId })
      : await resumeRunTeammate(resolvedRunId.value, normalizedHandle.value, { storageId: props.storageId })
    syncedStatus.value = receipt.status
    syncedPaused.value = receipt.paused
    setFeedback(
      'success',
      receipt.paused
        ? tr('teammateControl.pausedFeedback', '已独立暂停该子代理')
        : tr('teammateControl.resumedFeedback', '已恢复该子代理'),
    )
    if (receipt.paused) emit('paused', receipt)
    else emit('resumed', receipt)
    emit('status-change', {
      handle: receipt.handle,
      status: receipt.status,
      paused: receipt.paused,
    })
  } catch (err) {
    const msg = err instanceof Error && err.message
      ? err.message
      : tr('teammateControl.actionFailed', '控制指令发送失败')
    setFeedback('error', msg, 0)
    emit('error', msg)
  } finally {
    togglingPause.value = false
  }
}

function onInputKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (confirmingMessage.value) {
      handleCancelConfirm()
      return
    }
    emit('close')
    return
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    requestSendSteer()
  }
}

watch(
  () => [props.active, props.runId, props.handle] as const,
  ([isActive]) => {
    syncedStatus.value = null
    syncedPaused.value = null
    syncedTaskSummary.value = null
    syncedPendingCount.value = 0
    confirmingMessage.value = null
    feedback.value = null
    clearFeedbackTimer()
    if (isActive) {
      if (props.initialDraft) draft.value = props.initialDraft
      void nextTick(() => {
        resizeTextarea()
        if (props.variant === 'popover') inputRef.value?.focus()
      })
      void hydrateTeammateStatus()
    } else {
      fetchAbort?.abort()
      fetchAbort = null
    }
  },
  { immediate: true },
)

watch(
  () => props.initialDraft,
  (next) => {
    if (props.active && typeof next === 'string' && next.length > 0) {
      draft.value = next
      void nextTick(resizeTextarea)
    }
  },
)

onBeforeUnmount(() => {
  fetchAbort?.abort()
  clearFeedbackTimer()
})

defineExpose({ focus: () => inputRef.value?.focus() })
</script>

<template>
  <div
    class="subagent-control"
    :class="[`is-${variant}`, { 'is-paused': effectivePaused }]"
    :data-teammate-handle="normalizedHandle"
    :data-teammate-status="statusKind"
    data-testid="subagent-control-composer"
  >
    <header v-if="variant === 'popover'" class="subagent-control__header">
      <div class="subagent-control__identity">
        <span class="subagent-control__dot" :class="`is-${statusKind}`" aria-hidden="true" />
        <strong class="subagent-control__name" data-testid="teammate-steer-name">
          {{ resolvedDisplayName }}
        </strong>
        <span v-if="showSubHandle" class="subagent-control__handle">
          @{{ normalizedHandle }}
        </span>
      </div>

      <div class="subagent-control__header-right">
        <span
          class="subagent-control__status-badge"
          :class="`is-${statusKind}`"
          data-testid="teammate-steer-status"
        >
          {{ statusLabel }}
        </span>
        <button
          type="button"
          class="subagent-control__close ui-pressable"
          :aria-label="tr('common.close', 'Close')"
          data-testid="teammate-steer-close"
          @click="emit('close')"
        >
          <X :size="13" aria-hidden="true" />
        </button>
      </div>
    </header>

    <p
      v-if="variant === 'popover' && resolvedTaskSummary"
      class="subagent-control__task"
      :title="resolvedTaskSummary"
      data-testid="teammate-steer-task"
    >
      {{ resolvedTaskSummary }}
    </p>

    <InlineConfirmBar
      v-if="confirmingMessage"
      :title="tr('teammateControl.confirmTitle', '向 @{handle} 直接发送指令？', { handle: normalizedHandle })"
      :detail="confirmingMessage"
      :busy="sending"
      @confirm="handleConfirmSend"
      @cancel="handleCancelConfirm"
    />

    <div class="subagent-control__input-wrap">
      <textarea
        ref="inputRef"
        v-model="draft"
        rows="1"
        class="subagent-control__textarea"
        :disabled="!canControl || sending"
        :placeholder="canControl
          ? tr('teammateControl.placeholder', '直接向 @{handle} 发消息… (Enter 发送)', { handle: normalizedHandle })
          : tr('teammateControl.noActiveRun', '当前未绑定可控制的子代理')"
        :aria-label="tr('teammateControl.placeholder', '直接向 @{handle} 发消息', { handle: normalizedHandle })"
        data-testid="teammate-steer-input"
        @input="resizeTextarea"
        @keydown="onInputKeydown"
      />
    </div>

    <div class="subagent-control__actions">
      <div class="subagent-control__actions-left">
        <button
          type="button"
          class="subagent-control__secondary-btn ui-pressable"
          :class="{ 'is-resume': effectivePaused }"
          :disabled="!canControl || togglingPause"
          data-testid="teammate-steer-pause-btn"
          @click="handleTogglePause"
        >
          <Loader2 v-if="togglingPause" :size="13" class="subagent-control__spin" aria-hidden="true" />
          <Play v-else-if="effectivePaused" :size="13" aria-hidden="true" />
          <Pause v-else :size="13" aria-hidden="true" />
          <span>
            {{
              togglingPause
                ? (effectivePaused
                  ? tr('teammateControl.resuming', 'Resuming…')
                  : tr('teammateControl.pausing', 'Pausing…'))
                : (effectivePaused
                  ? tr('teammateControl.resume', 'Resume')
                  : tr('teammateControl.pause', 'Pause'))
            }}
          </span>
        </button>

        <button
          type="button"
          class="subagent-control__urgent-btn ui-pressable"
          :class="{ 'is-active': urgent }"
          :aria-pressed="urgent"
          :title="tr('teammateControl.urgentHint', '高优先级在下一轮前注入')"
          :disabled="!canControl || sending"
          data-testid="teammate-steer-urgent-btn"
          @click="urgent = !urgent"
        >
          <Zap :size="13" aria-hidden="true" />
          <span>{{ tr('teammateControl.urgent', 'Urgent') }}</span>
        </button>
      </div>

      <button
        type="button"
        class="subagent-control__send-btn ui-pressable"
        :disabled="!canSend"
        data-testid="teammate-steer-send-btn"
        @click="requestSendSteer"
      >
        <Loader2 v-if="sending" :size="13" class="subagent-control__spin" aria-hidden="true" />
        <Send v-else :size="13" aria-hidden="true" />
        <span>
          {{ sending ? tr('teammateControl.sending', 'Sending…') : tr('teammateControl.send', 'Send') }}
        </span>
      </button>
    </div>

    <div
      v-if="feedback"
      class="subagent-control__feedback"
      :class="`is-${feedback.kind}`"
      role="status"
      data-testid="teammate-steer-feedback"
    >
      <CheckCircle2 v-if="feedback.kind === 'success'" :size="13" aria-hidden="true" />
      <AlertCircle v-else :size="13" aria-hidden="true" />
      <span>{{ feedback.text }}</span>
    </div>

    <div v-else-if="syncedPendingCount > 0" class="subagent-control__meta" data-testid="teammate-steer-pending">
      <span>{{ tr('teammateControl.pendingCount', '{count} queued', { count: syncedPendingCount }) }}</span>
      <span class="subagent-control__hint">{{ tr('teammateControl.enterHint', 'Enter 发送 · Shift+Enter 换行') }}</span>
    </div>
  </div>
</template>

<style scoped>
.subagent-control {
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--text-primary);
  box-sizing: border-box;
}
.subagent-control.is-dock {
  padding: 10px;
  border-top: 1px solid var(--border-card);
  background: var(--surface-section);
  border-radius: 0 0 8px 8px;
}
.subagent-control__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.subagent-control__identity {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}
.subagent-control__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--text-muted);
}
.subagent-control__dot.is-running { background: var(--accent-primary); }
.subagent-control__dot.is-paused,
.subagent-control__dot.is-awaiting_approval { background: var(--accent-warning); }
.subagent-control__dot.is-completed { background: var(--accent-success); }
.subagent-control__dot.is-failed { background: var(--accent-danger); }
.subagent-control__name {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.subagent-control__handle {
  font-size: 11px;
  font-family: var(--font-mono);
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.subagent-control__header-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.subagent-control__status-badge {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid var(--border-muted);
  background: var(--surface-section, var(--bg-tertiary));
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}
.subagent-control__status-badge.is-running {
  color: var(--accent-primary);
  border-color: color-mix(in srgb, var(--accent-primary) 28%, var(--border-muted));
  background: color-mix(in srgb, var(--accent-primary) 10%, transparent);
}
.subagent-control__status-badge.is-paused,
.subagent-control__status-badge.is-awaiting_approval {
  color: var(--accent-warning);
  border-color: color-mix(in srgb, var(--accent-warning) 32%, var(--border-muted));
  background: color-mix(in srgb, var(--accent-warning) 12%, transparent);
}
.subagent-control__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.subagent-control__close:hover { background: var(--surface-hover); color: var(--text-primary); }
.subagent-control__task {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.subagent-control__input-wrap {
  display: flex;
  border-radius: 8px;
  border: 1px solid var(--border-input, var(--border-default));
  background: var(--bg-input, var(--surface-raised));
}
.subagent-control__input-wrap:focus-within {
  border-color: var(--accent-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent-primary) 18%, transparent);
}
.subagent-control__textarea {
  width: 100%;
  min-height: 32px;
  max-height: 96px;
  padding: 7px 9px;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.45;
  resize: none;
  outline: none;
  box-sizing: border-box;
}
.subagent-control__actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.subagent-control__actions-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.subagent-control__secondary-btn,
.subagent-control__urgent-btn,
.subagent-control__send-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
.subagent-control__secondary-btn,
.subagent-control__urgent-btn {
  border: 1px solid var(--border-muted);
  background: transparent;
  color: var(--text-secondary);
}
.subagent-control__secondary-btn:hover:not(:disabled),
.subagent-control__urgent-btn:hover:not(:disabled) {
  background: var(--surface-hover);
  color: var(--text-primary);
}
.subagent-control__urgent-btn.is-active {
  color: var(--accent-warning);
  border-color: color-mix(in srgb, var(--accent-warning) 36%, var(--border-muted));
  background: color-mix(in srgb, var(--accent-warning) 10%, transparent);
}
.subagent-control__send-btn {
  border: 0;
  background: var(--accent-primary);
  color: var(--text-on-accent, #fff);
}
.subagent-control__send-btn:disabled,
.subagent-control__secondary-btn:disabled,
.subagent-control__urgent-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.subagent-control__feedback {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  padding: 5px 8px;
  border-radius: 6px;
}
.subagent-control__feedback.is-success {
  color: var(--accent-success);
  background: color-mix(in srgb, var(--accent-success) 10%, transparent);
}
.subagent-control__feedback.is-error {
  color: var(--accent-danger);
  background: color-mix(in srgb, var(--accent-danger) 10%, transparent);
}
.subagent-control__meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 10.5px;
  color: var(--text-muted);
}
.subagent-control__spin {
  animation: subagent-spin 1s linear infinite;
}
@keyframes subagent-spin {
  to { transform: rotate(360deg); }
}
</style>
