import i18n from '@/i18n'
import { ApiError, apiErrorMessage } from './apiError'
import { assertHostAccess } from './hostAccess'

export type DenvBridgeStatus =
  | 'connected'
  | 'connecting'
  | 'reconnecting'
  | 'paused'
  | 'offline'
  | 'unbound'
  | 'account_required'
  | 'error'
  | 'credential_error'
  | 'binding_store_corrupt'

export interface OfficeDenvBindingsDiagnostic {
  items: OfficeDenvBindingDto[]
  storeCorrupt: boolean
  storeError: string | null
}

export interface OfficeDenvBridgeDiscoverDto {
  service: string
  version: string
  host_label: string
  gateway_url: string
  companion_count: number
  bindings_count: number
  bridge_ready: boolean
  store_status?: 'ok' | 'binding_store_corrupt' | string
  store_error?: string | null
}

export interface OfficeDenvBindingDto {
  id: string
  node_id: string
  server_url: string
  space_id: string
  space_name: string
  status: DenvBridgeStatus | string
  paused: boolean
  last_error?: string | null
  last_connected_at?: string | null
  last_heartbeat_at?: string | null
  synced_companion_count: number
  total_companion_count: number
  created_at: string
  local_device_id?: string | null
  account_subject?: string | null
  client_app_id?: string | null
  auth_source?: 'lincube_account' | 'pairing_code' | string
}

export interface DenvNetworkDirectoryItemDto {
  channel_id: string
  space_id: string
  name: string
  host_mode: string
  server_url: string
  online: boolean
  is_owner: boolean
  created_at: number
  connected: boolean
  binding_id?: string | null
}

export interface DenvNetworkDirectoryDto {
  account: {
    user_id: string
    logto_sub: string
    client_id: string
    handle: string
    display_name: string
    email: string
    avatar_url?: string | null
  }
  device_id?: string | null
  networks: DenvNetworkDirectoryItemDto[]
}

export interface DenvConnectNetworkInput {
  server_url?: string
  space_id?: string
  channel_id?: string
  node_name?: string
}

export interface OfficeDenvPairInput {
  server_url: string
  code: string
  node_name?: string | null
  host_label?: string | null
  gateway_url?: string | null
}

export interface CompanionDenvSyncItemDto {
  binding_id: string
  node_id: string
  server_url: string
  space_id: string
  space_name: string
  status: DenvBridgeStatus | string
  sync_enabled: boolean
}

export interface CompanionDenvSyncResponse {
  companion_id: string
  items: CompanionDenvSyncItemDto[]
}

export interface CompanionDenvSyncToggleResponse {
  companion_id: string
  binding_id: string
  sync_enabled: boolean
}

export interface DetectedExternalAgentDto {
  agent_id: string
  display_name: string
  adapter_kind: string
  version: string
  available: boolean
  capabilities: string[]
}

export interface OfficeUnifiedNodeCatalogDto {
  ring: string
  provider_proxy_enabled: boolean
  workspaces_count: number
  modes_count: number
  companions_count: number
  external_agents: DetectedExternalAgentDto[]
}

