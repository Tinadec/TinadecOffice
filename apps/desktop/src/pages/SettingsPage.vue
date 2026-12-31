<script setup lang="ts">
import {
  ArrowLeft,
  ChevronRight,
  Minus,
  Search,
  Sparkles,
  Square,
  X,
} from '@lucide/vue'
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import GeneralSection from '@/settings/sections/GeneralSection.vue'
const AboutSection = defineAsyncComponent(() => import('@/settings/sections/AboutSection.vue'))
const ArchiveTrashSection = defineAsyncComponent(() => import('@/settings/sections/ArchiveTrashSection.vue'))
const StorageSection = defineAsyncComponent(() => import('@/settings/sections/StorageSection.vue'))
const ModelCenterSection = defineAsyncComponent(() => import('@/settings/sections/ModelCenterSection.vue'))
const ApiDocsSection = defineAsyncComponent(() => import('@/settings/sections/ApiDocsSection.vue'))
const AppearanceSection = defineAsyncComponent(() => import('@/settings/sections/AppearanceSection.vue'))
const InteractionSection = defineAsyncComponent(() => import('@/settings/sections/InteractionSection.vue'))
const PersonalSection = defineAsyncComponent(() => import('@/settings/sections/PersonalSection.vue'))
const PetsSection = defineAsyncComponent(() => import('@/settings/sections/PetsSection.vue'))
const ToolCenterSection = defineAsyncComponent(() => import('@/settings/sections/ToolCenterSection.vue'))
const TinaChatSection = defineAsyncComponent(() => import('@/settings/sections/TinaChatSection.vue'))
const CompanionSection = defineAsyncComponent(() => import('@/settings/sections/CompanionSection.vue'))
const MemoryContextSection = defineAsyncComponent(() => import('@/settings/sections/MemoryContextSection.vue'))
const WebAccessSection = defineAsyncComponent(() => import('@/settings/sections/WebAccessSection.vue'))
const PeerDevicesSection = defineAsyncComponent(() => import('@/settings/sections/PeerDevicesSection.vue'))
const EditorTerminalSections = defineAsyncComponent(() => import('@/settings/preferences/EditorTerminalSections.vue'))
const ShortcutsSection = defineAsyncComponent(() => import('@/settings/preferences/ShortcutsSection.vue'))
const PolicyFormSection = defineAsyncComponent(() => import('@/settings/preferences/PolicyFormSection.vue'))
const ToolsBehaviorSection = defineAsyncComponent(() => import('@/settings/preferences/ToolsBehaviorSection.vue'))
const UpdatesSection = defineAsyncComponent(() => import('@/settings/preferences/UpdatesSection.vue'))
import { APPROVAL_GROUPS, CONTEXT_POLICY_GROUPS, LOGGING_GROUPS, RUNTIME_ORCHESTRATION_GROUPS } from '@/settings/preferences/runtimePolicyFields'
import {
  api as baseApi,
  type AgentCenterOverviewDto,
  type AgentDefinitionDto,
  type AgentDirectoryItemDto,
  type AgentModeDto,
  type AgentViewDto,
  type CenterDiagnosticDto,
  type HarnessManifestDto,
  type PermissionRequestDto,
  type PromptPipelineDto,
  type ToolDescriptorDto,
} from '../api'
import { scopedApi } from '@/lib/storageScope'
const api = scopedApi(baseApi, () => 'user')
import { manifestTools } from '../toolCatalog'
import BrandLogo from '@/components/BrandLogo.vue'
import CommandPaletteButton from '@/components/CommandPaletteButton.vue'
import TinadecCalligraphy from '@/components/TinadecCalligraphy.vue'
import { UiButton } from '@/components/ui'
import type { AgentCenterTabKey } from '@/settings/agentCenter/AgentCenterSection.vue'
const AgentCenterSection = defineAsyncComponent(() => import('@/settings/agentCenter/AgentCenterSection.vue'))
const AgentsDirectoryPanel = defineAsyncComponent(() => import('@/settings/agentCenter/AgentsDirectoryPanel.vue'))
const PromptEngineeringMerged = defineAsyncComponent(() => import('@/settings/sections/PromptEngineeringMerged.vue'))
import {
  consumeRequest,
  pendingAgentId,
  pendingCompanionId,
  pendingModeId,
  pendingModelProviderId,
  pendingPromptId,
  pendingSettingsSection,
  pendingToolAgentId,
  pendingToolId,
  type CompanionSettingsTab,
} from '@/lib/pageRequests'
import { usePanelStyles } from '@/composables/usePanelStyles'
import { usePageTransition } from '@/composables/usePageTransition'
import { useNotifications } from '@/composables/useNotifications'
import { usePlatform } from '@/composables/usePlatform'
import { useHostAccess } from '@/lib/hostAccess'
import { useRecoverableRead, type ReadContext } from '@/composables/useRecoverableRead'
import { useModelCenter } from '@/composables/useModelCenter'
import { useAgentModesStore } from '@/composables/useAgentModesStore'
import { replayOobeWizard } from '@/composables/useOobe'
import { toErrorState, type ErrorState } from '@/composables/useErrorState'
import { isAbortError } from '@/lib/isAbortError'
import { patchAgentCenterUi, readCenterUiState } from '@/settings/drafts/uiState'
import { withoutRetiredModes } from '@/lib/retiredModes'
import { graphSeedPackManifest } from '@/agentPacks/GraphSeedPack'
import {
  SETTINGS_SECTIONS,
  isSettingsSectionKey,
  searchSettingsCandidates,
  settingsSectionMeta,
  settingsSectionsByGroup,
  type SettingsSearchCandidate,
  type SettingsSectionKey,
} from '@/settings/navigation'
import { buildSettingsSearchCandidates } from '@/settings/searchIndex'
import {
  openAdvancedBlocks,
  requestSettingsTab,
  revealSettingsAnchor,
  settingsReveal,
  settingsSearchFocusRequest,
} from '@/settings/reveal'
import { SETTINGS_COMBO, installGlobalKeybindings, isEditableTarget, registerKeybinding } from '@/lib/keybindings'
import { version as desktopVersion } from '../../package.json'

type SettingsSection = SettingsSectionKey

type AgentCenterTab = AgentCenterTabKey

