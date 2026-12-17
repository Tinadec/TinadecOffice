<script lang="ts">
let preservedSidebarScrollTop = 0
</script>

<script setup lang="ts">
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useWorkspaceList, freeWorkspaceKey, recentSessionRows, recentWorkspaceSessions, type SidebarSection } from '@/composables/useWorkspaceList'
import { ACTIVITY_LIMIT, useRecentActivity, type ActivityCandidate } from '@/composables/useRecentActivity'
import { presentActivity, type ActivityFacts } from '@/lib/recentActivity'
import { workspaceIcons, type WorkspaceLoadState } from '@/lib/workspaces'
import { selectionKey, selectionIdentity, selectedStorage } from '@/lib/storageScope'
import { useHostAccess } from '@/lib/hostAccess'
import { filterOrdinarySidebarSessions } from '@/components/board/boardSessionFilter'
import {
  Archive,
  ArrowRightLeft,
  ArrowUpRight,
  ChevronRight,
  FolderOpen,
  Globe,
  GripVertical,
  ListChecks,
  MessageSquare,
  MonitorSmartphone,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Pencil,
  Plus,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  TriangleAlert,
  Activity,
  Users,
  ArrowUp,
  ArrowDown,
} from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { api, type BoardEventStreamHandle, type ProjectDto, type SessionDto } from '../api'
import BrandLogo from '@/components/BrandLogo.vue'
import SidebarActivityCard from '@/components/SidebarActivityCard.vue'
import TinadecCalligraphy from '@/components/TinadecCalligraphy.vue'
import PersonalAvatar from '@/components/personal/PersonalAvatar.vue'
import PeerDeviceBadge from '@/components/peers/PeerDeviceBadge.vue'
import CompanionAvatar from '@/components/companion/CompanionAvatar.vue'
import InlineRenameInput from '@/components/InlineRenameInput.vue'
import RowContextMenu, { type RowMenuItem } from '@/components/RowContextMenu.vue'
import { UiButton, UiCheckbox, UiSelectField } from '@/components/ui'
import InfoTip from '@/components/ui/InfoTip.vue'
import { useNotifications } from '@/composables/useNotifications'
import { usePlatform } from '@/composables/usePlatform'
import { usePeerDevices, type PeerMountedWorkspaceDto } from '@/composables/usePeerDevices'
import { openCompanionPopoutWindow } from '@/composables/useCompanionDrawer'
import {
  activeCompanions,
  liveProposals,
  refreshCompanionCenter,
  selectedCompanionId as activeCompanionStoreId,
} from '@/lib/companionStore'
import { homeController } from '@/controllers/HomeController'
import { requestSettingsSection } from '@/lib/pageRequests'
import { errorCodeMessage } from '@/lib/apiError'
import { userProfile } from '@/lib/userProfile'
import { profileNameFits } from '@/lib/profileNameFit'
import { auth } from '@/lib/auth'
import { hasOfficeUpdate } from '@/lib/updateReminderState'

const { t, te, locale } = useI18n()
const { confirm } = useNotifications()
const { isElectronMac, isFullScreen } = usePlatform()

const props = withDefaults(defineProps<{
  projects?: ProjectDto[]
  sessions?: SessionDto[]
  selectedProjectId?: string | null
  selectedSessionId?: string | null
  busy?: boolean
  collapsed?: boolean
  spaceActive?: boolean
  /** The companion centre is the third destination of the view menu; active while its page is open. */
  companionCenterActive?: boolean
  /**
   * The companion centre mounts this same sidebar, with the same brand header and the same footer
   * (profile + the three shell buttons). Only the work-domain middle — new chat, board, the
   * workspace/session list — is replaced by the `#companion-body` slot (or companion navigation).
   */
  companionDomain?: boolean
  panelStyle?: Record<string, string>
  panelDataAttrs?: Record<string, string>
  workspaceLoadStates?: Record<string, WorkspaceLoadState>
}>(), {
  projects: () => [],
  sessions: () => [],
  selectedProjectId: null,
  selectedSessionId: null,
  busy: false,
})

defineSlots<{
  /** Custom middle content for Companion mode (e.g. CompanionContactsRail) sharing the exact AppSidebar topbar & footer shell. */
  'companion-body'?: (props: { collapsed: boolean }) => unknown
}>()

const emit = defineEmits<{
  'select-project': [id: string]
  'select-session': [id: string]
  'create-session': [projectId: string | null]
  'open-project': []
  'go-settings': []
  'go-personal': []
  'go-companion-center': []
  'go-peers': []
  'go-board': []
  /** Companion-domain shortcuts: which view the centre should show next. */
  'companion-nav': [target: 'all' | 'attention' | 'settings']
  'change-view': [mode: 'flat' | 'space']
  'toggle-collapse': []
  'rename-project': [id: string, name: string]
  'rename-session': [id: string, title: string]
  'archive-project': [id: string]
  'archive-session': [id: string]
  'trash-project': [id: string]
  'trash-session': [id: string]
  'migrate-session': [id: string, targetProjectKey: string]
  'edit-workspace': [id: string]
  'retry-workspaces': [key: string]
  'unregister-workspace': [id: string]
}>()

const list = useWorkspaceList()
watch(
  () => (props.companionDomain ? null : [freeWorkspaceKey, ...props.projects.map(selectionKey)]),
  keys => { if (keys) list.reconcile(keys) },
  { immediate: true },
)
const draggedWorkspace = ref<string | null>(null)
const dragOverKey = ref<string | null>(null)
const dragOverAfter = ref(false)
// The free conversation is a block, not a row inside the project order: it moves with the option
// list above it, so it neither starts a drag nor accepts one.
function reorderableWorkspace(key: string) { return key !== freeWorkspaceKey }
function startDrag(event: DragEvent, key: string) {
  if (!reorderableWorkspace(key)) return
  draggedWorkspace.value = key
  if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/x-tinadec-workspace', key) }
}
function dragOverWorkspace(event: DragEvent, key: string) {
  if (!draggedWorkspace.value || !reorderableWorkspace(key)) return
  const row = (event.currentTarget as HTMLElement).getBoundingClientRect()
  dragOverKey.value = key
  dragOverAfter.value = event.clientY > row.top + row.height / 2
}
function dropWorkspace(event: DragEvent, key: string) {
  event.preventDefault()
  if (draggedWorkspace.value && reorderableWorkspace(key)) list.move(draggedWorkspace.value, key, dragOverAfter.value)
  draggedWorkspace.value = null
  dragOverKey.value = null
}
// Drag is the primary gesture, but reordering must not require a pointer.
function reorderWithKeyboard(event: KeyboardEvent, key: string) {
  if (!reorderableWorkspace(key) || !event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
  event.preventDefault()
  list.step(key, event.key === 'ArrowUp' ? -1 : 1)
}
// ---- Option blocks: the same gesture one level up ----
// 最近对话 / 最近活动 / 自由对话 / 项目分组 are siblings inside the workspace list, so the order the
// user drags them into here is the order the list renders.
const draggedSection = ref<SidebarSection | null>(null)
const sectionDragOver = ref<SidebarSection | null>(null)
const sectionDragAfter = ref(false)
function startSectionDrag(event: DragEvent, section: SidebarSection) {
  draggedSection.value = section
  if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/x-tinadec-section', section) }
}
function dragOverSection(event: DragEvent, section: SidebarSection) {
  if (!draggedSection.value) return
  const row = (event.currentTarget as HTMLElement).getBoundingClientRect()
  sectionDragOver.value = section
  sectionDragAfter.value = event.clientY > row.top + row.height / 2
}
function endSectionDrag() {
  draggedSection.value = null
  sectionDragOver.value = null
}
function dropSection(event: DragEvent, section: SidebarSection) {
  event.preventDefault()
  if (draggedSection.value) list.moveSection(draggedSection.value, section, sectionDragAfter.value)
  endSectionDrag()
}
function reorderSectionWithKeyboard(event: KeyboardEvent, section: SidebarSection) {
  if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
  event.preventDefault()
  list.stepSection(section, event.key === 'ArrowUp' ? -1 : 1)
}
const sidebarCompanions = computed(() => activeCompanions.value.slice(0, 3))
const hasPendingCompanionProposal = computed(() =>
  liveProposals.value.some((item) => item.status === 'proposed'),
)

function handleOpenCompanionWindow() {
  void openCompanionPopoutWindow({ companionId: activeCompanionStoreId.value })
}

function handleOpenInterconnectNetwork() {
  requestSettingsSection('peers')
  emit('go-peers')
  if (injectedRouter && currentRoutePath.value !== '/settings') {
    void injectedRouter.push('/settings')
  }
}

// ---- Lifecycle management (context menu + inline rename) ----
interface MenuTarget {
  kind: 'project' | 'session' | 'free'
  id: string
  name: string
  x: number
  y: number
}

const menuTarget = ref<MenuTarget | null>(null)
const renaming = ref<{ kind: 'project' | 'session'; id: string } | null>(null)
const migrationDialog = ref<HTMLDialogElement | null>(null)
const migrationSession = ref<MenuTarget | null>(null)
const migrationProject = ref('')
const migrationProjects = computed(() => props.projects.filter(project => project.storage_id
  && project.availability !== 'error' && project.lifecycle_status === 'active'))
const migrationAllowed = computed(() => menuTarget.value?.kind === 'session' && ordinarySessions.value.some(session => selectionKey(session) === menuTarget.value?.id && !session.project_id) && migrationProjects.value.length > 0)

const menuProject = computed(() => menuTarget.value?.kind === 'project'
  ? props.projects.find(row => selectionKey(row) === menuTarget.value!.id || row.id === menuTarget.value!.id)
  : undefined)
// A registered workspace whose source folder disappeared can neither load nor be archived by
// content, so the menu offers retry plus an explicit unregister instead of dead actions.
const menuProjectUnavailable = computed(() => menuProject.value?.availability === 'error')
const menuItems = computed<RowMenuItem[]>(() => {
  const order: RowMenuItem[] = [
    { key: 'move-up', label: t('sidebar.moveUp'), icon: ArrowUp },
    { key: 'move-down', label: t('sidebar.moveDown'), icon: ArrowDown },
  ]
  // Conversations are listed chronologically inside a workspace and are not reorderable.
  if (menuTarget.value?.kind === 'session') return [
    { key: 'rename', label: t('sidebar.rename'), icon: Pencil },
    ...(migrationAllowed.value ? [{ key: 'migrate', label: t('sidebar.migrateSession'), icon: ArrowRightLeft }] : []),
    { key: 'archive', label: t('sidebar.archive'), icon: Archive },
    { key: 'trash', label: t('sidebar.moveToTrash'), icon: Trash2, danger: true },
  ]
  // The free conversation owns no project record, so it only gets reordering.
  if (menuTarget.value?.kind === 'free') return order
  if (menuProjectUnavailable.value) return [
    { key: 'retry-workspace', label: t('sidebar.retryLoad'), icon: RefreshCw },
    ...order,
    { key: 'unregister-workspace', label: t('sidebar.unregisterWorkspace'), icon: Trash2, danger: true },
  ]
  return [
    { key: 'edit-workspace', label: t('sidebar.editWorkspace'), icon: Pencil },
    ...order,
    { key: 'archive', label: t('sidebar.archive'), icon: Archive },
    { key: 'trash', label: t('sidebar.moveToTrash'), icon: Trash2, danger: true },
  ]
})

function openMenuAtCursor(event: MouseEvent, kind: 'project' | 'session' | 'free', id: string, name: string) {
  menuTarget.value = { kind, id, name, x: event.clientX, y: event.clientY }
}

function openMenuAtButton(event: MouseEvent, kind: 'project' | 'session' | 'free', id: string, name: string) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  menuTarget.value = { kind, id, name, x: rect.left, y: rect.bottom + 4 }
}