const gatewayUrl = window.tinadec?.gatewayUrl?.() ?? 'http://127.0.0.1:48730'

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  headers.set('accept', 'application/json')
  if (init?.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  await assertHostAccess(path, init?.signal ?? undefined)
  let response: Response
  try {
    response = await fetch(`${gatewayUrl}${path}`, { ...init, headers })
  } catch (error) {
    init?.signal?.throwIfAborted()
    if (error instanceof TypeError) {
      throw new ApiError(
        i18n.global.t('common.backendUnreachable', { origin: new URL(gatewayUrl).origin, reason: error.message }),
        0,
        { code: 'backend_network_unavailable', category: 'retryable', retryable: true, actions: ['retry'] },
      )
    }
    throw error
  }
  const text = await response.text()
  init?.signal?.throwIfAborted()
  let data: unknown = null
  if (text.length > 0) {
    try {
      data = JSON.parse(text)
    } catch {
      throw new Error(i18n.global.t('errors.invalidServerResponse', { text: text.substring(0, 200) }))
    }
  }
  if (!response.ok) throw new ApiError(apiErrorMessage(data, response.statusText), response.status, data)
  return data as T
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function normalizeBinding(raw: unknown): OfficeDenvBindingDto | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = asString(r.id ?? r.binding_id ?? r.bindingId)
  if (!id) return null
  return {
    id,
    node_id: asString(r.node_id ?? r.nodeId),
    server_url: asString(r.server_url ?? r.serverUrl),
    space_id: asString(r.space_id ?? r.spaceId),
    space_name: asString(r.space_name ?? r.spaceName) || asString(r.space_id ?? r.spaceId) || asString(r.server_url ?? r.serverUrl),
    status: asString(r.status, 'offline'),
    paused: Boolean(r.paused),
    last_error: asNullableString(r.last_error ?? r.lastError),
    last_connected_at: asNullableString(r.last_connected_at ?? r.lastConnectedAt),
    last_heartbeat_at: asNullableString(r.last_heartbeat_at ?? r.lastHeartbeatAt),
    synced_companion_count: asNumber(r.synced_companion_count ?? r.syncedCompanionCount, 0),
    total_companion_count: asNumber(r.total_companion_count ?? r.totalCompanionCount, 0),
    created_at: asString(r.created_at ?? r.createdAt),
    local_device_id: asNullableString(r.local_device_id ?? r.localDeviceId),
    account_subject: asNullableString(r.account_subject ?? r.accountSubject),
    client_app_id: asNullableString(r.client_app_id ?? r.clientAppId),
    auth_source: asString(r.auth_source ?? r.authSource, 'pairing_code'),
  }
}

function normalizeSyncItem(raw: unknown): CompanionDenvSyncItemDto | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const bindingId = asString(r.binding_id ?? r.bindingId ?? r.id)
  if (!bindingId) return null
  return {
    binding_id: bindingId,
    node_id: asString(r.node_id ?? r.nodeId),
    server_url: asString(r.server_url ?? r.serverUrl),
    space_id: asString(r.space_id ?? r.spaceId),
    space_name: asString(r.space_name ?? r.spaceName) || asString(r.space_id ?? r.spaceId) || asString(r.server_url ?? r.serverUrl),
    status: asString(r.status, 'offline'),
    sync_enabled: typeof r.sync_enabled === 'boolean'
      ? r.sync_enabled
      : typeof r.syncEnabled === 'boolean'
        ? r.syncEnabled
        : true,
  }
}

/**
 * Parse a pasted pairing bundle (JSON payload from Denv UI or URL with query params)
 * into `{ server_url, code }` if possible, returning null for plain pairing codes.
 */
export function parsePairingInput(raw: string): { server_url?: string; code?: string } | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      const serverUrl = asNullableString(parsed.server_url ?? parsed.serverUrl ?? parsed.url)
      const code = asNullableString(parsed.code ?? parsed.pairing_code ?? parsed.pairingCode)
      if (serverUrl || code) {
        return {
          ...(serverUrl ? { server_url: serverUrl } : {}),
          ...(code ? { code } : {}),
        }
      }
    } catch {
      return null
    }
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      const code = parsed.searchParams.get('code') ?? parsed.searchParams.get('pairing_code')
      if (code) {
        return {
          server_url: parsed.origin,
          code: code.trim(),
        }
      }
    } catch {
      return null
    }
  }
  return null
}

function normalizeExternalAgent(raw: unknown): DetectedExternalAgentDto | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const agentId = asString(r.agent_id ?? r.agentId ?? r.id)
  if (!agentId) return null
  return {
    agent_id: agentId,
    display_name: asString(r.display_name ?? r.displayName ?? r.label, agentId),
    adapter_kind: asString(r.adapter_kind ?? r.adapterKind, 'cli_stdio'),
    version: asString(r.version, ''),
    available: typeof r.available === 'boolean' ? r.available : Boolean(r.detected),
    capabilities: Array.isArray(r.capabilities)
      ? r.capabilities.filter((item): item is string => typeof item === 'string')
      : [],
  }
}

