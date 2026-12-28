import { assertHostAccess } from './hostAccess'

export interface ExternalImPlatformDescriptor {
  id: string
  display_name: string
  transport_mode: string
  required_secret_fields: string[]
  supports_qr_login: boolean
  description: string
}

export interface ExternalImConnectionDto {
  id: string
  platform: string
  display_name: string
  enabled: boolean
  target_kind: 'Companion' | 'CompanionGroup' | 'WorkSession' | string
  target_id: string
  require_pairing: boolean
  allowed_user_ids: string[]
  configured_secret_keys: string[]
  settings: Record<string, string>
  runtime_status: string
  last_error?: string | null
  last_connected_at?: string | null
  last_message_at?: string | null
  pending_pairing_count: number
  created_at: string
  updated_at: string
}

export interface ExternalImPairingRequestDto {
  id: string
  connection_id: string
  platform: string
  external_user_id: string
  external_display_name: string
  external_chat_id: string
  pairing_code: string
  status: 'pending' | 'approved' | 'rejected' | string
  created_at: string
}

export interface ExternalImUpsertInput {
  platform: string
  display_name?: string
  enabled?: boolean
  target_kind?: 'companion' | 'companion_group' | 'work_session'
  target_id?: string
  require_pairing?: boolean
  allowed_user_ids?: string[]
  settings?: Record<string, string>
  secrets?: Record<string, string>
}

export interface ExternalImQrStartDto {
  login_id: string
  qr_content: string
  expires_at_unix_ms: number
}

export interface ExternalImQrStatusDto {
  status: 'waiting' | 'scanned' | 'done' | 'expired' | string
  connection_id?: string | null
  bot_id?: string | null
  owner_user_id?: string | null
  error?: string | null
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  await assertHostAccess(path)
  const resp = await fetch(path, {
    ...init,
    headers: {
      accept: 'application/json',
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  })
  if (!resp.ok) {
    const text = await resp.text().catch(() => '')
    throw new Error(text || `HTTP ${resp.status}`)
  }
  return resp.json() as Promise<T>
}

export const externalImApi = {
  async listPlatforms(): Promise<ExternalImPlatformDescriptor[]> {
    const res = await request<{ items: ExternalImPlatformDescriptor[] }>('/api/v1/external-im/platforms')
    return res.items ?? []
  },
  async listConnections(): Promise<ExternalImConnectionDto[]> {
    const res = await request<{ items: ExternalImConnectionDto[] }>('/api/v1/external-im/connections')
    return res.items ?? []
  },
  async createConnection(input: ExternalImUpsertInput): Promise<ExternalImConnectionDto> {
    return request<ExternalImConnectionDto>('/api/v1/external-im/connections', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },
  async updateConnection(id: string, input: ExternalImUpsertInput): Promise<ExternalImConnectionDto> {
    return request<ExternalImConnectionDto>(`/api/v1/external-im/connections/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    })
  },
  async deleteConnection(id: string): Promise<void> {
    await request(`/api/v1/external-im/connections/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },
  async reconnectConnection(id: string): Promise<ExternalImConnectionDto> {
    return request<ExternalImConnectionDto>(`/api/v1/external-im/connections/${encodeURIComponent(id)}/reconnect`, {
      method: 'POST',
    })
  },
  async testConnection(id: string, externalChatId: string, text?: string): Promise<boolean> {
    const res = await request<{ ok: boolean }>(`/api/v1/external-im/connections/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: JSON.stringify({ external_chat_id: externalChatId, text }),
    })
    return Boolean(res.ok)
  },
  async listPairingRequests(status?: string): Promise<ExternalImPairingRequestDto[]> {
    const qs = status ? `?status=${encodeURIComponent(status)}` : ''
    const res = await request<{ items: ExternalImPairingRequestDto[] }>(`/api/v1/external-im/pairing-requests${qs}`)
    return res.items ?? []
  },
  async decidePairing(requestId: string, decision: 'approve' | 'reject'): Promise<ExternalImPairingRequestDto> {
    return request<ExternalImPairingRequestDto>(`/api/v1/external-im/pairing-requests/${encodeURIComponent(requestId)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    })
  },
  async startWeixinQr(): Promise<ExternalImQrStartDto> {
    return request<ExternalImQrStartDto>('/api/v1/external-im/weixin/qr/start', { method: 'POST' })
  },
  async pollWeixinQr(loginId: string, targetKind: string, targetId: string): Promise<ExternalImQrStatusDto> {
    const qs = `?targetKind=${encodeURIComponent(targetKind)}&targetId=${encodeURIComponent(targetId)}`
    return request<ExternalImQrStatusDto>(`/api/v1/external-im/weixin/qr/${encodeURIComponent(loginId)}/status${qs}`)
  },
}