function startRename(target: MenuTarget) {
  if (target.kind === 'free') return
  renaming.value = { kind: target.kind, id: target.id }
  if (target.kind === 'project' && !isExpanded(target.id)) toggleExpand(target.id)
}

function submitRename(value: string) {
  const current = renaming.value
  renaming.value = null
  if (!current) return
  if (current.kind === 'project') emit('rename-project', current.id, value)
  else emit('rename-session', current.id, value)
}

function cancelRename() {
  renaming.value = null
}

async function handleMenuSelect(key: string) {
  const target = menuTarget.value
  menuTarget.value = null
  if (!target) return
  if (key === 'edit-workspace') { emit('edit-workspace', target.id); return }
  if (key === 'retry-workspace') { emit('retry-workspaces', target.id); return }
  if (key === 'unregister-workspace') {
    const confirmed = await confirm({
      title: t('sidebar.unregisterWorkspaceConfirmTitle'),
      message: t('sidebar.unregisterWorkspaceConfirmMessage', { name: target.name }),
      confirmLabel: t('sidebar.unregisterWorkspace'),
      destructive: true,
    })
    if (confirmed) emit('unregister-workspace', target.id)
    return
  }
  if (key === 'move-up' || key === 'move-down') {
    const direction = key === 'move-up' ? -1 : 1
    // The free conversation is its own block now, so its arrows step between blocks.
    if (target.kind === 'free') list.stepSection('free', direction)
    else list.step(target.id, direction)
    return
  }
  if (key === 'rename') {
    startRename(target)
    return
  }
  if (key === 'migrate') {
    migrationSession.value = target
    migrationProject.value = migrationProjects.value[0] ? selectionKey(migrationProjects.value[0]) : ''
    await nextTick()
    migrationDialog.value?.showModal()
    return
  }
  if (key === 'archive') {
    if (target.kind === 'project') emit('archive-project', target.id)
    else emit('archive-session', target.id)
    return
  }
  if (key === 'trash') {
    const isProject = target.kind === 'project'
    const confirmed = await confirm({
      title: isProject ? t('sidebar.trashProjectConfirmTitle') : t('sidebar.trashSessionConfirmTitle'),
      message: isProject
        ? t('sidebar.trashProjectConfirmMessage', { name: target.name })
        : t('sidebar.trashSessionConfirmMessage', { name: target.name }),
      confirmLabel: t('sidebar.moveToTrash'),
      destructive: true,
    })
    if (!confirmed) return
    if (isProject) emit('trash-project', target.id)
    else emit('trash-session', target.id)
  }
}
function submitMigration() {
  if (!migrationSession.value || !migrationProjects.value.some(project => selectionKey(project) === migrationProject.value)) return
  emit('migrate-session', migrationSession.value.id, migrationProject.value)
  migrationDialog.value?.close(); migrationSession.value = null
}

// Free conversation is an ordinary list item; it is only the default first entry when the user
// has not moved it. Order is the single source of truth for the project rows.
interface WorkspaceRow { key: string; name: string; project: ProjectDto | null }
const workspaces = computed<WorkspaceRow[]>(() => {
  const candidates: WorkspaceRow[] = [
    { key: freeWorkspaceKey, name: t('chat.freeConversation'), project: null },
    ...props.projects.map(project => ({ key: selectionKey(project), name: project.name, project: project as ProjectDto | null })),
  ]
  const remaining = new Map(candidates.map(workspace => [workspace.key, workspace]))
  const ordered: WorkspaceRow[] = []
  for (const key of list.state.value.order) {
    const workspace = remaining.get(key)
    if (workspace) { ordered.push(workspace); remaining.delete(key) }
  }
  for (const workspace of candidates) if (remaining.has(workspace.key)) ordered.push(workspace)
  return ordered
})
const freeWorkspace = computed(() => workspaces.value.find(workspace => !workspace.project) ?? null)
const projectWorkspaces = computed(() => workspaces.value.filter(workspace => workspace.project))
// Sessions not bound to any project (Codex-style free conversations). The title is not a
// filter: a newly created conversation still carries the default 'Tinadec session' title until
// its first message generates one, so hiding that title made every fresh free conversation
// invisible. Declared with the other session derivations because `allSessions` reads it while
// the option lists below are being evaluated.
// Sidebar Hygiene Rule: filter out background task sessions (`origin === 'board_task'`) from
// ordinary sidebar conversation lists so parallel board runs never spam ordinary chat lists.
const ordinarySessions = computed(() => filterOrdinarySidebarSessions(props.sessions))

const freeSessions = computed(() =>
  ordinarySessions.value.filter((s) => !s.project_id && s.title)
)
function allSessions(key: string): SessionDto[] { return key === freeWorkspaceKey ? freeSessions.value : getProjectSessions(key) }
function shownSessions(key: string) {
  const active = ordinarySessions.value.find(isActiveSession)
  return recentWorkspaceSessions(allSessions(key), active ? selectionKey(active) : null, list.state.value.allKeys.includes(key))
}
function isActiveSession(session: SessionDto) { return session.id === props.selectedSessionId && (!session.storage_id || session.storage_id === selectedStorage.value) }

// ---- Section options (最近对话 / 最近活动 / 分组开关) ----
/**
 * Every conversation the sidebar can reach, newest first, each labelled with its workspace.
 * Both flat lists (最近对话, 最近的活动) read this ranking, and both deliberately ignore the
 * group switches: hiding the grouped rows must not take the shortcuts with them.
 */
const conversationRows = computed(() => {
  const source = new Map<string, string>()
  const rows: SessionDto[] = []
  for (const workspace of workspaces.value) {
    for (const row of allSessions(workspace.key)) {
      const key = selectionKey(row)
      if (source.has(key)) continue
      source.set(key, workspace.name)
      rows.push(row)
    }
  }
  return recentSessionRows(rows, rows.length)
    .map(session => ({ session, projectName: source.get(selectionKey(session)) ?? '' }))
})
const RECENT_CONVERSATION_LIMIT = 8
const recentConversations = computed(() => conversationRows.value.slice(0, RECENT_CONVERSATION_LIMIT))
// The activity cards are taller, so 最近活动 stays at five; 所有活动 is the opt-in full list.
/** A live duration only has to look right, so a half-minute tick is enough. */
const ACTIVITY_CLOCK_MS = 30_000
const activityNow = ref(Date.now())
let activityClock: ReturnType<typeof setInterval> | null = null
/** A live run's duration has to grow; a terminal one does not, so the clock only runs while on. */
function syncActivityClock(enabled: boolean) {
  if (activityClock) { clearInterval(activityClock); activityClock = null }
  if (!enabled) return
  activityNow.value = Date.now()
  activityClock = setInterval(() => { activityNow.value = Date.now() }, ACTIVITY_CLOCK_MS)
}
const activityEnabled = computed(() => list.state.value.activity || list.state.value.allActivity || list.state.value.projectActivity)
/**
 * Every conversation a visible activity view is about to draw a card for. There is no
 * cross-session activity endpoint, so this is precisely the set the composable reads: the five
 * cards 最近活动 shows, the whole list 所有活动 shows, and each project's conversations for 项目活动.
 */
