import { computed, ref } from 'vue'
import { assertHostAccess } from '@/lib/hostAccess'

export type DenvBridgeHistoryMode = 'from_now' | 'recent_summary'

export interface DenvChannelBridgeRecord {
  id: string
  /** Office local partner group conversation ID. */
  localConversationId: string
  /** Paired Office->Denv binding ID. */
  bindingId: string
  /** Denv Space ID. */
  spaceId: string
  spaceName: string
  /** Denv channel/conversation ID (authoritative cross-device source). */
  denvChannelId: string
  denvChannelName: string
  /** History seed mode chosen on initial bridge. */
  historyMode: DenvBridgeHistoryMode
  /** Sync status: live when bridge WS is up, queued when offline. */
  syncStatus: 'live' | 'reconnecting' | 'offline_queued'
  /** ISO timestamp of last confirmed mirror sync. */
  lastSyncedAt: string | null
  createdAt: string
}

export interface DenvQueuedBridgeMessage {
  id: string
  bridgeId: string
  localConversationId: string
  denvChannelId: string
  topicId?: string | null
  body: string
  authorName: string
  createdAt: string
  attempts: number
}

export interface DenvRemoteChannelSummary {
  channelId: string
  name: string
  spaceId: string
  spaceName: string
  bindingId: string
  memberCount: number
  topicCount: number
}

const BRIDGES_STORAGE_KEY = 'tinadec.denvChannelBridges.v1'
const OUTBOX_STORAGE_KEY = 'tinadec.denvChannelOutbox.v1'
const ARCHIVED_TOPICS_KEY = 'tinadec.companionArchivedTopics.v1'

function gatewayUrl(): string {
  return window.tinadec?.gatewayUrl?.() ?? 'http://127.0.0.1:48730'
}

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined' || !window.localStorage) return fallback
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Ignore storage quota errors.
  }
}

const bridges = ref<DenvChannelBridgeRecord[]>(readJson<DenvChannelBridgeRecord[]>(BRIDGES_STORAGE_KEY, []))
const outbox = ref<DenvQueuedBridgeMessage[]>(readJson<DenvQueuedBridgeMessage[]>(OUTBOX_STORAGE_KEY, []))
const archivedTopicIds = ref<string[]>(readJson<string[]>(ARCHIVED_TOPICS_KEY, []))
const remoteChannels = ref<DenvRemoteChannelSummary[]>([])
const loadingBridges = ref(false)

function persistBridges() {
  writeJson(BRIDGES_STORAGE_KEY, bridges.value)
}

function persistOutbox() {
  writeJson(OUTBOX_STORAGE_KEY, outbox.value)
}

function persistArchivedTopics() {
  writeJson(ARCHIVED_TOPICS_KEY, archivedTopicIds.value)
}

async function bridgeFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  headers.set('accept', 'application/json')
  if (init?.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  await assertHostAccess(path, init?.signal ?? undefined)
  const res = await fetch(`${gatewayUrl()}${path}`, { ...init, headers })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
  const text = await res.text()
  return (text ? JSON.parse(text) : null) as T
}

export function getBridgeForConversation(conversationId: string | null | undefined): DenvChannelBridgeRecord | null {
  if (!conversationId) return null
  return bridges.value.find((b) => b.localConversationId === conversationId) ?? null
}

export function isTopicArchived(topicId: string): boolean {
  return archivedTopicIds.value.includes(topicId)
}

export function toggleTopicArchived(topicId: string): boolean {
  const exists = archivedTopicIds.value.includes(topicId)
  archivedTopicIds.value = exists
    ? archivedTopicIds.value.filter((id) => id !== topicId)
    : [...archivedTopicIds.value, topicId]
  persistArchivedTopics()
  return !exists
}

