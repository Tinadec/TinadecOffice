import { computed, ref, watch } from 'vue'
import { useAgentAvatars } from '@/composables/useAgentAvatars'
import { companionApi, type CompanionAvatar as CompanionAvatarAsset } from '@/lib/companionApi'
import { useHostAccess } from '@/lib/hostAccess'
import { selectionIdentity } from '@/lib/storageScope'

export type SessionPartnerFormat = 'pet' | 'live2d' | 'avatar'

export interface SessionPartnerBinding {
  avatarKind: SessionPartnerFormat
  slug: string
  name: string
  avatarSrc?: string | null
  /** Backend-selected entry file for imported Live2D packs (for example `Haru.model3.json`). */
  entryModelJson?: string | null
  /** Optional external agent adapter tag (e.g. 'claude-code', 'codex') for future multi-agent visibility. */
  agentAdapter?: string | null
  /** Optional Autonomous Companion id when this work session was dispatched by an autonomous bot. */
  dispatchedByCompanionId?: string | null
}

export interface SessionPartnerOption {
  id: string
  avatarKind: SessionPartnerFormat
  slug: string
  name: string
  avatarSrc?: string | null
  /** Backend-selected entry file for imported Live2D packs. */
  entryModelJson?: string | null
  subtitle?: string
}

export interface DispatchedWorkSessionRecord {
  id: string
  sessionId: string | null
  companionId: string
  companionName: string
  projectId: string | null
  projectName: string
  title: string
  partner: SessionPartnerBinding
  status: 'queued' | 'running' | 'completed'
  createdAt: number
}

export const SESSION_PARTNER_BINDINGS_KEY = 'tinadec.sessionPartnerBindings.v1'
export const SESSION_PARTNER_DEFAULT_KEY = 'tinadec.sessionPartnerDefault.v1'
export const DISPATCHED_WORK_SESSIONS_KEY = 'tinadec.dispatchedWorkSessions.v1'
const SYNC_CHANNEL_NAME = 'tinadec:session-partner-sync'

export const DEFAULT_SESSION_PARTNER_BINDING: SessionPartnerBinding = {
  avatarKind: 'pet',
  slug: 'mochi',
  name: 'Mochi',
  avatarSrc: null,
}

export const BUILTIN_PET_OPTIONS: readonly SessionPartnerOption[] = [
  { id: 'pet:mochi', avatarKind: 'pet', slug: 'mochi', name: 'Mochi', subtitle: 'Pixel' },
  { id: 'pet:panda', avatarKind: 'pet', slug: 'panda', name: 'Panda', subtitle: 'Pixel' },
  { id: 'pet:fox', avatarKind: 'pet', slug: 'fox', name: 'Amber Fox', subtitle: 'Pixel' },
  { id: 'pet:mint', avatarKind: 'pet', slug: 'mint', name: 'Sprout', subtitle: 'Pixel' },
  { id: 'pet:indigo', avatarKind: 'pet', slug: 'indigo', name: 'Starlight', subtitle: 'Pixel' },
]

export const BUILTIN_LIVE2D_OPTIONS: readonly SessionPartnerOption[] = [
  { id: 'live2d:haru', avatarKind: 'live2d', slug: 'haru', name: 'Haru', subtitle: 'Live2D' },
  { id: 'live2d:hiyori', avatarKind: 'live2d', slug: 'hiyori', name: 'Hiyori', subtitle: 'Live2D' },
]

export const BUILTIN_AVATAR_OPTIONS: readonly SessionPartnerOption[] = [
  { id: 'avatar:vector:ghost:indigo', avatarKind: 'avatar', slug: 'vector:ghost:indigo', name: 'Ghost', subtitle: 'Avatar' },
  { id: 'avatar:vector:cat:sky', avatarKind: 'avatar', slug: 'vector:cat:sky', name: 'Sky Cat', subtitle: 'Avatar' },
  { id: 'avatar:vector:fox:emerald', avatarKind: 'avatar', slug: 'vector:fox:emerald', name: 'Emerald Fox', subtitle: 'Avatar' },
  { id: 'avatar:vector:owl:amber', avatarKind: 'avatar', slug: 'vector:owl:amber', name: 'Amber Owl', subtitle: 'Avatar' },
]

