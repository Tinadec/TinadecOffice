import i18n from '@/i18n'
import { ApiError, errorCategoryMessage } from '@/lib/apiError'
import { useHostAccess } from '@/lib/hostAccess'
import { readSessionRoster } from '@/lib/sessionRoster'
import { toErrorState } from '@/composables/useErrorState'
import { computed, effectScope, ref, watch, type Ref } from 'vue'
import { revealWorkspace } from '@/composables/useWorkspaceList'
import {
  api,
  createUserToolActionForPath,
  type ApprovalDto,
  type ApprovalPolicySummaryDto,
  type ApprovalRememberRuleInput,
  type ApprovalRuleDto,
  type BatchApprovalDecisionInput,
  type BatchApprovalDecisionResultDto,
  type CreateApprovalRuleInput,
  type EventEnvelope,
  type MessageDto,
  type ModelSettingsDto,
  type OrchestrationSnapshotDto,
  type ProjectDto,
  type RuntimeReadinessReceiptDto,
  type SessionDto,
  type ToolExecutionTimelineItemDto,
  type ToolDescriptorDto,
} from '@/api'
import { basenameFromPath } from '@/format'
import { getDispatchPref } from '@/lib/dispatchPref'
import {
  attachFiles,
  attachmentsForSend,
  flushStagedAttachments,
  pendingAttachmentCount,
  pendingAttachments,
  settleSentAttachments,
  type AttachableFile,
} from '@/lib/pendingAttachments'
import { followSession, subscribeToSessionEvents, suspendFollowingSession } from '@/lib/sessionEventBus'
import { isAbortError } from '@/lib/isAbortError'
import { interfaceLocale } from '@/lib/interfaceLocale'
import { useAgentActivity } from '@/composables/useAgentActivity'
import { useConversationFeed } from '@/composables/useConversationFeed'
import { projectRunReply } from '@/lib/runReply'
import { isConnectionLevelError, setErrorRecoveryHandlers, useNotifications } from '@/composables/useNotifications'
import type { PermissionLevel } from '@/types/mode'
// generated client is canonical; api.ts stays as compat alias (see bottom of api.ts)
import type { ComposerSubmitOptions, DispatchMode, MeetingModelOverrideDto, SessionSettingsUpdate, SpaceOptionsDto } from '@/api'
import { applyComposerSettings, copyComposerSettings, copySpaceOptions, newComposerSettings, resolveModeDefaultSpaceOptions, type ComposerSettings, type ModeRuntimePolicyLike } from '@/lib/composerSettings'
import { userToolActionIdempotencyKey, userToolActionToApproval } from '@/userToolAction'
import { createRunStream, type RunStreamHandle } from '@/lib/runStream'
import { generatedApi } from '@/generated/client'
import { useRunStore } from '@/stores/run'
import { registerProjectStorage, projectStorageId, setSelectedStorage, selectedStorage, selectedStorageId, selectionIdentity, selectionKey, scopedApi } from '@/lib/storageScope'
import { endpointScopedApi, currentEndpointScope } from '@/lib/endpointScope'
import type { SessionTransferDto } from '@/settings/storage'
import type { TaskHandle } from '@/composables/useNotifications'
import { folderIdentity, type WorkspaceDefinition, type WorkspaceFileGrant, type WorkspaceInput, type WorkspaceLoadState, type WorkspaceRoot } from '@/lib/workspaces'

// ---------------------------------------------------------------------------
// HomeController — the single domain controller for the Home page.
//
// Module-level singleton that owns ALL Home data/state, so every Home card
// (nav, chat, git, approval, ...) reads the same sources and shares one SSE
// connection. This is the direct migration of HomePage.vue's script logic.
// ---------------------------------------------------------------------------

const t = i18n.global.t
const projects = ref<ProjectDto[]>([])
const workspaceEditor = ref<{ open: boolean; projectKey: string | null }>({ open: false, projectKey: null })
const workspaceLoadStates = ref<Record<string, WorkspaceLoadState>>({})
const sessions = ref<SessionDto[]>([])
const sessionTransfers = ref<Record<string, SessionTransferDto>>({})
type SessionView = 'flat' | 'space'
const viewMode = ref<SessionView>('flat')
const visibleSessions = computed(() => sessions.value.filter(s => (s.view_mode ?? 'flat') === viewMode.value))
const lastSessionByView: Record<SessionView, string | null> = { flat: null, space: null }
const messages = ref<MessageDto[]>([])
const approvals = ref<ApprovalDto[]>([])
const approvalRules = ref<ApprovalRuleDto[]>([])
const approvalPolicy = ref<ApprovalPolicySummaryDto | null>(null)
const events = ref<EventEnvelope[]>([])
const readiness = ref<RuntimeReadinessReceiptDto | null>(null)
const modelSettings = ref<ModelSettingsDto | null>(null)
const orchestration = ref<OrchestrationSnapshotDto | null>(null)
const toolExecutions = ref<ToolExecutionTimelineItemDto[]>([])

const selectedProjectId = ref<string | null>(null)
const selectedSessionId = ref<string | null>(null)
const pendingSessionId = ref<string | null>(null)
const draft = ref('')
const modelBaseUrl = ref('https://api.openai.com/v1')
// 空串 = 未解析。硬编码兜底值会在 readiness 回执缺 model_route 时冒充真实模型名，
// 让「没配好模型」看起来像「配好了」。UI 在空值时显示「未配置」。
const modelName = ref('')
const modelApiKey = ref('')
const shellCommand = ref('npm test')
const busy = ref(false)
// loadInitial owns the first roster read. The selectedProjectId watcher must not
// start a second read and abort that first one before the initial load can finish.
let suppressProjectSessionsReload = false
// 模式身份只剩「已发布的 ModeVersion」：六值 agent_mode 词表已从契约删除，
// 因此不再有本地存储的"当前模式"——选择跟着会话走（session.mode_version_id）。
const newSessionSettings = ref<Record<SessionView, ComposerSettings>>({ flat: newComposerSettings('flat'), space: newComposerSettings('space') })
const settingsWrites = new Map<string, Promise<boolean>>()
const settingsPending = ref<Record<string, number>>({})
const settingsErrors = ref<Record<string, string | null>>({})
/**
 * The session's runs. `trigger_message_id` and the timestamps are what pair a run with the
 * user message that started it in the flat feed; rows added on admission know only id and
 * status until the next run-list read fills the rest.
 */
type SessionRun = { id: string; status: string; trigger_message_id?: string | null; created_at?: string | null; updated_at?: string | null }
const runs = ref<SessionRun[]>([])
/**
 * Messages waiting in the session's queue. `interactionId` is set when Core holds the message
 * (queued delivery never runs beside an unfinished run); the card then leaves when Core admits,
 * rejects or dequeues it, and acting on it takes it out of Core's queue first.
 */
const queuedMessages = ref<Array<{ id: string; content: string; interactionId?: string; permission_mode?: PermissionLevel; mode_version_id?: string | null; meeting_model_override?: MeetingModelOverrideDto | null; clear_meeting_model_override?: boolean; space_options?: SpaceOptionsDto | null; attachment_ids?: string[] }>>([])
const runStreams = new Map<string, RunStreamHandle>()
let runStreamsSuspended = false
const runText = new Map<string, string>()
// 运行指示（问题 3 修复）：是否有活跃的 run 流。runStreams 是非响应式 Map，computed
// 无法追踪，故用显式 ref 并在每次 set/delete/clear 后 syncWorking()。用流数量而非
// activeRuns.length：activeRuns 含 lane_waiting/gate_review 等长驻态，会让指示永久
// 亮起；流随 done/error 的 disconnect+delete 天然归零。
const working = ref(false)
// 最近一次 run stream 活动时间（ack/delta/heartbeat 等任意 chunk）：供 UI 区分
// 「链路活着但暂无输出」与「链路已断」。
const lastStreamActivityAt = ref<number | null>(null)
function syncWorking() { working.value = runStreams.size > 0 }

const currentProject = computed(() => projects.value.find((p) => p.id === selectedProjectId.value && (!p.storage_id || p.storage_id === selectedStorage.value)) ?? null)
// 活动运行 = 非终态且不驻留人工决策（对齐 Core CountActiveRunsAsync 的口径，
// 词表以共享 12 态为准，不再使用自造的 running/ready/pending/queued）。
const activeRuns = computed(() => runs.value.filter((r) => !['completed', 'failed', 'cancelled', 'awaiting_user'].includes(r.status)))
const currentSession = computed(() => sessions.value.find((s) => s.id === selectedSessionId.value && (!s.storage_id || s.storage_id === selectedStorage.value)) ?? null)
function settingsFor(session: SessionDto | null, view: SessionView): ComposerSettings {
  return session ? {
    mode_version_id: session.mode_version_id ?? null,
    permission_mode: (session.permission_mode ?? 'default') as PermissionLevel,
    meeting_model_override: session.meeting_model_override ?? null,
    space_options: session.space_options ?? null,
  } : newSessionSettings.value[view]
}
const composerSettings = computed(() => settingsFor(currentSession.value, viewMode.value))
const currentPermission = computed(() => composerSettings.value.permission_mode)
const settingsKey = computed(() => `${selectedStorage.value}::${selectedSessionId.value ?? `draft:${viewMode.value}`}`)
const settingsSaving = computed(() => (settingsPending.value[settingsKey.value] ?? 0) > 0)
const settingsError = computed(() => settingsErrors.value[settingsKey.value] ?? null)

function sessionWriteKey(sessionId: string, storageId = selectedStorageId()) { return `${storageId}::${selectionIdentity(sessionId).id}` }
function sessionInScope(session: SessionDto, sessionId: string, storageId: string) { return session.id === sessionId && (!session.storage_id || session.storage_id === storageId) }
function acceptSessionReceipt(updated: SessionDto, storageId: string) {
  sessions.value = sessions.value.map(session => !sessionInScope(session, updated.id, storageId) || updated.settings_revision < session.settings_revision
    ? session : { ...session, ...updated })
}

async function saveSessionTitle(sessionId: string, title: string): Promise<void> {
  const identity = selectionIdentity(sessionId)
  const storageId = identity.storageId ?? selectedStorageId()
  const key = sessionWriteKey(identity.id, storageId)
  const boundApi = scopedApi(api, () => storageId)
  const previous = settingsWrites.get(key)
  const request = (async () => {
    if (previous) await previous
    acceptSessionReceipt(await boundApi.updateSessionTitle(identity.id, title), storageId)
  })()
  // A naming failure does not invalidate the task's chosen runtime settings.
  const settled = request.then(() => true, () => true)
  settingsWrites.set(key, settled)
  try { await request } finally { if (settingsWrites.get(key) === settled) settingsWrites.delete(key) }
}

