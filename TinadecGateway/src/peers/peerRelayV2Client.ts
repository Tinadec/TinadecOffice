/**
 * Unified Denv Network Control Plane & denv-relayd v2 Client Adapter.
 *
 * Bridges TinadecOffice Desktop Gateway (and Web/PWA clients) with:
 * 1. `denv.lincube.top` unified device/node directory & stateless Ed25519 ticket brokering;
 * 2. `denv-relayd` v2 endpoints (`/v2/inbox`, `POST /v2/links/open`, `WS /v2/links/{linkId}`);
 * 3. Client-side E2EE tamper / fingerprint_mismatch incident reporting for community quarantine.
 */

import { PeerProtocolError } from './peerProtocol.js';

export const DEFAULT_DENV_CONTROL_URL = 'https://denv.lincube.top';
export const DEFAULT_RELAY_V2_URL = 'https://relay.lincube.top';

export interface UnifiedEndpointCandidate {
  kind: 'lan' | 'p2p_ice' | 'tailscale' | 'tunnel' | 'relay_official' | 'relay_custom';
  address: string;
  fingerprint?: string;
  rtt_ms?: number;
  healthy: boolean;
}

export interface UnifiedNetworkDevice {
  device_id: string;
  user_id?: string;
  device_kind: 'office_desktop' | 'office_mobile' | 'office_pwa' | 'denv_selfhost';
  display_name: string;
  cert_fingerprint256: string;
  web_e2ee_pubkey_jwk?: JsonWebKey;
  capabilities: string[];
  candidates: UnifiedEndpointCandidate[];
  active_relay_node_id?: string;
  online?: boolean;
  last_seen_at?: number;
}

export interface UnifiedRelayNodeDto {
  node_id: string;
  scope: 'official' | 'space' | 'personal' | 'community';
  transport_backend: string;
  endpoint_url: string;
  region: string;
  reputation_score: number;
}

export interface RelayTicketV2Response {
  ticket: string;
  node_id: string;
  endpoint_url: string;
  scope: string;
  proto: 'tls_mtls' | 'e2ee_web_v1';
  expires_at: number;
  limits: {
    rate_kbps: number;
    burst_kb: number;
    max_concurrent_links: number;
    max_frame_bytes: number;
    idle_timeout_sec: number;
    max_session_sec: number;
  };
}

export interface RelayV2OpenLinkResult {
  link_id: string;
  node_id: string;
  proto: string;
  offer_delivered: boolean;
  expires_at_ms: number;
}

export class DenvUnifiedNetworkClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly getAccessToken: () => Promise<string> | string,
    options?: { controlUrl?: string; fetchImpl?: typeof fetch },
  ) {
    this.baseUrl = (options?.controlUrl || DEFAULT_DENV_CONTROL_URL).replace(/\/+$/, '');
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private async authedJson<T>(path: string, init?: RequestInit): Promise<T> {
    const token = (await this.getAccessToken()).trim();
    if (!token) {
      throw new PeerProtocolError('unauthorized', 'Lincube access token is required');
    }
    const resp = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(init?.headers ?? {}),
      },
    });
    if (resp.status === 401 || resp.status === 403) {
      throw new PeerProtocolError('relay_ticket_rejected', `Control plane rejected request (${resp.status})`);
    }
    if (resp.status === 503) {
      throw new PeerProtocolError('relay_node_unavailable', 'No healthy relay node available');
    }
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new PeerProtocolError('unreachable', `Control plane error ${resp.status}: ${txt.slice(0, 200)}`);
    }
    return (await resp.json()) as T;
  }

  async registerDevice(device: UnifiedNetworkDevice): Promise<UnifiedNetworkDevice> {
    const res = await this.authedJson<{ device: UnifiedNetworkDevice }>('/api/v1/network/devices/register', {
      method: 'POST',
      body: JSON.stringify(device),
    });
    return res.device;
  }

  async listDirectory(allowCommunity = false): Promise<{
    user_id: string;
    devices: UnifiedNetworkDevice[];
    relay_nodes: UnifiedRelayNodeDto[];
  }> {
    const q = allowCommunity ? '?allow_community=true' : '';
    return this.authedJson(`/api/v1/network/devices${q}`, { method: 'GET' });
  }

  async requestTicket(params: {
    purpose: 'inbox' | 'link';
    dst_device_id: string;
    src_device_id?: string;
    node_id?: string;
    proto?: 'tls_mtls' | 'e2ee_web_v1';
    allow_community?: boolean;
  }): Promise<RelayTicketV2Response> {
    return this.authedJson<RelayTicketV2Response>('/api/v1/network/relay-ticket', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  async reportNodeIncident(nodeId: string, reason: string, ticketId?: string): Promise<{
    recorded: boolean;
    quarantined: boolean;
  }> {
    return this.authedJson(`/api/v1/network/nodes/${encodeURIComponent(nodeId)}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason, ticket_id: ticketId ?? '' }),
    });
  }

  /**
   * Opens a v2 blind-forwarding slot directly on the chosen denv-relayd node.
   */
  async openRelayV2Link(
    relayEndpointUrl: string,
    linkTicket: string,
  ): Promise<RelayV2OpenLinkResult> {
    const base = relayEndpointUrl.replace(/\/+$/, '');
    const resp = await this.fetchImpl(`${base}/v2/links/open`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${linkTicket}`,
      },
      body: '{}',
    });
    if (resp.status === 401 || resp.status === 403) {
      throw new PeerProtocolError('relay_ticket_rejected', `Relay rejected ticket (${resp.status})`);
    }
    if (resp.status === 429) {
      throw new PeerProtocolError('relay_concurrency_limit', 'Relay concurrent link limit exceeded');
    }
    if (resp.status === 503) {
      throw new PeerProtocolError('relay_node_unavailable', 'Relay node capacity reached');
    }
    if (!resp.ok) {
      throw new PeerProtocolError('unreachable', `Relay open failed (${resp.status})`);
    }
    return (await resp.json()) as RelayV2OpenLinkResult;
  }
}

export function buildRelayV2WebSocketUrl(
  relayEndpointUrl: string,
  path: string,
  query: Record<string, string>,
): string {
  const u = new URL(path, relayEndpointUrl.replace(/\/+$/, '') + '/');
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  for (const [k, v] of Object.entries(query)) {
    u.searchParams.set(k, v);
  }
  return u.toString();
}