function normalizeFormat(raw: unknown): SessionPartnerFormat {
  if (raw === 'live2d' || raw === 'avatar') return raw
  return 'pet'
}

function normalizeBinding(raw: unknown): SessionPartnerBinding {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SESSION_PARTNER_BINDING }
  const obj = raw as Record<string, unknown>
  const avatarKind = normalizeFormat(obj.avatarKind)
  const slug = typeof obj.slug === 'string' && obj.slug.trim()
    ? obj.slug.trim()
    : avatarKind === 'live2d'
      ? 'haru'
      : avatarKind === 'avatar'
        ? 'vector:ghost:indigo'
        : 'mochi'
  const name = typeof obj.name === 'string' && obj.name.trim()
    ? obj.name.trim()
    : DEFAULT_SESSION_PARTNER_BINDING.name
  const entryModelJson = typeof obj.entryModelJson === 'string' && obj.entryModelJson.trim()
    ? obj.entryModelJson.trim()
    : typeof obj.entry_model_json === 'string' && obj.entry_model_json.trim()
      ? obj.entry_model_json.trim()
      : null
  return {
    avatarKind,
    slug,
    name,
    avatarSrc: typeof obj.avatarSrc === 'string' && obj.avatarSrc.trim() ? obj.avatarSrc.trim() : null,
    ...(entryModelJson ? { entryModelJson } : {}),
    ...(typeof obj.agentAdapter === 'string' && obj.agentAdapter.trim() ? { agentAdapter: obj.agentAdapter.trim() } : {}),
    ...(typeof obj.dispatchedByCompanionId === 'string' && obj.dispatchedByCompanionId.trim()
      ? { dispatchedByCompanionId: obj.dispatchedByCompanionId.trim() }
      : {}),
  }
}

function normalizeSessionKey(sessionId: string | null | undefined): string | null {
  if (!sessionId || !sessionId.trim()) return null
  return selectionIdentity(sessionId.trim()).id || sessionId.trim()
}

function readJsonStorage<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined' || !window.localStorage) return fallback
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeJsonStorage(key: string, value: unknown): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // ignore quota / private mode failures
  }
}

function loadBindingsFromStorage(): Record<string, SessionPartnerBinding> {
  const parsed = readJsonStorage<Record<string, unknown>>(SESSION_PARTNER_BINDINGS_KEY, {})
  const result: Record<string, SessionPartnerBinding> = {}
  if (parsed && typeof parsed === 'object') {
    for (const [k, v] of Object.entries(parsed)) {
      if (k.trim()) result[k] = normalizeBinding(v)
    }
  }
  return result
}

function loadDefaultFromStorage(): SessionPartnerBinding {
  return normalizeBinding(readJsonStorage<unknown>(SESSION_PARTNER_DEFAULT_KEY, DEFAULT_SESSION_PARTNER_BINDING))
}

function loadDispatchedFromStorage(): DispatchedWorkSessionRecord[] {
  const parsed = readJsonStorage<unknown>(DISPATCHED_WORK_SESSIONS_KEY, [])
  if (!Array.isArray(parsed)) return []
  return parsed
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id : `dispatch-${Date.now()}`,
      sessionId: typeof item.sessionId === 'string' ? item.sessionId : null,
      companionId: typeof item.companionId === 'string' ? item.companionId : '',
      companionName: typeof item.companionName === 'string' ? item.companionName : 'Companion',
      projectId: typeof item.projectId === 'string' ? item.projectId : null,
      projectName: typeof item.projectName === 'string' ? item.projectName : 'Free workspace',
      title: typeof item.title === 'string' ? item.title : '',
      partner: normalizeBinding(item.partner),
      status: (item.status === 'completed' || item.status === 'queued' ? item.status : 'running') as 'queued' | 'running' | 'completed',
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
    }))
    .slice(0, 40)
}

