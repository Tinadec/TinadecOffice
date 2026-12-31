<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch, type Component } from 'vue'
import { ArrowLeft, Bot, Boxes, Check, ChevronRight, Cpu, Crown, FileCode2, FileText, Gauge, GitBranch, Image, Infinity as InfinityIcon, Layers, Lightbulb, ListChecks, MessageSquare, Network, Repeat, Search, Settings, ShieldCheck, SlidersHorizontal, Sparkles, Users, Workflow, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { api as baseApi, type AgentModeTopologyDto, type ApprovalPolicySummaryDto, type SpaceOptionsDto } from '@/api'
import { selectedStorage } from '@/lib/storageScope'
import type { PermissionLevel } from '@/types/mode'
import { usePanelStyles } from '@/composables/usePanelStyles'
import { isCommandAvailable, slashCommands, type AppCommand, type CommandHost } from '@/lib/appCommands'
import { renderWorkspaceCommandTemplate, useWorkspaceCommands } from '@/composables/useWorkspaceCommands'
import { composerSettings, pageDepth, parentPage, permissionChoices, type ComposerPage, type PermissionGroup, type PermissionRisk } from '@/lib/composerCommands'
import { homeController } from '@/controllers/HomeController'
import { focusDockCard, tryGetUieStore } from '@/lib/homeDockSync'
import { useStatusLabels } from '@/lib/statusLabels'
import { copyContextAdvanced, copySpaceOptions, normalizeContextAdvanced, resolveModeDefaultSpaceOptions, spaceOptionsEqual } from '@/lib/composerSettings'
import { modeIcon, sortModes } from '@/lib/modePresentation'
import { withoutRetiredModes } from '@/lib/retiredModes'
import { pickLocalized } from '@/lib/packI18n'
import type { DefaultModel } from '@/composables/useDefaultModel'
import type { AgentModels, ModelChoice, NamedStrategy } from '@/composables/useAgentModels'
import type { AgentDirectoryItemDto } from '@/api'
import type { ReasoningEffortChoice } from '@/lib/reasoningEffort'
import type { ContextPolicyParams, ContextStrategyTier } from '@/lib/contextMemoryApi'
import { modeCatalogRevision } from '@/composables/useAgentModesStore'
import { modelCatalogRevision } from '@/composables/useModelCenter'
import { useHostAccess } from '@/lib/hostAccess'
import { isAbortError } from '@/lib/isAbortError'
import { isConnectionLevelError, useNotifications } from '@/composables/useNotifications'
import ReasoningEffortSlider from './ReasoningEffortSlider.vue'
import ModeContextStrategySection from './modeEditor/ModeContextStrategySection.vue'

const COMPOSER_CATALOG_KEY = 'composer-command-catalog'

const props = defineProps<{
  open: boolean
  anchor: HTMLElement | null
  spatial?: boolean
  slashQuery?: string | null
  initialPage?: ComposerPage
  canAttach: boolean
  permission: PermissionLevel
  modeVersionId?: string | null
  spaceOptions?: SpaceOptionsDto | null
  /** The default model (chat route), offered as what an agent without its own model follows. */
  defaultModel?: DefaultModel
  /** The conversation agent's model, shown on the command list. */
  defaultModelLabel?: string
  /** Each agent's own model; the model page sets the conversation agent's, a page below the others'. */
  agentModels?: AgentModels
  /** The session pins the conversation agent to a model, which wins over the agent's own. */
  modelPinned?: boolean
  settingsSaving?: boolean
  settingsError?: string | null
  workspaceRoot?: string | null
  approvalRulesCount?: number
  commandHost: CommandHost
}>()
const emit = defineEmits<{
  close: []
  'focus-composer': []
  attach: [accept: string]
  action: [command: AppCommand]
  'insert-template': [template: string]
  'send-as-text': []
  'update:modeVersionId': [value: string | null]
  'update:permission': [value: PermissionLevel]
  'update:spaceOptions': [value: SpaceOptionsDto]
  'select-mode': [payload: { mode_version_id: string | null; space_options: SpaceOptionsDto }]
  'mode-defaults': [defaults: SpaceOptionsDto | null, hasMode: boolean]
  'manage-models': []
  /** A model chosen for the conversation agent should take effect, so the session pin goes. */
  'clear-model-pin': []
  'mode-label': [value: string, unavailable: boolean, icon: Component]
}>()

const { t, locale } = useI18n()
const { riskLabel } = useStatusLabels()
const { canAccessBackend } = useHostAccess()
const { notify, dismissByKey } = useNotifications()
const { commands: workspaceCommands, refresh: refreshWorkspaceCommands } = useWorkspaceCommands(() => props.workspaceRoot ?? null)

const modeName = (mode: AgentModeTopologyDto) =>
  pickLocalized(mode.i18n, locale.value, 'display_name', mode.display_name) ?? mode.display_name
const modeDescription = (mode: AgentModeTopologyDto) =>
  pickLocalized(mode.i18n, locale.value, 'description', mode.description)?.trim() ?? ''
const { getPanelStyle, getPanelDataAttributes } = usePanelStyles()
const panelStyle = computed(() => getPanelStyle())
const panelDataAttrs = computed(() => getPanelDataAttributes())
const panelRef = ref<HTMLElement | null>(null)
const contentRef = ref<HTMLElement | null>(null)
const searchRef = ref<HTMLInputElement | null>(null)
const position = ref<Record<string, string>>({ position: 'fixed' })
const page = ref<ComposerPage>('root')
const query = ref('')
const rootQuery = ref('')
const index = ref(0)
const modes = ref<AgentModeTopologyDto[]>([])
const loading = ref(false)
const modeError = ref(false)
/** The agent whose model the agent-model page sets. */
const modelAgentId = ref<string | null>(null)
const modelAgent = computed(() => props.agentModels?.agents.value.find(agent => agent.id === modelAgentId.value) ?? null)
/** "Back to the command list" only where back leads there; deeper pages go up one level. */
const backLabel = computed(() => t(pageDepth(page.value) > 1 ? 'common.back' : 'commandPanel.back'))
/** The agent pages wait for the list instead of reading as empty. */
const onModelPage = computed(() => page.value === 'model' || page.value === 'model-agents' || page.value === 'model-agent')
const agentListPending = computed(() => (page.value === 'model-agents' || page.value === 'model-agent')
  && props.agentModels?.loaded.value === false && !props.agentModels.error.value)
/** The agent list could not be read: said on the model pages, with a retry, instead of a silent fallback. */
const agentListFailed = computed(() => onModelPage.value && props.agentModels?.loaded.value === false && props.agentModels.error.value)
let loadSequence = 0
/**
 * The slider moves at once; whenever no write is running it shows the saved value again, so a
 * failed or dropped choice snaps back even when the saved value itself did not change.
 */
const reasoningDraft = ref<ReasoningEffortChoice>('')
watch(() => [props.defaultModel?.reasoningEffort.value ?? '', props.defaultModel?.busy.value ?? false] as const,
  ([value, busy]) => { if (!busy) reasoningDraft.value = value }, { immediate: true })
// Until the agent list is read the slider would point at the default model rather than the one the
// conversation agent runs on; after a failed read it does point there, as the fallback page does.
const showReasoning = computed(() => page.value === 'model'
  && (!props.agentModels || props.agentModels.loaded.value || props.agentModels.error.value)
  && Boolean(props.defaultModel?.reasoningSupported.value))
function stopSliderKeys(event: KeyboardEvent) { if (event.key !== 'Escape') event.stopPropagation() }
function onSearchInput(event: Event) {
  if (event.target instanceof HTMLInputElement) query.value = event.target.value
}
let anchorObserver: ResizeObserver | null = null
let navigationDeleteKey: string | null = null
let pageAnimations: Animation[] = []

function cancelPageAnimations() {
  pageAnimations.forEach(animation => animation.cancel())
  pageAnimations = []
}
function animateContent(offset: number, previousHeight?: number) {
  const panel = panelRef.value
  const content = contentRef.value
  if (!panel || !content || typeof content.animate !== 'function'
      || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const style = getComputedStyle(panel)
  const options = {
    duration: parseFloat(style.getPropertyValue('--command-panel-transition-duration')) || 150,
    easing: style.getPropertyValue('--command-panel-transition-easing').trim() || 'cubic-bezier(0.2, 0, 0, 1)',
  }
  const height = panel.getBoundingClientRect().height
  if (previousHeight && Math.abs(height - previousHeight) > 1 && typeof panel.animate === 'function') {
    const animation = panel.animate([{ height: `${previousHeight}px` }, { height: `${height}px` }], options)
    animation.finished?.catch(() => {})
    pageAnimations.push(animation)
  }
  const animation = content.animate([{ opacity: 0, transform: `translateX(${offset}px)` }, { opacity: 1, transform: 'translateX(0)' }], options)
  animation.finished?.catch(() => {})
  pageAnimations.push(animation)
}
watch(page, async (next, previous) => {
  const previousHeight = panelRef.value?.getBoundingClientRect().height
  cancelPageAnimations()
  await nextTick()
  if (props.open && page.value === next && next !== previous) animateContent(pageDepth(next) < pageDepth(previous) ? -8 : 8, previousHeight)
})

// Only versions this conversation's own storage scope can resolve: a version id borrowed from
// another scope (the user scope, another workspace) freezes into the session and every send then
// fails with mode_unavailable — an error whose advice ("pick a mode again") cannot be followed
// while the picker is itself full of foreign ids.
const availableModes = computed(() => {
  const seen = new Set<string>()
  return sortModes(modes.value.filter(mode => {
    if (mode.status !== 'published' || !mode.latest_published_mode_version_id) return false
    const key = (mode.slug ?? mode.display_name).trim().toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }))
})
const selectedMode = computed(() => availableModes.value
  .find(mode => mode.latest_published_mode_version_id === props.modeVersionId))
const modeDefaults = computed(() =>
  resolveModeDefaultSpaceOptions(
    selectedMode.value?.default_options,
    selectedMode.value?.runtime_policy,
    selectedMode.value?.canvas_layout ?? null,
  ),
)
const space = computed(() =>
  props.spaceOptions ? resolveModeDefaultSpaceOptions(props.spaceOptions) : modeDefaults.value,
)
const activeContextTier = computed<ContextStrategyTier>(() =>
  space.value.context_strategy ?? modeDefaults.value.context_strategy ?? 'managed',
)
const contextStrategyLabel = computed(() =>
  t(`memoryContext.strategy.${activeContextTier.value}.label`),
)
const hasSpaceOverrides = computed(() => {
  if (!props.spaceOptions) return false
  if (props.modeVersionId && !selectedMode.value) return false
  return !spaceOptionsEqual(props.spaceOptions, modeDefaults.value)
})
watch([selectedMode, () => props.modeVersionId, loading, locale], () => {
  emit('mode-label', selectedMode.value ? modeName(selectedMode.value) : t('commandPanel.mode'), !!props.modeVersionId && !selectedMode.value && !loading.value, selectedMode.value ? modeIcon(selectedMode.value.slug) : Layers)
  emit('mode-defaults', selectedMode.value ? modeDefaults.value : null, Boolean(selectedMode.value))
}, { immediate: true })
function applyModePreset(mode: AgentModeTopologyDto, preserveExistingSpace = false) {
  const modeVersionId = mode.latest_published_mode_version_id!
  const nextSpace = preserveExistingSpace && props.spaceOptions
    ? resolveModeDefaultSpaceOptions(props.spaceOptions)
    : resolveModeDefaultSpaceOptions(mode.default_options, mode.runtime_policy, mode.canvas_layout ?? null)
  emit('update:modeVersionId', modeVersionId)
  emit('select-mode', { mode_version_id: modeVersionId, space_options: nextSpace })
}
function resetToPresetDefaults() {
  if (props.settingsSaving) return
  emit('update:spaceOptions', copySpaceOptions(modeDefaults.value))
}
function updateContextStrategy(next: ContextStrategyTier | null) {
  if (props.settingsSaving) return
  emit('update:spaceOptions', {
    ...copySpaceOptions(space.value),
    context_strategy: next ?? modeDefaults.value.context_strategy ?? null,
  })
}
function updateContextAdvanced(next: Partial<ContextPolicyParams>) {
  if (props.settingsSaving) return
  emit('update:spaceOptions', {
    ...copySpaceOptions(space.value),
    context_advanced: normalizeContextAdvanced(next),
  })
}
function resetContextStrategy() {
  if (props.settingsSaving) return
  emit('update:spaceOptions', {
    ...copySpaceOptions(space.value),
    context_strategy: modeDefaults.value.context_strategy ?? null,
    context_advanced: copyContextAdvanced(modeDefaults.value.context_advanced),
  })
}
// A conversation without a mode gets the first published one (Solo when the pack has it) as
// soon as the catalog is known, so its runs never fall back to workspace-defaults' choice.
watch([availableModes, () => props.modeVersionId, loading], ([modes, current, busy]) => {
  if (props.spatial || busy || current || props.settingsSaving || !modes.length) return
  applyModePreset(modes[0]!, true)
})
const workflowName = computed(() => {
  const mode = availableModes.value.find(mode => mode.latest_published_mode_version_id === space.value.workflow_mode_version_id)
  return mode ? modeName(mode) : undefined
})
const currentPermission = computed(() => permissionChoices.find(choice => choice.value === props.permission) ?? permissionChoices[0]!)
const permissionName = computed(() => t(currentPermission.value.label))
const approvalPolicy = ref<ApprovalPolicySummaryDto | null>(homeController.approvalPolicy.value)
const activeRulesCount = computed(() => props.approvalRulesCount ?? homeController.approvalRules.value.length)
const effectiveRiskMax = computed(() => {
  const resolved = approvalPolicy.value ?? homeController.approvalPolicy.value
  if (!resolved) return 'medium'
  if (props.permission.startsWith('delegate-')) {
    return resolved.delegated_risk_max || resolved.risk_max || 'medium'
  }
  return resolved.risk_max || 'medium'
})
async function refreshApprovalPolicy() {
  if (!canAccessBackend.value) return
  try {
    const next = await baseApi.getApprovalPolicy()
    approvalPolicy.value = next
    homeController.approvalPolicy.value = next
  } catch {
    // Fallback to 'medium' when policy endpoint is unavailable.
  }
}
watch(() => homeController.approvalPolicy.value, next => { if (next) approvalPolicy.value = next })
watch(() => [props.open, page.value] as const, ([isOpen, currentPage]) => {
  if (isOpen && currentPage === 'permission') void refreshApprovalPolicy()
}, { immediate: true })
function openRulesTabFromPanel() {
  focusDockCard({ card: 'approval', reason: 'approval', approvalTab: 'rules' })
  if (!tryGetUieStore() && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tinadec:focus-home-dock', { detail: { card: 'approval', approvalTab: 'rules' } }))
  }
  emit('close')
}
const title = computed(() => {
  if (page.value === 'root') return t('composer.commands')
  if (page.value === 'model-agents') return t('commandPanel.modelAgents')
  if (page.value === 'model-agent') return modelAgent.value?.display_name || modelAgent.value?.slug || t('commandPanel.modelAgents')
  if (page.value === 'context-strategy') return t('commandPanel.contextStrategy')
  if (page.value === 'mode-overrides') return t('commandPanel.modeOverrides')
  if (page.value === 'advisor-model') return t('commandPanel.advisorModel')
  if (page.value === 'max-parallel-workers') return t('commandPanel.maxParallelWorkers')
  if (page.value === 'max-worker-turns') return t('commandPanel.maxWorkerTurns')
  return t(`commandPanel.${page.value}`)
})
const activeQuery = computed(() => page.value === 'root' && props.slashQuery != null ? props.slashQuery : query.value)
const catalogError = computed(() => ['mode', 'workflow'].includes(page.value) ? modeError.value : false)

interface Row {
  id: string
  label: string
  hint?: string
  keywords?: string
  value?: string
  icon?: Component
  risk?: PermissionRisk
  group?: PermissionGroup
  checked?: boolean
  switch?: boolean
  submenu?: boolean
  disabled?: boolean
  testId?: string
  run: () => void
}
const icons: Record<string, Component> = {
  model: Sparkles,
  mode: Layers,
  'mode-overrides': SlidersHorizontal,
  'context-strategy': SlidersHorizontal,
  plan: ListChecks,
  spec: FileText,
  agents: Users,
  workflow: Workflow,
  bulletin: MessageSquare,
  worktree: GitBranch,
  advisor: Lightbulb,
  'advisor-model': Cpu,
  'swarm-board': Boxes,
  'hierarchical-delegation': Crown,
  'peer-delegation': Network,
  'strict-review-gate': ShieldCheck,
  'persistent-run': InfinityIcon,
  'max-parallel-workers': Gauge,
  'max-worker-turns': Repeat,
}
function focusActivePage() {
  if (page.value === 'context-strategy') {
    panelRef.value?.querySelector<HTMLElement>('.ctx-segment-btn.active, .ctx-segment-btn, button')?.focus()
    return
  }
  searchRef.value?.focus()
}
function selectPage(next: ComposerPage) {
  if (next === page.value) return
  rootQuery.value = query.value
  query.value = ''
  page.value = next
  index.value = 0
  void nextTick(() => focusActivePage())
}
function back() {
  const parent = parentPage[page.value] ?? 'root'
  page.value = parent
  query.value = parent === 'root' ? rootQuery.value : ''
  index.value = 0
  void nextTick(() => {
    if (props.slashQuery != null) emit('focus-composer')
    else focusActivePage()
  })
}
function modeRows(workflow: boolean): Row[] {
  const selected = workflow ? space.value.workflow_mode_version_id : props.modeVersionId
  // Only a workflow can be "off". A conversation always has a real mode: "follow the default"
  // resolved to whatever workspace-defaults named, often nothing anyone would choose.
  const off: Row[] = workflow ? [{
    id: 'default', label: t('commandPanel.workflowOff'), icon: Workflow, checked: !selected, disabled: props.settingsSaving,
    run: () => emit('update:spaceOptions', { ...copySpaceOptions(space.value), workflow_mode_version_id: null }),
  }] : []
  return [...off, ...availableModes.value.filter(mode => !workflow || mode.edges.length > 0).map(mode => ({
    id: mode.latest_published_mode_version_id!, label: modeName(mode), hint: modeDescription(mode),
    icon: modeIcon(mode.slug),
    keywords: mode.slug ?? '', checked: selected === mode.latest_published_mode_version_id,
    disabled: props.settingsSaving,
    run: () => {
      if (workflow) emit('update:spaceOptions', { ...copySpaceOptions(space.value), workflow_mode_version_id: mode.latest_published_mode_version_id! })
      else applyModePreset(mode)
    },
  }))]
}
const manageModelsRow = (): Row => ({ id: 'manage-models', label: t('composer.modelSwitch.manage'), icon: Settings, run: () => emit('manage-models') })
function choiceName(choice: ModelChoice): string {
  return choice.model || props.defaultModel?.providerName(choice.provider_instance_id) || t('composer.pinnedModelUnknown')
}
function strategyName(strategy: NamedStrategy): string {
  return strategy.kind === 'fixed' ? choiceName(strategy.choice) : t('composer.agentModels.route', { purpose: strategy.purpose })
}
/** The agent's model in a word: its own, else the configured one, else "follow the default". */
function agentModelName(agent: AgentDirectoryItemDto): string {
  const agents = props.agentModels!
  const strategy = agents.ownStrategy(agent) ?? agents.configuredStrategy(agent)
  return strategy ? strategyName(strategy) : t('composer.agentModels.followDefault')
}
/** What "follow the default" leads to for this agent, so the row says it rather than implying the default model. */
function followHint(agent: AgentDirectoryItemDto, conversation: boolean): string {
  const configured = props.agentModels!.configuredStrategy(agent)
  if (configured) return t('composer.agentModels.followConfigured', { model: strategyName(configured) })
  if (conversation) return t('composer.agentModels.followDefaultHint', { model: props.defaultModel?.name.value || t('composer.modelSwitch.none') })
  return t('composer.agentModels.followDefaultOtherHint')
}
/**
 * One agent's choices: follow the default, every configured model and every CLI/ACP runtime. A
 * route given in the agent center shows as the current choice; nothing here replaces it unasked.
 */
function modelChoiceRows(agent: AgentDirectoryItemDto, conversation: boolean, choose: (choice: ModelChoice | null) => void): Row[] {
  const model = props.defaultModel
  const agents = props.agentModels!
  const busy = agents.busy.value || (model?.busy.value ?? false)
  const own = agents.ownStrategy(agent)
  const selected = own?.kind === 'fixed' ? own.choice : null
  const rows: Row[] = []
  if (own?.kind === 'route') rows.push({ id: 'own-route', label: strategyName(own), hint: t('composer.agentModels.routeHint'), icon: Network, checked: true, disabled: true, run: () => {} })
  rows.push({ id: 'follow-default', label: t('composer.agentModels.followDefault'), hint: followHint(agent, conversation), icon: Sparkles,
    keywords: t('commandPanel.kw.followDefault'), checked: !own, disabled: busy, run: () => choose(null) })
  for (const row of model?.models.value ?? []) rows.push({
    id: `${row.provider_instance_id}:${row.model_id}`, label: row.display_name || row.model_id,
    hint: row.provider_display_name ?? undefined, keywords: `${row.model_id} ${row.provider_display_name ?? ''}`, icon: Sparkles,
    checked: selected?.provider_instance_id === row.provider_instance_id && selected.model === row.model_id, disabled: busy,
    run: () => choose({ provider_instance_id: row.provider_instance_id, model: row.model_id }),
  })
  for (const runtime of model?.runtimes.value ?? []) rows.push({
    id: `runtime:${runtime.provider_instance_id}`, label: runtime.display_name, hint: t('composer.agentModels.runtime'),
    keywords: `${runtime.display_name} ${t('commandPanel.kw.runtime')}`, icon: Bot,
    checked: selected?.provider_instance_id === runtime.provider_instance_id && !selected.model, disabled: busy,
    run: () => choose({ provider_instance_id: runtime.provider_instance_id, model: null }),
  })
  if (model?.loaded.value && !model.models.value.length && !model.runtimes.value.length)
    rows.push({ id: 'no-models', label: t('composer.modelSwitch.empty'), icon: Sparkles, disabled: true, run: () => {} })
  return rows
}
/**
 * The conversation agent's model, then the way to the other agents. Until the agent list is read
 * (or when the session's conversation agent is not in it) this page sets the default model, as it
 * always did, rather than offering nothing; a failed read says so above the rows.
 */
function modelPageRows(): Row[] {
  const agents = props.agentModels
  const conversation = agents?.loaded.value ? agents.conversationAgent.value : null
  if (!agents || !conversation) {
    const model = props.defaultModel
    const choices: Row[] = (model?.models.value ?? []).map(row => ({
      id: `${row.provider_instance_id}:${row.model_id}`, label: row.display_name || row.model_id,
      hint: row.provider_display_name ?? undefined, keywords: `${row.model_id} ${row.provider_display_name ?? ''}`, icon: Sparkles,
      checked: model?.isCurrent(row.provider_instance_id, row.model_id) ?? false, disabled: model?.busy.value ?? false,
      run: () => { void model?.choose(row.provider_instance_id, row.model_id) },
    }))
    if (model?.loaded.value && !choices.length)
      choices.push({ id: 'no-models', label: t('composer.modelSwitch.empty'), icon: Sparkles, disabled: true, run: () => {} })
    return [...choices, manageModelsRow()]
  }
  const rows = modelChoiceRows(conversation, true, choice => {
    // The session pin wins over the agent's own model, so it goes — but only once the choice is saved.
    void agents.setModel(conversation, choice).then(saved => { if (saved && props.modelPinned) emit('clear-model-pin') })
  })
  const ownModels = agents.otherAgents.value.filter(agent => agents.ownStrategy(agent)).length
  rows.push({ id: 'model-agents', label: t('commandPanel.modelAgents'), hint: t('commandPanel.modelAgentsHint'), icon: Users,
    keywords: t('commandPanel.kw.agentModels'), value: ownModels ? t('composer.agentModels.ownCount', { count: ownModels }) : undefined,
    submenu: true, testId: 'command-panel-model-agents', run: () => selectPage('model-agents') })
  rows.push(manageModelsRow())
  return rows
}
function otherAgentRows(): Row[] {
  const agents = props.agentModels
  if (!agents?.loaded.value) return []
  return agents.otherAgents.value.map(agent => ({
    id: `agent:${agent.id}`, label: agent.display_name || agent.slug,
    hint: agents.usageInMode(agent) ? t('composer.agentModels.inMode') : undefined, keywords: agent.slug, icon: Bot,
    value: agentModelName(agent), submenu: true, testId: `command-panel-agent-${agent.slug}`,
    run: () => { modelAgentId.value = agent.id; selectPage('model-agent') },
  }))
}
const PARALLEL_WORKER_CHOICES: ReadonlyArray<number | null> = [null, 2, 4, 6, 8, 12]
const WORKER_TURN_CHOICES: ReadonlyArray<number | null> = [null, 24, 48, 64, 96, 120]

const advisorModelLabel = computed(() => {
  const sel = space.value.advisor_model
  if (!sel?.provider_instance_id && !sel?.model) return t('commandPanel.advisorModelAuto')
  const matched = props.defaultModel?.models.value.find(
    m => m.provider_instance_id === sel.provider_instance_id && m.model_id === sel.model,
  )
  return matched?.display_name || sel.model || props.defaultModel?.providerName(sel.provider_instance_id ?? '') || t('commandPanel.advisorModelAuto')
})

function advisorModelRows(): Row[] {
  const current = space.value.advisor_model
  const isAuto = !current?.provider_instance_id && !current?.model
  const rows: Row[] = [
    {
      id: 'advisor-model-auto',
      label: t('commandPanel.advisorModelAuto'),
      hint: t('commandPanel.advisorModelAutoHint'),
      icon: Sparkles,
      checked: isAuto,
      disabled: props.settingsSaving,
      run: () => emit('update:spaceOptions', { ...copySpaceOptions(space.value), advisor_model: null }),
    },
  ]
  for (const row of props.defaultModel?.models.value ?? []) {
    rows.push({
      id: `advisor:${row.provider_instance_id}:${row.model_id}`,
      label: row.display_name || row.model_id,
      hint: row.provider_display_name ?? undefined,
      keywords: `${row.model_id} ${row.provider_display_name ?? ''}`,
      icon: Cpu,
      checked: current?.provider_instance_id === row.provider_instance_id && current?.model === row.model_id,
      disabled: props.settingsSaving,
      run: () => emit('update:spaceOptions', {
        ...copySpaceOptions(space.value),
        advisor_enabled: true,
        advisor_model: { provider_instance_id: row.provider_instance_id, model: row.model_id },
      }),
    })
  }
  return rows
}

function parallelWorkersRows(): Row[] {
  const current = space.value.max_parallel_workers ?? null
  return PARALLEL_WORKER_CHOICES.map(val => ({
    id: val === null ? 'parallel-default' : `parallel-${val}`,
    label: val === null ? t('commandPanel.limitDefault') : String(val),
    icon: Gauge,
    checked: current === val,
    disabled: props.settingsSaving,
    run: () => emit('update:spaceOptions', { ...copySpaceOptions(space.value), max_parallel_workers: val }),
  }))
}

function workerTurnsRows(): Row[] {
  const current = space.value.max_worker_turns ?? null
  return WORKER_TURN_CHOICES.map(val => ({
    id: val === null ? 'turns-default' : `turns-${val}`,
    label: val === null ? t('commandPanel.limitDefault') : String(val),
    icon: Repeat,
    checked: current === val,
    disabled: props.settingsSaving,
    run: () => emit('update:spaceOptions', { ...copySpaceOptions(space.value), max_worker_turns: val }),
  }))
}

const modeOverrideEntries = computed(() =>
  composerSettings.filter(setting => setting.group === 'mode-override' && (!('surface' in setting) || setting.surface !== 'space' || props.spatial)),
)
const activeEnabledFeatureCount = computed(() => {
  let count = 0
  for (const setting of modeOverrideEntries.value) {
    if ('toggle' in setting && Boolean(space.value[setting.toggle])) {
      count += 1
    } else if (setting.id === 'workflow' && Boolean(space.value.workflow_mode_version_id)) {
      count += 1
    } else if (setting.id === 'advisor-model' && Boolean(space.value.advisor_model?.provider_instance_id || space.value.advisor_model?.model)) {
      count += 1
    } else if (setting.id === 'max-parallel-workers' && space.value.max_parallel_workers != null) {
      count += 1
    } else if (setting.id === 'max-worker-turns' && space.value.max_worker_turns != null) {
      count += 1
    }
  }
  return count
})
function settingRowFromEntry(setting: (typeof composerSettings)[number]): Row {
  const toggle = 'toggle' in setting ? setting.toggle : null
  const submenu = 'page' in setting ? setting.page : null
  const currentValue = setting.id === 'model'
    ? props.defaultModelLabel
    : setting.id === 'mode'
      ? (selectedMode.value ? modeName(selectedMode.value) : t('commandPanel.mode'))
      : setting.id === 'permission'
        ? permissionName.value
        : setting.id === 'context-strategy'
          ? contextStrategyLabel.value
          : setting.id === 'mode-overrides'
            ? (activeEnabledFeatureCount.value > 0
              ? t('commandPanel.modeOverridesCount', { count: activeEnabledFeatureCount.value })
              : t('commandPanel.modeOverridesDefault'))
            : setting.id === 'workflow'
              ? workflowName.value ?? (space.value.workflow_mode_version_id ? t('commandPanel.unavailableSelection') : t('commandPanel.off'))
              : setting.id === 'advisor-model'
                ? advisorModelLabel.value
                : setting.id === 'max-parallel-workers'
                  ? (space.value.max_parallel_workers != null ? String(space.value.max_parallel_workers) : t('commandPanel.limitDefault'))
                  : setting.id === 'max-worker-turns'
                    ? (space.value.max_worker_turns != null ? String(space.value.max_worker_turns) : t('commandPanel.limitDefault'))
                    : undefined
  return {
    id: setting.id, label: t(setting.label), hint: t(setting.hint),
    keywords: t(setting.keywords),
    icon: setting.id === 'permission' ? currentPermission.value.icon : setting.id === 'mode' && selectedMode.value ? modeIcon(selectedMode.value.slug) : icons[setting.id],
    risk: setting.id === 'permission' ? currentPermission.value.risk : undefined, value: currentValue,
    switch: !!toggle, checked: toggle ? Boolean(space.value[toggle]) : undefined, submenu: !!submenu,
    disabled: props.settingsSaving,
    run: () => {
      if (toggle) emit('update:spaceOptions', { ...copySpaceOptions(space.value), [toggle]: !space.value[toggle] })
      else if (submenu) selectPage(submenu)
    },
  }
}
const allRows = computed<Row[]>(() => {
  if (page.value === 'context-strategy') return []
  if (page.value === 'permission') return permissionChoices.map(choice => ({
    id: choice.value, label: t(choice.label), hint: t(choice.hint), icon: choice.icon, risk: choice.risk, group: choice.group, checked: props.permission === choice.value,
    disabled: props.settingsSaving, run: () => emit('update:permission', choice.value),
  }))
  if (page.value === 'mode' || page.value === 'workflow') return modeRows(page.value === 'workflow')
  if (page.value === 'mode-overrides') return modeOverrideEntries.value.map(settingRowFromEntry)
  if (page.value === 'advisor-model') return advisorModelRows()
  if (page.value === 'max-parallel-workers') return parallelWorkersRows()
  if (page.value === 'max-worker-turns') return workerTurnsRows()
  if (page.value === 'model') return modelPageRows()
  if (page.value === 'model-agents') return otherAgentRows()
  if (page.value === 'model-agent') {
    const agents = props.agentModels
    const agent = modelAgent.value
    if (!agents?.loaded.value || !agent) return []
    return modelChoiceRows(agent, false, choice => { void agents.setModel(agent, choice) })
  }
  const rows: Row[] = [
    { id: 'image', label: t('chat.addImage'), hint: props.canAttach ? undefined : t('commandPanel.attachmentsBusy'), keywords: t('commandPanel.kw.image'), icon: Image, disabled: !props.canAttach, testId: 'composer-attach-image', run: () => emit('attach', 'image/*') },
    { id: 'file', label: t('chat.addFile'), hint: props.canAttach ? undefined : t('commandPanel.attachmentsBusy'), keywords: t('commandPanel.kw.file'), icon: FileText, disabled: !props.canAttach, testId: 'composer-attach-file', run: () => emit('attach', '') },
  ]
  // Only core orthogonal settings stay at root; mode-owned toggles live under "mode-overrides".
  for (const setting of composerSettings) {
    if (setting.group === 'mode-override') continue
    if ('surface' in setting && setting.surface === 'space' && !props.spatial) continue
    rows.push(settingRowFromEntry(setting))
  }
  for (const command of slashCommands().filter(command => command.group !== 'settings' && isCommandAvailable(command, props.commandHost))) {
    rows.push({
      id: command.id,
      label: t(command.labelKey),
      hint: command.hintKey ? t(command.hintKey) : undefined,
      keywords: `${command.slash} ${(command.keywordKeys ?? []).map(key => t(key)).join(' ')} ${(command.keywords ?? []).join(' ')}`,
      value: `/${command.slash}`,
      icon: Network,
      testId: `composer-command-${command.id}`,
      run: () => emit('action', command),
    })
  }
  const builtInSlashes = new Set(slashCommands().map(command => command.slash?.toLowerCase()).filter(Boolean))
  for (const wsCmd of workspaceCommands.value) {
    const effectiveSlash = builtInSlashes.has(wsCmd.slash) ? `ws:${wsCmd.slash}` : wsCmd.slash
    rows.push({
      id: wsCmd.id,
      label: wsCmd.name,
      hint: wsCmd.description || t('palette.workspaceCommandHint'),
      keywords: `${effectiveSlash} ${wsCmd.slash} ${wsCmd.path} ${wsCmd.hint ?? ''}`,
      value: `/${effectiveSlash}`,
      icon: FileCode2,
      testId: `composer-workspace-command-${wsCmd.slash}`,
      run: () => {
        const raw = activeQuery.value.trim().replace(/^\/+/, '')
        const parts = raw.split(/\s+/)
        const trailingArg = props.slashQuery != null && parts.length > 1 ? parts.slice(1).join(' ').trim() : ''
        emit('insert-template', renderWorkspaceCommandTemplate(wsCmd, trailingArg))
      },
    })
  }
  return rows
})
const rows = computed(() => {
  const rawSearch = activeQuery.value.trim().replace(/^\/+/, '').toLowerCase()
  const firstToken = rawSearch.split(/\s+/)[0] ?? ''
  return allRows.value
    .filter(row => {
      if (!rawSearch) return true
      const hay = `${row.label} ${row.hint ?? ''} ${row.keywords ?? ''} ${row.value ?? ''}`.toLowerCase()
      if (hay.includes(rawSearch)) return true
      if (props.slashQuery != null && firstToken && row.value?.toLowerCase().startsWith(`/${firstToken}`)) return true
      return false
    })
    .sort((a, b) => {
      if (!rawSearch) return 0
      const exact = (row: Row) => row.id === firstToken || row.value?.toLowerCase() === `/${firstToken}` ? 0 : 1
      return exact(a) - exact(b)
    })
})
watch(rows, () => { index.value = Math.max(0, rows.value.findIndex(row => !row.disabled)) })

function activate(row = rows.value[index.value]) {
  if (!row || row.disabled) return
  row.run()
  if (!row.submenu) emit('close')
}
function keydown(event: KeyboardEvent): boolean {
  if (!props.open || event.isComposing || event.keyCode === 229) return false
  const deleting = event.key === 'Backspace' || event.key === 'Delete'
  if (deleting && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    if (event.repeat && navigationDeleteKey === event.key) {
      event.preventDefault()
      return true
    }
    const target = event.target
    const editing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
      || target instanceof HTMLElement && target.isContentEditable
    if (!event.repeat && page.value !== 'root' && (!editing || target === searchRef.value && searchRef.value?.value === '')) {
      event.preventDefault()
      event.stopPropagation()
      navigationDeleteKey = event.key
      back()
      return true
    }
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (page.value !== 'root') back()
    else emit('close')
    return true
  }
  if (page.value === 'context-strategy') return false
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const candidates = rows.value.map((row, i) => row.disabled ? -1 : i).filter(i => i >= 0)
    if (!candidates.length) return true
    const current = candidates.indexOf(index.value)
    index.value = candidates[(current + (event.key === 'ArrowDown' ? 1 : -1) + candidates.length) % candidates.length]!
    void nextTick(() => {
      const row = panelRef.value?.querySelector<HTMLElement>(`[data-row-index="${index.value}"]`)
      row?.scrollIntoView?.({ block: 'nearest' })
      if (event.target instanceof HTMLButtonElement) row?.focus()
    })
    return true
  }
  if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab' && props.slashQuery != null && event.target !== searchRef.value) {
    // Confirm the focused option through the same path as search selection.
    // Header/retry buttons retain their own native keyboard activation.
    const button = event.target instanceof HTMLButtonElement ? event.target : null
    if (button && !button.hasAttribute('data-row-index')) return false
    event.preventDefault()
    activate(button ? rows.value[Number(button.dataset.rowIndex)] : undefined)
    return true
  }
  return false
}
function place() {
  if (!props.open || !props.anchor) return
  const rect = props.anchor.getBoundingClientRect()
  const viewport = window.visualViewport
  const leftEdge = viewport?.offsetLeft ?? 0
  const topEdge = viewport?.offsetTop ?? 0
  const viewportWidth = viewport?.width ?? window.innerWidth
  const viewportHeight = viewport?.height ?? window.innerHeight
  const width = Math.min(460, rect.width || 460, viewportWidth - 16)
  const availableAbove = rect.top - topEdge - 16
  // Prefer above the complete composer. A small viewport can put the welcome box
  // too close to the top; keep the panel usable in the viewport in that case.
  const height = Math.max(120, Math.min(460, viewportHeight - 24, availableAbove >= 180 ? availableAbove : viewportHeight - 24))
  position.value = {
    position: 'fixed', width: `${width}px`, maxHeight: `${height}px`,
    left: `${Math.max(leftEdge + 8, Math.min(rect.left, leftEdge + viewportWidth - width - 8))}px`,
    bottom: `${Math.max(8, window.innerHeight - Math.max(topEdge + height + 16, rect.top) + 8)}px`,
  }
}
function retryCatalogs() {
  void loadCatalogs()
  if (props.agentModels?.error.value) void props.agentModels.load()
}