const activityCandidates = computed<ActivityCandidate[]>(() => {
  const state = list.state.value
  if (!state.activity && !state.allActivity && !state.projectActivity) return []
  const rows: ActivityCandidate[] = []
  const seen = new Set<string>()
  const push = (row: ActivityCandidate) => {
    const key = selectionKey(row.session)
    if (seen.has(key)) return
    seen.add(key)
    rows.push(row)
  }
  if (state.activity) conversationRows.value.slice(0, ACTIVITY_LIMIT).forEach(push)
  if (state.allActivity) conversationRows.value.forEach(push)
  if (state.projectActivity) {
    for (const workspace of projectWorkspaces.value) {
      for (const session of allSessions(workspace.key)) push({ session, projectName: workspace.name })
    }
  }
  return rows
})
const { runs: activityRuns, refresh: refreshActivity } = useRecentActivity(
  () => activityCandidates.value,
  { enabled: () => !props.companionDomain && activityEnabled.value },
)
watch(activityEnabled, enabled => {
  if (props.companionDomain) return
  syncActivityClock(enabled)
  if (enabled) void refreshActivity()
})
// A view restored from the local record is already on at mount: without this it would sit on
// "状态未知" until the next session change moved the roster signature.
onMounted(() => {
  if (props.companionDomain || !activityEnabled.value) return
  syncActivityClock(true)
  void refreshActivity()
})
/** One card's worth of facts: the run it lands on, plus whether that roster was ever read. */
function activityCard(candidate: ActivityCandidate) {
  const key = selectionKey(candidate.session)
  // "No run in a roster I read" and "I never read this roster" are different facts: the second
  // one must not render as an idle task.
  const read = key in activityRuns.value
  const run = activityRuns.value[key] ?? null
  return { ...candidate, run, facts: presentActivity(run, candidate.session, activityNow.value, locale.value, read) }
}
const activities = computed(() => conversationRows.value.slice(0, ACTIVITY_LIMIT).map(activityCard))
const allActivities = computed(() => conversationRows.value.map(activityCard))
/** 项目活动: the same project groups, one card per conversation, name dropped from each card. */
function workspaceActivities(workspace: WorkspaceRow) {
  return shownSessions(workspace.key).map(session => activityCard({ session, projectName: workspace.name }))
}
/**
 * What the scrollport renders: one entry per visible block, in the order the options menu holds.
 * The toggles hide a block without touching the flat lists, so conversations stay reachable from
 * 最近对话 / 所有活动 when their groups are off.
 */
type ActivityCardView = ReturnType<typeof activityCard>
interface ActivityItem {
  key: string
  kind: 'activity'
  title: string
  empty: string
  cards: ActivityCardView[]
  /** False for cards nested in a project group, whose header already names the workspace. */
  showWorkspace: boolean
}
interface WorkspaceItem {
  key: string
  kind: 'workspace'
  workspace: WorkspaceRow
  /** 项目对话 draws compact session rows; 项目活动 draws the same conversations as cards. */
  variant: 'rows' | 'activity'
  cards: ActivityCardView[]
}
type ListItem = { key: string; kind: 'recent' } | ActivityItem | WorkspaceItem
const listItems = computed<ListItem[]>(() => {
  const state = list.state.value
  const projectItems = (variant: 'rows' | 'activity'): WorkspaceItem[] => projectWorkspaces.value.map(workspace => ({
    // The variant is part of the key: both toggles on means the same project is rendered twice.
    key: `${variant}:${workspace.key}`,
    kind: 'workspace',
    workspace,
    variant,
    cards: variant === 'activity' ? workspaceActivities(workspace) : [],
  }))
  const items: ListItem[] = []
  for (const section of state.sectionOrder) {
    if (section === 'recent') {
      if (state.recent) items.push({ key: 'recent', kind: 'recent' })
    } else if (section === 'activity') {
      if (state.activity) items.push({ key: 'activity', kind: 'activity', title: t('sidebar.recentActivity'), empty: t('sidebar.activityEmpty'), cards: activities.value, showWorkspace: true })
    } else if (section === 'allActivity') {
      if (state.allActivity) items.push({ key: 'all-activity', kind: 'activity', title: t('sidebar.allActivity'), empty: t('sidebar.activityEmpty'), cards: allActivities.value, showWorkspace: true })
    } else if (section === 'projects') {
      if (state.projectConversations) items.push(...projectItems('rows'))
    } else if (section === 'projectActivity') {
      if (state.projectActivity) items.push(...projectItems('activity'))
    } else if (state.freeConversation && freeWorkspace.value) {
      const workspace = freeWorkspace.value
      items.push({ key: `rows:${workspace.key}`, kind: 'workspace', workspace, variant: 'rows', cards: [] })
    }
  }
  return items
})
const optionsMenuId = `sidebar-workspace-options-${useId()}`
const optionsMenuOpen = ref(false)
const optionsMenuStyle = ref({ left: '0px', top: '0px' })
/** Matches `.sidebar-workspace-options` width; the panel is display:none while closed, so it
 *  cannot be measured before it opens. Change both together. */
const OPTIONS_MENU_WIDTH = 236
function openOptionsMenu(event: MouseEvent) {
  // The native invoker performs the toggle; this only positions the panel under the gear.
  const trigger = event.currentTarget as HTMLButtonElement
  const rect = trigger.getBoundingClientRect()
  optionsMenuStyle.value = {
    left: `${Math.max(8, Math.min(rect.right - OPTIONS_MENU_WIDTH, window.innerWidth - OPTIONS_MENU_WIDTH - 8))}px`,
    top: `${rect.bottom + 6}px`,
  }
}
function updateOptionsMenuState(event: Event) {
  optionsMenuOpen.value = (event as ToggleEvent).newState === 'open'
}
interface SidebarSectionOption { id: SidebarSection; label: string; checked: boolean; toggle: (value: boolean) => void }
const sectionOptions = computed<SidebarSectionOption[]>(() => [
  { id: 'recent', label: t('sidebar.recentConversations'), checked: list.state.value.recent, toggle: list.setRecent },
  { id: 'activity', label: t('sidebar.recentActivity'), checked: list.state.value.activity, toggle: list.setActivity },
  { id: 'allActivity', label: t('sidebar.allActivity'), checked: list.state.value.allActivity, toggle: list.setAllActivity },
  { id: 'projectActivity', label: t('sidebar.projectActivity'), checked: list.state.value.projectActivity, toggle: list.setProjectActivity },
  { id: 'projects', label: t('sidebar.projectConversations'), checked: list.state.value.projectConversations, toggle: list.setProjectConversations },
  { id: 'free', label: t('chat.freeConversation'), checked: list.state.value.freeConversation, toggle: list.setFreeConversation },
])
/** Rows are the blocks themselves, so the panel doubles as the order control for the list. */
const orderedSectionOptions = computed(() => list.state.value.sectionOrder.flatMap((id) => {
  const option = sectionOptions.value.find(candidate => candidate.id === id)
  return option ? [option] : []
}))

const instance = getCurrentInstance()
let injectedRoute: ReturnType<typeof useRoute> | undefined
let injectedRouter: ReturnType<typeof useRouter> | undefined
try {
  if (instance?.appContext.config.globalProperties.$router) {
    injectedRoute = useRoute()
    injectedRouter = useRouter()
  }
} catch {
  injectedRoute = undefined
  injectedRouter = undefined
}

const currentRoutePath = computed(() => injectedRoute?.path ?? '')
const isGlobalBoardActive = computed(() => currentRoutePath.value === '/board')

function isProjectHubActive(project: ProjectDto | null): boolean {
  if (!project) return false
  return currentRoutePath.value === `/projects/${project.id}`
    || currentRoutePath.value === `/projects/${encodeURIComponent(project.id)}`
}

function isProjectRowActive(project: ProjectDto | null): boolean {
  if (!project) {
    return !isGlobalBoardActive.value && !currentRoutePath.value.startsWith('/projects/') && !props.selectedProjectId
  }
  if (isProjectHubActive(project)) return true
  if (isGlobalBoardActive.value || currentRoutePath.value.startsWith('/projects/')) return false
  return project.id === props.selectedProjectId && (!project.storage_id || project.storage_id === selectedStorage.value)
}

const { canAccessBackend } = useHostAccess()
const {
  mountedWorkspaces,
  activeEndpoint: activePeerEndpoint,
  activePeerDevice,
  isActivePeerOfflineReadonly,
  connectDevice: connectPeerDevice,
  refreshAll: refreshPeerDevices,
  switchEndpoint: switchPeerEndpoint,
} = usePeerDevices()

const denvLiveConnected = computed(() => canAccessBackend.value && !isActivePeerOfflineReadonly.value)

const sidebarReconnectingPeer = ref(false)

async function handleReconnectActivePeer() {
  if (activePeerEndpoint.value.kind !== 'peer' || sidebarReconnectingPeer.value) return
  sidebarReconnectingPeer.value = true
  try {
    await connectPeerDevice(activePeerEndpoint.value.deviceId)
    await homeController.refreshProjectsAndSessions().catch(() => {})
    await homeController.loadMessagesAndApprovals().catch(() => {})
  } catch {
    // Error is recorded in usePeerDevices
  } finally {
    sidebarReconnectingPeer.value = false
  }
}

const visibleMountedWorkspaces = computed(() =>
  mountedWorkspaces.value.filter((ws) => ws.visible !== false),
)

function isRemoteMountActive(mount: PeerMountedWorkspaceDto): boolean {
  return (
    activePeerEndpoint.value.kind === 'peer'
    && activePeerEndpoint.value.deviceId === mount.peer_device_id
    && props.selectedProjectId === mount.remote_project_id
  )
}