const agentCenterSectionRef = ref<InstanceType<typeof AgentCenterSection> | null>(null)
const agentsPanelRef = ref<InstanceType<typeof AgentsDirectoryPanel> | null>(null)
const promptsPanelRef = ref<InstanceType<typeof PromptEngineeringMerged> | null>(null)
const agentModesStore = useAgentModesStore()

/** Switch Agent Center sub-tab while guarding unsaved mode/team edits. */
async function switchAgentCenterTab(tab: AgentCenterTab) {
  const normalized: AgentCenterTab = tab === 'modes' ? 'teams' : tab
  if (normalized === agentCenterTab.value) return
  if ((agentCenterTab.value === 'teams' || agentCenterTab.value === 'modes') && !(await agentModesStore.discardOrConfirm())) {
    return
  }
  agentCenterTab.value = normalized
}

/** A team or agent reverse-reference chip opens the unified Teams & Modes tab on that entry. */
async function openModeFromDirectory(id: string) {
  if (!id) return
  const storeWithHelper = agentModesStore as typeof agentModesStore & {
    selectModeAndOpen?: (modeId: string, preferredView?: 'team' | 'topology') => Promise<boolean>
  }
  if (typeof storeWithHelper.selectModeAndOpen === 'function') {
    if (!(await storeWithHelper.selectModeAndOpen(id))) return
    agentCenterTab.value = 'teams'
    return
  }
  if (agentCenterTab.value !== 'teams' && !(await agentModesStore.discardOrConfirm())) return
  agentCenterTab.value = 'teams'
  await agentModesStore.selectMode(id)
}

/** A team is opened in the deep graph editor inside the unified Teams & Modes tab. */
async function openModeInGraph(id: string) {
  const storeWithHelper = agentModesStore as typeof agentModesStore & {
    selectModeAndOpen?: (modeId: string, preferredView?: 'team' | 'topology') => Promise<boolean>
  }
  if (typeof storeWithHelper.selectModeAndOpen === 'function') {
    if (!(await storeWithHelper.selectModeAndOpen(id, 'topology'))) return
    agentCenterTab.value = 'teams'
    return
  }
  if (agentCenterTab.value !== 'teams' && !(await agentModesStore.discardOrConfirm())) return
  agentCenterTab.value = 'teams'
  pendingModeId.value = id
}

/** Single refresh entry for the whole Agent Center: reloads the active sub-tab. */
function refreshAgentCenterTab(tab: AgentCenterTab = agentCenterTab.value) {
  if (tab === 'prompts') void promptsPanelRef.value?.refreshAll()
  else void loadAgentCenter()
}

const { t } = useI18n()
const route = useRoute()
const { canAccessBackend, isElectron } = useHostAccess()
const { isMac, isElectronMac, isFullScreen } = usePlatform()
const router = useRouter()
const { notify, dismissByKey } = useNotifications()

// Background management moved to settings/sections/AppearanceSection.vue (D7.2)

// Panel styles management (global material effect)
const {
panelStyle,
updatePanelStyle,
resetPanelStyle,
getPanelStyle,
getPanelDataAttributes,
} = usePanelStyles()

// Apply global material to settings nav
const settingsNavStyle = computed(() => getPanelStyle())
const settingsNavDataAttrs = computed(() => getPanelDataAttributes())

// Right content surface IS a full panel island (same material as the left nav island).
// Only the inner sticky <header class="settings-content-header"> bar is removed — the
// panel's own background, radius, shadow and material blur stay intact from top to bottom.
const settingsContentStyle = computed(() => getPanelStyle())
const settingsContentDataAttrs = computed(() => getPanelDataAttributes())

// Extend the material token scope to sibling UI such as window controls
// and provider dialogs. Root blur/background styles stay on the two panels.
const settingsPageDataAttrs = computed(() => getPanelDataAttributes())
const settingsPageMaterialStyle = computed(() => {
  const materialStyle = getPanelStyle()
  return {
    '--material-filter-section': materialStyle['--material-filter-section'] ?? 'none',
    '--material-filter-raised': materialStyle['--material-filter-raised'] ?? 'none',
  }
})

function minimizeWindow() {
  window.tinadec?.minimizeWindow?.()
}

function maximizeWindow() {
  window.tinadec?.maximizeWindow?.()
}

const LAST_SECTION_STORAGE_KEY = 'tinadec.settings.lastSection'

function initialSettingsSection(): SettingsSection {
  if (isSettingsSectionKey(settingsReveal.section)) return settingsReveal.section
  try {
    const saved = sessionStorage.getItem(LAST_SECTION_STORAGE_KEY)
    if (isSettingsSectionKey(saved)) return saved
  } catch { /* sessionStorage may be unavailable */ }
  return 'general'
}

const activeSection = ref<SettingsSection>(initialSettingsSection())
const toolCenterRef = ref<{ canLeave(): Promise<boolean> } | null>(null)
const storageRef = ref<{ canLeave(): Promise<boolean> } | null>(null)
const memoryContextRef = ref<{ canLeave(): Promise<boolean> } | null>(null)
const webAccessRef = ref<{ canLeave(): Promise<boolean> } | null>(null)
const generalRef = ref<{ canLeave(): Promise<boolean> } | null>(null)
const toolBehaviorRef = ref<{ canLeave(): Promise<boolean> } | null>(null)
const permissionsPolicyRef = ref<{ canLeave(): Promise<boolean> } | null>(null)
const runtimePolicyRef = ref<{ canLeave(): Promise<boolean> } | null>(null)
const contextPolicyRef = ref<{ canLeave(): Promise<boolean> } | null>(null)
const loggingPolicyRef = ref<{ canLeave(): Promise<boolean> } | null>(null)

async function canLeaveActiveSection(): Promise<boolean> {
  const current = activeSection.value
  if (current === 'storage' && storageRef.value && !await storageRef.value.canLeave()) return false
  if (current === 'tools' && toolCenterRef.value && !await toolCenterRef.value.canLeave()) return false
  if (current === 'model' && modelCenterRef.value && !await modelCenterRef.value.canLeave()) return false
  if (current === 'memoryContext' && memoryContextRef.value && !await memoryContextRef.value.canLeave()) return false
  if (current === 'webAccess' && webAccessRef.value && !await webAccessRef.value.canLeave()) return false
  if (current === 'general' && generalRef.value && !await generalRef.value.canLeave()) return false
  if (current === 'toolBehavior' && toolBehaviorRef.value && !await toolBehaviorRef.value.canLeave()) return false
  if (current === 'permissions' && permissionsPolicyRef.value && !await permissionsPolicyRef.value.canLeave()) return false
  if (current === 'runtimePolicy' && runtimePolicyRef.value && !await runtimePolicyRef.value.canLeave()) return false
  if (current === 'contextPolicy' && contextPolicyRef.value && !await contextPolicyRef.value.canLeave()) return false
  if (current === 'logging' && loggingPolicyRef.value && !await loggingPolicyRef.value.canLeave()) return false
  if (current === 'agentCenter' && !await agentModesStore.discardOrConfirm()) return false
  return true
}