async function loadCatalogs() {
  const sequence = ++loadSequence
  loading.value = true
  void props.defaultModel?.load()
  void props.agentModels?.load()
  // One read, in the scope the conversation belongs to: `baseApi` stamps the selected storage id,
  // so a project conversation lists the project's published modes and a free one lists the user's.
  let failed = false
  let caughtError: unknown = null
  try {
    const catalog = await baseApi.listAgentModeTopologies()
    if (sequence !== loadSequence) return
    modes.value = withoutRetiredModes(Array.isArray(catalog) ? catalog : [])
  } catch (err) {
    if (isAbortError(err)) return
    failed = true
    caughtError = err
  }
  if (sequence !== loadSequence) return
  modeError.value = failed
  loading.value = false
  if (failed) {
    if (props.open) {
      notify.error(caughtError ?? t('commandPanel.catalogError'), {
        key: COMPOSER_CATALOG_KEY,
        title: t('commandPanel.catalogError'),
        ...(!canAccessBackend.value || isConnectionLevelError(caughtError) ? { category: 'connection' } : {}),
        action: { label: t('commandPanel.retry'), run: () => retryCatalogs() },
      })
    }
  } else if (!props.agentModels?.error.value) {
    dismissByKey(COMPOSER_CATALOG_KEY)
  }
}