async function handleSelectRemoteWorkspace(mount: PeerMountedWorkspaceDto) {
  const switchingPeer =
    activePeerEndpoint.value.kind !== 'peer'
    || activePeerEndpoint.value.deviceId !== mount.peer_device_id
  switchPeerEndpoint({ kind: 'peer', deviceId: mount.peer_device_id })
  if (switchingPeer) {
    await homeController.refreshProjectsAndSessions().catch(() => {})
  }
  const targetProject = homeController.projects.value.find((p) => p.id === mount.remote_project_id)
  const key = targetProject ? selectionKey(targetProject) : mount.remote_project_id
  emit('select-project', key)
  if (injectedRouter && currentRoutePath.value !== '/' && currentRoutePath.value !== '/space') {
    void injectedRouter.push('/')
  }
}

async function handleReturnToLocalEndpoint() {
  if (activePeerEndpoint.value.kind === 'local') return
  switchPeerEndpoint('local')
  await homeController.refreshProjectsAndSessions().catch(() => {})
  emit('select-project', '')
}

function openPeerDevicesSettings() {
  requestSettingsSection('peers')
  emit('go-settings')
}

const boardNeedsActionCount = ref(0)
let boardSummaryStream: BoardEventStreamHandle | null = null

async function refreshGlobalBoardBadge() {
  if (props.companionDomain || !canAccessBackend.value) return
  try {
    const summary = await api.getGlobalBoardSummary()
    boardNeedsActionCount.value = Math.max(0, summary.needs_action_count || 0)
  } catch {
    // Graceful offline degradation: keep 0 / previous count silently without error banners.
  }
}

function onBoardSummaryEvent(event: Event) {
  const detail = (event as CustomEvent<{ needs_action_count?: number }>).detail
  if (typeof detail?.needs_action_count === 'number' && Number.isFinite(detail.needs_action_count)) {
    boardNeedsActionCount.value = Math.max(0, detail.needs_action_count)
    return
  }
  void refreshGlobalBoardBadge()
}

function connectGlobalBoardBadgeStream() {
  boardSummaryStream?.close()
  boardSummaryStream = null
  if (props.companionDomain || !canAccessBackend.value) return
  let skipInitialNullSnapshot = true
  try {
    boardSummaryStream = api.subscribeGlobalBoardEvents((evt) => {
      if (evt.summary) {
        skipInitialNullSnapshot = false
        boardNeedsActionCount.value = Math.max(0, evt.summary.needs_action_count || 0)
      } else if (evt.event_type === 'snapshot' && skipInitialNullSnapshot) {
        skipInitialNullSnapshot = false
      } else {
        skipInitialNullSnapshot = false
        void refreshGlobalBoardBadge()
      }
    })
  } catch {
    boardSummaryStream = null
  }
}

watch(
  [canAccessBackend, () => props.companionDomain],
  ([ready, companion]) => {
    if (ready && !companion) {
      void refreshGlobalBoardBadge()
      connectGlobalBoardBadgeStream()
      void refreshPeerDevices().catch(() => {})
      if (activeCompanions.value.length === 0) {
        void refreshCompanionCenter().catch(() => {})
      }
    } else {
      boardSummaryStream?.close()
      boardSummaryStream = null
    }
  },
  { immediate: true },
)

function handleOpenGlobalBoard() {
  emit('go-board')
  if (!instance?.vnode.props?.onGoBoard && currentRoutePath.value !== '/board') {
    void injectedRouter?.push('/board')
  }
}

function getProjectSessions(projectKey: string): SessionDto[] {
  const { id, storageId } = selectionIdentity(projectKey)
  return ordinarySessions.value.filter((s) => (s.project_id ?? null) === id && (!storageId || s.storage_id === storageId) && s.title)
}

function isExpanded(projectId: string): boolean {
  return !list.state.value.collapsedKeys.includes(projectId)
}

function toggleExpand(projectId: string) {
  list.toggle(projectId, 'collapsedKeys')
}

function handleProjectRowClick(workspace: WorkspaceRow) {
  if (!workspace.project) {
    toggleExpand(workspace.key)
    return
  }
  emit('select-project', workspace.key)
  const encodedPath = `/projects/${encodeURIComponent(workspace.project.id)}`
  const rawPath = `/projects/${workspace.project.id}`
  if (currentRoutePath.value !== encodedPath && currentRoutePath.value !== rawPath) {
    void injectedRouter?.push(encodedPath)
  }
}

function handleSessionClick(sessionId: string) {
  emit('select-session', sessionId)
}

function handleNewSession(projectId: string) {
  emit('create-session', projectId)
}

function handleNewThread() {
  const selected = props.projects.find(project => project.id === props.selectedProjectId && (!project.storage_id || project.storage_id === selectedStorage.value))
  emit('create-session', selected ? selectionKey(selected) : null)
}

// Sessions not bound to any project (Codex-style free conversations). The title is
// not a filter: a newly created conversation still carries the default
// 'Tinadec session' title until its first message generates one, so hiding that
// title made every fresh free conversation invisible.

const sidebarListRef = ref<HTMLElement | null>(null)
let lastSidebarListEl: HTMLElement | null = null
let isSidebarScrollReady = false
watch(
  sidebarListRef,
  (el) => {
    if (el) lastSidebarListEl = el
  },
  { flush: 'sync' },
)

function onSidebarListScroll(event: Event) {
  if (!isSidebarScrollReady) return
  const el = sidebarListRef.value ?? (event.currentTarget as HTMLElement | null) ?? lastSidebarListEl
  if (el) preservedSidebarScrollTop = el.scrollTop
}

function restoreSidebarScrollTop() {
  const el = sidebarListRef.value ?? lastSidebarListEl
  if (el && preservedSidebarScrollTop > 0) {
    el.scrollTop = preservedSidebarScrollTop
  }
}

onMounted(() => {
  if (props.companionDomain) return
  // An option that is already on when the window opens still needs its first read; the clock
  // only exists while the view does.
  syncActivityClock(list.state.value.activity)
  if (list.state.value.activity) void refreshActivity()
  restoreSidebarScrollTop()
  isSidebarScrollReady = true
  void nextTick(restoreSidebarScrollTop)
  window.addEventListener('tinadec:board-summary-changed', onBoardSummaryEvent)
})
watch(() => props.busy, (busy, wasBusy) => {
  if (props.companionDomain || !wasBusy || busy) return
  // A finished run is exactly what turns one activity card from "进行中" into its outcome.
  void refreshActivity()
})

// ---- Footer identity ----
// The portrait carries the nickname only while the footer row has room for it in
// full plus clear space before the shell actions. The geometry below mirrors
// `.sidebar-profile` in styles.css (button padding, the name's leading margin,
// the portrait size); the decision itself lives in a pure function so it can be
// exercised without a laid-out document.
const PROFILE_AVATAR_SIZE = 20
const PROFILE_BUTTON_PADDING = 3
const PROFILE_NAME_GAP = 6

const nickname = computed(() => userProfile.nickname.trim())
/** Signed out, the footer names the state instead of a person. */
const displayName = computed(() => (auth.loggedIn.value ? nickname.value : t('settings.personalNotLoggedIn')))
const footerEl = ref<HTMLElement | null>(null)
const footerActionsEl = ref<HTMLElement | null>(null)
const profileNameProbe = ref<HTMLElement | null>(null)
const profileNameShown = ref(false)
const visualNarrow = ref(false)
/** Natural name width, handed to CSS as the end of the reveal (see `.sidebar-profile-name`). */
const profileNameMax = ref(0)
const macSpacerCollapsed = computed(() => Boolean(props.collapsed) || visualNarrow.value || isFullScreen.value)

function px(value: string | null | undefined): number {
  const parsed = Number.parseFloat(value ?? '')
  return Number.isFinite(parsed) ? parsed : 0
}

function measureProfileName() {
  const footer = footerEl.value
  const probe = profileNameProbe.value
  visualNarrow.value = Boolean(footer && footer.clientWidth > 0 && footer.clientWidth <= 60)
  // The collapsed rail is one icon wide and animates; measuring mid-transition
  // would flash the name in and out, so it simply stays off there.
  if (!footer || !probe || props.collapsed) { profileNameShown.value = false; return }
  const styles = getComputedStyle(footer)
  const nameWidth = probe.getBoundingClientRect().width
  profileNameMax.value = Math.ceil(nameWidth)
  profileNameShown.value = profileNameFits({
    footerWidth: footer.clientWidth,
    padding: px(styles.paddingLeft) + px(styles.paddingRight),
    gap: px(styles.columnGap) || px(styles.gap),
    actionsWidth: footerActionsEl.value?.getBoundingClientRect().width ?? 0,
    avatarSize: PROFILE_AVATAR_SIZE,
    buttonPadding: PROFILE_BUTTON_PADDING,
    nameGap: PROFILE_NAME_GAP,
    nameWidth,
  })
}

// Hover keeps a hidden name discoverable: the tooltip names the person the
// portrait belongs to, and drops the redundant repetition once the name is up.
// The accessible name always carries the nickname — the visible text is
// aria-hidden, so a screen reader must not lose the identity when the row narrows.
const profileTitle = computed(() => {
  if (!auth.loggedIn.value) return t('settings.personalLogin')
  return nickname.value && !profileNameShown.value
    ? `${nickname.value} · ${t('sidebar.personal')}`
    : t('sidebar.personal')
})
const profileLabel = computed(() => {
  if (!auth.loggedIn.value) return `${t('settings.personalNotLoggedIn')} · ${t('sidebar.personal')}`
  return nickname.value
    ? `${nickname.value} · ${t('sidebar.personal')}`
    : t('sidebar.personal')
})