async function closeWindow() {
  if (!await canLeaveActiveSection()) return
  window.tinadec?.closeWindow?.()
}
const storedCenterUi = readCenterUiState()

function initialAgentCenterTab(): AgentCenterTab {
  const tab = storedCenterUi.agentCenter.tab
  if (tab === 'teams' || tab === 'modes' || tab === 'graph') return 'teams'
  if (tab === 'prompts') return 'prompts'
  if (tab === 'advanced' || tab === 'evolution' || tab === 'runtime') return 'advanced'
  return 'agents'
}
const agentCenterTab = ref<AgentCenterTab>(initialAgentCenterTab())
/**
 * The companion section is mounted on first entry and then kept alive: its reads belong to the
 * section, so unmounting it on every switch would re-read characters the user already saw. A deep
 * link carries `{ id, seq }` — the seq makes the same companion id a fresh request.
 */
const companionsMounted = ref(false)
const companionRequest = ref<{ id: string; seq: number; tab?: CompanionSettingsTab } | null>(null)
let companionRequestSeq = 0
// Pets section moved to settings/sections/PetsSection.vue (D7.2)

/**
 * Form sections share a single readable column (720px, centered). Workbenches
 * (model / agentCenter / tools / memory / companions / peers / apiDocs) stay fluid.
 */
const isCenteredSection = computed(() => settingsSectionMeta(activeSection.value).layout === 'form')
const showShellPageTitle = computed(() => !settingsSectionMeta(activeSection.value).ownsTitle)

/** Open a raw configuration document in Agent Center → Advanced → TOML panel. */
async function openTomlInAgentCenter(documentId: string): Promise<void> {
  if (!await selectSettingsSection('agentCenter')) return
  await switchAgentCenterTab('advanced')
  await afterSectionMounted()
  await agentCenterSectionRef.value?.openTomlDocument(documentId)
}

async function selectSettingsSection(section: SettingsSection) {
  if (section !== activeSection.value && !await canLeaveActiveSection()) return false
  if (section === 'companions') companionsMounted.value = true
  activeSection.value = section
  return true
}

// Unified symmetric page transition — declarative, class-driven (190ms exit, 280ms enter).
const { isExiting: settingsExiting, transitionClasses } = usePageTransition({
  canLeave: canLeaveActiveSection,
})

// ---- About section moved to settings/sections/AboutSection.vue (D7.2) ----
// One read/write seam for the model catalog. The agent center consumes the same refs, and the
// composer keeps its own scope-aware default-model reader — this center must not read it again.
const modelCenter = useModelCenter({
  // The agent directory and previews are derived from this catalog, but its own reads are lazy:
  // a model write only wakes it when the user already entered that center.
  onModelsChanged: async () => {
    if (agentCenterRead.loaded.value) await loadAgentCenter()
  },
})
const {
  modelCenterOverview,
  providers,
  routes,
  modelCenterLoaded,
  loadModelCenter,
} = modelCenter
const modelCenterRef = ref<{ canLeave(): Promise<boolean>; focusProvider(providerId: string): Promise<void> } | null>(null)
/** A deep link that arrived before the lazily mounted section existed. */
const pendingProviderFocus = ref<string | null>(null)
const agentCenterOverview = ref<AgentCenterOverviewDto | null>(null)
const agentModes = ref<AgentModeDto[]>([])
const agentDirectory = ref<AgentDirectoryItemDto[]>([])
const agents = ref<AgentViewDto[]>([])
const availableTools = ref<ToolDescriptorDto[]>([])
const harnessManifest = ref<HarnessManifestDto | null>(null)
const promptPipelines = ref<PromptPipelineDto[]>([])
const selectedAgentId = ref('')
const configuringAgentId = ref('')
const requestedAgentId = ref<string | null>(null)
let agentNavigationGeneration = 0
let providerNavigationGeneration = 0
onBeforeUnmount(() => {
  agentNavigationGeneration++
  providerNavigationGeneration++
  pendingProviderFocus.value = null
  dismissByKey('graph-seed-pack-clone')
  agentsPanelRef.value?.flushAgentDraft()
})
const agentPermissionRequests = ref<PermissionRequestDto[]>([])
const agentDefinitionFailures = ref<Record<string, ErrorState>>({})
/** Definitions already read for this render; anything else is fetched when its agent is opened. */
const agentDefinitionLoadedIds = ref<Set<string>>(new Set())
const agentDefinitionLoadingId = ref('')
const agentReadDiagnostics = ref<Array<{ source: string; error: ErrorState }>>([])

const agentViewMode = ref<'topology' | 'list'>(storedCenterUi.agentCenter.viewMode)
watch([agentCenterTab, agentViewMode], () => {
  patchAgentCenterUi({ tab: agentCenterTab.value, viewMode: agentViewMode.value })
}, { flush: 'post' })

const navGroups = computed(() => settingsSectionsByGroup().map(({ group, items }) => ({
  id: group.id,
  label: t(group.labelKey),
  items: items.map(item => ({
    ...item,
    label: t(item.labelKey),
  })),
})))
const activeSectionTitle = computed(() => {
  const meta = SETTINGS_SECTIONS.find(item => item.key === activeSection.value)
  return meta ? t(meta.labelKey) : t('settings.title')
})

// ---- Sidebar search (Alma-style persistent results + Tern synonym index) ----
const searchQuery = ref('')
const searchActiveIndex = ref(0)
const searchInputRef = ref<HTMLInputElement | null>(null)
const searchResultsListRef = ref<HTMLElement | null>(null)
const contentScrollRef = ref<HTMLElement | null>(null)

const allSearchCandidates = computed(() => buildSettingsSearchCandidates(key => t(key)))
const searchResults = computed(() => searchSettingsCandidates(allSearchCandidates.value, searchQuery.value))
const isSearching = computed(() => searchQuery.value.trim().length > 0)