watch(
  () => [props.open, agentListFailed.value, modeError.value] as const,
  ([isOpen, agentsFailed, modesFailed]) => {
    if (!modesFailed && !agentsFailed) {
      dismissByKey(COMPOSER_CATALOG_KEY)
      return
    }
    if (!isOpen) return
    if (agentsFailed) {
      notify.error(
        t(page.value === 'model' ? 'composer.agentModels.loadFailedFallback' : 'composer.agentModels.loadFailed'),
        {
          key: COMPOSER_CATALOG_KEY,
          ...(!canAccessBackend.value ? { category: 'connection' } : {}),
          action: { label: t('commandPanel.retry'), run: () => retryCatalogs() },
        },
      )
    }
  },
)

watch(canAccessBackend, (ready, wasReady) => {
  if (ready && !wasReady) {
    dismissByKey(COMPOSER_CATALOG_KEY)
    void loadCatalogs()
    if (props.open) void refreshWorkspaceCommands()
  }
})
watch(() => props.open, async open => {
  cancelPageAnimations()
  if (!open) { navigationDeleteKey = null; return }
  page.value = props.initialPage ?? 'root'
  query.value = ''
  rootQuery.value = ''
  index.value = 0
  void loadCatalogs()
  void refreshWorkspaceCommands()
  await nextTick()
  place()
  animateContent(0)
  if (props.slashQuery == null) focusActivePage()
}, { immediate: true })
watch(() => props.initialPage, next => { if (props.open && next) selectPage(next) })
// Switching workspace retargets the catalog: the ids listed here must belong to the scope that
// will freeze them, or the next send is rejected as mode_unavailable.
watch(selectedStorage, () => { if (props.open) void loadCatalogs() })
watch(modeCatalogRevision, () => { void loadCatalogs() })
watch(modelCatalogRevision, () => { void props.defaultModel?.load() })
watch(() => props.anchor, (anchor, previous) => {
  if (previous) anchorObserver?.unobserve(previous)
  if (anchor) anchorObserver?.observe(anchor)
  place()
})
watch(() => props.slashQuery, (next, previous) => {
  if (props.open && next != null && next !== previous) {
    page.value = 'root'
    index.value = 0
  }
})
function outside(event: Event) {
  if (!props.open) return
  const target = event.target
  if (!(target instanceof Node)) return
  if (panelRef.value?.contains(target)) return
  const trigger = target instanceof Element ? target.closest('[aria-haspopup="dialog"]') : null
  if (trigger && props.anchor?.contains(trigger)) return
  emit('close')
}
function releaseNavigationKey(event: KeyboardEvent) {
  if (event.key === navigationDeleteKey) navigationDeleteKey = null
}
onMounted(() => {
  if (!props.open) void loadCatalogs()
  if (typeof ResizeObserver !== 'undefined') {
    anchorObserver = new ResizeObserver(place)
    if (props.anchor) anchorObserver.observe(props.anchor)
  }
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('click', outside, true)
  document.addEventListener('keyup', releaseNavigationKey, true)
  window.addEventListener('resize', place)
  window.addEventListener('scroll', place, true)
  window.visualViewport?.addEventListener('resize', place)
  window.visualViewport?.addEventListener('scroll', place)
})
onUnmounted(() => {
  loadSequence++
  dismissByKey(COMPOSER_CATALOG_KEY)
  anchorObserver?.disconnect()
  cancelPageAnimations()
  document.removeEventListener('pointerdown', outside, true)
  document.removeEventListener('click', outside, true)
  document.removeEventListener('keyup', releaseNavigationKey, true)
  window.removeEventListener('resize', place)
  window.removeEventListener('scroll', place, true)
  window.visualViewport?.removeEventListener('resize', place)
  window.visualViewport?.removeEventListener('scroll', place)
})
defineExpose({ keydown, activate, page, selectPage })
</script>