const sessionBindings = ref<Record<string, SessionPartnerBinding>>(loadBindingsFromStorage())
const draftBinding = ref<SessionPartnerBinding>(loadDefaultFromStorage())
const dispatchedWorkSessions = ref<DispatchedWorkSessionRecord[]>(loadDispatchedFromStorage())
const remoteLive2dAssets = ref<CompanionAvatarAsset[]>([])
let live2dLoaded = false
let syncChannel: BroadcastChannel | null = null
let listenersAttached = false

function ensureSyncListeners(): void {
  if (listenersAttached || typeof window === 'undefined') return
  listenersAttached = true
  window.addEventListener('storage', (event) => {
    if (event.key === SESSION_PARTNER_BINDINGS_KEY) {
      sessionBindings.value = loadBindingsFromStorage()
    } else if (event.key === SESSION_PARTNER_DEFAULT_KEY) {
      draftBinding.value = loadDefaultFromStorage()
    } else if (event.key === DISPATCHED_WORK_SESSIONS_KEY) {
      dispatchedWorkSessions.value = loadDispatchedFromStorage()
    }
  })
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      syncChannel = new BroadcastChannel(SYNC_CHANNEL_NAME)
      syncChannel.onmessage = (event) => {
        const type = (event.data as { type?: string } | null)?.type
        if (type === 'bindings') sessionBindings.value = loadBindingsFromStorage()
        if (type === 'default') draftBinding.value = loadDefaultFromStorage()
        if (type === 'dispatched') dispatchedWorkSessions.value = loadDispatchedFromStorage()
      }
    } catch {
      syncChannel = null
    }
  }
}

function broadcastSync(type: 'bindings' | 'default' | 'dispatched'): void {
  try {
    syncChannel?.postMessage({ type })
  } catch {
    // ignore closed channel
  }
}

function enrichLive2dBinding(binding: SessionPartnerBinding): SessionPartnerBinding {
  if (binding.avatarKind !== 'live2d' || binding.entryModelJson) return binding
  const model = remoteLive2dAssets.value.find((asset) => asset.id === binding.slug)
  const entryModelJson = model?.entry_model_json?.trim()
  return entryModelJson ? { ...binding, entryModelJson } : binding
}

export function getBindingForSession(sessionId: string | null | undefined): SessionPartnerBinding {
  const key = normalizeSessionKey(sessionId)
  if (key && sessionBindings.value[key]) {
    return enrichLive2dBinding(sessionBindings.value[key]!)
  }
  return enrichLive2dBinding(draftBinding.value)
}

export function setDraftPartnerBinding(binding: SessionPartnerBinding): SessionPartnerBinding {
  const normalized = normalizeBinding(binding)
  draftBinding.value = normalized
  writeJsonStorage(SESSION_PARTNER_DEFAULT_KEY, normalized)
  broadcastSync('default')
  return normalized
}

export function setBindingForSession(
  sessionId: string | null | undefined,
  binding: SessionPartnerBinding,
): SessionPartnerBinding {
  const normalized = normalizeBinding(binding)
  const key = normalizeSessionKey(sessionId)
  draftBinding.value = normalized
  writeJsonStorage(SESSION_PARTNER_DEFAULT_KEY, normalized)
  broadcastSync('default')
  if (key) {
    sessionBindings.value = {
      ...sessionBindings.value,
      [key]: normalized,
    }
    writeJsonStorage(SESSION_PARTNER_BINDINGS_KEY, sessionBindings.value)
    broadcastSync('bindings')
  }
  return normalized
}

export function ensureSessionBound(
  sessionId: string | null | undefined,
  override?: SessionPartnerBinding | null,
): SessionPartnerBinding {
  const key = normalizeSessionKey(sessionId)
  if (!key) return draftBinding.value
  if (sessionBindings.value[key] && !override) {
    return sessionBindings.value[key]!
  }
  const next = normalizeBinding(override ?? draftBinding.value)
  sessionBindings.value = {
    ...sessionBindings.value,
    [key]: next,
  }
  writeJsonStorage(SESSION_PARTNER_BINDINGS_KEY, sessionBindings.value)
  broadcastSync('bindings')
  return next
}