async function handleProfileClick(): Promise<void> {
  if (!auth.loggedIn.value) {
    await auth.login()
    return
  }
  emit('go-personal')
}

let footerResizeObserver: ResizeObserver | null = null
onMounted(() => {
  measureProfileName()
  if (typeof ResizeObserver === 'undefined') return
  footerResizeObserver = new ResizeObserver(measureProfileName)
  // Resizing the nav column (or collapsing it) resizes the footer, which is the
  // signal the fit test waits for.
  if (footerEl.value) footerResizeObserver.observe(footerEl.value)
  // The probe measures in the face that is actually loaded: a late webfont swap
  // changes the name's width, and no resize follows it.
  document.fonts?.ready.then(measureProfileName, () => {})
})
onBeforeUnmount(() => {
  isSidebarScrollReady = false
  const listEl = sidebarListRef.value ?? lastSidebarListEl
  if (listEl && listEl.scrollTop > 0) {
    preservedSidebarScrollTop = listEl.scrollTop
  }
  footerResizeObserver?.disconnect()
  footerResizeObserver = null
  if (activityClock) { clearInterval(activityClock); activityClock = null }
  boardSummaryStream?.close()
  boardSummaryStream = null
  window.removeEventListener('tinadec:board-summary-changed', onBoardSummaryEvent)
})
watch([displayName, () => props.collapsed], async () => {
  await nextTick()
  measureProfileName()
})
</script>