watch(searchQuery, () => { searchActiveIndex.value = 0 })

function focusSettingsSearch(): void {
  void nextTick(() => {
    searchInputRef.value?.focus()
    searchInputRef.value?.select()
  })
}

function scrollActiveSearchResult(): void {
  void nextTick(() => {
    const container = searchResultsListRef.value
    const active = container?.querySelector<HTMLElement>('[data-active="true"]')
    active?.scrollIntoView({ block: 'nearest' })
  })
}

function onSearchInputKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (!searchResults.value.length) return
    searchActiveIndex.value = (searchActiveIndex.value + 1) % searchResults.value.length
    scrollActiveSearchResult()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (!searchResults.value.length) return
    searchActiveIndex.value = (searchActiveIndex.value - 1 + searchResults.value.length) % searchResults.value.length
    scrollActiveSearchResult()
  } else if (event.key === 'Enter') {
    const target = searchResults.value[searchActiveIndex.value]
    if (target) {
      event.preventDefault()
      void activateSearchResult(target)
    }
  } else if (event.key === 'Escape') {
    if (searchQuery.value) {
      event.preventDefault()
      event.stopPropagation()
      searchQuery.value = ''
    } else {
      searchInputRef.value?.blur()
    }
  }
}

function onNavKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing) return
  const target = event.target as HTMLElement | null
  if (target?.closest('.monaco-editor')) return
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    focusSettingsSearch()
    return
  }
  if (event.key === '/' && !isEditableTarget(event.target) && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault()
    focusSettingsSearch()
    return
  }
  if (event.key === 'Escape' && isSearching.value && target === searchInputRef.value) {
    event.preventDefault()
    event.stopPropagation()
    searchQuery.value = ''
  }
}

async function afterSectionMounted(): Promise<void> {
  // Wait past the out-in transition (160ms leave) so the new section is mounted.
  await new Promise(resolve => setTimeout(resolve, 190))
  await nextTick()
}

async function activateSearchResult(item: SettingsSearchCandidate): Promise<void> {
  if (item.advancedKey) openAdvancedBlocks[item.advancedKey] = true
  if (item.tab) requestSettingsTab(item.section, item.tab)
  settingsReveal.section = item.section
  settingsReveal.anchor = item.anchor ?? null
  settingsReveal.tab = item.tab ?? null
  settingsReveal.advanced = item.advancedKey ?? null
  settingsReveal.seq += 1
  // `settingsReveal.seq` watcher handles section switch + reveal/scroll; search input & results stay mounted.
}

watch(settingsSearchFocusRequest, () => focusSettingsSearch())
watch(activeSection, (section) => {
  try { sessionStorage.setItem(LAST_SECTION_STORAGE_KEY, section) } catch { /* ignore */ }
  void nextTick(() => {
    if (contentScrollRef.value) contentScrollRef.value.scrollTop = 0
  })
})

watch(() => settingsReveal.seq, async (seq) => {
  const targetSection = settingsReveal.section
  const anchor = settingsReveal.anchor
  const advanced = settingsReveal.advanced ?? null
  const tab = settingsReveal.tab ?? null
  if (tab && targetSection) requestSettingsTab(targetSection, tab)
  if (isSettingsSectionKey(targetSection) && targetSection !== activeSection.value) {
    const switched = await selectSettingsSection(targetSection)
    if (!switched || settingsReveal.seq !== seq) return
    await afterSectionMounted()
  }
  if (tab) {
    // Allow the target section's own sub-tab watcher to run before locating the row.
    await nextTick()
    await new Promise(resolve => setTimeout(resolve, 80))
  }
  if (activeSection.value !== targetSection || settingsReveal.seq !== seq) return
  if (anchor) {
    await revealSettingsAnchor(anchor, { advanced, container: contentScrollRef.value })
    if (settingsReveal.seq === seq) settingsReveal.anchor = null
  } else if (contentScrollRef.value) {
    contentScrollRef.value.scrollTop = 0
  }
})

let unregisterSettingsCombo: (() => void) | undefined
let detachSettingsKeys: (() => void) | undefined

onMounted(() => {
  unregisterSettingsCombo = registerKeybinding(SETTINGS_COMBO, () => {
    void router.push({ name: 'settings' })
    settingsSearchFocusRequest.value += 1
  })
  detachSettingsKeys = installGlobalKeybindings()

  // Optional one-shot `?tab=` query from external deep links (consumed immediately).
  const tabParam = route.query.tab
  if (typeof tabParam === 'string' && tabParam) {
    const target = SETTINGS_SECTIONS.find(item => item.key === tabParam)
    if (target) {
      void selectSettingsSection(target.key)
      void router.replace({ name: 'settings' })
    }
  }
  document.addEventListener('keydown', onNavKeydown)
})

watch([activeSection, () => route.name], ([, name], [, prevName]) => {
  if (name === 'settings' && prevName !== undefined && name !== prevName) {
    const pending = settingsReveal.section
    if (isSettingsSectionKey(pending) && pending !== activeSection.value) void selectSettingsSection(pending)
  }
})

onBeforeUnmount(() => {
  unregisterSettingsCombo?.()
  detachSettingsKeys?.()
  document.removeEventListener('keydown', onNavKeydown)
})

const runtimeModels = computed(() => agentCenterOverview.value?.runtime_sources.models ?? modelCenterOverview.value?.models ?? [])
const runtimeCliOptions = computed(() => agentCenterOverview.value?.runtime_sources.cli_runtimes ?? modelCenterOverview.value?.cli_runtimes ?? [])
const runtimeAcpOptions = computed(() => agentCenterOverview.value?.runtime_sources.acp_runtimes ?? modelCenterOverview.value?.acp_runtimes ?? [])
const agentCenterDiagnostics = computed(() => agentCenterOverview.value?.diagnostics ?? [])
const manifestToolList = computed(() => manifestTools(harnessManifest.value, availableTools.value))

const agentCenterRead = useRecoverableRead(loadAgentCenterData, {
  lazy: true,
  notificationKey: 'agent-center',
  notificationSource: 'agents',
  retryLabel: t('settings.retry'),
})
const agentCenterLoading = agentCenterRead.loading
const agentCenterLoaded = agentCenterRead.loaded
const agentCenterFailure = agentCenterRead.failure.error
function loadAgentCenter(): Promise<void> {
  return agentCenterRead.refresh()
}