/** Serial writes keep rapid selections ordered; revisions protect against other windows. */
async function updateComposerSettings(patch: SessionSettingsUpdate): Promise<boolean> {
  const sessionId = selectedSessionId.value
  const storageId = selectedStorageId()
  const boundApi = scopedApi(api, () => storageId)
  const view = viewMode.value
  const key = `${storageId}::${sessionId ?? `draft:${view}`}`
  const frozenPatch: SessionSettingsUpdate = {
    ...patch,
    ...(patch.space_options ? { space_options: copySpaceOptions(patch.space_options) } : {}),
    ...(patch.meeting_model_override ? { meeting_model_override: { ...patch.meeting_model_override } } : {}),
  }
  settingsErrors.value = { ...settingsErrors.value, [key]: null }
  if (!sessionId) {
    newSessionSettings.value = { ...newSessionSettings.value, [view]: applyComposerSettings(newSessionSettings.value[view], frozenPatch) }
    return true
  }
  settingsPending.value = { ...settingsPending.value, [key]: (settingsPending.value[key] ?? 0) + 1 }
  const previous = settingsWrites.get(key)
  const writing = (async () => {
    if (previous) await previous
    try {
      const session = sessions.value.find(s => sessionInScope(s, sessionId, storageId))
      sessionListRead++
      sessionListAbort?.abort()
      const updated = await boundApi.updateSessionSettings(sessionId, { ...frozenPatch, expected_settings_revision: session?.settings_revision ?? 0 })
      acceptSessionReceipt(updated, storageId)
      settingsErrors.value = { ...settingsErrors.value, [key]: null }
      return true
    } catch (error) {
      settingsErrors.value = { ...settingsErrors.value, [key]: error instanceof Error ? error.message : String(error) }
      if ((error as { code?: string }).code === 'session_settings_conflict') {
        try {
          const latest = (await boundApi.listSessions()).find(s => sessionInScope(s, sessionId, storageId))
          if (latest) sessions.value = sessions.value.map(s => sessionInScope(s, sessionId, storageId) ? latest : s)
        } catch { /* Preserve the original actionable save error. */ }
      }
      return false
    } finally {
      settingsPending.value = { ...settingsPending.value, [key]: Math.max(0, (settingsPending.value[key] ?? 1) - 1) }
    }
  })()
  settingsWrites.set(key, writing)
  const result = await writing
  if (settingsWrites.get(key) === writing) settingsWrites.delete(key)
  return result
}

let composerSessionCreation: { view: SessionView; projectId: string | null; storageId: string; promise: Promise<string> } | null = null
/** Attachments can create a draft session before the first message without losing its settings. */
async function ensureComposerSession(): Promise<string> {
  if (selectedSessionId.value) return selectedSessionId.value
  const view = viewMode.value
  const projectId = selectedProjectId.value
  const storageId = selectedStorageId()
  const boundApi = scopedApi(api, () => storageId)
  if (composerSessionCreation?.view === view && composerSessionCreation.projectId === projectId && composerSessionCreation.storageId === storageId) return composerSessionCreation.promise
  const settings = copyComposerSettings(composerSettings.value)
  const key = `${storageId}::draft:${view}`
  settingsPending.value = { ...settingsPending.value, [key]: (settingsPending.value[key] ?? 0) + 1 }
  const promise = (async () => {
    sessionListRead++
    sessionListAbort?.abort()
    const session = await boundApi.createSession(projectId, t('chat.title'), settings.mode_version_id, view, settings)
    sessions.value = [session, ...sessions.value.filter(s => !sessionInScope(s, session.id, storageId))]
    if (viewMode.value === view && selectedProjectId.value === projectId && selectedStorageId() === storageId && !selectedSessionId.value) {
      selectedSessionId.value = session.id
      pendingSessionId.value = session.id
      newSessionSettings.value = { ...newSessionSettings.value, [view]: newComposerSettings(view) }
    }
    return session.id
  })()
  composerSessionCreation = { view, projectId, storageId, promise }
  try { return await promise } finally {
    settingsPending.value = { ...settingsPending.value, [key]: Math.max(0, (settingsPending.value[key] ?? 1) - 1) }
    if (composerSessionCreation?.promise === promise) composerSessionCreation = null
  }
}
const recentEvents = computed(() => events.value.slice(-8).reverse())

const sessionIdRef = computed(() => currentSession.value?.id ?? null)
const {
  activity: agentActivity,
  toolCalls: agentToolCalls,
  thinkingSteps: agentThinkingSteps,
  turnActivities: agentTurnActivities,
  agentStates: agentStatesMap,
  progressEvents: agentProgressEvents,
} = useAgentActivity(sessionIdRef, orchestration)

// The flat conversation feed's event-sourced model, on the window's one session stream.
// Window lifetime, like the controller itself; a detached scope keeps its watchers owned.
const conversationFeed = effectScope(true).run(() => useConversationFeed(sessionIdRef))!

const { notify, dismissByKey } = useNotifications()

function generateTitle(content: string, attachmentNames: readonly string[] = []): string {
  const trimmed = content.trim()
  if (!trimmed) return attachmentNames[0] ?? t('home.newChat')
  const firstLine = trimmed.split('\n')[0]
  if (firstLine.length <= 50) return firstLine
  return firstLine.substring(0, 47) + '...'
}