<template>
  <aside class="sidebar" :class="{ 'sidebar-collapsed': collapsed, 'sidebar-companion': companionDomain }" :style="panelStyle" v-bind="panelDataAttrs">
    <div
      v-if="isElectronMac"
      class="sidebar-mac-lights-spacer"
      :class="{ 'sidebar-mac-lights-spacer--collapsed': macSpacerCollapsed }"
      data-testid="sidebar-mac-lights-spacer"
      aria-hidden="true"
    />
    <div v-else class="sidebar-topbar">
      <div class="brand">
        <BrandLogo :size="14" class="sidebar-icon brand-logo-icon" />
        <TinadecCalligraphy :size="14" class="sidebar-label brand-calligraphy" />
      </div>
    </div>

    <nav v-if="!companionDomain" class="sidebar-nav">
      <UiButton
        variant="ghost"
        size="sm"
        class="sidebar-nav-item w-full justify-start"
        :disabled="busy || isActivePeerOfflineReadonly"
        :title="isActivePeerOfflineReadonly ? t('peers.sidebar.offlineReadonlyNewChatDisabled') : t('sidebar.newChat')"
        @click="handleNewThread"
      >
        <MessageSquare :size="16" class="sidebar-icon" />
        <span class="sidebar-label">{{ t('sidebar.newChat') }}</span>
      </UiButton>
      <UiButton
        variant="ghost"
        size="sm"
        class="sidebar-nav-item sidebar-nav-board w-full justify-start"
        :class="{ active: isGlobalBoardActive }"
        :aria-current="isGlobalBoardActive ? 'page' : undefined"
        :title="t('board.sidebarGlobalBoard')"
        data-testid="sidebar-global-board"
        @click="handleOpenGlobalBoard"
      >
        <ListChecks :size="16" class="sidebar-icon" />
        <span class="sidebar-label">{{ t('board.sidebarGlobalBoard') }}</span>
        <span
          v-if="boardNeedsActionCount > 0 && !collapsed"
          class="sidebar-board-pill sidebar-extra"
          data-testid="sidebar-board-needs-action"
        >{{ boardNeedsActionCount > 99 ? '99+' : boardNeedsActionCount }}</span>
      </UiButton>
    </nav>

    <!-- Companion domain: the same chrome (topbar + footer), none of the work-domain middle.
         When the host supplies `#companion-body`, it owns the scrollable middle region; otherwise
         fall back to the compact companion navigation shortcuts. -->
    <div
      v-if="companionDomain && $slots['companion-body']"
      class="sidebar-companion-body"
      data-testid="sidebar-companion-body"
    >
      <slot name="companion-body" :collapsed="Boolean(collapsed)" />
    </div>
    <nav v-else-if="companionDomain" class="sidebar-nav sidebar-nav-companion" :aria-label="t('sidebar.companionNav')">
      <UiButton
        variant="ghost"
        size="sm"
        class="sidebar-nav-item w-full justify-start"
        :title="t('sidebar.companionAttention')"
        data-testid="companion-nav-attention"
        @click="emit('companion-nav', 'attention')"
      >
        <TriangleAlert :size="16" class="sidebar-icon" />
        <span class="sidebar-label">{{ t('sidebar.companionAttention') }}</span>
      </UiButton>
      <UiButton
        variant="ghost"
        size="sm"
        class="sidebar-nav-item w-full justify-start"
        :title="t('sidebar.companionAll')"
        data-testid="companion-nav-all"
        @click="emit('companion-nav', 'all')"
      >
        <Activity :size="16" class="sidebar-icon" />
        <span class="sidebar-label">{{ t('sidebar.companionAll') }}</span>
      </UiButton>
      <UiButton
        variant="ghost"
        size="sm"
        class="sidebar-nav-item w-full justify-start"
        :title="t('sidebar.companionSettings')"
        data-testid="companion-nav-settings"
        @click="emit('companion-nav', 'settings')"
      >
        <Users :size="16" class="sidebar-icon" />
        <span class="sidebar-label">{{ t('sidebar.companionSettings') }}</span>
      </UiButton>
    </nav>

    <!-- The heading and the scrollport share one hover region: the "new workspace"
         action belongs to this block, not to the whole sidebar. -->
    <div v-if="!companionDomain" class="workspace-section">
      <div class="workspace-section-heading">
        <button class="workspace-section-toggle" :aria-expanded="!list.state.value.collapsed" aria-controls="sidebar-workspaces" @click="list.state.value.collapsed = !list.state.value.collapsed">
          <span class="sidebar-label">{{ t('sidebar.workspaces') }}</span>
          <ChevronRight :size="13" class="workspace-section-chevron" :class="{ expanded: !list.state.value.collapsed }" />
        </button>
        <button
          type="button"
          class="workspace-section-action workspace-section-option sidebar-extra"
          :aria-label="t('sidebar.workspaceOptions')"
          :title="t('sidebar.workspaceOptions')"
          :aria-expanded="optionsMenuOpen"
          :aria-controls="optionsMenuId"
          aria-haspopup="dialog"
          :popovertarget="optionsMenuId"
          popovertargetaction="toggle"
          @click="openOptionsMenu"
        ><SlidersHorizontal :size="14" /></button>
        <button type="button" class="workspace-section-action workspace-section-add sidebar-extra" :aria-label="t('sidebar.newWorkspace')" :title="t('sidebar.newWorkspace')" @click.stop="emit('open-project')"><Plus :size="14" /></button>
      </div>
      <div
        v-if="activePeerEndpoint.kind === 'peer' && !collapsed"
        class="peer-active-endpoint-bar sidebar-extra"
        data-testid="sidebar-active-peer-bar"
      >
        <PeerDeviceBadge
          :state="activePeerDevice?.last_state ?? 'disconnected'"
          :device-name="activePeerDevice?.display_name ?? activePeerEndpoint.deviceId"
          :offline-readonly="isActivePeerOfflineReadonly"
          compact
        />
        <div class="peer-active-endpoint-actions">
          <button
            v-if="isActivePeerOfflineReadonly"
            type="button"
            class="peer-return-local-btn"
            :disabled="sidebarReconnectingPeer"
            :title="t('peers.shadowBanner.reconnectBtn')"
            :aria-label="t('peers.shadowBanner.reconnectBtn')"
            data-testid="sidebar-peer-reconnect-btn"
            @click="handleReconnectActivePeer"
          ><RefreshCw :size="12" :class="{ 'animate-spin': sidebarReconnectingPeer }" /></button>
          <button
            type="button"
            class="peer-return-local-btn"
            data-testid="sidebar-return-local-btn"
            @click="handleReturnToLocalEndpoint"
          >{{ t('peers.sidebar.backToLocal') }}</button>
        </div>
      </div>
      <div id="sidebar-workspaces" ref="sidebarListRef" class="sidebar-list" :class="{ 'sidebar-list--group-collapsed': list.state.value.collapsed }" @scroll.passive="onSidebarListScroll">
        <!-- One entry per visible block. The four option rows are siblings in this scrollport, so
             the order the options menu holds is literally the order rendered here. -->
        <template v-if="!list.state.value.collapsed">
          <template v-for="item in listItems" :key="item.key">
            <div v-if="item.kind === 'recent'" class="recent-conversations" role="group" :aria-label="t('sidebar.recentConversations')">
              <div class="recent-conversations-heading">{{ t('sidebar.recentConversations') }}</div>
              <div
                v-for="entry in recentConversations"
                :key="selectionKey(entry.session)"
                class="session-row recent-conversation-row"
                :class="{ active: isActiveSession(entry.session) }"
                @contextmenu.prevent="openMenuAtCursor($event, 'session', selectionKey(entry.session), entry.session.title)"
              >
                <button class="session-item" :aria-current="isActiveSession(entry.session) ? 'page' : undefined" :title="`${entry.session.title} · ${entry.projectName}`" @click="handleSessionClick(selectionKey(entry.session))">
                  <MessageSquare :size="13" class="recent-conversation-icon" />
                  <span class="session-title">{{ entry.session.title }}</span>
                  <span class="recent-conversation-source">{{ entry.projectName }}</span>
                </button>
              </div>
              <div v-if="!recentConversations.length" class="session-empty">{{ t('sidebar.noSessions') }}</div>
            </div>
            <div v-else-if="item.kind === 'activity'" class="activity-group" role="group" :aria-label="item.title">
              <div class="activity-group-heading">{{ item.title }}</div>
              <SidebarActivityCard
                v-for="entry in item.cards"
                :key="selectionKey(entry.session)"
                :session="entry.session"
                :project-name="entry.projectName"
                :facts="entry.facts"
                :show-workspace="item.showWorkspace"
                :active="isActiveSession(entry.session)"
                @select="handleSessionClick(selectionKey(entry.session))"
                @menu="openMenuAtCursor($event, 'session', selectionKey(entry.session), entry.session.title)"
              />
              <div v-if="!item.cards.length" class="session-empty">{{ item.empty }}</div>
            </div>
            <div v-else-if="item.kind === 'workspace'" class="project-group" :class="{ 'free-conversation-group': !item.workspace.project }" :data-workspace-key="item.workspace.key">
              <div class="project-row" :class="{
                  active: isProjectRowActive(item.workspace.project),
                  'drag-source': draggedWorkspace === item.workspace.key,
                  'drag-over-before': dragOverKey === item.workspace.key && !dragOverAfter,
                  'drag-over-after': dragOverKey === item.workspace.key && dragOverAfter,
                }"
                :draggable="item.workspace.project !== null" @dragstart.stop="startDrag($event, item.workspace.key)" @dragend="draggedWorkspace = null; dragOverKey = null"
                @dragover.prevent="dragOverWorkspace($event, item.workspace.key)" @drop.stop="dropWorkspace($event, item.workspace.key)"
                @contextmenu.prevent="openMenuAtCursor($event, item.workspace.project ? 'project' : 'free', item.workspace.key, item.workspace.name)" @click="handleProjectRowClick(item.workspace)">
                <button
                  v-if="item.workspace.project"
                  type="button"
                  class="project-row-chevron sidebar-extra"
                  :aria-expanded="isExpanded(item.workspace.key)"
                  :aria-controls="`workspace-sessions-${item.workspace.key}`"
                  :aria-label="`${item.workspace.name} · ${isExpanded(item.workspace.key) ? t('sidebar.collapse') : t('sidebar.expand')}`"
                  :title="isExpanded(item.workspace.key) ? t('sidebar.collapse') : t('sidebar.expand')"
                  data-testid="project-expand-chevron"
                  @mousedown.stop
                  @click.stop="toggleExpand(item.workspace.key)"
                >
                  <ChevronRight :size="12" class="project-chevron-icon" :class="{ expanded: isExpanded(item.workspace.key) }" />
                </button>
                <button class="project-row-main" :title="item.workspace.project?.path ?? item.workspace.name" :aria-current="isProjectHubActive(item.workspace.project) ? 'page' : undefined" :aria-expanded="!item.workspace.project ? isExpanded(item.workspace.key) : undefined" :aria-controls="!item.workspace.project ? `workspace-sessions-${item.workspace.key}` : undefined" :aria-keyshortcuts="'Alt+ArrowUp Alt+ArrowDown'" :data-testid="item.workspace.project ? 'project-row-main' : 'free-row-main'" @keydown="reorderWithKeyboard($event, item.workspace.key)" @click.stop="handleProjectRowClick(item.workspace)">
                  <component :is="item.workspace.project ? workspaceIcons[item.workspace.project.icon ?? 'folder'] ?? FolderOpen : Sparkles" :size="15" class="sidebar-list-item-icon sidebar-icon" :class="`workspace-color-${item.workspace.project?.color ?? 'default'}`" />
                  <span class="sidebar-list-item-text sidebar-label">{{ item.workspace.name }}</span>
                </button>
                <button v-if="item.workspace.project" class="project-row-action sidebar-extra" :aria-label="`${item.workspace.name} · ${t('sidebar.moreActions')}`" :title="t('sidebar.moreActions')" @mousedown.stop @click.stop="openMenuAtButton($event, 'project', item.workspace.key, item.workspace.name)"><MoreHorizontal :size="14" /></button>
                <button class="project-row-action sidebar-extra" :disabled="busy || isActivePeerOfflineReadonly || item.workspace.project?.availability === 'error'" :aria-label="`${item.workspace.name} · ${isActivePeerOfflineReadonly ? t('peers.sidebar.offlineReadonlyNewChatDisabled') : t('sidebar.newChat')}`" :title="isActivePeerOfflineReadonly ? t('peers.sidebar.offlineReadonlyNewChatDisabled') : t('sidebar.newChat')" @mousedown.stop @click.stop="emit('create-session', item.workspace.project ? item.workspace.key : null)"><Plus :size="14" /></button>
              </div>
              <div v-if="isExpanded(item.workspace.key)" :id="`workspace-sessions-${item.workspace.key}`" class="project-sessions sidebar-extra">
                <div v-if="workspaceLoadStates?.[item.workspace.key]?.status === 'loading'" class="session-empty" role="status">{{ t('common.loading') }}</div>
                <div v-else-if="workspaceLoadStates?.[item.workspace.key]?.status === 'error' || item.workspace.project?.availability === 'error'" class="workspace-load-error" role="status">
                  <span :title="workspaceLoadStates?.[item.workspace.key]?.message ?? errorCodeMessage(item.workspace.project?.availability_code, undefined, { t, te }) ?? item.workspace.project?.availability_error">{{ t('home.loadFailed') }}</span><button @click="emit('retry-workspaces', item.workspace.key)">{{ t('common.retry') }}</button>
                </div>
                <template v-if="item.variant === 'rows'">
                  <div v-for="session in shownSessions(item.workspace.key)" :key="selectionKey(session)" class="session-row" :class="{ active: isActiveSession(session) }" @contextmenu.prevent="openMenuAtCursor($event, 'session', selectionKey(session), session.title)">
                    <button class="session-item" :aria-current="isActiveSession(session) ? 'page' : undefined" :title="session.title" @click="handleSessionClick(selectionKey(session))" @dblclick.stop="renaming = { kind: 'session', id: selectionKey(session) }">
                      <InlineRenameInput v-if="renaming?.kind === 'session' && renaming.id === selectionKey(session)" :model-value="session.title" class="session-title" @submit="submitRename" @cancel="cancelRename" /><span v-else class="session-title">{{ session.title }}</span>
                    </button>
                    <button class="session-more" :title="t('sidebar.moreActions')" :aria-label="t('sidebar.moreActions')" @click.stop="openMenuAtButton($event, 'session', selectionKey(session), session.title)"><MoreHorizontal :size="13" /></button>
                  </div>
                </template>
                <!-- Project activity: the same conversations, drawn as activity cards. The group header already
                     names the workspace, so each card drops the trailing name. -->
                <template v-if="item.variant === 'activity'">
                  <SidebarActivityCard
                    v-for="entry in item.cards"
                    :key="`card:${selectionKey(entry.session)}`"
                    :session="entry.session"
                    :project-name="entry.projectName"
                    :facts="entry.facts"
                    :show-workspace="false"
                    :active="isActiveSession(entry.session)"
                    @select="handleSessionClick(selectionKey(entry.session))"
                    @menu="openMenuAtCursor($event, 'session', selectionKey(entry.session), entry.session.title)"
                  />
                </template>
                <div v-if="!allSessions(item.workspace.key).length && (!workspaceLoadStates?.[item.workspace.key] || workspaceLoadStates[item.workspace.key]?.status === 'ready') && item.workspace.project?.availability !== 'error'" class="session-empty">{{ t('sidebar.noSessions') }}</div>
                <button v-if="allSessions(item.workspace.key).length > shownSessions(item.workspace.key).length || list.state.value.allKeys.includes(item.workspace.key)" class="workspace-show-more" @click="list.toggle(item.workspace.key, 'allKeys')">{{ list.state.value.allKeys.includes(item.workspace.key) ? t('sidebar.showFewer') : t('sidebar.showAll') }}</button>
              </div>
            </div>
          </template>
          <div
            v-if="visibleMountedWorkspaces.length > 0"
            class="peer-mounted-group"
            role="group"
            :aria-label="t('peers.sidebar.mountedHeading')"
            data-testid="sidebar-mounted-peer-workspaces"
          >
            <div class="peer-mounted-heading">
              <span>{{ t('peers.sidebar.mountedHeading') }}</span>
              <button
                type="button"
                class="peer-mounted-manage-btn sidebar-extra"
                :title="t('peers.sidebar.managePeers')"
                :aria-label="t('peers.sidebar.managePeers')"
                @click.stop="openPeerDevicesSettings"
              >
                <MonitorSmartphone :size="12" />
              </button>
            </div>
            <div
              v-for="mount in visibleMountedWorkspaces"
              :key="mount.alias_workspace_id"
              class="project-row peer-mounted-row"
              :class="{
                active: isRemoteMountActive(mount),
                'is-offline': mount.offline_readonly || mount.device_state !== 'ready',
              }"
              :data-testid="`sidebar-peer-workspace-${mount.alias_workspace_id}`"
              @click="handleSelectRemoteWorkspace(mount)"
            >
              <button
                type="button"
                class="project-row-main peer-mounted-main"
                :title="mount.offline_readonly || mount.device_state !== 'ready' ? `${mount.name} · ${t('peers.sidebar.offlineHint')}` : `${mount.name} · ${mount.remote_root_path ?? mount.device_display_name}`"
                @click.stop="handleSelectRemoteWorkspace(mount)"
              >
                <FolderOpen :size="15" class="sidebar-list-item-icon sidebar-icon" />
                <span class="sidebar-list-item-text sidebar-label">{{ mount.name }}</span>
              </button>
              <PeerDeviceBadge
                v-if="!collapsed"
                class="sidebar-extra"
                :state="mount.device_state"
                :device-name="mount.device_display_name"
                :offline-readonly="mount.offline_readonly || mount.device_state !== 'ready'"
                compact
              />
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- Calm, unmistakable Autonomous Companions live entry bar directly above the footer -->
    <div v-if="!companionDomain" class="sidebar-companion-bar-wrap">
      <button
        type="button"
        class="sidebar-companion-bar"
        :class="{ 'is-collapsed': collapsed }"
        :title="t('sidebar.myCompanionsHint')"
        :aria-label="t('sidebar.myCompanions')"
        data-testid="sidebar-companion-bar"
        @click="handleOpenCompanionWindow"
      >
        <span class="sidebar-companion-avatars" aria-hidden="true">
          <template v-if="sidebarCompanions.length > 0">
            <span
              v-for="bot in sidebarCompanions"
              :key="bot.id"
              class="sidebar-companion-avatar-slot"
            >
              <CompanionAvatar :companion="bot" :size="20" />
            </span>
          </template>
          <span v-else class="sidebar-companion-fallback-avatar">
            <Sparkles :size="12" />
          </span>
        </span>
        <span class="sidebar-companion-label sidebar-label">{{ t('sidebar.myCompanions') }}</span>
        <span
          v-if="hasPendingCompanionProposal"
          class="sidebar-companion-dot"
          data-testid="sidebar-companion-pending-dot"
          aria-hidden="true"
        />
        <ArrowUpRight :size="13" class="sidebar-companion-arrow sidebar-extra" aria-hidden="true" />
      </button>
    </div>

    <div ref="footerEl" class="sidebar-footer">
      <!-- Identity sits at the far left; the three crystal-clear shell actions stay right-aligned.
           The nickname rides beside the portrait only while the row can hold it whole. -->
      <button
        type="button"
        class="sidebar-profile"
        :class="{ 'sidebar-profile--named': profileNameShown }"
        :title="profileTitle"
        :aria-label="profileLabel"
        @click="handleProfileClick"
      >
        <PersonalAvatar :size="PROFILE_AVATAR_SIZE" :empty="!auth.loggedIn.value" />
        <!-- Rendered whenever there is a name to carry, and animated by width + opacity:
             collapsing it to zero width is what makes the fade reversible mid-resize.
             The cap is the measured natural width, so the reveal never shows a clipped word. -->
        <span
          v-if="displayName"
          class="sidebar-profile-name"
          :class="{ 'sidebar-profile-name--shown': profileNameShown }"
          :style="{ '--profile-name-max': `${profileNameMax}px` }"
          aria-hidden="true"
        >{{ displayName }}</span>
        <!-- Measured, never painted: the fit test needs the name's natural width, which
             a clamped or hidden label cannot report. -->
        <span ref="profileNameProbe" class="sidebar-profile-name-probe" aria-hidden="true">{{ displayName }}</span>
      </button>
      <div ref="footerActionsEl" class="sidebar-footer-actions" :class="{ 'sidebar-footer-actions-collapsed': collapsed }">
        <UiButton
          variant="ghost"
          size="icon"
          class="sidebar-footer-action sidebar-footer-action--denv"
          :title="t('sidebar.openDenv')"
          :aria-label="t('sidebar.openDenv')"
          data-testid="sidebar-denv-btn"
          @click="handleOpenInterconnectNetwork"
        >
          <Globe :size="16" aria-hidden="true" />
          <span
            v-if="denvLiveConnected"
            class="sidebar-action-dot sidebar-action-dot--live"
            data-testid="sidebar-denv-live-dot"
            aria-hidden="true"
          />
        </UiButton>
        <UiButton
          variant="ghost"
          size="icon"
          class="sidebar-footer-action sidebar-footer-action--settings"
          :title="hasOfficeUpdate ? `${t('sidebar.settings')} · ${t('updateReminder.badgeTitle')}` : t('sidebar.settings')"
          :aria-label="t('sidebar.settings')"
          data-testid="sidebar-settings-btn"
          @click="emit('go-settings')"
        >
          <Settings :size="16" aria-hidden="true" />
          <span
            v-if="hasOfficeUpdate"
            class="sidebar-action-dot sidebar-action-dot--update"
            data-testid="settings-update-dot"
            aria-hidden="true"
          />
        </UiButton>
        <UiButton
          variant="ghost"
          size="icon"
          class="sidebar-footer-action"
          :title="collapsed ? t('sidebar.expand') : t('sidebar.collapse')"
          :aria-label="collapsed ? t('sidebar.expand') : t('sidebar.collapse')"
          data-testid="sidebar-collapse-btn"
          @click="emit('toggle-collapse')"
        >
          <component :is="collapsed ? PanelLeftOpen : PanelLeftClose" :size="16" />
        </UiButton>
      </div>
    </div>

    <RowContextMenu
      :visible="menuTarget !== null"
      :x="menuTarget?.x ?? 0"
      :y="menuTarget?.y ?? 0"
      :items="menuItems"
      @select="handleMenuSelect"
      @close="menuTarget = null"
    />
    <div
      :id="optionsMenuId"
      popover
      class="sidebar-workspace-options"
      :style="optionsMenuStyle"
      role="dialog"
      :aria-label="t('sidebar.workspaceOptions')"
      @beforetoggle="updateOptionsMenuState"
    >
      <p class="sidebar-workspace-options-title">{{ t('sidebar.workspaceOptions') }}</p>
      <!-- The row is the hit target: a label wrapping a button does not forward clicks, so the
           row toggles itself and the checkbox stops the bubbling it already handled. The handle at
           the right is the drag source, which keeps a click on the row a toggle. -->
      <div
        v-for="option in orderedSectionOptions"
        :key="option.id"
        class="sidebar-option"
        :class="{
          'drag-source': draggedSection === option.id,
          'drag-over-before': sectionDragOver === option.id && !sectionDragAfter,
          'drag-over-after': sectionDragOver === option.id && sectionDragAfter,
        }"
        :data-section="option.id"
        @click="option.toggle(!option.checked)"
        @dragover.prevent="dragOverSection($event, option.id)"
        @drop.stop="dropSection($event, option.id)"
        @dragend="endSectionDrag"
        @keydown="reorderSectionWithKeyboard($event, option.id)"
      >
        <UiCheckbox
          :model-value="option.checked"
          :aria-label="option.label"
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          @click.stop
          @update:model-value="option.toggle($event)"
        />
        <span class="sidebar-option-label">{{ option.label }}</span>
        <span
          class="sidebar-option-grip"
          role="presentation"
          draggable="true"
          :title="t('sidebar.reorderSection')"
          @click.stop
          @dragstart.stop="startSectionDrag($event, option.id)"
          @dragend="endSectionDrag"
        ><GripVertical :size="13" /></span>
      </div>
    </div>
    <dialog ref="migrationDialog" class="sidebar-migration-dialog ui-pop" aria-labelledby="migration-title" @close="migrationSession = null">
      <form @submit.prevent="submitMigration">
        <h2 id="migration-title">{{ t('sidebar.migrateSession') }}</h2>
        <p>{{ migrationSession?.name }}</p>
        <label><span class="sidebar-migration-label-row">{{ t('sidebar.migrationTarget') }}<InfoTip :text="t('sidebar.migrationExplanation')" /></span><UiSelectField v-model="migrationProject" :aria-label="t('sidebar.migrationTarget')" :options="migrationProjects.map((project) => ({ value: selectionKey(project), label: `${project.name} · ${project.path}` }))" /></label>
        <div><UiButton type="button" variant="ghost" @click="migrationDialog?.close()">{{ t('common.cancel') }}</UiButton><UiButton type="submit" :disabled="!migrationProject || busy">{{ t('sidebar.migrateSession') }}</UiButton></div>
      </form>
    </dialog>
  </aside>
