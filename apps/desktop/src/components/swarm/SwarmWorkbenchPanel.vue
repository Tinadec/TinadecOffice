<script setup lang="ts">
import {
  ArrowUpRight,
  AtSign,
  Bot,
  GitBranch,
  Hexagon,
  ListChecks,
  MessageSquare,
  MessagesSquare,
  Pause,
  Play,
  RefreshCw,
  Send,
  Users,
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  api,
  type OrganizationDto,
  type OrganizationMessageDto,
  type OrganizationRoomDto,
  type SessionTopologyDto,
  type SpaceOptionsDto,
  type TopologyTaskDto,
} from '@/api'
import SessionPlanPanel from '@/components/plan/SessionPlanPanel.vue'
import { useSessionPlan } from '@/components/plan/useSessionPlan'
import SubAgentsPanel from '@/components/conversation/SubAgentsPanel.vue'
import TeammateSteerPopover, {
  type TeammateSteerAnchorRect,
  type TeammateSteerTarget,
} from '@/components/teammate/TeammateSteerPopover.vue'
import type { ConversationFeed } from '@/composables/useConversationFeed'
import { useAgentDirectory } from '@/composables/useAgentDirectory'
import { useLiveDigest, selectPrimaryRunId } from '@/composables/useLiveDigest'
import { useSessionWorktrees } from '@/composables/useSessionWorktrees'
import { groupRun, type SubAgentNode } from '@/lib/conversation/grouping'
import { selectSubAgent } from '@/lib/conversation/selection'
import { isLiveRunStatus, type TurnRunInput } from '@/lib/conversation/turns'
import {
  activeDockFocus,
  focusDockCard,
  type SwarmDockTab,
} from '@/lib/homeDockSync'
import {
  listRunTeammates,
  normalizeTeammateHandle,
  pauseRunTeammate,
  resumeRunTeammate,
  type RunTeammateStatusDto,
} from '@/lib/teammateControlApi'

const props = withDefaults(defineProps<{
  sessionId?: string | null
  runId?: string | null
  activeRunId?: string | null
  runs?: readonly TurnRunInput[]
  feed: ConversationFeed
  workspaceRoot?: string | null
  spaceOptions?: SpaceOptionsDto | null
  storageId?: string
}>(), {
  sessionId: null,
  runId: null,
  activeRunId: null,
  runs: () => [],
  workspaceRoot: null,
  spaceOptions: null,
  storageId: undefined,
})

const { t, te, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const { nameFor } = useAgentDirectory()

function tr(key: string, fallback: string, params?: Record<string, unknown>): string {
  if (te(key)) return params ? String(t(key, params)) : String(t(key))
  if (!params) return fallback
  return fallback.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? ''))
}

const activeTab = ref<SwarmDockTab>('overview')

const effectiveRunId = computed<string | null>(() => {
  if (props.activeRunId) return props.activeRunId
  if (props.runId) return props.runId
  return selectPrimaryRunId(props.runs)
})

const effectiveRunStatus = computed<string>(() => {
  const target = effectiveRunId.value
  if (!target) return 'idle'
  const found = props.runs.find((r) => r.id === target)
  return String(found?.status ?? 'idle').toLowerCase()
})

const isLiveRun = computed(() => isLiveRunStatus(effectiveRunStatus.value))

// Shared session plan progress
const sessionIdRef = computed(() => props.sessionId ?? null)
const {
  plan,
  progress: planProgress,
  progressPercent: planPercent,
  hasPlan,
} = useSessionPlan(sessionIdRef)

// Live digest for teammate thoughts & headline
const liveDigest = useLiveDigest(() => effectiveRunId.value, {
  autoStream: () => Boolean(effectiveRunId.value),
  storageId: () => props.storageId,
})

// Worktrees across this session
const { groups: worktreeGroups } = useSessionWorktrees({
  projectPath: () => props.workspaceRoot ?? null,
  sessionId: () => props.sessionId ?? null,
  runs: () => props.runs,
  feed: () => props.feed,
  resolveAgentName: nameFor,
})

// Live teammates + topology tasks + board room
const liveTeammates = ref<RunTeammateStatusDto[]>([])
const topology = ref<SessionTopologyDto | null>(null)
const organization = ref<OrganizationDto | null>(null)
const boardMessages = ref<OrganizationMessageDto[]>([])
const boardCursor = ref(0)
const loadingOverview = ref(false)
const loadingBoard = ref(false)
const boardDraft = ref('')
const boardMentions = ref<string[]>([])
const postingBoard = ref(false)
const boardError = ref<string | null>(null)
const pausingHandle = ref<string | null>(null)
const pausedOverrides = ref<Record<string, boolean>>({})

// Steer popover
const steerTarget = ref<TeammateSteerTarget | null>(null)
const steerOpen = ref(false)