<template>
  <Teleport to="body">
    <section v-if="open" ref="panelRef" class="composer-command-panel" data-testid="composer-commands" role="dialog" :aria-label="title" :aria-busy="settingsSaving || loading" :style="[position, panelStyle]" v-bind="panelDataAttrs" @keydown="keydown">
      <div ref="contentRef" class="command-panel-content" :data-page="page">
      <header class="command-panel-header">
        <button v-if="page !== 'root'" class="command-panel-icon command-panel-back ui-pressable" :aria-label="backLabel" :title="backLabel" @click="back"><ArrowLeft :size="16" /></button>
        <strong>{{ title }}</strong>
        <button class="command-panel-icon command-panel-close ui-pressable" :title="t('commandPanel.close')" :aria-label="t('commandPanel.close')" @click="emit('close')"><X :size="15" /></button>
      </header>
      <label v-if="page !== 'context-strategy'" class="command-panel-search">
        <Search :size="15" aria-hidden="true" />
        <input ref="searchRef" :value="activeQuery" :readonly="page === 'root' && slashQuery != null" :placeholder="t('commandPanel.search')" :aria-label="t('commandPanel.search')" @input="onSearchInput" />
      </label>
      <div v-if="hasSpaceOverrides && (page === 'root' || page === 'mode' || page === 'mode-overrides' || page === 'context-strategy')" class="command-panel-override-bar" data-testid="command-panel-overrides" role="status">
        <span class="command-panel-override-badge">{{ t('commandPanel.temporaryOverrides') }}</span>
        <button type="button" class="command-panel-override-reset ui-pressable" :title="t('commandPanel.resetToPresetHint')" :disabled="settingsSaving" data-testid="command-panel-reset-options" @click="resetToPresetDefaults">{{ t('commandPanel.resetToPreset') }}</button>
      </div>
      <div v-if="page === 'context-strategy'" class="command-panel-context-strategy" data-testid="command-panel-context-strategy-page">
        <ModeContextStrategySection
          compact
          allow-inherit
          :readonly="settingsSaving"
          :strategy="space.context_strategy ?? null"
          :advanced="space.context_advanced ?? null"
          :baseline-strategy="modeDefaults.context_strategy ?? null"
          :baseline-advanced="modeDefaults.context_advanced ?? null"
          @update:strategy="updateContextStrategy"
          @update:advanced="updateContextAdvanced"
          @reset="resetContextStrategy"
        />
      </div>
      <div v-else class="command-panel-list">
        <p v-if="(loading || agentListPending) && page !== 'root'" class="command-panel-note" role="status">{{ t('commandPanel.loading') }}</p>
        <template v-for="(row, rowIndex) in rows" :key="row.id">
          <div
            v-if="row.group && (rowIndex === 0 || rows[rowIndex - 1]?.group !== row.group)"
            class="command-panel-group-title"
            :class="{ 'is-secondary': rowIndex > 0 }"
            :data-testid="`command-panel-permission-group-${row.group}`"
          >
            {{ t(row.group === 'standard' ? 'permission.groupStandard' : 'permission.groupDelegated') }}
          </div>
          <button class="command-panel-row" :class="{ 'is-highlighted': rowIndex === index, 'is-selected': row.checked, 'mode-selector-item': page === 'mode', active: page === 'mode' && row.checked }" :role="row.switch ? 'switch' : undefined" :aria-checked="row.switch ? row.checked : undefined" :aria-pressed="!row.switch && row.checked !== undefined ? row.checked : undefined" :aria-label="row.risk && row.risk !== 'neutral' ? `${row.label} · ${t(`commandPanel.risk.${row.risk}`)}` : undefined" :disabled="row.disabled" :data-testid="row.testId ?? `command-panel-${row.id}`" :data-row-index="rowIndex" :title="row.hint" @mouseenter="index = rowIndex" @focus="index = rowIndex" @click="activate(row)">
            <component :is="row.icon" v-if="row.icon" :size="16" class="command-panel-row-icon" :data-risk="row.risk" aria-hidden="true" />
            <span class="command-panel-copy"><strong>{{ row.label }}</strong><small v-if="row.hint">{{ row.hint }}</small></span>
            <span v-if="row.switch" class="command-panel-switch" :class="{ 'is-on': row.checked }" aria-hidden="true"><span /></span>
            <template v-else><span v-if="row.value" class="command-panel-value">{{ row.value }}</span><ChevronRight v-if="row.submenu" :size="14" aria-hidden="true" /><Check v-else-if="row.checked" :size="16" aria-hidden="true" /></template>
          </button>
        </template>
        <div v-if="!rows.length && !loading && !agentListPending" class="command-panel-empty" data-testid="command-panel-empty">
          <p class="command-panel-note">{{ t(page === 'model-agents' && !activeQuery && !agentListFailed ? 'composer.agentModels.none' : 'commandPanel.empty') }}</p>
          <button v-if="catalogError || agentListFailed" type="button" class="command-panel-retry ui-pressable" data-testid="command-panel-retry" @click="retryCatalogs">{{ t('commandPanel.retry') }}</button>
        </div>
        <div v-else-if="(catalogError || agentListFailed) && !loading && !agentListPending" class="command-panel-empty-inline">
          <button type="button" class="command-panel-retry ui-pressable" data-testid="command-panel-retry" @click="retryCatalogs">{{ t('commandPanel.retry') }}</button>
        </div>
        <button v-if="page === 'root' && slashQuery && !rows.length" class="command-panel-row" data-testid="command-panel-send-as-text" @click="emit('send-as-text')"><FileText :size="16" class="command-panel-row-icon" aria-hidden="true" />{{ t('commandPanel.sendAsText') }}</button>
      </div>
      <!-- The slider's own keys (arrows, Home/End) stay with it instead of moving the row highlight. -->
      <div v-if="showReasoning" class="command-panel-reasoning" data-testid="command-panel-reasoning" @keydown="stopSliderKeys">
        <ReasoningEffortSlider id="command-panel-reasoning-slider" v-model="reasoningDraft" :label="t('composer.reasoning.label')"
          :hint="t('composer.reasoning.hint', { model: defaultModel?.reasoningTarget.value?.model ?? defaultModel?.current.value?.model ?? '' })"
          @commit="defaultModel?.setReasoningEffort($event)" />
      </div>
      <div
        v-if="page === 'permission'"
        class="command-panel-permission-bar"
        data-testid="command-panel-permission-footer"
        :data-risk-max="effectiveRiskMax"
      >
        <span class="command-panel-permission-summary">
          {{ t('permission.policySummary', { risk: riskLabel(effectiveRiskMax), count: activeRulesCount }) }}
        </span>
        <button
          type="button"
          class="command-panel-manage-rules ui-pressable"
          data-testid="command-panel-manage-rules-btn"
          @click="openRulesTabFromPanel"
        >
          {{ t('permission.manageRules') }}
        </button>
      </div>
      </div>
      <footer v-if="settingsSaving" class="command-panel-footer" role="status">{{ t('commandPanel.saving') }}</footer>
    </section>
  </Teleport>