</template>

<style scoped>
/* Native popovers/dialogs live in the top layer, where the panel root's
   backdrop-filter and material background do not reach. They inherit the
   surface tokens but must apply the raised filter themselves. */
.sidebar-workspace-options, .sidebar-migration-dialog { backdrop-filter: var(--material-filter-raised, none); -webkit-backdrop-filter: var(--material-filter-raised, none); }

/* Calm, unmistakable Autonomous Companions live bar directly above the sidebar footer */
.sidebar-companion-bar-wrap {
  padding: 6px 8px 2px;
  flex-shrink: 0;
}
.sidebar-collapsed .sidebar-companion-bar-wrap {
  padding: 6px 6px 2px;
  display: flex;
  justify-content: center;
}
.sidebar-companion-bar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 36px;
  padding: 0 9px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle, var(--border-muted));
  background: color-mix(in srgb, var(--surface-raised, var(--surface-section)) 72%, transparent);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition:
    background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    border-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    transform var(--duration-tap, 120ms) var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1));
}
.sidebar-companion-bar:hover {
  background: var(--surface-hover);
  border-color: var(--border-default, var(--border-muted));
}
.sidebar-companion-bar:active {
  transform: scale(0.98);
}
.sidebar-companion-bar.is-collapsed {
  width: 34px;
  height: 34px;
  padding: 0;
  justify-content: center;
  border-radius: 9px;
}
.sidebar-companion-avatars {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}
.sidebar-companion-avatar-slot {
  display: inline-flex;
  border-radius: 999px;
  box-shadow: 0 0 0 1.5px var(--bg-sidebar, var(--surface-base, #ffffff));
}
.sidebar-companion-avatar-slot + .sidebar-companion-avatar-slot {
  margin-left: -6px;
}
.sidebar-companion-bar.is-collapsed .sidebar-companion-avatar-slot + .sidebar-companion-avatar-slot {
  display: none;
}
.sidebar-companion-fallback-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent-primary) 14%, transparent);
  color: var(--accent-primary);
}
.sidebar-companion-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
}
.sidebar-companion-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
  background: #f59e0b;
  box-shadow: 0 0 0 2px rgba(245, 158, 11, 0.18);
}
.sidebar-companion-bar.is-collapsed .sidebar-companion-dot {
  position: absolute;
  top: 4px;
  right: 4px;
}
.sidebar-companion-arrow {
  flex-shrink: 0;
  color: var(--text-muted);
  opacity: 0.7;
  transition: transform 140ms ease, opacity 140ms ease, color 140ms ease;
}
.sidebar-companion-bar:hover .sidebar-companion-arrow {
  opacity: 1;
  color: var(--text-primary);
  transform: translate(1px, -1px);
}