interface SwarmWorkerRow {
  key: string
  handle: string
  displayName: string
  role: string | null
  agentSlug: string | null
  taskId: string | null
  taskTitle: string | null
  claimedStepId: string | null
  status: 'running' | 'paused' | 'waiting' | 'completed' | 'failed' | 'idle'
  paused: boolean
  branchName: string | null
  worktreePath: string | null
  thought: string | null
  pendingSteerCount: number
  runId: string | null
}

function normalizeWorkerStatus(raw: string | null | undefined, paused: boolean): SwarmWorkerRow['status'] {
  if (paused) return 'paused'
  const v = String(raw ?? '').trim().toLowerCase()
  if (['running', 'active', 'working', 'waking', 'in_progress'].includes(v)) return 'running'
  if (['waiting', 'queued', 'pending', 'awaiting_approval', 'blocked'].includes(v)) return 'waiting'
  if (['completed', 'done', 'succeeded'].includes(v)) return 'completed'
  if (['failed', 'error', 'cancelled'].includes(v)) return 'failed'
  return 'idle'
}

const feedSubAgents = computed<Array<{ runId: string; node: SubAgentNode }>>(() => {
  void props.feed.revision.value
  const list: Array<{ runId: string; node: SubAgentNode }> = []
  const targetRunId = effectiveRunId.value
  for (const run of props.runs) {
    if (targetRunId && run.id !== targetRunId) continue
    const activity = props.feed.state.value.runs.get(run.id)
    if (!activity) continue
    for (const node of groupRun(activity, isLiveRunStatus(run.status)).agents) {
      list.push({ runId: run.id, node })
    }
  }
  return list
})

const workers = computed<SwarmWorkerRow[]>(() => {
  const byHandle = new Map<string, SwarmWorkerRow>()
  const thoughtsByHandle = liveDigest.teammateThoughtByHandle.value

  for (const tm of liveTeammates.value) {
    const handle = normalizeTeammateHandle(tm.handle)
    const lower = handle.toLowerCase()
    const paused = lower in pausedOverrides.value ? Boolean(pausedOverrides.value[lower]) : Boolean(tm.paused)
    const thought = thoughtsByHandle[lower]?.thought ?? thoughtsByHandle[tm.handle]?.thought ?? tm.latest_summary ?? null
    byHandle.set(lower, {
      key: `tm:${lower}`,
      handle,
      displayName: tm.display_name || nameFor(tm.agent_slug ?? handle, handle),
      role: tm.role ?? null,
      agentSlug: tm.agent_slug ?? null,
      taskId: tm.current_task_id ?? null,
      taskTitle: tm.current_task_title ?? null,
      claimedStepId: tm.claimed_step_id ?? null,
      status: normalizeWorkerStatus(tm.status, paused),
      paused,
      branchName: tm.branch_name ?? null,
      worktreePath: tm.worktree_path ?? null,
      thought,
      pendingSteerCount: tm.pending_steer_count ?? 0,
      runId: effectiveRunId.value,
    })
  }

  for (const { runId, node } of feedSubAgents.value) {
    const rawHandle = node.agent.handle || node.agent.taskKey || node.agent.agentSlug || node.agent.taskId
    const handle = normalizeTeammateHandle(rawHandle)
    const lower = handle.toLowerCase()
    const existing = byHandle.get(lower)
    const thought = thoughtsByHandle[lower]?.thought ?? node.agent.summary ?? null
    if (existing) {
      if (!existing.taskId) existing.taskId = node.agent.taskId
      if (!existing.taskTitle && node.agent.title) existing.taskTitle = node.agent.title
      if (!existing.thought && thought) existing.thought = thought
      continue
    }
    const paused = lower in pausedOverrides.value ? Boolean(pausedOverrides.value[lower]) : false
    byHandle.set(lower, {
      key: `feed:${node.agent.taskId}`,
      handle,
      displayName: nameFor(node.agent.handle ?? node.agent.agentSlug, handle),
      role: node.agent.agentSlug ?? null,
      agentSlug: node.agent.agentSlug ?? null,
      taskId: node.agent.taskId,
      taskTitle: node.agent.title ?? node.agent.reason ?? null,
      claimedStepId: node.agent.taskKey ?? null,
      status: normalizeWorkerStatus(node.status, paused),
      paused,
      branchName: null,
      worktreePath: null,
      thought,
      pendingSteerCount: 0,
      runId,
    })
  }

  // Enrich branch/worktree from worktreeGroups when missing
  for (const wt of worktreeGroups.value) {
    const handle = wt.workerHandle ? normalizeTeammateHandle(wt.workerHandle).toLowerCase() : null
    if (!handle) continue
    const row = byHandle.get(handle)
    if (row) {
      if (!row.branchName && wt.branch) row.branchName = wt.branch
      if (!row.worktreePath && wt.worktreePath) row.worktreePath = wt.worktreePath
    }
  }

  const weight: Record<SwarmWorkerRow['status'], number> = {
    running: 0,
    waiting: 1,
    paused: 2,
    failed: 3,
    idle: 4,
    completed: 5,
  }
  return [...byHandle.values()].sort((a, b) => weight[a.status] - weight[b.status] || a.handle.localeCompare(b.handle))
})