// Preload useModelCenter on agentCenter entry so model/route dropdowns are populated right away.
watch(activeSection, section => {
  if (section === 'model' && !modelCenterLoaded.value) void loadModelCenter()
  else if (section === 'agentCenter') {
    if (!modelCenterLoaded.value) void loadModelCenter()
    if (!agentCenterRead.loaded.value) void loadAgentCenter()
  }
}, { flush: 'post' })

async function loadAgentPermissionRequests() {
  try {
    agentPermissionRequests.value = await api.listPermissionRequests()
  } catch {
    agentPermissionRequests.value = []
  }
}

async function loadAgentCenterData(context: ReadContext) {
  const { signal, isCurrent } = context
  const partial: Array<{ source: string; error: ErrorState }> = []
  function preserve<T>(source: string, fallback: T): (error: unknown) => T {
    return error => { if (isCurrent()) partial.push({ source, error: toErrorState(error) }); return fallback }
  }
  const [directory, modes, packDetail, pipelineList] = await Promise.all([
    api.listAgents({ signal }),
    api.listAgentModes({ signal }).catch(preserve('agent-modes', agentModes.value)),
    api.getAgentPack(graphSeedPackManifest.metadata.pack_id, { signal }).catch(() => null),
    api.listPromptPipelines({ signal }).catch(() => promptPipelines.value),
  ])
  if (!isCurrent()) return
  const managedAgentIds = new Set(
    (packDetail?.resources ?? [])
      .filter((resource) => resource.kind === 'agent' && resource.logical_entity_id)
      .map((resource) => resource.logical_entity_id!),
  )
  const failures: Record<string, ErrorState> = {}
  const preserveDraft = Boolean(agentsPanelRef.value?.isEditorDirty())
  if (!preserveDraft) agentDefinitionLoadedIds.value = new Set()
  agentDefinitionLoadingId.value = ''
  const previousAgents = new Map(agents.value.map(agent => [agent.id, agent]))
  if (preserveDraft && !directory.some(item => item.id === configuringAgentId.value)) {
    failures[configuringAgentId.value] = toErrorState(new Error(t('settings.agentDraftSourceMissing')))
    partial.push({ source: previousAgents.get(configuringAgentId.value)?.name ?? configuringAgentId.value, error: failures[configuringAgentId.value]! })
  }
  agentDefinitionFailures.value = failures
  agentCenterOverview.value = null
  agentModes.value = withoutRetiredModes(modes)
  agentDirectory.value = directory
  promptPipelines.value = Array.isArray(pipelineList) ? pipelineList : []
  agents.value = directory.map((item) => {
    const previous = previousAgents.get(item.id)
    const isManaged = item.managed || item.source_kind === 'pack' || item.source_kind === 'built_in' || managedAgentIds.has(item.id)
    return {
      id: item.id,
      slug: item.slug,
      display_name: item.display_name,
      i18n: item.i18n ?? previous?.i18n ?? null,
      name: item.display_name ?? item.slug,
      layer: item.layer,
      role: item.role,
      source_kind: item.source_kind,
      provenance: item.provenance ?? previous?.provenance ?? null,
      base_prompt_pipeline_id: item.base_prompt_pipeline_id ?? previous?.base_prompt_pipeline_id ?? null,
      agent_type: item.role,
      mode: '',
      description: previous?.description ?? '',
      model_route_purpose: item.configured_strategy?.route_purpose ?? '',
      allowed_tools: previous?.allowed_tools ?? [],
      capabilities: previous?.capabilities ?? [],
      system_prompt: previous?.system_prompt ?? null,
      enabled: item.enabled,
      is_built_in: isManaged,
      model_strategy: item.configured_strategy as unknown as Record<string, unknown>,
      model_binding: item.model_binding ?? null,
      status: item.status,
      revision: item.revision,
      version: item.version,
      updated_at: item.updated_at ?? null,
    }
  })
  const activeAgent = requestedAgentId.value
    ? agents.value.find((agent) => agent.id === requestedAgentId.value)
    : agents.value.find((agent) => agent.id === configuringAgentId.value)
      ?? agents.value.find((agent) => agent.id === selectedAgentId.value)
      ?? agents.value[0]
  if (activeAgent && !preserveDraft) {
    await openAgentConfigFromDirectory(activeAgent.id)
  }
  const readSources = new Set(partial.map(item => item.source))
  agentReadDiagnostics.value = [...partial, ...agentReadDiagnostics.value.filter(item => !readSources.has(item.source))]
  void loadAgentPermissionRequests()
  const auxiliary = Promise.all([
    (async () => {
      try {
        const manifest = await api.getHarnessManifest({ signal })
        if (!isCurrent()) return
        harnessManifest.value = manifest
        availableTools.value = manifest.tools
      } catch {
        if (!isCurrent()) return
        try {
          const tools = await api.listTools({ signal })
          if (!isCurrent()) return
          harnessManifest.value = null
          availableTools.value = tools
        } catch (error) { preserve('tools', availableTools.value)(error) }
      }
    })(),
  ])
  void auxiliary.then(() => {
    if (!isCurrent()) return
    const known = new Set(partial.map(item => item.source))
    agentReadDiagnostics.value = [...partial, ...agentReadDiagnostics.value.filter(item => !known.has(item.source))]
  })
}

async function openGraphSeedPackCloneFlow(requestedSlug?: string) {
  await switchAgentCenterTab('agents')
  if (!agents.value.some((agent) => agent.is_built_in)) await loadAgentCenter()
  const packSlugs = new Set(graphSeedPackManifest.resources.agents.map((agent) => agent.slug))
  const managedAgent = (requestedSlug
    ? agents.value.find((agent) => agent.is_built_in && (agent.slug === requestedSlug || agent.name === requestedSlug))
    : undefined)
    ?? agents.value.find((agent) => agent.is_built_in && packSlugs.has(agent.slug ?? agent.name))
  if (!managedAgent) {
    notify.warning({
      key: 'graph-seed-pack-clone',
      source: 'GraphSeedPack',
      message: t('agentPack.managedReadOnly'),
    })
    return
  }
  dismissByKey('graph-seed-pack-clone')
  await openAgentConfigFromDirectory(managedAgent.id)
}