export const companionDenvBridgeApi = {
  discover: () =>
    request<OfficeDenvBridgeDiscoverDto>('/api/companions/denv-bridge/discover'),

  listBindings: async (): Promise<OfficeDenvBindingDto[]> => {
    const res = await companionDenvBridgeApi.listBindingsWithDiagnostics()
    return res.items
  },

  listBindingsWithDiagnostics: async (): Promise<OfficeDenvBindingsDiagnostic> => {
    const raw = await request<unknown>('/api/companions/denv-bridge/bindings')
    const rec = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null
    const rawItems = Array.isArray(raw)
      ? raw
      : Array.isArray(rec?.items)
        ? (rec!.items as unknown[])
        : []
    const items = rawItems
      .map(normalizeBinding)
      .filter((item): item is OfficeDenvBindingDto => item !== null)
    const corruptEntry = items.find((item) => item.status === 'binding_store_corrupt')
    const storeStatus = asNullableString(rec?.store_status ?? rec?.storeStatus ?? rec?.status ?? rec?.code)
    const storeError = asNullableString(rec?.store_error ?? rec?.storeError ?? rec?.diagnostic ?? rec?.error)
      ?? corruptEntry?.last_error
      ?? null
    const storeCorrupt = storeStatus === 'binding_store_corrupt'
      || Boolean(rec?.store_corrupt ?? rec?.storeCorrupt ?? rec?.binding_store_corrupt)
      || Boolean(corruptEntry)
    return { items, storeCorrupt, storeError }
  },

  pair: async (input: OfficeDenvPairInput): Promise<OfficeDenvBindingDto> => {
    const raw = await request<unknown>('/api/companions/denv-bridge/pair', {
      method: 'POST',
      body: JSON.stringify({
        server_url: input.server_url.trim(),
        code: input.code.trim(),
        ...(input.node_name?.trim() ? { node_name: input.node_name.trim() } : {}),
        ...(input.host_label?.trim() ? { host_label: input.host_label.trim() } : {}),
        ...(input.gateway_url?.trim() ? { gateway_url: input.gateway_url.trim() } : {}),
      }),
    })
    const wrapped = (raw as { binding?: unknown } | null)?.binding ?? raw
    const normalized = normalizeBinding(wrapped)
    if (!normalized) {
      throw new Error('Invalid binding payload returned from server')
    }
    return normalized
  },

  reconnectBinding: async (bindingId: string): Promise<OfficeDenvBindingDto> => {
    const raw = await request<unknown>(
      `/api/companions/denv-bridge/bindings/${encodeURIComponent(bindingId)}/reconnect`,
      { method: 'POST' },
    )
    const wrapped = (raw as { binding?: unknown } | null)?.binding ?? raw
    const normalized = normalizeBinding(wrapped)
    if (!normalized) {
      throw new Error('Invalid binding payload returned from server')
    }
    return normalized
  },

  unbindBinding: (bindingId: string) =>
    request<{ ok: boolean; binding_id: string }>(
      `/api/companions/denv-bridge/bindings/${encodeURIComponent(bindingId)}`,
      { method: 'DELETE' },
    ),

  listCompanionSyncSettings: async (companionId: string): Promise<CompanionDenvSyncItemDto[]> => {
    const raw = await request<unknown>(
      `/api/companions/denv-bridge/companions/${encodeURIComponent(companionId)}/sync`,
    )
    const items = Array.isArray(raw)
      ? raw
      : Array.isArray((raw as { items?: unknown } | null)?.items)
        ? (raw as { items: unknown[] }).items
        : []
    return items
      .map(normalizeSyncItem)
      .filter((item): item is CompanionDenvSyncItemDto => item !== null)
  },

  setCompanionSyncEnabled: (companionId: string, bindingId: string, syncEnabled: boolean) =>
    request<CompanionDenvSyncToggleResponse>(
      `/api/companions/denv-bridge/companions/${encodeURIComponent(companionId)}/sync/${encodeURIComponent(bindingId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ sync_enabled: syncEnabled }),
      },
    ),

  getUnifiedNodeCatalog: async (): Promise<OfficeUnifiedNodeCatalogDto | null> => {
    try {
      const raw = await request<Record<string, unknown>>('/api/v1/denv-bridge/node-catalog')
      const extRaw = Array.isArray(raw?.external_agents) ? raw.external_agents : []
      const wsRaw = Array.isArray(raw?.workspaces) ? raw.workspaces : []
      const modesRaw = Array.isArray(raw?.modes) ? raw.modes : []
      const compRaw = Array.isArray(raw?.companions) ? raw.companions : []
      const proxyObj = raw?.provider_proxy && typeof raw.provider_proxy === 'object'
        ? (raw.provider_proxy as Record<string, unknown>)
        : null
      return {
        ring: asString(raw?.ring, 'office'),
        provider_proxy_enabled: Boolean(raw?.provider_proxy_enabled ?? proxyObj?.enabled),
        workspaces_count: asNumber(raw?.workspaces_count, wsRaw.length),
        modes_count: asNumber(raw?.modes_count, modesRaw.length),
        companions_count: asNumber(raw?.companions_count, compRaw.length),
        external_agents: extRaw
          .map(normalizeExternalAgent)
          .filter((item): item is DetectedExternalAgentDto => item !== null),
      }
    } catch {
      return null
    }
  },

  listExternalAgents: async (): Promise<DetectedExternalAgentDto[]> => {
    try {
      const raw = await request<unknown>('/api/v1/external-agents')
      const list = Array.isArray(raw)
        ? raw
        : Array.isArray((raw as { items?: unknown[]; external_agents?: unknown[] } | null)?.items)
          ? (raw as { items: unknown[] }).items
          : Array.isArray((raw as { external_agents?: unknown[] } | null)?.external_agents)
            ? (raw as { external_agents: unknown[] }).external_agents
            : []
      return list
        .map(normalizeExternalAgent)
        .filter((item): item is DetectedExternalAgentDto => item !== null)
    } catch {
      // Fallback to existing external CLI discovery endpoint when Core external-agents route is not yet mounted.
      try {
        const discovered = await request<{ ecosystems?: unknown[] }>('/api/v1/tools/external-cli/discover')
        const ecosystems = Array.isArray(discovered?.ecosystems) ? discovered.ecosystems : []
        return ecosystems
          .map(normalizeExternalAgent)
          .filter((item): item is DetectedExternalAgentDto => item !== null)
      } catch {
        return []
      }
    }
  },

  probeExternalAgents: async (): Promise<DetectedExternalAgentDto[]> => {
    try {
      const raw = await request<unknown>('/api/v1/external-agents/probe', {
        method: 'POST',
        body: JSON.stringify({ refresh: true }),
      })
      const list = Array.isArray(raw)
        ? raw
        : Array.isArray((raw as { items?: unknown[]; external_agents?: unknown[] } | null)?.items)
          ? (raw as { items: unknown[] }).items
          : Array.isArray((raw as { external_agents?: unknown[] } | null)?.external_agents)
            ? (raw as { external_agents: unknown[] }).external_agents
            : []
      return list
        .map(normalizeExternalAgent)
        .filter((item): item is DetectedExternalAgentDto => item !== null)
    } catch {
      return companionDenvBridgeApi.listExternalAgents()
    }
  },

  listNetworks: async (): Promise<DenvNetworkDirectoryDto> => {
    if (typeof window.tinadec?.listDenvNetworks === 'function') {
      return (await window.tinadec.listDenvNetworks()) as DenvNetworkDirectoryDto
    }
    return request<DenvNetworkDirectoryDto>('/api/companions/denv-bridge/networks')
  },

  connectNetwork: async (input: DenvConnectNetworkInput): Promise<OfficeDenvBindingDto> => {
    let raw: unknown
    if (typeof window.tinadec?.connectDenvNetwork === 'function') {
      raw = await window.tinadec.connectDenvNetwork(input)
    } else {
      raw = await request<unknown>('/api/companions/denv-bridge/connect-network', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    }
    const bindingRaw = (raw && typeof raw === 'object' && 'binding' in raw)
      ? (raw as { binding: unknown }).binding
      : raw
    const normalized = normalizeBinding(bindingRaw)
    if (!normalized) {
      throw new Error('Denv server returned an invalid binding payload.')
    }
    return normalized
  },
}