const activeWorkerCount = computed(() => workers.value.filter((w) => w.status === 'running').length)

const topologyTasks = computed<TopologyTaskDto[]>(() => {
  const runs = topology.value?.runs ?? []
  const target = effectiveRunId.value
  const matched = target ? (runs.find((r) => r.run_id === target) ?? runs[0]) : runs[0]
  return matched?.tasks ?? []
})

const boardRoom = computed<OrganizationRoomDto | null>(() => {
  const rooms = organization.value?.rooms ?? []
  return rooms.find((r) => r.kind === 'board')
    ?? rooms.find((r) => r.kind === 'lobby')
    ?? rooms[0]
    ?? null
})

const canPostBoard = computed(() =>
  organization.value?.status === 'active' && boardRoom.value?.is_member === true,
)

const boardMemberNames = computed(() => {
  const map = new Map<string, string>()
  for (const m of organization.value?.members ?? []) {
    map.set(m.id, m.handle ? `@${m.handle}` : m.display_name)
  }
  return map
})

const mentionableHandles = computed<string[]>(() => {
  const set = new Set<string>()
  for (const w of workers.value) set.add(w.handle)
  for (const m of organization.value?.members ?? []) {
    if (m.id !== organization.value?.you_participant_id && m.handle) {
      set.add(normalizeTeammateHandle(m.handle))
    }
  }
  return [...set]
})

const taskSummaryCounts = computed(() => {
  if (hasPlan.value) {
    return {
      done: planProgress.value.completed_steps,
      total: planProgress.value.total_steps,
      percent: planPercent.value,
    }
  }
  const total = topologyTasks.value.length
  const done = topologyTasks.value.filter((item) => ['completed', 'done'].includes(item.status.toLowerCase())).length
  return {
    done,
    total,
    percent: total > 0 ? Math.round((done / total) * 100) : 0,
  }
})

let pollTimer: ReturnType<typeof setInterval> | null = null
let refreshEpoch = 0

async function refreshOverview(): Promise<void> {
  const runId = effectiveRunId.value
  const sessionId = props.sessionId
  const currentEpoch = ++refreshEpoch
  loadingOverview.value = true
  try {
    const jobs: Promise<void>[] = []
    if (runId) {
      jobs.push(
        listRunTeammates(runId, { storageId: props.storageId })
          .then((list) => {
            if (currentEpoch === refreshEpoch) liveTeammates.value = list
          })
          .catch(() => {}),
      )
    } else {
      liveTeammates.value = []
    }
    if (sessionId && typeof api.getSessionTopology === 'function') {
      jobs.push(
        api
          .getSessionTopology(sessionId, {
            ...(runId ? { run_id: runId } : {}),
            include_finished: true,
            max_runs: 1,
            max_tasks: 200,
          })
          .then((view) => {
            if (currentEpoch === refreshEpoch) topology.value = view
          })
          .catch(() => {}),
      )
    }
    await Promise.all(jobs)
  } finally {
    if (currentEpoch === refreshEpoch) loadingOverview.value = false
  }
}

async function refreshBoard(silent = false): Promise<void> {
  const sessionId = props.sessionId
  if (!sessionId || typeof api.getOrganization !== 'function') {
    organization.value = null
    boardMessages.value = []
    return
  }
  if (!silent) loadingBoard.value = true
  try {
    const org = await api.getOrganization(sessionId)
    organization.value = org
    if (!org) {
      boardMessages.value = []
      return
    }
    const room = org.rooms.find((r) => r.kind === 'board')
      ?? org.rooms.find((r) => r.kind === 'lobby')
      ?? org.rooms[0]
      ?? null
    if (!room || typeof api.readOrganizationRoom !== 'function') {
      boardMessages.value = []
      return
    }
    const page = await api.readOrganizationRoom(sessionId, room.id, 0, 80)
    boardMessages.value = Array.isArray(page.items) ? page.items : []
    boardCursor.value = typeof page.next_cursor === 'number' ? page.next_cursor : boardMessages.value.length
  } catch {
    // Organization may not exist yet for new sessions
  } finally {
    if (!silent) loadingBoard.value = false
  }
}

async function refreshAll(): Promise<void> {
  await Promise.all([refreshOverview(), refreshBoard(false)])
}