async function ensureAgentDefinition(agentId: string): Promise<AgentViewDto | null> {
  if (agentDefinitionLoadedIds.value.has(agentId)) return agents.value.find((item) => item.id === agentId) ?? null
  if (agentDefinitionLoadingId.value === agentId) return null
  agentDefinitionLoadingId.value = agentId
  try {
    const definition = await api.getAgent(agentId)
    const index = agents.value.findIndex((item) => item.id === agentId)
    if (index < 0) return null
    agents.value = agents.value.map((item, position) => position === index ? mergeAgentDefinition(item, definition) : item)
    agentDefinitionLoadedIds.value = new Set([...agentDefinitionLoadedIds.value, agentId])
    const failures = { ...agentDefinitionFailures.value }
    if (failures[agentId]) { delete failures[agentId]; agentDefinitionFailures.value = failures }
    return agents.value[index] ?? null
  } catch (error) {
    if (isAbortError(error)) return null
    agentDefinitionFailures.value = { ...agentDefinitionFailures.value, [agentId]: toErrorState(error) }
    agentReadDiagnostics.value = [...agentReadDiagnostics.value.filter(item => item.source !== agentId),
      { source: agents.value.find(item => item.id === agentId)?.name ?? agentId, error: toErrorState(error) }]
    return null
  } finally {
    if (agentDefinitionLoadingId.value === agentId) agentDefinitionLoadingId.value = ''
  }
}

function mergeAgentDefinition(row: AgentViewDto, definition: AgentDefinitionDto): AgentViewDto {
  const tools = definition.tool_scope === '*'
    ? ['*']
    : Array.isArray(definition.tool_scope)
      ? definition.tool_scope
      : Array.isArray(definition.allowed_tools)
        ? definition.allowed_tools
        : row.allowed_tools ?? []
  return {
    ...row,
    display_name: row.display_name || definition.display_name,
    name: row.name || definition.display_name || definition.name || row.id,
    provenance: row.provenance ?? definition.provenance ?? null,
    base_prompt_pipeline_id: row.base_prompt_pipeline_id ?? definition.base_prompt_pipeline_id ?? null,
    description: definition.description ?? row.description ?? '',
    allowed_tools: tools,
    capabilities: definition.capabilities ?? row.capabilities ?? [],
    system_prompt: definition.system_prompt ?? null,
    revision: definition.revision ?? row.revision ?? null,
    version: definition.version ?? row.version ?? null,
    status: definition.status ?? row.status,
  }
}

function handlePatchAgent(patched: AgentViewDto) {
  const index = agents.value.findIndex((item) => item.id === patched.id)
  if (index >= 0) {
    agents.value = agents.value.map((item, idx) => (idx === index ? patched : item))
  }
}

async function openAgentConfigFromDirectory(agentId: string): Promise<void> {
  selectedAgentId.value = agentId
  const loaded = await ensureAgentDefinition(agentId)
  if (loaded) {
    configuringAgentId.value = loaded.id
    agentsPanelRef.value?.openAgentConfig(loaded)
  } else if (agentDefinitionFailures.value[agentId]) {
    configuringAgentId.value = agentId
  }
}

// The spotlight hands deep-links over through the request channel: a section
// row lands straight, a provider row opens the model section and expands the
// provider once the catalog has actually loaded (consumeRequest fires before
// the first load finishes, so this one waits for the row to exist).
consumeRequest(pendingSettingsSection, (section) => {
  selectSettingsSection(section as SettingsSection)
})
// The companion centre / failure recovery opens one companion: switch the section and hand the
// id (and, when the caller meant a specific panel, the editor tab) to the still-mounted section.
consumeRequest(pendingCompanionId, async (request) => {
  companionRequest.value = {
    id: request.id,
    seq: ++companionRequestSeq,
    ...(request.tab ? { tab: request.tab } : {}),
  }
  await selectSettingsSection('companions')
})
consumeRequest(pendingModelProviderId, async (providerId) => {
  const generation = ++providerNavigationGeneration
  if (!await selectSettingsSection('model')) return
  if (!providers.value.some((provider) => provider.id === providerId)) await loadModelCenter()
  if (generation !== providerNavigationGeneration) return
  if (!providers.value.some((provider) => provider.id === providerId)) {
    notify.error(t('app.loadFailedMessage'), { title: t('app.loadFailed'), key: 'search-navigation' })
    return
  }
  // The section mounts behind a leaving-sibling transition, so the ref may not exist yet.
  if (modelCenterRef.value) void modelCenterRef.value.focusProvider(providerId)
  else pendingProviderFocus.value = providerId
})
watch(modelCenterRef, (section) => {
  if (!section || !pendingProviderFocus.value) return
  const providerId = pendingProviderFocus.value
  pendingProviderFocus.value = null
  void section.focusProvider(providerId)
})
consumeRequest(pendingAgentId, async (agentId) => {
  const generation = ++agentNavigationGeneration
  if (!await selectSettingsSection('agentCenter')) return
  await switchAgentCenterTab('agents')
  agentViewMode.value = 'list'
  selectedAgentId.value = agentId
  configuringAgentId.value = agentId
  requestedAgentId.value = agentId
  if (!agents.value.some((item) => item.id === agentId)) await loadAgentCenter()
  if (generation !== agentNavigationGeneration) return
  const agent = agents.value.find((item) => item.id === agentId)
  requestedAgentId.value = null
  if (agent) {
    await openAgentConfigFromDirectory(agent.id)
  } else {
    notify.error(t('app.loadFailedMessage'), { title: t('app.loadFailed'), key: 'search-navigation' })
  }
})
// Child panels own these request IDs; activate their host before they consume.
watch(pendingModeId, async (id) => {
  if (!id) return
  if (!await selectSettingsSection('agentCenter')) return
  await switchAgentCenterTab('teams')
}, { immediate: true })
watch(pendingPromptId, async (id) => {
  if (!id) return
  if (!await selectSettingsSection('agentCenter')) return
  await switchAgentCenterTab('prompts')
}, { immediate: true })
watch(pendingToolId, (id) => {
  if (id) selectSettingsSection('tools')
}, { immediate: true })
watch(pendingToolAgentId, (id) => {
  if (id) void selectSettingsSection('tools')
}, { immediate: true })

import '../settings/settings.css'
import '../settings/ui/shell.css'
</script>