export function recordDispatchedWorkSession(
  entry: Omit<DispatchedWorkSessionRecord, 'id' | 'createdAt'>,
): DispatchedWorkSessionRecord {
  const created: DispatchedWorkSessionRecord = {
    ...entry,
    partner: normalizeBinding(entry.partner),
    id: `dispatch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
  }
  if (created.sessionId) {
    ensureSessionBound(created.sessionId, created.partner)
  }
  dispatchedWorkSessions.value = [created, ...dispatchedWorkSessions.value].slice(0, 40)
  writeJsonStorage(DISPATCHED_WORK_SESSIONS_KEY, dispatchedWorkSessions.value)
  broadcastSync('dispatched')
  return created
}

export function resetSessionPartnerBindingsForTests(): void {
  sessionBindings.value = {}
  draftBinding.value = { ...DEFAULT_SESSION_PARTNER_BINDING }
  dispatchedWorkSessions.value = []
  remoteLive2dAssets.value = []
  live2dLoaded = false
}

export function useSessionPartnerBinding() {
  ensureSyncListeners()
  const { pool, urlForSlug } = useAgentAvatars()
  const { canAccessBackend } = useHostAccess()

  watch(
    pool,
    (installedPets) => {
      if (installedPets.length === 0) return
      if (draftBinding.value.avatarKind !== 'pet') return
      const currentSlug = draftBinding.value.slug.toLowerCase()
      if (installedPets.some((p) => p.slug.toLowerCase() === currentSlug)) return
      const first = installedPets[0]!
      draftBinding.value = {
        avatarKind: 'pet',
        slug: first.slug,
        name: first.displayName || first.slug,
        avatarSrc: urlForSlug(first.slug) || null,
      }
    },
    { immediate: true },
  )

  async function refreshCatalog(): Promise<void> {
    if (!live2dLoaded && canAccessBackend.value) {
      live2dLoaded = true
      try {
        remoteLive2dAssets.value = await companionApi.listCompanionAvatars()
      } catch {
        remoteLive2dAssets.value = []
      }
    }
  }

  const petOptions = computed<SessionPartnerOption[]>(() => {
    const installed: SessionPartnerOption[] = pool.value
      .filter((pet) => Boolean(pet.slug))
      .map((pet) => ({
        id: `pet:installed:${pet.slug}`,
        avatarKind: 'pet' as const,
        slug: pet.slug,
        name: pet.displayName || pet.slug,
        avatarSrc: urlForSlug(pet.slug) || null,
        subtitle: pet.builtin ? 'Built-in' : 'Installed',
      }))
    // When the user already has real downloaded pets in TinadecOffice, use them exclusively
    // instead of polluting the picker with fake hardcoded placeholder pets.
    if (installed.length > 0) return installed
    return [...BUILTIN_PET_OPTIONS]
  })

  const live2dOptions = computed<SessionPartnerOption[]>(() => {
    const installed: SessionPartnerOption[] = remoteLive2dAssets.value.map((asset) => ({
      id: `live2d:${asset.id}`,
      avatarKind: 'live2d' as const,
      slug: asset.id,
      name: asset.name || asset.id,
      entryModelJson: asset.entry_model_json ?? null,
      subtitle: 'Live2D',

    }))
    if (installed.length > 0) return installed
    return [...BUILTIN_LIVE2D_OPTIONS]
  })

  const avatarOptions = computed<SessionPartnerOption[]>(() => [...BUILTIN_AVATAR_OPTIONS])

  function optionsForFormat(format: SessionPartnerFormat): SessionPartnerOption[] {
    if (format === 'live2d') return live2dOptions.value
    if (format === 'avatar') return avatarOptions.value
    return petOptions.value
  }

  return {
    sessionBindings,
    draftBinding,
    dispatchedWorkSessions,
    petOptions,
    live2dOptions,
    avatarOptions,
    optionsForFormat,
    refreshCatalog,
    getBindingForSession,
    setDraftPartnerBinding,
    setBindingForSession,
    ensureSessionBound,
    recordDispatchedWorkSession,
  }
}