function newId(): string {
  return (globalThis.crypto as Crypto | undefined)?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

/**
 * Runs one user action under the shared busy latch. `accept` closes the latch before the
 * action ends: a send is finished — as far as the composer is concerned — the moment Core
 * takes the message, and the bookkeeping after that point (title, transcript re-read) must
 * not keep the send button spinning. A run can stay open for minutes, so tying the latch to
 * the whole action made "still sending" and "working on the answer" look identical.
 */
async function run(label: string, action: (accept: () => void) => Promise<void>) {
  busy.value = true
  let accepted = false
  const accept = () => { if (accepted) return; accepted = true; busy.value = false }
  try {
    await action(accept)
  } catch (err) {
    notify.error(err, { title: t('home.actionFailed', { action: label }) })
  } finally {
    accept()
  }
}

let initialRead = 0
let contextRestored = false
async function loadInitial() {
  const read = ++initialRead
  busy.value = true
  const failure = (reason: unknown, key: string, title: string) => {
    if (read !== initialRead || isAbortError(reason)) return
    if (isConnectionLevelError(reason) || !canAccessBackend.value) {
      dismissByKey(key)
      return // The unified backend-connection island capsule owns recovery; suppress duplicate cards.
    }
    const error = toErrorState(reason, t('home.loadFailed'))
    notify.error({
      key,
      category: 'general',
      title,
      message: error.message,
      details: [error.details, error.traceId ? 'trace_id: ' + error.traceId : ''].filter(Boolean).join('\n'),
      action: { label: t('common.retry'), run: () => loadInitial() },
    })
  }
  try {
    await Promise.allSettled([
      api.listProjects().then(async projectList => {
        if (read !== initialRead) return
        projects.value = projectList
        const restoring = !contextRestored
        if (restoring) suppressProjectSessionsReload = true
        try {
          if (restoring) {
            const saved = localStorage.getItem('tinadec.workspace.context.v1')
            const restored = projectList.find(project => selectionKey(project) === saved)
            setSelectedStorage(restored?.storage_id ?? 'user')
            selectedProjectId.value = restored?.id ?? null
            contextRestored = true
          }
          await loadSessions()
        } finally { if (restoring) suppressProjectSessionsReload = false }
        if (read === initialRead) dismissByKey('home-load')
      }).catch(reason => failure(reason, 'home-load', t('home.workspacesLoadFailed'))),
      api.readiness().then(receipt => {
        if (read !== initialRead) return
        readiness.value = receipt
        const items = (receipt as { items?: Array<{ id: string; data?: { model?: string; base_url?: string } }> }).items ?? []
        const route = items.find(item => item.id === 'model_route')?.data
        if (route?.model) modelName.value = route.model
        if (route?.base_url) modelBaseUrl.value = route.base_url
        dismissByKey('home-readiness')
      }).catch(reason => failure(reason, 'home-readiness', t('home.readinessLoadFailed'))),
    ])
  } finally { if (read === initialRead) busy.value = false }
}

let sessionListRead = 0
let sessionListAbort: AbortController | null = null
const workspaceRetryAborts = new Map<string, AbortController>()

async function loadSessions() {
  // Unfiltered listing covers both project-bound sessions and free conversations
  // (sessions without a project), so the sidebar stays correct with zero projects.
  const read = ++sessionListRead
  for (const retry of workspaceRetryAborts.values()) retry.abort()
  workspaceRetryAborts.clear()
  sessionListAbort?.abort()
  const loadAbort = new AbortController()
  sessionListAbort = loadAbort
  try {
    const scopes = [{ storageId: 'user', projectId: undefined as string | undefined, key: 'user::free' },
      ...projects.value.map(project => ({ storageId: project.storage_id ?? projectStorageId(project.id), projectId: project.id, key: selectionKey(project) }))]
    workspaceLoadStates.value = Object.fromEntries(scopes.map(scope => [scope.key, { status: 'loading' as const }]))
    const result = await readSessionRoster({
      sources: scopes, previous: sessions.value, signal: loadAbort.signal,
      read: (scope, signal) => api.listSessions(scope.projectId, signal, scope.storageId),
    })
    if (read !== sessionListRead || loadAbort.signal.aborted) return
    const states: Record<string, WorkspaceLoadState> = Object.fromEntries(scopes.map(scope => [scope.key, { status: 'ready' as const }]))
    for (const failure of result.failures) states[failure.source.key!] = { status: 'error', message: failure.error.message, error: failure.error }
    sessions.value = result.rows
    workspaceLoadStates.value = states
    if (!selectedProjectId.value) {
      if (selectedSessionId.value && !visibleSessions.value.find((s) => s.id === selectedSessionId.value)) {
        selectedSessionId.value = null
      }
      return
    }
    const projectSessions = visibleSessions.value.filter((s) => (s.project_id ?? null) === selectedProjectId.value && (!s.storage_id || s.storage_id === selectedStorageId()))
    if (!projectSessions.find((s) => s.id === selectedSessionId.value)) {
      selectedSessionId.value = null
    }
  } catch (error) {
    if (!isAbortError(error)) throw error
  } finally {
    if (sessionListAbort === loadAbort) sessionListAbort = null
  }
}

/**
 * Removes a registered workspace from the host registry. This is the only action that
 * works when the recorded source folder no longer exists: archive/trash need the scope's
 * database, while unregister is a host-level operation. Stored data and sources are kept.
 */
async function unregisterWorkspace(projectKey: string) {
  const project = projects.value.find(row => selectionKey(row) === projectKey)
  if (!project) return
  const storageId = project.storage_id ?? projectStorageId(project.id)
  if (!storageId || storageId === 'user') return
  await run(t('home.action.unregisterWorkspace'), async () => {
    if (!window.tinadec?.storageAction) throw new Error(t('home.unregisterNeedsHost'))
    await window.tinadec.storageAction(storageId, 'unregister')
    if (selectedStorageId() === storageId) setSelectedStorage('user')
    revealWorkspace('user::free')
    await refreshProjectsAndSessions()
  })
}

/**
 * One place where a server-classified error becomes something a person can click. Registered
 * once at controller setup; the notification layer looks these up by the action kind the server
 * named, so no call site has to re-implement recovery.
 */
function installErrorRecovery(): void {
  setErrorRecoveryHandlers({
    // Retry refreshes the roster the failing request belonged to; reload is the same
    // read-only refresh, so both land in one implementation.
    retry: async error => {
      if (error?.code?.startsWith('host_') || error?.code === 'desktop_host_required') {
        const status = await window.tinadec.retryHostConnection()
        if (status.state === 'ready') await loadInitial()
      } else await refreshProjectsAndSessions()
    },
    reload: () => refreshProjectsAndSessions(),
    unregister_workspace: async (storageId?: string) => {
      const project = projects.value.find(row => (row.storage_id ?? projectStorageId(row.id)) === storageId)
      if (!project) return
      const approved = await useNotifications().confirm({ title: t('home.unregisterTitle'), message: t('home.unregisterMessage'), confirmLabel: t('home.unregisterConfirm'), destructive: true })
      if (approved) await unregisterWorkspace(selectionKey(project))
    },
  })
}

async function retryWorkspace(key: string) {
  const project = projects.value.find(row => selectionKey(row) === key)
  if (!project && key !== 'user::free') return
  const storage = project?.storage_id ?? (project ? projectStorageId(project.id) : 'user')
  const read = sessionListRead
  workspaceRetryAborts.get(key)?.abort()
  const retry = new AbortController()
  workspaceRetryAborts.set(key, retry)
  workspaceLoadStates.value = { ...workspaceLoadStates.value, [key]: { status: 'loading' } }
  try {
    const rows = await api.listSessions(project?.id, retry.signal, storage)
    let recovered: ProjectDto | null = null
    if (project?.availability === 'error') {
      const lists = await Promise.all(['active', 'archived', 'trashed'].map(lifecycleStatus => api.listProjects({ storageId: storage, signal: retry.signal, lifecycleStatus: lifecycleStatus as 'active' | 'archived' | 'trashed' })))
      recovered = lists.flat().find(row => selectionKey(row) === key && row.availability !== 'error' && row.lifecycle_status != null) ?? null
      if (!recovered) {
        const unavailable = lists.flat().find(row => selectionKey(row) === key && row.availability === 'error') ?? project
        throw new ApiError(unavailable.availability_error ?? t('home.workspaceStillUnreadable'), 409, { ...unavailable, code: unavailable.availability_code ?? 'storage_scope_unavailable' }, { storageId: storage })
      }
    }
    if (read !== sessionListRead || retry.signal.aborted) return
    if (recovered && recovered.lifecycle_status !== 'active') {
      projects.value = projects.value.filter(row => selectionKey(row) !== key)
      sessions.value = sessions.value.filter(row => (row.storage_id ?? 'user') !== storage || row.project_id !== project!.id)
      if (selectedStorageId() === storage && selectedProjectId.value === project!.id) startNewConversation(null)
      const states = { ...workspaceLoadStates.value }; delete states[key]; workspaceLoadStates.value = states
      return
    }
    if (recovered) projects.value = projects.value.map(row => selectionKey(row) === key ? recovered! : row)
    sessions.value = [...sessions.value.filter(row => (row.storage_id ?? 'user') !== storage || (row.project_id ?? null) !== (project?.id ?? null)), ...rows]
    workspaceLoadStates.value = { ...workspaceLoadStates.value, [key]: { status: 'ready' } }
  } catch (reason) {
    if (!retry.signal.aborted && read === sessionListRead && !isAbortError(reason)) {
      const error = toErrorState(reason, t('home.workspaceReadFailed'))
      workspaceLoadStates.value = { ...workspaceLoadStates.value, [key]: { status: 'error', message: error.message, error } }
    }
  } finally { if (workspaceRetryAborts.get(key) === retry) workspaceRetryAborts.delete(key) }
}

let sessionRead = 0
let sessionLoadAbort: AbortController | null = null
/**
 * True from a session switch until that session's transcript has loaded, when the switch
 * left nothing to show. The flat feed shows a skeleton instead of flashing the welcome
 * screen (and bouncing the composer to the centre and back) for a session that has history.
 */
const transcriptLoading = ref(false)

async function loadMessagesAndApprovals() {
  const read = sessionRead + 1
  try {
    await readMessagesAndApprovals()
  } finally {
    // Only the newest read may end the loading state; an older one finishing late must not.
    if (sessionRead === read) transcriptLoading.value = false
  }
}

async function readMessagesAndApprovals() {
  const read = ++sessionRead
  sessionLoadAbort?.abort()
  const loadAbort = new AbortController()
  sessionLoadAbort = loadAbort
  const { signal } = loadAbort
  const session = selectedSessionId.value
  const storage = selectedStorageId()
  if (!canAccessBackend.value) { sessionLoadAbort = null; return }
  if (!selectedSessionId.value) {
    sessionLoadAbort = null
    messages.value = []
    approvals.value = []
    approvalRules.value = []
    orchestration.value = null
    toolExecutions.value = []
    runs.value = []
    return
  }
  const loaded = await Promise.all([
    api.listMessages(session!, signal),
    api.listApprovals(session!, undefined, signal),
    api.listApprovalRules(session!, signal).catch(() => [] as ApprovalRuleDto[]),
    api.getOrchestrationSnapshot(session!, signal),
    // No limit: the tool stats and timeline panels count the whole session. Core ignored
    // `limit` until it gained run/limit filtering; passing 12 now would cap their totals.
    api.listToolExecutions(session!, {}, signal),
    // An unavailable roster is not an empty roster: keep suspended stream cursors.
    api.listRuns(session!, signal),
  ]).catch((error) => {
    if (isAbortError(error) || session !== selectedSessionId.value || storage !== selectedStorageId() || read !== sessionRead) return null
    throw error
  }).finally(() => { if (sessionLoadAbort === loadAbort) sessionLoadAbort = null })
  if (!loaded) return
  const [messageList, approvalList, ruleList, orchestrationSnapshot, toolTimeline, runList] = loaded
  if (session !== selectedSessionId.value || storage !== selectedStorageId() || read !== sessionRead) return
  // Keep optimistic pending sends until the backend echoes them: the
  // session-select reload races the first POST (new session has no messages
  // yet), and wiping the optimistic append bounces the composer back to the
  // hero position mid-dock instead of one immersive sink.
  const pendingEcho = messages.value.filter(
    (m) => m.id.startsWith('pending-') && !messageList.some((b) => b.role === 'user' && b.content === m.content),
  )
  messages.value = pendingEcho.length ? [...messageList, ...pendingEcho] : messageList
  approvals.value = approvalList
  approvalRules.value = ruleList
  orchestration.value = orchestrationSnapshot
  toolExecutions.value = toolTimeline
  runs.value = (Array.isArray(runList) ? runList : []).map((r) => ({
    id: String(r.id),
    status: String(r.status ?? ''),
    trigger_message_id: r.trigger_message_id ?? null,
    created_at: r.created_at ?? null,
    updated_at: r.updated_at ?? null,
  }))
  // Keep Pinia's run list in step with what Home fetched: WorkbenchPage and the composer's
  // run picker read runStore.runs, and runStore.fetchRuns only ever ran from WorkbenchPage,
  // which has no entry point — so those readers stayed empty on Home. The list carries
  // session_id, which WorkbenchPage.control depends on. (This used to feed ChatHeader's run
  // pills; those are gone — status lives in the conversation flow — but the store sync is
  // still what the remaining readers need.) HomeController is a module singleton that may be
  // evaluated before Pinia is installed, hence the lazy lookup and the fallback.
  try {
    useRunStore().runs = (Array.isArray(runList) ? runList : []) as never
  } catch { /* Pinia not installed yet: readers fall back to empty, chat still works */ }
  attachActiveRuns()
  if (sessionLoadAbort === loadAbort) sessionLoadAbort = null
}


function attachRun(runId: string) {
  if (!canAccessBackend.value) return
  const endpoint = currentEndpointScope()
  const existing = runStreams.get(runId)
  if (existing) {
    if (existing.status.value === 'closed' || existing.status.value === 'error') existing.connect(existing.lastSeq.value)
    return
  }
  const session = selectedSessionId.value
  const storage = selectedStorageId()
  const handle = createRunStream({
    storageId: storage,
    runId,
    endpoint,
    onActivity: (chunk) => {
      if (session !== selectedSessionId.value || storage !== selectedStorageId()) return
      // 活性信号：任意去重后的 chunk（含 ack/heartbeat）都刷新活动时间，供 UI 区分
      // 「链路活着但暂无输出」与「链路已断」。
      lastStreamActivityAt.value = Date.now()
      // ack 是「智能体已接收」的最早信号：乐观把该 run 置为 planning 并同步进 store，
      // 让 ChatHeader 的 pill 立即出现，而不必等首个 delta 或 done。
      if (chunk.kind === 'ack') {
        runs.value = runs.value.some((r) => r.id === runId)
          ? runs.value.map((r) => (r.id === runId ? { ...r, status: 'planning' } : r))
          : [...runs.value, { id: runId, status: 'planning' }]
        try { useRunStore().runs = runs.value as never } catch { /* Pinia 未就绪 */ }
      }
    },
    onChunk: (chunk) => {
      if (session !== selectedSessionId.value || storage !== selectedStorageId()) return
      const reply = projectRunReply(runText.get(runId) ?? '', chunk)
      if (reply !== null) {
        runText.set(runId, reply)
        streamingText.value = new Map(streamingText.value).set(runId, reply)
        return
      }
      if (chunk.kind === 'done' || chunk.kind === 'error') {
        if (chunk.kind === 'error') {
          const payload = chunk.payload as Record<string, unknown>
          const message = errorCategoryMessage(payload.error_category) ?? payload.safe_error_message ?? payload.message ?? payload.error_category
          invokeError.value = typeof message === 'string' ? message : t('activity.runFailed')
        }
        void loadMessagesAndApprovals().catch(error => { if (!isAbortError(error)) notify.error(error, { title: t('home.sessionLoadFailed') }) })
        runStreams.get(runId)?.disconnect()
        runStreams.delete(runId)
        syncWorking()
      }
    },
    onError: (error) => {
      if (!navigator.onLine) invokeError.value = t('home.sendError.offline')
      else if (error.message) invokeError.value = error.message
    },
  })
  runStreams.set(runId, handle)
  syncWorking()
  handle.connect()
}

function attachActiveRuns() {
  if (!selectedSessionId.value || !canAccessBackend.value) return
  if (runStreamsSuspended) {
    const active = new Set(activeRuns.value.map(run => run.id))
    for (const [id, stream] of runStreams) if (!active.has(id)) {
      stream.disconnect(); runStreams.delete(id); runText.delete(id)
      const text = new Map(streamingText.value); text.delete(id); streamingText.value = text
    }
  }
  for (const run of activeRuns.value) attachRun(run.id)
  runStreamsSuspended = false; syncWorking()
}

function openProject() { workspaceEditor.value = { open: true, projectKey: null } }
function editWorkspace(projectKey: string) { workspaceEditor.value = { open: true, projectKey } }
let explicitSelectionVersion = 0
function startNewConversation(projectKey: string | null) {
  explicitSelectionVersion++
  const identity = projectKey ? selectionIdentity(projectKey) : null
  sessionRead++; sessionLoadAbort?.abort()
  setSelectedStorage(identity?.storageId ?? projectStorageId(identity?.id))
  selectedProjectId.value = identity?.id ?? null
  selectedSessionId.value = null; pendingSessionId.value = null
  draft.value = ''; messages.value = []; invokeError.value = null
  const project = currentProject.value
  try { localStorage.setItem('tinadec.workspace.context.v1', project ? selectionKey(project) : 'user::free') } catch { /* State is optional. */ }
}
async function completeWorkspace(input: WorkspaceInput, projectKey: string | null, hash?: string, anchor?: string) {
  let definition: WorkspaceDefinition
  if (projectKey) {
    const identity = selectionIdentity(projectKey)
    const existing = projects.value.find(project => selectionKey(project) === projectKey)
    const payload: WorkspaceInput = { ...input, files: input.files ?? existing?.files ?? [] }
    definition = await api.saveWorkspace(identity.storageId ?? projectStorageId(identity.id), payload, hash!)
    projects.value = projects.value.map(project => selectionKey(project) === projectKey ? { ...project, ...definition, path: definition.roots.find(root => root.id === definition.primary_root_id)!.path, configuration_hash: definition.content_hash } : project)
  } else {
    const path = anchor ?? input.roots.find(root => root.id === input.primary_root_id)!.path
    const scope = await api.openStorageScope({ project_path: path, ...input })
    if (!scope.project_id || !scope.workspace) throw new Error(t('home.workspaceIdentityMissing'))
    definition = scope.workspace
    registerProjectStorage(scope.project_id, scope.storage_id)
    const project: ProjectDto = { id: scope.project_id, storage_id: scope.storage_id, ...definition, path: definition.roots.find(root => root.id === definition.primary_root_id)!.path,
      configuration_hash: definition.content_hash, storage_root: scope.storage_root, external: scope.external, created_at: new Date().toISOString() }
    projects.value = [project, ...projects.value.filter(item => selectionKey(item) !== selectionKey(project))]
    startNewConversation(selectionKey(project))
    revealWorkspace(selectionKey(project))
    void loadSessions()
  }
  workspaceEditor.value = { open: false, projectKey: null }
}

// ---------------------------------------------------------------------------
// Workspace source folders (the Workspace card)
//
// A source folder *is* the authorization unit: `project.toml`'s `workspace.roots[]`.
// Every action here rewrites that one file through `api.saveWorkspace`, which also
// republishes the host grant and refreshes the projection — there is no extra Core
// endpoint. The directory set is frozen when a run is admitted, so an edit here only
// applies to the next run; nothing already running is re-pointed.
// ---------------------------------------------------------------------------

/** Same ceiling the workspace dialog enforces, so both entry points agree. */
const MAX_WORKSPACE_ROOTS = 32
const MAX_WORKSPACE_FILES = 64

/**
 * The shape the host bridge returns, derived from its own declaration so the card and the
 * controller cannot drift from `env.d.ts`.
 */
type WorkspaceFileImportResult = Awaited<ReturnType<Window['tinadec']['importWorkspaceFiles']>>

/** The workspace the card acts on, or null when no project is selected. */
function workspaceRootsTarget() {
  const project = currentProject.value
  if (!project) return null
  return {
    key: selectionKey(project),
    storageId: project.storage_id ?? projectStorageId(project.id),
    roots: project.roots ?? [],
    files: project.files ?? [],
    primaryId: project.primary_root_id ?? null,
    name: project.name,
    icon: project.icon ?? 'folder',
    color: project.color ?? 'default',
    hash: project.configuration_hash ?? null,
  }
}

/**
 * Every refusal goes through the shared latch so the person gets the same notification a
 * failed write produces; a bare rejection would leave the card silent about why nothing moved.
 */
async function refuseWorkspaceRoots(message: string) {
  await run(t('workspaceRoots.title'), async () => { throw new Error(message) })
}

/**
 * Writes one root list. `hash` is required by Core's If-Match, and a project row read
 * before its workspace file existed has none, so an absent hash is filled by one read
 * rather than by sending an empty If-Match (which Core answers 428).
 */
async function saveWorkspaceRoots(target: NonNullable<ReturnType<typeof workspaceRootsTarget>>, roots: WorkspaceRoot[], primaryRootId: string) {
  // An empty string is as absent as null here: Core answers 428 for a blank If-Match.
  const hash = target.hash || (await api.readWorkspace(target.storageId)).content_hash
  const input: WorkspaceInput = { name: target.name, roots, files: target.files, primary_root_id: primaryRootId, icon: target.icon, color: target.color }
  const definition = await api.saveWorkspace(target.storageId, input, hash)
  projects.value = projects.value.map(project => selectionKey(project) === target.key
    ? { ...project, ...definition, path: definition.roots.find(root => root.id === definition.primary_root_id)?.path ?? project.path, configuration_hash: definition.content_hash }
    : project)
}

async function saveWorkspaceFiles(target: NonNullable<ReturnType<typeof workspaceRootsTarget>>, files: WorkspaceFileGrant[]) {
  const hash = target.hash || (await api.readWorkspace(target.storageId)).content_hash
  const input: WorkspaceInput = { name: target.name, roots: target.roots, files, primary_root_id: target.primaryId ?? target.roots[0]?.id ?? '', icon: target.icon, color: target.color }
  const definition = await api.saveWorkspace(target.storageId, input, hash)
  projects.value = projects.value.map(project => selectionKey(project) === target.key
    ? { ...project, ...definition, path: definition.roots.find(root => root.id === definition.primary_root_id)?.path ?? project.path, configuration_hash: definition.content_hash }
    : project)
}

/**
 * The shared write path for every folder action. The guards are here rather than in each
 * caller so no entry point can leave the workspace in a state the dialog would refuse:
 * one folder minimum, no duplicate folder, no more than {@link MAX_WORKSPACE_ROOTS}.
 * The primary root falls back to the first remaining folder when it is gone.
 */
async function applyWorkspaceRoots(next: WorkspaceRoot[], primaryId?: string | null) {
  const target = workspaceRootsTarget()
  if (!target) { await refuseWorkspaceRoots(t('workspaceRoots.noWorkspaceBody')); return }
  const seen = new Set<string>()
  for (const root of next) {
    const identity = folderIdentity(root.path)
    if (seen.has(identity)) { await refuseWorkspaceRoots(t('workspaceRoots.duplicate', { path: root.path })); return }
    seen.add(identity)
  }
  if (!next.length) { await refuseWorkspaceRoots(t('workspaceRoots.removeBlockedLast')); return }
  if (next.length > MAX_WORKSPACE_ROOTS) { await refuseWorkspaceRoots(t('workspaceRoots.tooMany', { max: MAX_WORKSPACE_ROOTS })); return }
  const requested = primaryId ?? target.primaryId
  const primary = next.find(root => root.id === requested)?.id ?? next[0]!.id
  await run(t('workspaceRoots.title'), async () => { await saveWorkspaceRoots(target, next, primary) })
}

/** Replace the whole root list of the selected workspace. */
async function updateWorkspaceRoots(next: WorkspaceRoot[]) {
  await applyWorkspaceRoots(next)
}

/** Append folders picked by the person. A folder already in the list is refused, not merged. */
async function addWorkspaceFolderPaths(paths: string[]) {
  const target = workspaceRootsTarget()
  if (!target) { await refuseWorkspaceRoots(t('workspaceRoots.noWorkspaceBody')); return }
  const existing = new Set(target.roots.map(root => folderIdentity(root.path)))
  const added: WorkspaceRoot[] = []
  for (const raw of paths) {
    const path = raw.trim()
    if (!path) continue
    const identity = folderIdentity(path)
    if (existing.has(identity)) { await refuseWorkspaceRoots(t('workspaceRoots.duplicate', { path })); return }
    existing.add(identity)
    added.push({ id: newId(), path })
  }
  if (!added.length) return
  if (target.roots.length + added.length > MAX_WORKSPACE_ROOTS) {
    await refuseWorkspaceRoots(t('workspaceRoots.tooMany', { max: MAX_WORKSPACE_ROOTS }))
    return
  }
  await applyWorkspaceRoots([...target.roots, ...added])
}

/**
 * Add exact-file grants. The path is the original file, not a copy. The selected
 * folder roots still provide broader directory authority; duplicate paths are refused
 * so the resource list never claims two identities for one file.
 */
async function addWorkspaceFilePaths(paths: string[]) {
  const target = workspaceRootsTarget()
  if (!target) { await refuseWorkspaceRoots(t('workspaceRoots.noWorkspaceBody')); return }
  const existing = new Set(target.files.map(file => folderIdentity(file.path)))
  const added: WorkspaceFileGrant[] = []
  for (const raw of paths) {
    const path = raw.trim()
    if (!path) continue
    const identity = folderIdentity(path)
    if (existing.has(identity)) { await refuseWorkspaceRoots(t('workspaceRoots.duplicateFile', { path })); return }
    existing.add(identity)
    added.push({ id: newId(), path })
  }
  if (!added.length) return
  if (target.files.length + added.length > MAX_WORKSPACE_FILES) {
    await refuseWorkspaceRoots(t('workspaceRoots.tooManyFiles', { max: MAX_WORKSPACE_FILES }))
    return
  }
  await run(t('workspaceRoots.title'), async () => { await saveWorkspaceFiles(target, [...target.files, ...added]) })
}

/** Drop one folder. The primary folder and the last folder are refused, matching the dialog. */
async function removeWorkspaceRoot(id: string) {
  const target = workspaceRootsTarget()
  if (!target) { await refuseWorkspaceRoots(t('workspaceRoots.noWorkspaceBody')); return }
  if (id === target.primaryId) { await refuseWorkspaceRoots(t('workspaceRoots.removeBlockedPrimary')); return }
  if (target.roots.length <= 1) { await refuseWorkspaceRoots(t('workspaceRoots.removeBlockedLast')); return }
  const next = target.roots.filter(root => root.id !== id)
  if (next.length === target.roots.length) return
  await applyWorkspaceRoots(next)
}

/** Change which folder is primary. Data keeps living where it already lives; only the label changes. */
async function setPrimaryWorkspaceRoot(id: string) {
  const target = workspaceRootsTarget()
  if (!target) { await refuseWorkspaceRoots(t('workspaceRoots.noWorkspaceBody')); return }
  if (!target.roots.some(root => root.id === id)) return
  await applyWorkspaceRoots(target.roots, id)
}

async function removeWorkspaceFile(id: string) {
  const target = workspaceRootsTarget()
  if (!target) { await refuseWorkspaceRoots(t('workspaceRoots.noWorkspaceBody')); return }
  const next = target.files.filter(file => file.id !== id)
  if (next.length === target.files.length) return
  await run(t('workspaceRoots.title'), async () => { await saveWorkspaceFiles(target, next) })
}

/**
 * Copy dropped files into the workspace's primary folder through the main process.
 * The renderer cannot read a dropped file's absolute path, so a caller first maps each
 * `File` with `window.tinadec.pathForFile`; this method only moves paths. Failures are
 * both notified and rethrown — an empty result must never read as "nothing to copy".
 */
async function importWorkspaceFiles(paths: string[]): Promise<WorkspaceFileImportResult> {
  const target = workspaceRootsTarget()
  if (!target) throw new Error(t('workspaceRoots.noWorkspaceBody'))
  const destDir = target.roots.find(root => root.id === target.primaryId)?.path ?? target.roots[0]?.path
  if (!destDir) throw new Error(t('workspaceRoots.noWorkspaceBody'))
  const bridge = window.tinadec?.importWorkspaceFiles
  busy.value = true
  try {
    // A browser preview has no main process to copy with; say so instead of reporting zero files.
    if (typeof bridge !== 'function') throw new Error(t('host.previewShim'))
    return await bridge({ destDir, files: paths.filter(path => path.trim()) })
  } catch (error) {
    notify.error(error, { title: t('workspaceRoots.title') })
    throw error
  } finally { busy.value = false }
}

/**
 * Places exact workspace files in the composer's normal pending state. No session
 * is created here; Send creates it and uploads these bytes with workspace provenance.
 */
async function prefillWorkspaceAttachments(files: readonly AttachableFile[]): Promise<void> {
  await attachFiles(files, selectedSessionId.value, { projectId: selectedProjectId.value })
}

async function createSession(projectId: string | null) {
  if (projectId) {
    const identity = selectionIdentity(projectId)
    if (identity.storageId) { setSelectedStorage(identity.storageId); selectedProjectId.value = identity.id }
    projectId = identity.id
  }
  const targetProjectId = projectId ?? null
  const requestedView = viewMode.value
  const requestedStorage = projectId ? projectStorageId(projectId) : 'user'
  setSelectedStorage(requestedStorage)
  const boundApi = scopedApi(api, () => requestedStorage)
  if (pendingSessionId.value) {
    const existing = sessions.value.find((s) => sessionInScope(s, pendingSessionId.value!, requestedStorage))
    // Compare normalized project identity: Core omits project_id for a free
    // conversation, so the value can arrive as null or undefined while the
    // argument is null — a raw === check would miss and create a duplicate.
    if (existing && (existing.view_mode ?? 'flat') === requestedView && (existing.project_id ?? null) === targetProjectId) {
      selectedSessionId.value = pendingSessionId.value
      selectedProjectId.value = targetProjectId
      return
    }
  }
  await run(t('home.action.createSession'), async () => {
    // A session roster read that started before this explicit create must not be
    // allowed to arrive after the create and restore the old selected session.
    sessionListRead++
    sessionListAbort?.abort()
    const session = await boundApi.createSession(projectId, t('chat.title'), null, requestedView)
    sessions.value = [session, ...sessions.value]
    if (viewMode.value !== requestedView || selectedStorageId() !== requestedStorage) return
    selectedSessionId.value = session.id
    selectedProjectId.value = projectId ?? null
    pendingSessionId.value = session.id
  })
}

// ---------------------------------------------------------------------------
// Project/session lifecycle management (rename / archive / trash)
// ---------------------------------------------------------------------------

async function refreshProjectsAndSessions() {
  const projectList = await api.listProjects()
  projects.value = projectList
  if (selectedProjectId.value && !projectList.some((p) => p.id === selectedProjectId.value && (!p.storage_id || p.storage_id === selectedStorageId()))) {
    startNewConversation(null)
  }
  // Unfiltered listing, same as loadSessions: per-project queries never return
  // free conversations, so archiving/trashing anything would drop them from the
  // sidebar until a full reload.
  await loadSessions()
  const projectSessions = visibleSessions.value.filter((s) => (s.project_id ?? null) === selectedProjectId.value && (!s.storage_id || s.storage_id === selectedStorageId()))
  if (selectedSessionId.value && !projectSessions.some((s) => s.id === selectedSessionId.value)) {
    selectedSessionId.value = null
  }
}

async function renameProject(projectId: string, name: string) {
  const identity = selectionIdentity(projectId)
  const trimmed = name.trim()
  if (!trimmed) return
  const endpoint = currentEndpointScope()
  const boundGeneratedApi = endpointScopedApi(generatedApi, () => endpoint)
  await run(t('home.action.renameProject'), async () => {
    const updated = await boundGeneratedApi.renameProject(projectId, trimmed)
    projects.value = projects.value.map((p) => (p.id === identity.id && (!identity.storageId || p.storage_id === identity.storageId) ? { ...p, name: updated.name } : p))
  })
}

async function renameSession(sessionId: string, title: string) {
  const trimmed = title.trim()
  if (!trimmed) return
  await run(t('home.action.renameSession'), async () => {
    await saveSessionTitle(sessionId, trimmed)
  })
}

async function archiveProject(projectId: string) {
  const endpoint = currentEndpointScope()
  const boundGeneratedApi = endpointScopedApi(generatedApi, () => endpoint)
  await run(t('home.action.archiveProject'), async () => {
    await boundGeneratedApi.archiveProject(projectId)
    await refreshProjectsAndSessions()
  })
}

async function trashProject(projectId: string) {
  const endpoint = currentEndpointScope()
  const boundGeneratedApi = endpointScopedApi(generatedApi, () => endpoint)
  await run(t('home.action.trashProject'), async () => {
    await boundGeneratedApi.trashProject(projectId)
    await refreshProjectsAndSessions()
  })
}

async function archiveSession(sessionId: string) {
  const endpoint = currentEndpointScope()
  const boundGeneratedApi = endpointScopedApi(generatedApi, () => endpoint)
  await run(t('home.action.archiveSession'), async () => {
    await boundGeneratedApi.archiveSession(sessionId)
    await refreshProjectsAndSessions()
  })
}

async function trashSession(sessionId: string) {
  const endpoint = currentEndpointScope()
  const boundGeneratedApi = endpointScopedApi(generatedApi, () => endpoint)
  await run(t('home.action.trashSession'), async () => {
    await boundGeneratedApi.trashSession(sessionId)
    await refreshProjectsAndSessions()
  })
}

async function monitorSessionTransfer(receipt: SessionTransferDto, task: TaskHandle) {
  const key = `${receipt.source_storage_id}::${receipt.session_id}`
  try {
    sessionTransfers.value = { ...sessionTransfers.value, [key]: receipt }
    if (receipt.status === 'failed' || receipt.status === 'cancelled') throw new Error(receipt.error ?? receipt.error_code ?? t('home.transfer.unfinished'))
    if (receipt.status === 'completed') {
      const followTarget = selectedStorageId() === receipt.source_storage_id && selectedSessionId.value === receipt.session_id
      const selectionVersion = explicitSelectionVersion
      await loadSessions()
      delete sessionTransfers.value[key]
      if (followTarget && selectionVersion === explicitSelectionVersion) {
        setSelectedStorage(receipt.storage_id)
        suppressProjectSessionsReload = true
        try { selectedProjectId.value = receipt.project_id } finally { suppressProjectSessionsReload = false }
        selectedSessionId.value = receipt.session_id
        followSession(`${receipt.storage_id}::${receipt.session_id}`)
        await loadMessagesAndApprovals()
      }
      task.succeed(t('home.transfer.done'))
      return
    }
    task.update({ message: receipt.status === 'pending' ? t('home.transfer.waiting') : t('home.transfer.moving') })
    setTimeout(() => { void api.getSessionTransfer(receipt.transfer_id).then(next => monitorSessionTransfer(next, task)).catch(error => {
      task.fail(error, { action: { label: t('home.transfer.recheck'), run: () => api.getSessionTransfer(receipt.transfer_id).then(next => monitorSessionTransfer(next, task)) } })
    }) }, 1000)
  } catch (error) {
    delete sessionTransfers.value[key]
    if (selectedStorageId() === receipt.source_storage_id && selectedSessionId.value === receipt.session_id) followSession(key)
    task.fail(error)
  }
}

async function migrateSession(sessionKey: string, targetProjectKey: string) {
  const source = selectionIdentity(sessionKey)
  const target = selectionIdentity(targetProjectKey)
  const sourceRow = sessions.value.find(row => selectionKey(row) === sessionKey)
  const targetRow = projects.value.find(row => selectionKey(row) === targetProjectKey)
  if (!sourceRow || sourceRow.project_id || !targetRow?.storage_id || !target.storageId) return
  const storageId = source.storageId ?? sourceRow.storage_id ?? 'user'
  busy.value = true
  try {
    const receipt = await scopedApi(api, () => storageId).migrateSession(source.id, { target_storage_id: target.storageId, target_project_id: target.id })
    if (selectedStorageId() === storageId && selectedSessionId.value === source.id) {
      suspendFollowingSession(sessionKey)
      for (const stream of runStreams.values()) stream.disconnect()
      runStreams.clear(); syncWorking()
    }
    const task = notify.task({ key: `session-transfer:${receipt.transfer_id}`, message: t('home.transfer.accepted'), source: 'storage' })
    void monitorSessionTransfer(receipt, task)
  } catch (error) {
    const queued = (error as { code?: string }).code === 'queued_interactions_pending'
    notify.error(queued ? t('home.transfer.queued') : error, { title: t('home.transfer.failed') })
  } finally { busy.value = false }
}

// invoke-stream: 5 required + 2 optional, ack optimistic → delta incremental → done persisted
// explicit states: model_not_configured / disconnected / permission_denied / recovering
const streamingText = ref<Map<string, string>>(new Map())
const invokeError = ref<string | null>(null)
const lastCursor = ref<number | null>(null)

/**
 * The run a "stop" would cancel: the newest run that has not reached a terminal
 * state. Parked runs (awaiting_user) are included on purpose — a run waiting on an
 * approval the user no longer wants is exactly the one they most need to stop, and
 * the composer offered no way to do it.
 */
const stoppableRunId = computed(
  () => runs.value.find((r) => !['completed', 'failed', 'cancelled'].includes(r.status))?.id ?? null,
)

/**
 * The live text of that run. The controller has accumulated this per delta all along
 * but nothing ever rendered it, so a user saw nothing at all until the entire reply
 * was persisted — which reads as a hung agent.
 */
const streamingReplies = computed(() => Object.fromEntries(
  runs.value.filter(run => !['completed', 'failed', 'cancelled'].includes(run.status)
    && !messages.value.some(message => message.role === 'assistant' && message.run_id === run.id))
    .map(run => [run.id, streamingText.value.get(run.id) ?? '']),
))
const streamingReply = computed(() =>
  stoppableRunId.value ? streamingReplies.value[stoppableRunId.value] ?? '' : '',
)


async function handleSend(content: string, opts?: ComposerSubmitOptions) {
  // Freeze the selected policy before session creation yields to UI changes.
  const requestedView = viewMode.value
  const requestedSession = selectedSessionId.value
  const requestedProject = selectedProjectId.value
  const requestedStorage = selectedStorageId()
  const requestedEndpoint = currentEndpointScope()
  const boundApi = scopedApi(endpointScopedApi(api, () => requestedEndpoint), () => requestedStorage)
  const preparingSession = !requestedSession && composerSessionCreation?.view === requestedView && composerSessionCreation.projectId === requestedProject && composerSessionCreation.storageId === requestedStorage
    ? composerSessionCreation.promise : null
  if (preparingSession) {
    invokeError.value = t('home.attachmentSessionPreparing')
    return
  }
  if (pendingAttachments.value.some(attachment => attachment.status === 'uploading')) {
    invokeError.value = t('home.attachmentUploading')
    return
  }
  if (pendingAttachments.value.some(attachment => attachment.status === 'failed')) {
    invokeError.value = t('home.attachmentUploadFailed')
    return
  }
  const pendingSettings = requestedSession ? settingsWrites.get(sessionWriteKey(requestedSession, requestedStorage)) : null
  let outgoing = attachmentsForSend()
  if (pendingSettings && !await pendingSettings) return
  if (pendingSettings && (selectedStorageId() !== requestedStorage || selectedSessionId.value !== requestedSession || viewMode.value !== requestedView || selectedProjectId.value !== requestedProject)) return
  const requestedRecord = sessions.value.find(s => sessionInScope(s, requestedSession ?? '', requestedStorage))
  const settings = copyComposerSettings(settingsFor(requestedRecord ?? null, requestedView))
  const selected = applyComposerSettings(settings, opts ?? {})
  const requestedPermission = selected.permission_mode
  const requestedMode = selected.mode_version_id
  const requestedModel = selected.meeting_model_override
  const requestedSpace = selected.space_options ?? null
  let requestedSettingsRevision = requestedRecord?.settings_revision
  await run(t('home.action.sendMessage'), async (accepted) => {
    let sessionId = requestedSession
    if (!sessionId) {
      // Created in the mode being sent: ChatPanel resets the picker to the new session's own
      // mode, so a session created on the default would flip the picker back after this send.
      sessionListRead++
      sessionListAbort?.abort()
      const session = await boundApi.createSession(requestedProject ?? null, t('chat.title'), requestedMode, requestedView, {
        permission_mode: requestedPermission, meeting_model_override: requestedModel,
        ...(requestedSpace ? { space_options: requestedSpace } : {}),
      })
      sessions.value = [session, ...sessions.value]
      sessionId = session.id
      requestedSettingsRevision = session.settings_revision
      if (selectedStorageId() === requestedStorage && viewMode.value === requestedView && selectedSessionId.value === requestedSession) {
        selectedSessionId.value = session.id
        pendingSessionId.value = session.id
        newSessionSettings.value = { ...newSessionSettings.value, [requestedView]: newComposerSettings(requestedView) }
      }
    }
    await flushStagedAttachments(sessionId, requestedProject)
    outgoing = attachmentsForSend()
    if (pendingAttachments.value.some(attachment => attachment.status === 'failed')) {
      throw new Error(t('home.attachmentUploadFailed'))
    }
    if (!content.trim() && outgoing.attachmentIds.length === 0) {
      throw new Error(t('home.attachmentUploadFailed'))
    }
    const isCurrent = () => selectedStorageId() === requestedStorage && selectedSessionId.value === sessionId && viewMode.value === requestedView
    let clearedDraft = false
    if (isCurrent() && draft.value.trim() === content.trim()) {
      draft.value = ''
      clearedDraft = true
    }
    const snapshotContent = content
    if (isCurrent()) invokeError.value = null
    const clientMessageId = newId()
    const dispatchMode: DispatchMode = (opts?.dispatch_mode as DispatchMode) ?? getDispatchPref()
    const modeVersionId = requestedMode
    const targetRunId = opts?.target_run_id ?? null
    const meetingModelOverride = requestedModel
    if (dispatchMode === 'insert' && !targetRunId) throw new Error(t('home.insertNeedsRun'))
    // Taken before the request, not after it: a send that fails must leave the chips
    // alone so the same selection can be retried. Core binds these rows to the message
    // it appends, so the optimistic bubble carries the same projection a reload shows.
    if (dispatchMode === 'insert' && outgoing.attachmentIds.length > 0) {
      throw new Error(t('home.steerNoAttachments'))
    }
    try {
      if (isCurrent()) messages.value = [...messages.value, { id: `pending-${clientMessageId}`, session_id: sessionId, role: 'user', content: snapshotContent, created_at: new Date().toISOString(), attachments: outgoing.summaries } as MessageDto]
      // new interaction path (snake_case)
      const resp = await boundApi.createInteraction(sessionId, {
        content: snapshotContent,
        client_message_id: clientMessageId,
        mode_version_id: modeVersionId,
        permission_mode: requestedPermission,
        dispatch_mode: dispatchMode,
        target_run_id: targetRunId,
        interface_locale: interfaceLocale(),
        ...(dispatchMode !== 'insert' ? {
          ...(requestedSettingsRevision !== undefined ? { expected_settings_revision: requestedSettingsRevision } : {}),
          meeting_model_override: meetingModelOverride,
          clear_meeting_model_override: meetingModelOverride === null,
          ...(requestedSpace ? { space_options: requestedSpace } : {}),
        } : {}),
        ...(outgoing.attachmentIds.length > 0 ? { attachment_ids: outgoing.attachmentIds } : {}),
      })
      settleSentAttachments(outgoing)
      // Core holds the message now: the send is over. Everything past this point is local
      // bookkeeping (run stream attach, title, transcript re-read) whose duration belongs to
      // the run, not to the composer's "sending" state.
      accepted()
      // An admitted interaction names its own turn; a queued one names the run it waits behind
      // and no turn — that run's status is not "queued", so it is left alone.
      const waitingBehind = resp.status === 'queued' && !resp.turn_id && Boolean(resp.interaction_id)
      if (isCurrent() && resp.run_id && !waitingBehind) {
        attachRun(resp.run_id)
        runs.value = [{ id: resp.run_id, status: resp.status || 'planning' }, ...runs.value.filter((run) => run.id !== resp.run_id)]
      }
      if (isCurrent() && (waitingBehind || (!resp.run_id && resp.status === 'queued'))) {
        queuedMessages.value = [...queuedMessages.value, { id: clientMessageId, content: snapshotContent, interactionId: waitingBehind ? resp.interaction_id : undefined,
          permission_mode: requestedPermission, mode_version_id: modeVersionId, meeting_model_override: meetingModelOverride,
          clear_meeting_model_override: meetingModelOverride === null, space_options: requestedSpace,
          ...(outgoing.attachmentIds.length > 0 ? { attachment_ids: outgoing.attachmentIds } : {}) }]
      }
    } catch (err) {
      if (!isCurrent()) throw err
      const msg = err instanceof Error ? err.message : String(err)
      const code = (err as { code?: unknown }).code
      const status = (err as { status?: number }).status
      const uncertain = !navigator.onLine
        || code === 'submission_uncertain'
        || code === 'backend_write_outcome_unknown'
        || code === 'backend_network_unavailable'
        || code === 'timeout'
        || status === 0 || status === 502 || status === 504
        || msg.includes('Failed to fetch')
      if (!uncertain) {
        // Core deterministically rejected admission; drop the optimistic bubble so it does
        // not hang on "sending…" forever, and restore the user's text for an explicit retry.
        messages.value = messages.value.filter(message => message.id !== `pending-${clientMessageId}`)
        if ((clearedDraft || code === 'session_settings_conflict') && !draft.value.trim()) {
          draft.value = snapshotContent
        }
      }
      if (code === 'session_settings_conflict') {
        try {
          const latest = (await boundApi.listSessions()).find(s => sessionInScope(s, sessionId!, requestedStorage))
          if (latest) sessions.value = sessions.value.map(s => sessionInScope(s, sessionId!, requestedStorage) ? latest : s)
        } catch { /* The conflict remains actionable even if the refresh fails. */ }
      }
      // Main path only: POST /interactions is the single admission contract
      // (docs/app-core-ui.md §4.1). The legacy invoke-stream / POST messages
      // fallbacks were removed so failures surface visibly instead of
      // silently degrading to a non-durable path.
      if (code === 'mode_unavailable' || msg.includes('mode_unavailable')) invokeError.value = t('home.sendError.modeUnavailable')
      else if (code === 'context_conflict') {
        // §4.1-4: show revision conflict guidance; user must re-read before resending.
        invokeError.value = t('home.sendError.contextChanged')
      } else if (code === 'model_not_configured' || msg.includes('model_not_configured') || msg.includes('No model')) invokeError.value = t('home.sendError.modelNotConfigured')
      else if (code === 'forbidden' || code === 'unauthorized' || msg.includes('permission') || msg.includes('forbidden') || msg.includes('401') || msg.includes('403')) invokeError.value = t('home.sendError.forbidden')
      else if (msg.includes('recovering')) invokeError.value = t('home.sendError.recovering')
      else if (!navigator.onLine || code === 'backend_network_unavailable' || code === 'backend_write_outcome_unknown' || msg.includes('Failed to fetch')) invokeError.value = t('home.sendError.offline')
      else invokeError.value = msg
      throw err
    }
    if (isCurrent() && pendingSessionId.value === sessionId) {
      const title = generateTitle(snapshotContent, outgoing.summaries.map((row) => row.file_name))
      try {
        await saveSessionTitle(sessionId, title)
      } catch {
        const idx = sessions.value.findIndex((s) => s.id === sessionId)
        if (idx !== -1) sessions.value[idx] = { ...sessions.value[idx], title }
      }
      pendingSessionId.value = null
    }
    // A brand new session is already being read by the selection watcher: the id assignment
    // above fires that watcher, which reads these same six endpoints. Re-issuing the read here
    // would abort it and start a second identical round trip. An existing transcript has no
    // such read in flight, so it needs this one — and it must not hold the send latch, which
    // `accepted()` has already released.
    if (requestedSession) await loadMessagesAndApprovals()
  })
}

/**
 * Edit-and-resend. The cut is the irreversible half, so it happens first and alone:
 * if Core refuses it (an active run is still reading that history) nothing is lost.
 * Both exits hand the corrected text to the composer instead of sending it blind —
 * `handleSend` reports failures through `run()` rather than throwing, so an auto-send
 * could drop the user's words into a history that no longer has the original. A
 * non-empty composer aborts the whole operation: two unsent texts must never collide.
 */
async function editAndResend(payload: { id: string; content: string }) {
  const sessionId = selectedSessionId.value
  if (!sessionId) return
  if (draft.value.trim()) {
    invokeError.value = t('home.editBlockedByDraft')
    return
  }
  invokeError.value = null
  try {
    await api.revertSessionMessage(sessionId, payload.id)
  } catch (err) {
    const code = (err as { code?: unknown }).code
    const msg = err instanceof Error ? err.message : String(err)
    invokeError.value = code === 'active_run_conflict' || msg.includes('active_run_conflict')
      ? t('home.editBlockedByRun')
      : msg
    draft.value = payload.content
    return
  }
  draft.value = payload.content
  await loadMessagesAndApprovals()
}

/**
 * Non-destructive forward recovery for a failed or stopped turn.
 * Never reverts or deletes conversation history:
 * - 'continue' asks the agent to pick up from partial tool work and current workspace state.
 * - 'retry' re-submits the original user prompt cleanly as a fresh run.
 */
async function retryTurn(payload: { id: string; content: string; mode: 'retry' | 'continue' }) {
  const sessionId = selectedSessionId.value
  if (!sessionId) return
  if (stoppableRunId.value) {
    invokeError.value = t('home.editBlockedByRun')
    return
  }
  const outgoing = payload.mode === 'continue'
    ? t('conversation.turn.continuePrompt')
    : payload.content.trim()
  if (!outgoing) return
  invokeError.value = null
  await handleSend(outgoing)
}

function forgetQueued(id: string) {
  queuedMessages.value = queuedMessages.value.filter((item) => item.id !== id)
}

/**
 * Takes a message Core holds out of its queue. False when it already left (admitted or decided):
 * then acting on it again would send the same words twice.
 */
async function dequeue(item: { interactionId?: string }, sessionId: string, capturedApi = api): Promise<boolean> {
  if (!item.interactionId) return true
  try {
    await capturedApi.cancelInteraction(sessionId, item.interactionId)
    return true
  } catch (err) {
    const status = (err as { status?: number }).status
    // 404: Core no longer knows it as queued; nothing is waiting to be taken out.
    return status === 404
  }
}

async function dismissQueued(id: string) {
  const sessionId = selectedSessionId.value
  const storageId = selectedStorageId(); const capturedApi = scopedApi(api, () => storageId)
  const item = queuedMessages.value.find((q) => q.id === id)
  if (!item || !sessionId) return
  if (await dequeue(item, sessionId, capturedApi) && selectedSessionId.value === sessionId && selectedStorageId() === storageId) forgetQueued(id)
}

async function editQueued(id: string) {
  const sessionId = selectedSessionId.value
  const storageId = selectedStorageId(); const capturedApi = scopedApi(api, () => storageId)
  const item = queuedMessages.value.find((q) => q.id === id)
  if (!item || !sessionId) return
  if (!(await dequeue(item, sessionId, capturedApi)) || selectedSessionId.value !== sessionId || selectedStorageId() !== storageId) return
  draft.value = item.content
  forgetQueued(id)
}

/**
 * Steers a run with a waiting message. `interrupt` is the hard insert: Core cuts off what the run is
 * doing (a model call is redone, tool calls not yet started are skipped) instead of letting the
 * steering apply at its next step.
 */
async function steerQueued(id: string, targetRunId: string, interrupt = false) {
  const sessionId = selectedSessionId.value
  const storageId = selectedStorageId(); const capturedApi = scopedApi(api, () => storageId)
  if (!sessionId) return
  const item = queuedMessages.value.find((q) => q.id === id)
  if (!item) return
  if (!(await dequeue(item, sessionId, capturedApi))) return
  let sent = false
  await run(t('home.action.steerMessage'), async () => {
    await capturedApi.createInteraction(sessionId, {
      content: item.content,
      client_message_id: newId(),
      mode_version_id: null,
      dispatch_mode: 'insert',
      target_run_id: targetRunId,
      interface_locale: interfaceLocale(),
      ...(interrupt ? { interrupt: true } : {}),
    })
    sent = true
  })
  if (sent && selectedSessionId.value === sessionId && selectedStorageId() === storageId) forgetQueued(id)
}

async function promoteQueued(id: string) {
  const sessionId = selectedSessionId.value
  const storageId = selectedStorageId(); const capturedApi = scopedApi(api, () => storageId)
  const permission = currentPermission.value
  if (!sessionId) return
  const item = queuedMessages.value.find((q) => q.id === id)
  if (!item) return
  if (!(await dequeue(item, sessionId, capturedApi))) return
  let sent = false
  await run(t('home.action.promoteMessage'), async () => {
    await capturedApi.createInteraction(sessionId, {
      content: item.content,
      // A message Core already holds keeps its id, so running it now reuses the words the user
      // already sent instead of posting them a second time.
      client_message_id: item.interactionId ? item.id : newId(),
      mode_version_id: item.mode_version_id ?? null,
      dispatch_mode: 'parallel',
      target_run_id: null,
      permission_mode: item.permission_mode ?? permission,
      interface_locale: interfaceLocale(),
      meeting_model_override: item.meeting_model_override ?? null,
      ...(item.clear_meeting_model_override ? { clear_meeting_model_override: true } : {}),
      ...(item.space_options ? { space_options: { ...item.space_options } } : {}),
      ...(item.attachment_ids?.length ? { attachment_ids: item.attachment_ids } : {}),
    })
    sent = true
  })
  if (sent && selectedSessionId.value === sessionId && selectedStorageId() === storageId) forgetQueued(id)
}

async function requestShellApproval() {
  await run(t('home.action.requestApproval'), async () => {
    const projectPath = currentProject.value?.path
    if (!projectPath) throw new Error(t('home.shellNeedsProject'))
    const command = shellCommand.value.trim()
    if (!command) throw new Error(t('home.shellNeedsCommand'))
    // 'shell' is the governed command tool id (same one agent workers use);
    // Core resolves it from the live provider manifest and its frozen schema
    // takes { command, cwd }, not the legacy command_run executable shape.
    const params = {
      command,
      cwd: projectPath,
    }
    const idempotencyKey = await userToolActionIdempotencyKey('desktop:home:shell', {
      project_path: projectPath,
      command,
    })
    const action = await createUserToolActionForPath(projectPath, 'shell', params, idempotencyKey)
    const approval = userToolActionToApproval(action, i18n.global.t('approval.runCommandSummary', { command }), {
      sessionId: selectedSessionId.value,
      cwd: projectPath,
    })
    approvals.value = [approval, ...approvals.value]
  })
}

export interface ApprovalDecisionOptions {
  scope?: 'once' | 'run' | null
  reason?: string | null
  rememberRule?: ApprovalRememberRuleInput | null
}

function normalizeApprovalDecisionOptions(
  optionsOrScope?: 'once' | 'run' | ApprovalDecisionOptions | null,
): ApprovalDecisionOptions {
  if (!optionsOrScope) return {}
  if (typeof optionsOrScope === 'string') return { scope: optionsOrScope }
  return optionsOrScope
}

async function loadApprovalPolicy(signal?: AbortSignal): Promise<ApprovalPolicySummaryDto | null> {
  if (!canAccessBackend.value) return approvalPolicy.value
  const storage = selectedStorageId()
  try {
    const policy = await api.getApprovalPolicy({ signal })
    if (storage === selectedStorageId()) approvalPolicy.value = policy
    return policy
  } catch {
    return approvalPolicy.value
  }
}

async function refreshApprovalSlices(sessionId: string | null) {
  if (!sessionId || !canAccessBackend.value) return
  await loadMessagesAndApprovals()
}

async function decideApproval(
  approval: ApprovalDto,
  decision: 'approved' | 'rejected',
  optionsOrScope?: 'once' | 'run' | ApprovalDecisionOptions | null,
) {
  const opts = normalizeApprovalDecisionOptions(optionsOrScope)
  const trimmedReason = opts.reason?.trim() || null
  await run(t('home.action.decideApproval'), async () => {
    const result = await api.decideApproval(
      approval.id,
      decision,
      trimmedReason,
      opts.scope ?? undefined,
      opts.rememberRule ?? null,
    )
    const now = new Date().toISOString()
    approvals.value = approvals.value.map((item) =>
      item.id === approval.id
        ? {
            ...item,
            status: result?.status ?? decision,
            decision,
            decided_at: result?.decided_at ?? now,
            decision_reason: result?.decision_reason ?? trimmedReason ?? item.decision_reason ?? null,
          }
        : item,
    )
    await refreshApprovalSlices(selectedSessionId.value)
  })
}

/**
 * Decide by id, for the chat's inline approve/reject buttons and atomic remember-rule actions.
 * Refreshes `approvals` and `approvalRules` in lockstep so right-hand `ApprovalTab` and
 * in-stream `conversation/ApprovalCard` stay 100% synced.
 */
async function decideApprovalById(
  approvalId: string,
  decision: 'approved' | 'rejected',
  optionsOrScope?: 'once' | 'run' | ApprovalDecisionOptions | null,
) {
  const opts = normalizeApprovalDecisionOptions(optionsOrScope)
  const trimmedReason = opts.reason?.trim() || null
  await run(t('home.action.decideApproval'), async () => {
    const result = await api.decideApproval(
      approvalId,
      decision,
      trimmedReason,
      opts.scope ?? undefined,
      opts.rememberRule ?? null,
    )
    const now = new Date().toISOString()
    approvals.value = approvals.value.map((item) =>
      item.id === approvalId
        ? {
            ...item,
            status: result?.status ?? decision,
            decision,
            decided_at: result?.decided_at ?? now,
            decision_reason: result?.decision_reason ?? trimmedReason ?? item.decision_reason ?? null,
          }
        : item,
    )
    await refreshApprovalSlices(selectedSessionId.value)
  })
}

async function batchDecideApprovals(input: BatchApprovalDecisionInput): Promise<BatchApprovalDecisionResultDto | null> {
  if (!input.approval_ids.length) return { results: [] }
  let response: BatchApprovalDecisionResultDto | null = null
  const trimmedReason = input.reason?.trim() || null
  await run(t('home.action.decideApproval'), async () => {
    response = await api.batchDecideApprovals({
      ...input,
      ...(trimmedReason ? { reason: trimmedReason } : { reason: undefined }),
    })
    const succeeded = new Map(
      (response?.results ?? []).filter((item) => item.ok).map((item) => [item.id, item]),
    )
    if (succeeded.size > 0) {
      const now = new Date().toISOString()
      approvals.value = approvals.value.map((item) => {
        const hit = succeeded.get(item.id)
        if (!hit) return item
        return {
          ...item,
          status: hit.status ?? input.decision,
          decision: input.decision,
          decided_at: now,
          decision_reason: trimmedReason ?? item.decision_reason ?? null,
        }
      })
    }
    await refreshApprovalSlices(selectedSessionId.value)
  })
  return response
}

async function revokeApprovalRule(rule: ApprovalRuleDto) {
  await run(t('home.action.revokeApprovalRule'), async () => {
    await api.revokeApprovalRule(rule.id)
    approvalRules.value = approvalRules.value.filter((item) => item.id !== rule.id)
  })
}

async function createApprovalRule(input: CreateApprovalRuleInput) {
  await run(t('home.action.createApprovalRule'), async () => {
    const created = await api.createApprovalRule(input)
    approvalRules.value = [created, ...approvalRules.value.filter((item) => item.id !== created.id)]
  })
}

/** Cancel the run the composer is currently bound to. */
async function stopRun() {
  const runId = stoppableRunId.value
  if (!runId) return
  await run(t('home.action.stopRun'), async () => {
    await api.controlRun(runId, 'cancel')
    await loadMessagesAndApprovals()
  })
}

/** Run a catalogued tool with the active workspace/session context. The
 * provider remains the authority for approval and execution policy. */
async function executeCatalogTool(tool: ToolDescriptorDto) {
  const sessionId = selectedSessionId.value
  const cwd = currentProject.value?.path
  if (!sessionId || !cwd) {
    notify.warning({
      key: 'tool-catalog-context',
      title: t('home.toolNeedsWorkspace'),
      message: t('home.toolNeedsWorkspaceHint'),
      source: 'tools',
    })
    return
  }
  await run(t('home.action.runTool', { name: tool.display_name }), async () => {
    const response = tool.execute_endpoint.includes('/tool-runtime/')
      ? await api.executeToolRuntime(tool.id, { session_id: sessionId, cwd, arguments: {} })
      : await api.executeCodeTool(tool.id, { session_id: sessionId, cwd, arguments: {} })
    if (response.approval_summary) {
      // Core's approval_summary and summary are diagnostic English; the notification says it in words.
      notify.info({ key: `tool-approval-${tool.id}`, title: t('home.toolNeedsApproval'), message: t('activity.toolNeedsApproval', { tool: tool.display_name }), details: response.approval_summary, source: 'tools' })
    } else {
      notify.success({ key: `tool-complete-${tool.id}`, title: t('home.toolCompleted'), message: t('activity.toolCompleted', { tool: tool.display_name }), source: 'tools' })
    }
    await loadMessagesAndApprovals()
  })
}

function recordApproval(approval: ApprovalDto) {
  approvals.value = [approval, ...approvals.value.filter((item) => item.id !== approval.id)]
}

/**
 * Fan-out seam for terminal widgets. It stays on the controller because that is where
 * widgets already reach, but the connection itself is no longer the controller's to
 * own: one session stream per window lives in `sessionEventBus`, which
 * `useAgentActivity` also subscribes to instead of opening a second EventSource.
 */
function onEvent(handler: (event: EventEnvelope) => void): () => void {
  return subscribeToSessionEvents(handler)
}

async function handleSessionEvent(event: EventEnvelope) {
  // The journal's sequence is per run, so the run is part of the identity: keying on the
  // number alone let a second run's event overwrite the first run's at the same sequence.
  const key = `${event.run_id ?? ''}\u0000${event.seq}`
  const byKey = new Map(events.value.map((item) => [`${item.run_id ?? ''}\u0000${item.seq}`, item]))
  byKey.set(key, event)
  events.value = [...byKey.values()].slice(-80)
  // Core took a waiting message out of the queue: it runs now, was rejected, or was dequeued.
  if (event.type === 'interaction.queued_executed' || event.type === 'interaction.queue_cancelled' || event.type === 'interaction.queued_unreadable') {
    const directive = event.payload?.['directive_id']
    if (typeof directive === 'string') queuedMessages.value = queuedMessages.value.filter((item) => item.interactionId !== directive)
    const released = event.payload?.['released_run_id']
    if (event.type === 'interaction.queued_executed' && typeof released === 'string') attachRun(released)
  }
  if (
    event.type.startsWith('message.') ||
    event.type.startsWith('approval.') ||
    event.type.startsWith('tool.') ||
    event.type.startsWith('run.') ||
    event.type.startsWith('task') ||
    event.type.startsWith('supervision.') ||
    event.type.startsWith('context.') ||
    event.type.startsWith('step.')
  ) {
    scheduleSessionRefresh()
  }
}

/*
 * Session events refresh the transcript, approvals and runs — six REST reads, two of them the
 * whole session (messages and the tool timeline). They used to run once per event, each one
 * aborting the read before it: opening a session replays its whole history, so a long one sent
 * hundreds of full reloads that Core still executed after the client gave up on them, the
 * transcript loaded last of all, and the stream itself stalled behind the load. Now the replay
 * is skipped (the session switch already reads the state it describes) with one read after it
 * if anything arrived; live events coalesce into one trailing read, one in flight at a time,
 * and a burst during a read earns exactly one more.
 */
const SESSION_REFRESH_DELAY_MS = 250
let sessionReplaying = false
let eventsDuringReplay = false
let refreshTimer: ReturnType<typeof setTimeout> | null = null
let refreshing = false
let refreshAgain = false

function scheduleSessionRefresh() {
  if (sessionReplaying) { eventsDuringReplay = true; return }
  if (refreshing) { refreshAgain = true; return }
  if (refreshTimer) return
  refreshTimer = setTimeout(() => { refreshTimer = null; void runSessionRefresh() }, SESSION_REFRESH_DELAY_MS)
}

async function runSessionRefresh() {
  refreshing = true
  try { await loadMessagesAndApprovals() } catch { /* the next event or session switch reads again */ }
  finally {
    refreshing = false
    if (refreshAgain) { refreshAgain = false; scheduleSessionRefresh() }
  }
}

function sessionStreamOpened() {
  sessionReplaying = true
  eventsDuringReplay = false
}

function sessionReplayFinished() {
  if (!sessionReplaying) return
  sessionReplaying = false
  if (eventsDuringReplay) { eventsDuringReplay = false; scheduleSessionRefresh() }
}

watch(selectedProjectId, id => {
  setSelectedStorage(projectStorageId(id))
  if (suppressProjectSessionsReload || !canAccessBackend.value) return
  void loadSessions()
}, { flush: 'sync' })

watch([selectedSessionId, selectedStorage], ([, storageId], [, previousStorage]) => {
  sessionLoadAbort?.abort()
  if (storageId !== previousStorage) {
    approvalPolicy.value = null
    void loadApprovalPolicy()
  } else if (!approvalPolicy.value) {
    void loadApprovalPolicy()
  }
  messages.value = storageId !== previousStorage ? [] : messages.value.filter((message) => message.session_id === selectedSessionId.value)
  transcriptLoading.value = Boolean(selectedSessionId.value) && messages.value.length === 0
  orchestration.value = null
  approvals.value = []
  toolExecutions.value = []
  runs.value = []
  for (const stream of runStreams.values()) stream.disconnect()
  runStreams.clear()
  syncWorking()
  runText.clear()

  streamingText.value = new Map()
  void loadMessagesAndApprovals().catch(error => { if (!isAbortError(error)) notify.error(error, { title: t('home.sessionLoadFailed') }) })
  followSession(currentSession.value ? selectionKey(currentSession.value) : selectedSessionId.value)
  queuedMessages.value = []
})

/** Start the controller's data pipeline (idempotent). */
let started = false
const { canAccessBackend } = useHostAccess()
let recoveryRead = 0
watch(canAccessBackend, ready => {
  if (!started) return
  const recovery = ++recoveryRead
  if (ready) {
    for (const key of ['home-load', 'home-readiness']) dismissByKey(key)
    void loadInitial().then(async () => {
      if (recovery !== recoveryRead || !canAccessBackend.value || !currentSession.value) return
      const key = selectionKey(currentSession.value)
      await loadMessagesAndApprovals()
      if (recovery === recoveryRead && canAccessBackend.value && currentSession.value && selectionKey(currentSession.value) === key) followSession(key)
    }).catch(error => { if (recovery === recoveryRead && !isAbortError(error)) notify.error(error, { title: t('home.sessionRecoverFailed') }) })
    return
  }
  for (const key of ['home-load', 'home-readiness']) dismissByKey(key)
  initialRead++; sessionListRead++; sessionListAbort?.abort(); sessionLoadAbort?.abort()
  for (const stream of runStreams.values()) stream.disconnect()
  suspendFollowingSession(currentSession.value ? selectionKey(currentSession.value) : selectedSessionId.value ?? '')
  runStreamsSuspended = true; working.value = false; busy.value = false
})
function setViewMode(next: SessionView) {
  if (viewMode.value === next) return
  lastSessionByView[viewMode.value] = selectedSessionId.value
  sessionListRead++
  sessionListAbort?.abort()
  viewMode.value = next
  draft.value = ''
  invokeError.value = null
  const candidates = visibleSessions.value.filter(s => (s.project_id ?? null) === selectedProjectId.value && (!s.storage_id || s.storage_id === selectedStorageId()))
  selectedSessionId.value = candidates.find(s => s.id === lastSessionByView[next])?.id ?? candidates[0]?.id ?? null
  if (started) void loadSessions()
}
function start() {
  if (started) return
  started = true
  if (canAccessBackend.value) void loadInitial()
  subscribeToSessionEvents(handleSessionEvent, { onOpen: sessionStreamOpened, onHeartbeat: sessionReplayFinished })
  followSession(currentSession.value ? selectionKey(currentSession.value) : selectedSessionId.value)
  // A transport that stays down is retried when the host becomes reachable again; the bus needs
  // the session pointed at it then, because it left no connection to resume.
  watch(canAccessBackend, ready => {
    if (ready && started) followSession(currentSession.value ? selectionKey(currentSession.value) : selectedSessionId.value)
  })
}

async function selectMode(
  modeVersionId: string | null,
  modeOrDefaults?:
    | Partial<SpaceOptionsDto>
    | {
        default_options?: Partial<SpaceOptionsDto> | null
        runtime_policy?: ModeRuntimePolicyLike | null
        canvas_layout?: Record<string, unknown> | null
      }
    | null,
): Promise<boolean> {
  const isModeRecord = Boolean(
    modeOrDefaults
    && typeof modeOrDefaults === 'object'
    && ('default_options' in modeOrDefaults || 'runtime_policy' in modeOrDefaults || 'canvas_layout' in modeOrDefaults),
  )
  const nextSpaceOptions = isModeRecord
    ? resolveModeDefaultSpaceOptions(
        (modeOrDefaults as { default_options?: Partial<SpaceOptionsDto> | null }).default_options,
        (modeOrDefaults as { runtime_policy?: ModeRuntimePolicyLike | null }).runtime_policy,
        (modeOrDefaults as { canvas_layout?: Record<string, unknown> | null }).canvas_layout,
      )
    : resolveModeDefaultSpaceOptions(
        modeOrDefaults && typeof modeOrDefaults === 'object'
          ? (modeOrDefaults as Partial<SpaceOptionsDto>)
          : null,
      )
  return updateComposerSettings(modeVersionId
    ? { mode_version_id: modeVersionId, space_options: nextSpaceOptions }
    : { clear_mode_version: true, space_options: nextSpaceOptions })
}

export const homeController = {
  viewMode,
  visibleSessions,
  setViewMode,
  // Refs (reactive state)
  projects,
  sessions,
  messages,
  approvals,
  approvalRules,
  approvalPolicy,
  events,
  recentEvents,
  readiness,
  modelSettings,
  orchestration,
  toolExecutions,
  onEvent,
  selectedProjectId,
  selectedSessionId,
  draft,
  modelBaseUrl,
  modelName,
  modelApiKey,
  shellCommand,
  busy,
  currentPermission,
  composerSettings,
  settingsSaving,
  settingsError,
  updateComposerSettings,
  selectMode,
  ensureComposerSession,
  currentProject,
  currentSession,
  agentActivity,
  agentToolCalls,
  agentThinkingSteps,
  agentStatesMap,
  agentProgressEvents,
  streamingText,
  working,
  lastStreamActivityAt,
  invokeError,
  lastCursor,
  // Methods
  start,
  openProject,
  editWorkspace,
  workspaceEditor,
  workspaceLoadStates,
  completeWorkspace,
  // Workspace card: the source-folder authorisation list.
  updateWorkspaceRoots,
  addWorkspaceFolderPaths,
  addWorkspaceFilePaths,
  removeWorkspaceRoot,
  removeWorkspaceFile,
  setPrimaryWorkspaceRoot,
  importWorkspaceFiles,
  prefillWorkspaceAttachments,
  startNewConversation,
  retryWorkspaces: retryWorkspace,
  unregisterWorkspace,
  installErrorRecovery,
  createSession,
  renameProject,
  renameSession,
  archiveProject,
  trashProject,
  archiveSession,
  trashSession,
  migrateSession,
  sessionTransfers,
  runs,
  queuedMessages,
  activeRuns,
  dismissQueued,
  editQueued,
  steerQueued,
  promoteQueued,
  sendMessage: async (opts?: ComposerSubmitOptions) => {
    const content = draft.value.trim()
    // Empty is sendable when a finished upload is there to speak for the turn; Core appends
    // it as a message and starts no run. Same rule the Send button reads, from the same owner.
  if (!content && pendingAttachmentCount() === 0) return
    await handleSend(content, opts)
  },
  handleWelcomeSend: (payload: ComposerSubmitOptions & { content: string }) => handleSend(payload.content, payload),
  editAndResend,
  retryTurn,
  requestShellApproval,
  loadApprovalPolicy,
  decideApproval,
  decideApprovalById,
  batchDecideApprovals,
  revokeApprovalRule,
  createApprovalRule,
  stopRun,
  executeCatalogTool,
  stoppableRunId,
  streamingReply,
  streamingReplies,
  conversationFeed,
  transcriptLoading,
  agentTurnActivities,
  recordApproval,
  loadMessagesAndApprovals,
  refreshProjectsAndSessions,
  updateDraft: (value: string) => { draft.value = value },
  updatePermission: (value: PermissionLevel) => updateComposerSettings({ permission_mode: value }),
  setSelectedProject: (id: string | null) => {
    startNewConversation(id)
  },
  setSelectedSession: (id: string) => {
    explicitSelectionVersion++
    const identity = selectionIdentity(id)
    if (identity.storageId) setSelectedStorage(identity.storageId)
    const session = sessions.value.find(s => s.id === identity.id && (!s.storage_id || s.storage_id === selectedStorageId()))
    if (session && (session.view_mode ?? 'flat') !== viewMode.value) return
    if (session) { suppressProjectSessionsReload = true; selectedProjectId.value = session.project_id ?? null; suppressProjectSessionsReload = false }
    selectedSessionId.value = identity.id
    try { localStorage.setItem('tinadec.workspace.context.v1', currentProject.value ? selectionKey(currentProject.value) : 'user::free') } catch { /* Optional local state. */ }
  },
}