<template>
<div class="settings-page" :class="[transitionClasses, { 'settings-exiting': settingsExiting }]" :style="settingsPageMaterialStyle" v-bind="settingsPageDataAttrs">
<!-- Background Layer is now rendered globally in App.vue, outside the page transition -->

<!-- Full-width draggable bar for window dragging -->
<div class="top-drag-bar" />
<div class="settings-window-controls">
      <CommandPaletteButton />
      <div
        v-if="isElectronMac"
        class="brand topbar-brand"
        data-testid="macos-settings-brand"
        aria-hidden="true"
      >
        <BrandLogo :size="14" class="brand-logo-icon" />
        <TinadecCalligraphy :size="14" class="brand-calligraphy" />
      </div>
      <template v-if="isElectron && !isMac">
        <UiButton variant="ghost" size="icon" class="window-btn minimize" :title="t('app.minimize')" :aria-label="t('app.minimize')" @click="minimizeWindow">
          <Minus :size="14" aria-hidden="true" />
        </UiButton>
        <UiButton variant="ghost" size="icon" class="window-btn maximize" :title="t('app.maximize')" :aria-label="t('app.maximize')" @click="maximizeWindow">
          <Square :size="12" aria-hidden="true" />
        </UiButton>
        <UiButton variant="ghost" size="icon" class="window-btn close" :title="t('app.close')" :aria-label="t('app.close')" @click="closeWindow">
          <X :size="14" aria-hidden="true" />
        </UiButton>
      </template>
    </div>
    <div class="settings-shell">
      <nav
        class="settings-nav"
        :class="{
          'settings-nav--mac-lights': isElectronMac && !isFullScreen,
          'settings-nav--mac-fullscreen': isElectronMac && isFullScreen,
        }"
        :style="settingsNavStyle"
        v-bind="settingsNavDataAttrs"
      >
        <div
          v-if="isElectronMac"
          class="settings-mac-lights-spacer"
          :class="{ 'settings-mac-lights-spacer--collapsed': isFullScreen }"
          data-testid="settings-mac-lights-spacer"
          aria-hidden="true"
        />
        <div class="settings-nav-top">
          <UiButton variant="ghost" size="icon" class="settings-nav-back" :title="t('settings.back')" :aria-label="t('settings.back')" @click="router.push('/')">
            <ArrowLeft :size="16" />
          </UiButton>
          <div class="settings-search">
            <Search :size="13" class="settings-search-icon" aria-hidden="true" />
            <input
              ref="searchInputRef"
              v-model="searchQuery"
              type="text"
              class="settings-search-input"
              :placeholder="t('settingsHub.searchPlaceholder')"
              :aria-label="t('settingsHub.searchPlaceholder')"
              data-testid="settings-search-input"
              autocomplete="off"
              spellcheck="false"
              @keydown="onSearchInputKeydown"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="settings-search-clear"
              :aria-label="t('settingsHub.clearSearch')"
              :title="t('settingsHub.clearSearch')"
              data-testid="settings-search-clear"
              @click="searchQuery = ''; searchInputRef?.focus()"
            >
              <X :size="12" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div class="settings-nav-scroll">
          <!-- Search mode replaces the nav tree with flat results (Alma pattern). -->
          <div v-if="isSearching" ref="searchResultsListRef" class="settings-search-results" role="listbox" :aria-label="t('settingsHub.searchResultsLabel')">
            <template v-if="searchResults.length">
              <button
                v-for="(item, index) in searchResults"
                :key="item.id"
                type="button"
                role="option"
                class="settings-search-result"
                :class="{ active: activeSection === item.section && (item.kind === 'section' || searchActiveIndex === index) }"
                :data-active="searchActiveIndex === index"
                :aria-selected="searchActiveIndex === index"
                :data-testid="`search-result-${item.section}-${index}`"
                @click="searchActiveIndex = index; activateSearchResult(item)"
                @mousemove="searchActiveIndex = index"
              >
                <span class="settings-search-result-title">{{ item.label }}</span>
                <span v-if="item.kind === 'setting'" class="settings-search-result-crumb">
                  {{ item.sectionLabel }}
                  <ChevronRight :size="10" aria-hidden="true" />
                </span>
              </button>
            </template>
            <p v-else class="settings-search-empty" data-testid="settings-search-empty">
              {{ t('settingsHub.noSearchResults') }}
            </p>
          </div>

          <template v-else>
            <div v-for="group in navGroups" :key="group.id" class="settings-nav-group">
              <div class="settings-nav-group-title">{{ group.label }}</div>
              <button
                v-for="item in group.items"
                :key="item.key"
                type="button"
                class="settings-nav-btn"
                :class="{ active: activeSection === item.key }"
                :aria-current="activeSection === item.key ? 'page' : undefined"
                :data-testid="`nav-${item.key}`"
                @click="selectSettingsSection(item.key)"
              >
                <component :is="item.icon" :size="15" class="settings-nav-btn-icon" aria-hidden="true" />
                <span class="settings-nav-btn-label">{{ item.label }}</span>
              </button>
            </div>
          </template>
        </div>

        <div class="settings-nav-footer">
          <UiButton
            variant="ghost"
            size="sm"
            class="settings-nav-oobe w-full justify-start"
            data-testid="replay-oobe-btn"
            :title="t('oobe.replay')"
            :aria-label="t('oobe.replay')"
            @click="replayOobeWizard()"
          >
            <Sparkles :size="15" />
            <span>{{ t('oobe.replay') }}</span>
          </UiButton>
          <span class="settings-nav-version">v{{ desktopVersion }}</span>
        </div>
      </nav>

      <div class="settings-content" :style="settingsContentStyle" v-bind="settingsContentDataAttrs">
        <div ref="contentScrollRef" class="settings-content-scroll" :data-section="activeSection">
        <Transition name="section-fade" mode="out-in">
        <div
          :key="activeSection"
          :class="['settings-section-wrapper', { 'settings-section-wrapper--centered': isCenteredSection }]"
        >
        <h2 v-if="showShellPageTitle" class="settings-page-title">{{ activeSectionTitle }}</h2>
        <!-- Each center section owns its own first-load skeleton, so a page-level one here
             would stack a second set on top of it. -->
        <template v-if="activeSection === 'personal'">
          <PersonalSection />
        </template>

        <template v-if="activeSection === 'general'">
          <GeneralSection ref="generalRef" />
        </template>
        <template v-if="activeSection === 'storage'">
          <StorageSection ref="storageRef" />
        </template>

        <template v-if="activeSection === 'model'">
          <ModelCenterSection
            ref="modelCenterRef"
            :center="modelCenter"
            :runtime-models="runtimeModels"
            :runtime-cli-options="runtimeCliOptions"
            :runtime-acp-options="runtimeAcpOptions"
            :can-access-backend="canAccessBackend"
          />
        </template>

        <template v-if="activeSection === 'agentCenter'">
          <AgentCenterSection
            ref="agentCenterSectionRef"
            :tab="agentCenterTab"
            :agents="agents"
            :modes="agentModes"
            :prompt-pipelines="promptPipelines"
            :manifest-tool-ids="manifestToolList.map(tool => tool.id)"
            :can-access-backend="canAccessBackend"
            :loading="agentCenterLoading"
            @update:tab="switchAgentCenterTab"
            @changed="loadAgentCenter"
            @clone-pack="openGraphSeedPackCloneFlow"
            @refresh-legacy="refreshAgentCenterTab"
            @open-graph="openModeInGraph"
          >
            <template #agents>
              <AgentsDirectoryPanel
                ref="agentsPanelRef"
                :agents="agents"
                :agent-directory="agentDirectory"
                :providers="providers"
                :routes="routes"
                :runtime-models="runtimeModels"
                :runtime-cli-options="runtimeCliOptions"
                :runtime-acp-options="runtimeAcpOptions"
                :available-tools="availableTools"
                :harness-manifest="harnessManifest"
                :prompt-pipelines="promptPipelines"
                :permission-requests="agentPermissionRequests"
                :loading="agentCenterLoading"
                :loaded="agentCenterLoaded"
                :failure="agentCenterFailure"
                :read-diagnostics="agentReadDiagnostics"
                :center-diagnostics="agentCenterDiagnostics"
                :definition-failures="agentDefinitionFailures"
                :definition-loaded-ids="agentDefinitionLoadedIds"
                :can-access-backend="canAccessBackend"
                :selected-agent-id="selectedAgentId"
                :configuring-agent-id="configuringAgentId"
                :view-mode="agentViewMode"
                :ensure-agent-definition="ensureAgentDefinition"
                @update:view-mode="agentViewMode = $event"
                @update:selected-agent-id="selectedAgentId = $event"
                @update:configuring-agent-id="configuringAgentId = $event"
                @patch-agent="handlePatchAgent"
                @open-mode="openModeFromDirectory"
                @reload="loadAgentCenter"
              />
            </template>
            <template #prompts>
              <PromptEngineeringMerged ref="promptsPanelRef" />
            </template>
          </AgentCenterSection>
        </template>

        <template v-if="activeSection === 'tools'">
          <ToolCenterSection ref="toolCenterRef" />
        </template>

        <template v-if="activeSection === 'memoryContext'">
          <MemoryContextSection
            ref="memoryContextRef"
            @open-runtime-toml="switchAgentCenterTab('advanced'); selectSettingsSection('agentCenter')"
          />
        </template>

        <template v-if="activeSection === 'tinachat'">
          <TinaChatSection />
        </template>

        <template v-if="activeSection === 'archive'">
          <ArchiveTrashSection />
        </template>

        <template v-if="activeSection === 'appearance'">
          <AppearanceSection />
        </template>

        <template v-if="activeSection === 'interaction'">
          <InteractionSection />
        </template>

        <template v-if="activeSection === 'companionAvatar'">
          <PetsSection />
        </template>

        <template v-if="activeSection === 'webAccess'">
          <WebAccessSection ref="webAccessRef" />
        </template>

        <template v-if="activeSection === 'peers'">
          <PeerDevicesSection />
        </template>

        <template v-if="activeSection === 'apiDocs'">
          <ApiDocsSection />
        </template>

        <template v-if="activeSection === 'about'">
          <AboutSection />
        </template>

        <template v-if="activeSection === 'editor'">
          <EditorTerminalSections mode="editor" />
        </template>

        <template v-if="activeSection === 'terminal'">
          <EditorTerminalSections mode="terminal" />
        </template>

        <template v-if="activeSection === 'shortcuts'">
          <ShortcutsSection />
        </template>

        <template v-if="activeSection === 'toolBehavior'">
          <ToolsBehaviorSection ref="toolBehaviorRef" />
        </template>

        <template v-if="activeSection === 'permissions'">
          <PolicyFormSection
            ref="permissionsPolicyRef"
            document-id="runtime"
            :groups="APPROVAL_GROUPS"
            effect-note-key="settingsHub.policyEffectRuntime"
            advanced-id="policy-adv-permissions"
            can-open-advanced-toml
            @open-toml="openTomlInAgentCenter('runtime')"
          />
        </template>

        <template v-if="activeSection === 'runtimePolicy'">
          <PolicyFormSection
            ref="runtimePolicyRef"
            document-id="runtime"
            :groups="RUNTIME_ORCHESTRATION_GROUPS"
            effect-note-key="settingsHub.policyEffectRuntime"
            advanced-id="policy-adv-runtime"
            can-open-advanced-toml
            @open-toml="openTomlInAgentCenter('runtime')"
          />
        </template>

        <template v-if="activeSection === 'contextPolicy'">
          <PolicyFormSection
            ref="contextPolicyRef"
            document-id="runtime"
            :groups="CONTEXT_POLICY_GROUPS"
            effect-note-key="settingsHub.policyEffectRuntime"
            advanced-id="policy-adv-context"
            can-open-advanced-toml
            @open-toml="openTomlInAgentCenter('runtime')"
          />
        </template>

        <template v-if="activeSection === 'logging'">
          <PolicyFormSection
            ref="loggingPolicyRef"
            document-id="logging"
            :groups="LOGGING_GROUPS"
            effect-note-key="settingsHub.policyEffectLogging"
            advanced-id="policy-adv-logging"
          />
        </template>

        <template v-if="activeSection === 'updates'">
          <UpdatesSection />
        </template>
        </div>
        </Transition>

        <!-- Entered once, then kept mounted: the section's reads happen on mount, so a later visit
             must not spend them again (the section owns its own refresh button). -->
        <div v-if="companionsMounted" v-show="activeSection === 'companions'" class="settings-section-wrapper">
          <CompanionSection :companion-request="companionRequest" />
        </div>
        </div>
      </div>
    </div>

  </div>
</template>