export async function refreshChannelBridges(): Promise<DenvChannelBridgeRecord[]> {
  loadingBridges.value = true
  try {
    const raw = await bridgeFetch<unknown>('/api/v1/denv-bridge/channel-bridges')
    const items = Array.isArray(raw)
      ? raw
      : (raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items))
        ? (raw as { items: unknown[] }).items
        : null
    if (items) {
      const normalized: DenvChannelBridgeRecord[] = []
      for (const entry of items) {
        if (!entry || typeof entry !== 'object') continue
        const r = entry as Record<string, unknown>
        const id = String(r.id ?? '')
        const localConversationId = String(r.local_conversation_id ?? r.localConversationId ?? '')
        const denvChannelId = String(r.denv_channel_id ?? r.denvChannelId ?? '')
        if (!id || !localConversationId || !denvChannelId) continue
        normalized.push({
          id,
          localConversationId,
          bindingId: String(r.binding_id ?? r.bindingId ?? ''),
          spaceId: String(r.space_id ?? r.spaceId ?? ''),
          spaceName: String(r.space_name ?? r.spaceName ?? 'Denv'),
          denvChannelId,
          denvChannelName: String(r.denv_channel_name ?? r.denvChannelName ?? denvChannelId),
          historyMode: (r.history_mode ?? r.historyMode) === 'recent_summary' ? 'recent_summary' : 'from_now',
          syncStatus: (r.sync_status ?? r.syncStatus) === 'offline_queued'
            ? 'offline_queued'
            : (r.sync_status ?? r.syncStatus) === 'reconnecting'
              ? 'reconnecting'
              : 'live',
          lastSyncedAt: typeof (r.last_synced_at ?? r.lastSyncedAt) === 'string'
            ? String(r.last_synced_at ?? r.lastSyncedAt)
            : null,
          createdAt: typeof (r.created_at ?? r.createdAt) === 'string'
            ? String(r.created_at ?? r.createdAt)
            : new Date().toISOString(),
        })
      }
      bridges.value = normalized
      persistBridges()
    }
  } catch {
    // Keep local cached bridges when gateway is offline or route not yet active.
  } finally {
    loadingBridges.value = false
  }
  return bridges.value
}

export async function bridgeLocalGroupToDenv(input: {
  localConversationId: string
  bindingId: string
  spaceId: string
  spaceName: string
  channelName: string
  historyMode: DenvBridgeHistoryMode
  recentSummaryText?: string | null
}): Promise<DenvChannelBridgeRecord> {
  const nowIso = new Date().toISOString()
  try {
    const res = await bridgeFetch<Record<string, unknown>>('/api/v1/denv-bridge/channel-bridges', {
      method: 'POST',
      body: JSON.stringify({
        local_conversation_id: input.localConversationId,
        binding_id: input.bindingId,
        space_id: input.spaceId,
        channel_name: input.channelName,
        history_mode: input.historyMode,
        recent_summary_text: input.recentSummaryText ?? null,
      }),
    })
    const record: DenvChannelBridgeRecord = {
      id: String(res.id ?? `bridge-${Date.now()}`),
      localConversationId: input.localConversationId,
      bindingId: input.bindingId,
      spaceId: input.spaceId,
      spaceName: input.spaceName,
      denvChannelId: String(res.denv_channel_id ?? res.denvChannelId ?? `denv-ch-${Date.now()}`),
      denvChannelName: String(res.denv_channel_name ?? res.denvChannelName ?? input.channelName),
      historyMode: input.historyMode,
      syncStatus: 'live',
      lastSyncedAt: nowIso,
      createdAt: nowIso,
    }
    bridges.value = [
      record,
      ...bridges.value.filter((b) => b.localConversationId !== input.localConversationId),
    ]
    persistBridges()
    return record
  } catch {
    // Offline-first fallback: record locally in queued mode so it syncs when tunnel reconnects
    const record: DenvChannelBridgeRecord = {
      id: `bridge-local-${Date.now()}`,
      localConversationId: input.localConversationId,
      bindingId: input.bindingId,
      spaceId: input.spaceId,
      spaceName: input.spaceName,
      denvChannelId: `pending:${input.localConversationId}`,
      denvChannelName: input.channelName,
      historyMode: input.historyMode,
      syncStatus: 'offline_queued',
      lastSyncedAt: null,
      createdAt: nowIso,
    }
    bridges.value = [
      record,
      ...bridges.value.filter((b) => b.localConversationId !== input.localConversationId),
    ]
    persistBridges()
    return record
  }
}