function toggleBoardMention(handle: string): void {
  if (boardMentions.value.includes(handle)) {
    boardMentions.value = boardMentions.value.filter((h) => h !== handle)
  } else {
    boardMentions.value = [...boardMentions.value, handle]
  }
}

async function postBoardMessage(): Promise<void> {
  const sessionId = props.sessionId
  const room = boardRoom.value
  const content = boardDraft.value.trim()
  if (!sessionId || !room || !content || postingBoard.value || !canPostBoard.value) return
  postingBoard.value = true
  boardError.value = null
  try {
    const msg = await api.postOrganizationMessage(sessionId, room.id, {
      content,
      client_message_id: `swarm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      ...(boardMentions.value.length > 0 ? { mention: [...boardMentions.value] } : {}),
    })
    if (msg && !boardMessages.value.some((m) => m.sequence === msg.sequence)) {
      boardMessages.value = [...boardMessages.value, msg]
    }
    boardDraft.value = ''
    boardMentions.value = []
  } catch (err) {
    boardError.value = err instanceof Error ? err.message : tr('organization.postFailed', isZh.value ? '发送失败' : 'Failed to post')
  } finally {
    postingBoard.value = false
  }
}

function onBoardKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
  event.preventDefault()
  void postBoardMessage()
}

function inspectWorker(worker: SwarmWorkerRow): void {
  if (worker.runId && worker.taskId) {
    selectSubAgent({ runId: worker.runId, taskId: worker.taskId })
  }
  activeTab.value = 'workers'
}

async function toggleWorkerPause(worker: SwarmWorkerRow): Promise<void> {
  if (!worker.runId || pausingHandle.value) return
  pausingHandle.value = worker.handle
  const lower = worker.handle.toLowerCase()
  try {
    if (worker.paused) {
      await resumeRunTeammate(worker.runId, worker.handle, { storageId: props.storageId })
      pausedOverrides.value = { ...pausedOverrides.value, [lower]: false }
    } else {
      await pauseRunTeammate(worker.runId, worker.handle, { storageId: props.storageId })
      pausedOverrides.value = { ...pausedOverrides.value, [lower]: true }
    }
    void refreshOverview()
  } catch {
    // Best-effort pause/resume
  } finally {
    pausingHandle.value = null
  }
}

function openWorkerSteer(worker: SwarmWorkerRow, event: MouseEvent): void {
  if (!worker.runId) return
  const rect = (event.currentTarget as HTMLElement | null)?.getBoundingClientRect()
  const anchorRect: TeammateSteerAnchorRect | null = rect
    ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
    : null
  steerTarget.value = {
    runId: worker.runId,
    handle: worker.handle,
    displayName: worker.displayName,
    status: worker.status,
    paused: worker.paused,
    taskSummary: worker.taskTitle,
    thought: worker.thought,
    anchorRect,
  }
  steerOpen.value = true
}

function openWorktreeInGit(branch: string | null, worktreePath: string | null, workerHandle?: string | null): void {
  focusDockCard({
    card: 'git',
    reason: 'worktree',
    runId: effectiveRunId.value,
    branch,
    worktreePath,
    workerHandle: workerHandle ?? null,
  }, { title: tr('uie.cardTitle.git', 'Git') })
}

function openFullOrganization(): void {
  focusDockCard({
    card: 'organization',
    reason: 'mode-launch',
    runId: effectiveRunId.value,
  }, { title: tr('uie.cardTitle.organization', 'Organization') })
}

function workerStatusLabel(status: SwarmWorkerRow['status']): string {
  switch (status) {
    case 'running': return tr('swarmPanel.status.running', isZh.value ? '执行中' : 'Working')
    case 'paused': return tr('swarmPanel.status.paused', isZh.value ? '已暂停' : 'Paused')
    case 'waiting': return tr('swarmPanel.status.waiting', isZh.value ? '等待中' : 'Waiting')
    case 'completed': return tr('swarmPanel.status.completed', isZh.value ? '已完成' : 'Done')
    case 'failed': return tr('swarmPanel.status.failed', isZh.value ? '异常' : 'Failed')
    default: return tr('swarmPanel.status.idle', isZh.value ? '待命' : 'Idle')
  }
}

function onFocusSwarmEvent(event: Event): void {
  const detail = (event as CustomEvent<{ tab?: SwarmDockTab | null; runId?: string | null; taskId?: string | null }>).detail
  if (!detail) return
  if (detail.tab) activeTab.value = detail.tab
  if (detail.runId && detail.taskId) {
    selectSubAgent({ runId: detail.runId, taskId: detail.taskId })
  }
}

watch(
  () => activeDockFocus.value?.nonce,
  () => {
    const focus = activeDockFocus.value
    if (!focus || focus.card !== 'swarm') return
    if (focus.swarmTab) activeTab.value = focus.swarmTab
  },
  { immediate: true },
)

watch(
  () => [props.sessionId, effectiveRunId.value],
  () => {
    pausedOverrides.value = {}
    void refreshAll()
  },
  { immediate: true },
)

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('tinadec:focus-swarm', onFocusSwarmEvent as EventListener)
  }
  pollTimer = setInterval(() => {
    if (isLiveRun.value || activeTab.value === 'board') {
      void refreshOverview()
      void refreshBoard(true)
    }
  }, 4000)
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('tinadec:focus-swarm', onFocusSwarmEvent as EventListener)
  }
  if (pollTimer !== null) {
    clearInterval(pollTimer)
    pollTimer = null
  }
})
</script>

<template>
  <section class="swarm-workbench" data-testid="swarm-workbench">
    <!-- Top Mission Header -->
    <header class="swarm-header">
      <div class="swarm-header-top">
        <div class="swarm-title-group">
          <Hexagon :size="15" class="swarm-title-icon" aria-hidden="true" />
          <h3 class="swarm-title">{{ t('swarmPanel.title') }}</h3>
          <span class="swarm-status-pill" :class="{ 'is-live': isLiveRun }">
            {{ isLiveRun ? t('swarmPanel.live') : t('swarmPanel.standby') }}
          </span>
        </div>

        <div class="swarm-header-actions">
          <span v-if="spaceOptions?.max_parallel_workers" class="swarm-cap-pill">
            ×{{ spaceOptions.max_parallel_workers }}
          </span>
          <button
            type="button"
            class="swarm-icon-btn"
            :disabled="loadingOverview"
            :title="t('swarmPanel.refresh')"
            data-testid="swarm-refresh-btn"
            @click="refreshAll"
          >
            <RefreshCw :size="13" :class="{ 'is-spinning': loadingOverview }" aria-hidden="true" />
          </button>
        </div>
      </div>

      <!-- Compact Mission Goal & Progress Bar -->
      <div class="swarm-mission-strip">
        <div class="swarm-kpis">
          <span class="swarm-kpi">
            <Users :size="11" aria-hidden="true" />
            <span>{{ t('swarmPanel.kpiWorkers', { active: activeWorkerCount, total: workers.length }) }}</span>
          </span>
          <span class="swarm-kpi">
            <ListChecks :size="11" aria-hidden="true" />
            <span>{{ t('swarmPanel.kpiTasks', { done: taskSummaryCounts.done, total: taskSummaryCounts.total }) }}</span>
          </span>
          <span v-if="worktreeGroups.length > 0" class="swarm-kpi">
            <GitBranch :size="11" aria-hidden="true" />
            <span>{{ worktreeGroups.length }} WT</span>
          </span>
        </div>
        <div v-if="taskSummaryCounts.total > 0" class="swarm-progress-track" role="progressbar" :aria-valuenow="taskSummaryCounts.percent" aria-valuemin="0" aria-valuemax="100">
          <div class="swarm-progress-fill" :style="{ width: `${taskSummaryCounts.percent}%` }" />
        </div>
        <p v-if="plan?.title || liveDigest.headline.value" class="swarm-goal-text">
          {{ plan?.title || liveDigest.headline.value }}
        </p>
      </div>

      <!-- 3-Tab Switcher (Overview / Board / Workers) -->
      <div class="swarm-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          class="swarm-tab"
          :class="{ 'is-active': activeTab === 'overview' }"
          :aria-selected="activeTab === 'overview'"
          data-testid="swarm-tab-overview"
          @click="activeTab = 'overview'"
        >
          <Hexagon :size="12" aria-hidden="true" />
          <span>{{ t('swarmPanel.tabOverview') }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="swarm-tab"
          :class="{ 'is-active': activeTab === 'board' }"
          :aria-selected="activeTab === 'board'"
          data-testid="swarm-tab-board"
          @click="activeTab = 'board'"
        >
          <MessagesSquare :size="12" aria-hidden="true" />
          <span>{{ t('swarmPanel.tabBoard') }}</span>
          <span v-if="boardMessages.length > 0" class="swarm-tab-badge">{{ boardMessages.length }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="swarm-tab"
          :class="{ 'is-active': activeTab === 'workers' }"
          :aria-selected="activeTab === 'workers'"
          data-testid="swarm-tab-workers"
          @click="activeTab = 'workers'"
        >
          <Bot :size="12" aria-hidden="true" />
          <span>{{ t('swarmPanel.tabWorkers') }}</span>
          <span v-if="workers.length > 0" class="swarm-tab-badge">{{ workers.length }}</span>
        </button>
      </div>
    </header>

    <!-- TAB 1: Overview (Roster + Task Queue/Plan + Worktrees) -->
    <div v-if="activeTab === 'overview'" class="swarm-body" data-testid="swarm-overview-body">
      <!-- Section 1: Worker Roster -->
      <section class="swarm-section">
        <div class="swarm-section-head">
          <span class="swarm-section-title">{{ t('swarmPanel.rosterTitle') }}</span>
          <span class="swarm-section-count">{{ workers.length }}</span>
        </div>

        <div v-if="workers.length === 0" class="swarm-empty-inline">
          {{ t('swarmPanel.rosterEmpty') }}
        </div>

        <div v-else class="swarm-roster-list">
          <article
            v-for="worker in workers"
            :key="worker.key"
            class="swarm-worker-card"
            :class="`is-${worker.status}`"
            data-testid="swarm-worker-card"
          >
            <div class="swarm-worker-top">
              <button type="button" class="swarm-worker-ident" @click="inspectWorker(worker)">
                <span class="swarm-status-dot" :class="`is-${worker.status}`" aria-hidden="true" />
                <strong class="swarm-worker-handle">@{{ worker.handle }}</strong>
                <span class="swarm-worker-status">{{ workerStatusLabel(worker.status) }}</span>
              </button>
              <div class="swarm-worker-actions">
                <button
                  v-if="worker.runId && (worker.status === 'running' || worker.paused)"
                  type="button"
                  class="swarm-mini-btn"
                  :disabled="pausingHandle === worker.handle"
                  :title="worker.paused ? t('swarmPanel.resume') : t('swarmPanel.pause')"
                  @click.stop="toggleWorkerPause(worker)"
                >
                  <Play v-if="worker.paused" :size="11" aria-hidden="true" />
                  <Pause v-else :size="11" aria-hidden="true" />
                </button>
                <button
                  v-if="worker.runId"
                  type="button"
                  class="swarm-mini-btn"
                  :title="t('swarmPanel.steer')"
                  @click.stop="openWorkerSteer(worker, $event)"
                >
                  <MessageSquare :size="11" aria-hidden="true" />
                </button>
              </div>
            </div>

            <p v-if="worker.taskTitle || worker.thought" class="swarm-worker-thought">
              {{ worker.taskTitle || worker.thought }}
            </p>

            <div v-if="worker.branchName || worker.claimedStepId" class="swarm-worker-meta">
              <span v-if="worker.claimedStepId" class="swarm-chip">{{ worker.claimedStepId }}</span>
              <button
                v-if="worker.branchName"
                type="button"
                class="swarm-chip is-branch"
                @click.stop="openWorktreeInGit(worker.branchName, worker.worktreePath, worker.handle)"
              >
                <GitBranch :size="10" aria-hidden="true" />
                <span>{{ worker.branchName }}</span>
              </button>
            </div>
          </article>
        </div>
      </section>

      <!-- Section 2: Shared Plan & Dependency Queue (Reuses SessionPlanPanel) -->
      <section class="swarm-section">
        <div class="swarm-section-head">
          <span class="swarm-section-title">{{ t('swarmPanel.tasksTitle') }}</span>
        </div>

        <div v-if="topologyTasks.some((item) => item.dependencies.length > 0)" class="swarm-dep-list">
          <div v-for="task in topologyTasks" :key="task.task_id" class="swarm-dep-row">
            <span class="swarm-dep-key">{{ task.task_key }}</span>
            <span class="swarm-dep-title">{{ task.title }}</span>
            <span v-if="task.handle" class="swarm-chip">@{{ task.handle }}</span>
            <span v-if="task.dependencies.length > 0" class="swarm-dep-chain">
              ← {{ task.dependencies.join(', ') }}
            </span>
          </div>
        </div>

        <div v-if="sessionId" class="swarm-plan-embed">
          <SessionPlanPanel :session-id="sessionId" compact />
        </div>
      </section>

      <!-- Section 3: Parallel Worktree Merge Strip -->
      <section v-if="worktreeGroups.length > 0" class="swarm-section">
        <div class="swarm-section-head">
          <span class="swarm-section-title">{{ t('swarmPanel.worktreesTitle') }}</span>
          <span class="swarm-section-count">{{ worktreeGroups.length }}</span>
        </div>

        <div class="swarm-wt-list">
          <button
            v-for="wt in worktreeGroups"
            :key="wt.id"
            type="button"
            class="swarm-wt-row"
            @click="openWorktreeInGit(wt.branch ?? null, wt.worktreePath ?? null, wt.workerHandle ?? null)"
          >
            <GitBranch :size="12" class="swarm-wt-icon" aria-hidden="true" />
            <div class="swarm-wt-main">
              <span class="swarm-wt-branch">{{ wt.branch || wt.workerLabel || wt.id }}</span>
              <span class="swarm-wt-diff">
                +{{ wt.counts.added }} / ~{{ wt.counts.modified }} / -{{ wt.counts.deleted }}
              </span>
            </div>
            <ArrowUpRight :size="12" aria-hidden="true" />
          </button>
        </div>
      </section>
    </div>

    <!-- TAB 2: Shared Message Board (Reuses Organization 'board' room) -->
    <div v-else-if="activeTab === 'board'" class="swarm-board-pane" data-testid="swarm-board-body">
      <div class="swarm-board-bar">
        <span class="swarm-board-room-name">
          #{{ boardRoom?.title || boardRoom?.kind || 'board' }}
        </span>
        <button type="button" class="swarm-link-btn" @click="openFullOrganization">
          <span>{{ t('swarmPanel.openOrganization') }}</span>
          <ArrowUpRight :size="11" aria-hidden="true" />
        </button>
      </div>

      <div class="swarm-board-stream">
        <div v-if="loadingBoard && boardMessages.length === 0" class="swarm-empty-inline">
          {{ t('swarmPanel.loadingBoard') }}
        </div>
        <div v-else-if="boardMessages.length === 0" class="swarm-empty-inline">
          {{ t('swarmPanel.boardEmpty') }}
        </div>
        <article v-for="msg in boardMessages" :key="msg.sequence" class="swarm-board-msg">
          <div class="swarm-board-msg-head">
            <strong class="swarm-board-author">{{ boardMemberNames.get(msg.sender_id) || msg.sender_display_name || msg.sender_id }}</strong>
            <span class="swarm-board-seq">#{{ msg.sequence }}</span>
          </div>
          <p class="swarm-board-msg-body">{{ msg.content }}</p>
        </article>
      </div>

      <div v-if="canPostBoard" class="swarm-board-composer">
        <div v-if="mentionableHandles.length > 0" class="swarm-mention-row">
          <AtSign :size="11" class="swarm-mention-icon" aria-hidden="true" />
          <button
            v-for="handle in mentionableHandles.slice(0, 8)"
            :key="handle"
            type="button"
            class="swarm-mention-pill"
            :class="{ 'is-selected': boardMentions.includes(handle) }"
            @click="toggleBoardMention(handle)"
          >
            @{{ handle }}
          </button>
        </div>
        <div class="swarm-board-input-row">
          <input
            v-model="boardDraft"
            type="text"
            class="swarm-board-input"
            :placeholder="t('swarmPanel.boardPlaceholder')"
            data-testid="swarm-board-input"
            @keydown="onBoardKeydown"
          />
          <button
            type="button"
            class="swarm-send-btn"
            :disabled="postingBoard || !boardDraft.trim()"
            data-testid="swarm-board-send"
            @click="postBoardMessage"
          >
            <Send :size="12" aria-hidden="true" />
          </button>
        </div>
        <p v-if="boardError" class="swarm-board-error">{{ boardError }}</p>
      </div>
    </div>

    <!-- TAB 3: Workers Drilldown (Reuses SubAgentsPanel directly) -->
    <div v-else class="swarm-workers-pane" data-testid="swarm-workers-body">
      <SubAgentsPanel
        :feed="feed"
        :runs="runs"
        :workspace-root="workspaceRoot"
      />
    </div>

    <!-- Reused Teammate Steer Popover -->
    <TeammateSteerPopover
      v-if="steerTarget"
      v-model:open="steerOpen"
      :run-id="steerTarget.runId"
      :handle="steerTarget.handle"
      :display-name="steerTarget.displayName"
      :status="steerTarget.status"
      :paused="steerTarget.paused"
      :task-summary="steerTarget.taskSummary"
      :thought="steerTarget.thought"
      :anchor-rect="steerTarget.anchorRect"
    />
  </section>
</template>

<style scoped>
.swarm-workbench {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--bg-primary);
  color: var(--text-primary);
}

.swarm-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px 8px;
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.swarm-header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.swarm-title-group {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.swarm-title-icon {
  color: #f59e0b;
  flex-shrink: 0;
}

.swarm-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.swarm-status-pill {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text-muted) 14%, transparent);
  color: var(--text-secondary);
}

.swarm-status-pill.is-live {
  background: color-mix(in srgb, #f59e0b 18%, transparent);
  color: #d97706;
}

.swarm-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.swarm-cap-pill {
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  padding: 2px 6px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}

.swarm-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.swarm-icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.is-spinning {
  animation: swarm-spin 1s linear infinite;
}

@keyframes swarm-spin {
  to { transform: rotate(360deg); }
}

.swarm-mission-strip {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.swarm-kpis {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 11px;
  color: var(--text-secondary);
}

.swarm-kpi {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-variant-numeric: tabular-nums;
}

.swarm-progress-track {
  height: 4px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
  overflow: hidden;
}

.swarm-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: #f59e0b;
  transition: width 0.25s ease;
}

.swarm-goal-text {
  margin: 0;
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.swarm-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  padding: 2px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--text-primary) 5%, transparent);
}

.swarm-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.swarm-tab.is-active {
  background: var(--bg-primary);
  color: var(--text-primary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.swarm-tab-badge {
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}

.swarm-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.swarm-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.swarm-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
}

.swarm-section-count {
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}

.swarm-empty-inline {
  padding: 10px;
  border-radius: 8px;
  border: 1px dashed var(--border-subtle);
  font-size: 12px;
  color: var(--text-muted);
}

.swarm-roster-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.swarm-worker-card {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-secondary);
}

.swarm-worker-card.is-running {
  border-color: color-mix(in srgb, #f59e0b 40%, var(--border-subtle));
}

.swarm-worker-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.swarm-worker-ident {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: transparent;
  padding: 0;
  color: var(--text-primary);
  cursor: pointer;
  min-width: 0;
}

.swarm-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-muted);
  flex-shrink: 0;
}

.swarm-status-dot.is-running { background: #f59e0b; }
.swarm-status-dot.is-completed { background: #3fb950; }
.swarm-status-dot.is-waiting { background: #58a6ff; }
.swarm-status-dot.is-paused { background: #a371f7; }
.swarm-status-dot.is-failed { background: #f85149; }

.swarm-worker-handle {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.swarm-worker-status {
  font-size: 10px;
  color: var(--text-muted);
}

.swarm-worker-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.swarm-mini-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-primary);
  color: var(--text-secondary);
  cursor: pointer;
}

.swarm-mini-btn:hover {
  color: var(--text-primary);
  border-color: var(--border-default, var(--border-subtle));
}

.swarm-worker-thought {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.swarm-worker-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.swarm-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--text-primary) 7%, transparent);
  color: var(--text-secondary);
  border: none;
}

.swarm-chip.is-branch {
  cursor: pointer;
}

.swarm-chip.is-branch:hover {
  background: color-mix(in srgb, #f59e0b 16%, transparent);
  color: var(--text-primary);
}

.swarm-dep-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.swarm-dep-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--bg-secondary);
  font-size: 11px;
}

.swarm-dep-key {
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  font-weight: 600;
  color: var(--text-primary);
}

.swarm-dep-title {
  color: var(--text-secondary);
  flex: 1;
  min-width: 80px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.swarm-dep-chain {
  font-size: 10px;
  color: #d97706;
  font-family: var(--font-mono, monospace);
}

.swarm-plan-embed {
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  overflow: hidden;
}

.swarm-wt-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.swarm-wt-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-secondary);
  color: var(--text-primary);
  cursor: pointer;
  text-align: left;
}

.swarm-wt-row:hover {
  border-color: color-mix(in srgb, #f59e0b 45%, var(--border-subtle));
}

.swarm-wt-icon {
  color: #f1502f;
  flex-shrink: 0;
}

.swarm-wt-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.swarm-wt-branch {
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.swarm-wt-diff {
  font-size: 10px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.swarm-board-pane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.swarm-board-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 11px;
}

.swarm-board-room-name {
  font-weight: 600;
  color: var(--text-secondary);
}

.swarm-link-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  cursor: pointer;
}

.swarm-link-btn:hover {
  color: var(--text-primary);
}

.swarm-board-stream {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.swarm-board-msg {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-secondary);
}

.swarm-board-msg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 4px;
  font-size: 11px;
}

.swarm-board-author {
  color: var(--text-primary);
}

.swarm-board-seq {
  font-size: 10px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.swarm-board-msg-body {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
}

.swarm-board-composer {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px 10px;
  border-top: 1px solid var(--border-subtle);
}

.swarm-mention-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.swarm-mention-icon {
  color: var(--text-muted);
}

.swarm-mention-pill {
  border: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--text-secondary);
  border-radius: 999px;
  padding: 1px 7px;
  font-size: 10px;
  cursor: pointer;
}

.swarm-mention-pill.is-selected {
  background: color-mix(in srgb, #f59e0b 20%, transparent);
  border-color: color-mix(in srgb, #f59e0b 50%, transparent);
  color: var(--text-primary);
}

.swarm-board-input-row {
  display: flex;
  gap: 6px;
}

.swarm-board-input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 12px;
}

.swarm-send-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 7px;
  border: none;
  background: var(--accent-primary, #f59e0b);
  color: #fff;
  cursor: pointer;
}

.swarm-send-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.swarm-board-error {
  margin: 0;
  font-size: 11px;
  color: #f85149;
}

.swarm-workers-pane {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
</style>