/* Monochrome active row pills & smooth action icon hover micro-motion */
.sidebar-nav-item,
.sidebar-footer-action {
  transition:
    background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    transform var(--duration-tap, 120ms) var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1));
}
.sidebar-nav-item:active:not(:disabled),
.sidebar-footer-action:active:not(:disabled) {
  transform: scale(0.96);
}
.sidebar-footer-action--denv,
.sidebar-footer-action--settings {
  position: relative;
}
.sidebar-footer-action--denv.is-denv-active {
  background: var(--surface-selected);
  color: var(--text-primary);
}
.sidebar-action-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  pointer-events: none;
  box-shadow: 0 0 0 1.5px var(--bg-sidebar, var(--surface-base, #ffffff));
}
.sidebar-action-dot--update {
  background: var(--text-primary, #18181b);
}
.sidebar-action-dot--live {
  background: #10b981;
}
.sidebar-nav-board.active {
  background: var(--surface-selected);
  color: var(--text-primary);
  font-weight: 500;
}
.sidebar-board-pill {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  background: var(--bg-primary-button, var(--accent-primary));
  color: var(--text-on-primary, #ffffff);
}
.project-row-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  margin-left: 2px;
  margin-right: -4px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  flex-shrink: 0;
  transition:
    color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}
.project-row-chevron:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
.project-chevron-icon {
  transition: transform var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}
.project-chevron-icon.expanded {
  transform: rotate(90deg);
}
.project-row,
.session-row {
  border-radius: 7px;
  border: 1px solid transparent;
  transition:
    background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    border-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}
.project-row:hover,
.session-row:hover {
  background: var(--surface-hover);
}
.project-row.active,
.session-row.active {
  background: var(--surface-selected);
  border-color: var(--border-card-active, var(--border-muted));
}
.session-row .session-item:hover {
  background: transparent;
}
.session-row.active .session-item {
  color: var(--text-primary);
  font-weight: 500;
  background: transparent;
}
.project-row.active .project-row-main {
  color: var(--text-primary);
  font-weight: 500;
}
.project-row-action,
.session-more {
  opacity: 0;
  transform: scale(0.92);
  transition:
    opacity var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    transform var(--duration-tap, 120ms) var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1)),
    background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}
.project-row:hover .project-row-action,
.project-row:focus-within .project-row-action,
.session-row:hover .session-more,
.session-row:focus-within .session-more,
.session-row.active .session-more {
  opacity: 1;
  transform: scale(1);
}
.workspace-section .workspace-section-action {
  opacity: 0;
  pointer-events: none;
  transform: scale(0.92);
  transition:
    opacity var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    transform var(--duration-tap, 120ms) var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1)),
    background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}
.workspace-section:hover .workspace-section-action,
.workspace-section-heading:focus-within .workspace-section-action,
.workspace-section-action[aria-expanded="true"] {
  opacity: 1;
  pointer-events: auto;
  transform: scale(1);
}
.project-row-action:active:not(:disabled),
.session-more:active:not(:disabled),
.workspace-section-action:active:not(:disabled) {
  transform: scale(0.94);
}

/* Section options: a native popover anchored by the invoker, so
   Escape, light dismiss and focus restore stay browser behaviour instead of hand-rolled. */
.sidebar-workspace-options { position: fixed; inset: auto; margin: 0; width: 236px; padding: 6px; border: 1px solid var(--border-default, var(--border-muted)); border-radius: 12px; background: var(--surface-raised); color: var(--text-primary); box-shadow: var(--shadow-panel, var(--shadow-card-subtle)); opacity: 0; transform: translateY(-6px) scale(0.98); transform-origin: top right; pointer-events: none; transition: opacity var(--duration-pop, 180ms) var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--duration-pop, 180ms) var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1)), display var(--duration-pop, 180ms) allow-discrete, overlay var(--duration-pop, 180ms) allow-discrete; }
.sidebar-workspace-options:popover-open { opacity: 1; transform: none; pointer-events: auto; }
@starting-style { .sidebar-workspace-options:popover-open { opacity: 0; transform: translateY(-6px) scale(0.98); } }
.sidebar-workspace-options-title { margin: 4px 8px 6px; font-size: 11px; font-weight: 500; letter-spacing: 0.02em; color: var(--text-muted); }
/* One row = one block of the list below it: the checkbox toggles it, the handle reorders it. */
.sidebar-option { position: relative; display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px; border-radius: 8px; background: transparent; color: var(--text-primary); cursor: pointer; transition: background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)); }
.sidebar-option:hover, .sidebar-option:focus-within { background: var(--surface-hover); }
.sidebar-option-label { flex: 1; min-width: 0; font-size: 12px; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Always faintly visible, never invisible: an affordance nobody knows about is not an affordance. */
.sidebar-option-grip { display: inline-flex; flex: none; align-items: center; justify-content: center; padding: 2px; border-radius: 4px; color: var(--text-muted); opacity: 0.45; cursor: grab; transition: opacity var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)); }
.sidebar-option:hover .sidebar-option-grip, .sidebar-option:focus-within .sidebar-option-grip, .sidebar-option.drag-source .sidebar-option-grip { opacity: 1; }
.sidebar-option-grip:active { cursor: grabbing; }
.sidebar-option.drag-source {
  opacity: 0.55;
  /* Over-damped spring (k 1200, c 80, zeta ~1.15): monotonic settle, no overshoot. */
  transition: opacity 250ms linear(0, 0.068 5%, 0.202 10%, 0.344 15%, 0.473 20%, 0.582 25%, 0.671 30%, 0.742 35%, 0.798 40%, 0.842 45%, 0.877 50%, 0.904 55%, 0.925 60%, 0.942 65%, 0.955 70%, 0.965 75%, 0.973 80%, 0.979 85%, 0.983 90%, 0.987 95%, 0.99 100%);
}
.sidebar-option.drag-over-before::before, .sidebar-option.drag-over-after::after { content: ''; position: absolute; left: 8px; right: 8px; height: 2px; border-radius: 1px; background: var(--accent-primary); pointer-events: none; }
.sidebar-option.drag-over-before::before { top: -1px; }
.sidebar-option.drag-over-after::after { bottom: -1px; }
.sidebar-migration-dialog { width: min(560px, calc(100vw - 32px)); border: 1px solid var(--border-default, var(--border-muted)); border-radius: 12px; padding: 24px; background: var(--surface-raised); color: var(--text-primary); box-shadow: var(--shadow-elevated, var(--shadow-card-subtle)); }
.sidebar-migration-dialog::backdrop { background: color-mix(in srgb, var(--bg-overlay) 65%, transparent); }
.sidebar-migration-dialog form, .sidebar-migration-dialog label { display: grid; gap: 12px; }
.sidebar-migration-dialog form > div { display: flex; justify-content: flex-end; gap: 12px; }
.sidebar-migration-dialog h2 { font-size: 18px; margin: 0; }
.sidebar-migration-dialog select:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
.peer-active-endpoint-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin: 2px 8px 6px;
  padding: 5px 8px;
  border-radius: 8px;
  border: 1px solid var(--border-card-active, var(--border-muted));
  background: var(--surface-raised);
}
.peer-active-endpoint-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.peer-return-local-btn {
  padding: 2px 7px;
  border-radius: 5px;
  border: 1px solid var(--border-card, var(--border-muted));
  background: var(--surface-section);
  color: var(--text-primary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}
.peer-return-local-btn:hover {
  background: var(--surface-hover);
}
.peer-mounted-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-card, var(--border-muted));
}
.peer-mounted-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 8px 4px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
}
.peer-mounted-manage-btn {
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
.peer-mounted-manage-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
.peer-mounted-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-right: 6px;
}
.peer-mounted-row.is-offline .sidebar-list-item-text {
  color: var(--text-secondary);
}
.sidebar-companion-body {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.peer-mounted-main {
  min-width: 0;
  flex: 1;
}
.sidebar-migration-label-row {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
@media (prefers-reduced-motion: reduce) {
  .sidebar-nav-item,
  .sidebar-footer-action,
  .project-row,
  .peer-mounted-row,
  .session-row,
  .project-row-action,
  .session-more,
  .workspace-section .workspace-section-action,
  .sidebar-companion-bar,
  .sidebar-workspace-options,
  .sidebar-option,
  .sidebar-option-grip,
  .sidebar-option.drag-source {
    transition: none;
    transform: none;
  }
}
</style>