export async function unbridgeLocalGroupFromDenv(localConversationId: string): Promise<void> {
  const existing = getBridgeForConversation(localConversationId)
  if (!existing) return
  try {
    await bridgeFetch<void>(`/api/v1/denv-bridge/channel-bridges/${encodeURIComponent(existing.id)}`, {
      method: 'DELETE',
    })
  } catch {
    // Local copy is always preserved even if remote unlink failed while offline.
  }
  bridges.value = bridges.value.filter((b) => b.localConversationId !== localConversationId)
  outbox.value = outbox.value.filter((m) => m.localConversationId !== localConversationId)
  persistBridges()
  persistOutbox()
}

export function enqueueOfflineBridgeMessage(input: {
  localConversationId: string
  topicId?: string | null
  body: string
  authorName: string
}): DenvQueuedBridgeMessage | null {
  const bridge = getBridgeForConversation(input.localConversationId)
  if (!bridge) return null
  const item: DenvQueuedBridgeMessage = {
    id: `outbox-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    bridgeId: bridge.id,
    localConversationId: input.localConversationId,
    denvChannelId: bridge.denvChannelId,
    topicId: input.topicId ?? null,
    body: input.body,
    authorName: input.authorName,
    createdAt: new Date().toISOString(),
    attempts: 0,
  }
  outbox.value = [...outbox.value, item]
  persistOutbox()
  return item
}

export async function flushBridgeOutbox(): Promise<number> {
  if (outbox.value.length === 0) return 0
  let delivered = 0
  const remaining: DenvQueuedBridgeMessage[] = []
  for (const item of outbox.value) {
    try {
      await bridgeFetch('/api/v1/denv-bridge/channel-bridges/messages', {
        method: 'POST',
        body: JSON.stringify({
          bridge_id: item.bridgeId,
          local_conversation_id: item.localConversationId,
          denv_channel_id: item.denvChannelId,
          topic_id: item.topicId ?? null,
          body: item.body,
          author_name: item.authorName,
          client_message_id: item.id,
        }),
      })
      delivered += 1
    } catch {
      remaining.push({ ...item, attempts: item.attempts + 1 })
    }
  }
  outbox.value = remaining
  persistOutbox()
  return delivered
}

export async function syncLive2dModelBundleToDenv(input: {
  bindingId: string
  companionId: string
  modelId: string
  enabled: boolean
}): Promise<{ synced: boolean; bundleUrl?: string | null }> {
  try {
    const res = await bridgeFetch<Record<string, unknown>>(
      `/api/v1/companions/${encodeURIComponent(input.companionId)}/denv-live2d-sync`,
      {
        method: 'POST',
        body: JSON.stringify({
          binding_id: input.bindingId,
          model_id: input.modelId,
          sync_model_bundle: input.enabled,
        }),
      },
    )
    return {
      synced: Boolean(res?.synced ?? input.enabled),
      bundleUrl: typeof res?.bundle_url === 'string' ? res.bundle_url : null,
    }
  } catch {
    return { synced: false, bundleUrl: null }
  }
}

export function resetDenvChannelBridgeForTests(): void {
  bridges.value = []
  outbox.value = []
  archivedTopicIds.value = []
  remoteChannels.value = []
}

export function useDenvChannelBridge() {
  const queuedCount = computed(() => outbox.value.length)
  return {
    bridges,
    outbox,
    queuedCount,
    archivedTopicIds,
    remoteChannels,
    loadingBridges,
    getBridgeForConversation,
    isTopicArchived,
    toggleTopicArchived,
    refreshChannelBridges,
    bridgeLocalGroupToDenv,
    unbridgeLocalGroupFromDenv,
    enqueueOfflineBridgeMessage,
    flushBridgeOutbox,
    syncLive2dModelBundleToDenv,
  }
}