</template>

<style scoped>
.composer-command-panel { --command-panel-transition-duration: var(--duration-pop, var(--durationFast, 150ms)); --command-panel-transition-easing: var(--ease-snappy, var(--curveDecelerateMid, cubic-bezier(0.2, 0, 0, 1))); z-index: 9999; display: flex; flex-direction: column; overflow: hidden; border-radius: 16px; background: var(--surface-section); box-shadow: var(--shadow-panel); color: var(--text-primary); font-size: 12px; }
.command-panel-content { display: flex; flex-direction: column; min-height: 0; flex: 1 1 auto; }
.command-panel-header { display: flex; align-items: center; gap: 8px; padding: 10px 12px 2px; flex-shrink: 0; }
.command-panel-header strong { font-weight: 600; }
.command-panel-icon { width: 28px; height: 28px; display: grid; place-items: center; background: transparent; border: 0; border-radius: 7px; color: var(--text-secondary); cursor: pointer; }
.command-panel-icon:hover { background: var(--surface-hover); color: var(--text-primary); }
.command-panel-back { width: auto; display: inline-flex; gap: 4px; padding: 0 6px; }
.command-panel-close { margin-left: auto; }
.command-panel-search { display: flex; gap: 8px; align-items: center; color: var(--text-muted); margin: 4px 12px 8px; padding: 8px; border-radius: 8px; background: var(--surface-input); flex-shrink: 0; font-weight: 400; }
.command-panel-override-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 4px 12px 6px; padding: 5px 10px; border-radius: 8px; background: var(--surface-input); color: var(--text-secondary); font-size: 11px; flex-shrink: 0; }
.command-panel-override-badge { font-weight: 500; color: var(--text-primary); }
.command-panel-override-reset { padding: 2px 8px; border: 1px solid var(--border-muted); border-radius: 6px; background: var(--surface-section); color: var(--text-primary); font: inherit; font-size: 11px; cursor: pointer; }
.command-panel-override-reset:hover:not(:disabled) { background: var(--surface-hover); }
.command-panel-override-reset:disabled { opacity: .5; cursor: not-allowed; }
.command-panel-search input { min-width: 0; width: 100%; height: auto; min-height: 0; padding: 0; border-radius: 0; line-height: 1.5; color: var(--text-primary); background: transparent; border: 0; box-shadow: none; outline: none; font: inherit; }
.command-panel-context-strategy { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 6px 12px 12px; }
.command-panel-reasoning { flex-shrink: 0; margin: 0 12px 8px; padding: 10px 12px 12px; border-radius: 10px; background: var(--surface-input); }
.command-panel-list { overflow-y: auto; overscroll-behavior: contain; min-height: 0; padding: 0 6px 6px; }
.command-panel-group-title { flex-shrink: 0; padding: 6px 10px 3px; font-size: 11px; font-weight: 600; color: var(--text-muted); line-height: 1.4; }
.command-panel-group-title.is-secondary { margin-top: 4px; }
.command-panel-permission-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-shrink: 0; margin: 0 12px 8px; padding: 6px 10px; border-radius: 8px; background: var(--surface-input); font-size: 11px; color: var(--text-secondary); }
.command-panel-permission-summary { min-width: 0; line-height: 1.4; }
.command-panel-manage-rules { flex-shrink: 0; border: 0; background: transparent; color: var(--text-primary); font: inherit; font-size: 11px; font-weight: 500; padding: 2px 6px; border-radius: 5px; cursor: pointer; }
.command-panel-manage-rules:hover { background: var(--surface-hover); }
.command-panel-row { flex-shrink: 0; width: 100%; display: flex; align-items: center; gap: 8px; text-align: left; padding: 6px 10px; min-height: 36px; background: transparent; border: 0; border-radius: 9px; color: inherit; font: inherit; cursor: pointer; transition: background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)); }
.command-panel-row.is-highlighted:not(:disabled), .command-panel-row:hover:not(:disabled) { background: var(--surface-hover); }
.command-panel-row:disabled { opacity: .5; cursor: not-allowed; }
.command-panel-row:focus-visible, .command-panel-icon:focus-visible { outline: 2px solid var(--text-muted); outline-offset: -2px; }
.command-panel-row-icon { flex-shrink: 0; color: var(--text-secondary); }
.command-panel-row-icon[data-risk='low'] { color: color-mix(in srgb, var(--accent-info) 80%, var(--text-primary)); }
.command-panel-row-icon[data-risk='medium'] { color: var(--accent-warning); }
.command-panel-row-icon[data-risk='high'] { color: var(--accent-danger); }
.command-panel-copy { display: flex; flex-direction: column; gap: 1px; flex: 1; min-width: 0; }
.command-panel-copy strong { font-weight: 500; overflow-wrap: anywhere; }
.command-panel-copy small { font-size: 11px; line-height: 1.45; color: var(--text-muted); overflow-wrap: anywhere; }
.command-panel-value { max-width: 32%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); font-size: 11px; }
.command-panel-switch { width: 28px; height: 16px; flex-shrink: 0; display: flex; align-items: center; padding: 2px; border-radius: 999px; background: var(--border-muted); transition: background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)); }
.command-panel-switch span { width: 12px; height: 12px; border-radius: 50%; background: var(--text-muted); }
.command-panel-switch.is-on { background: var(--text-primary); justify-content: flex-end; }
.command-panel-switch.is-on span { background: var(--bg-primary); }
.command-panel-footer { padding: 8px 12px; flex-shrink: 0; color: var(--text-muted); background: var(--surface-raised); font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }
.command-panel-note { margin: 6px 10px; font-size: 11px; line-height: 1.6; color: var(--text-muted); }
.command-panel-empty { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 10px; }
.command-panel-empty .command-panel-note { margin: 0; }
.command-panel-empty-inline { display: flex; justify-content: flex-end; padding: 4px 10px; }
.command-panel-retry { flex-shrink: 0; padding: 3px 10px; border: 1px solid var(--border-muted); border-radius: 6px; background: var(--surface-input); color: var(--text-secondary); font: inherit; font-size: 11px; cursor: pointer; }
.command-panel-retry:hover { background: var(--surface-hover); color: var(--text-primary); }
@media (prefers-reduced-motion: reduce) {
  .command-panel-row, .command-panel-switch { transition: none; }
}
</style>
