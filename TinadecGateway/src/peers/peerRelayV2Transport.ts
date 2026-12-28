/**
 * denv-relayd v2 Acceptor Transport (`RelayV2Transport`).
 *
 * Bridges `PeerTlsServer` with the unified Denv network control plane
 * (`https://denv.lincube.top`) and four-tier `denv-relayd` v2 nodes:
 * 1. Registers the desktop device (`cert_fingerprint256`, `web_e2ee_pubkey_jwk`, candidates);
 * 2. Requests an `inbox` ticket and maintains a reconnecting `WS /v2/inbox?ticket=...` listener;
 * 3. On `link_offer`, opens `WS /v2/links/{link_id}?role=acceptor&ticket={inboxTicket}`:
 *    - `proto === 'tls_mtls'`: pipes ciphertext Duplex into a loopback TLS server socket so
 *      Bun & Node produce genuine mutual-TLS `TLSSocket` instances pinned by X.509 SHA-256.
 *    - `proto === 'e2ee_web_v1'`: executes `acceptWebE2eeHandshake` (ECDSA P-256 + ECDH + AES-256-GCM)
 *      and reports any tamper/mismatch anomalies back to the control plane for quarantine.
 */

import net, { type Socket as NetSocket } from 'node:net';
import { Duplex } from 'node:stream';
import tls, { type TLSSocket } from 'node:tls';
import {
  PEER_ALPN_PROTOCOLS,
  PeerProtocolError,
} from './peerProtocol.js';
import {
  buildRelayV2WebSocketUrl,
  DenvUnifiedNetworkClient,
  type RelayTicketV2Response,
  type UnifiedEndpointCandidate,
} from './peerRelayV2Client.js';
import {
  acceptWebE2eeHandshake,
  generateWebE2eeIdentity,
  type WebE2eeClientHello,
  type WebE2eeIdentityKeyPair,
  type WebE2eeSession,
} from './peerWebE2ee.js';
import type {
  IPeerTransportChannel,
  PeerTransportConnectOptions,
  PeerTransportConnectedTunnel,
  PeerTransportListenerHandle,
  PeerTransportListenOptions,
  PeerTransportStream,
} from './peerTransport.js';

export interface RelayV2LinkOffer {
  type: string;
  link_id: string;
  ticket_id: string;
  src_device_id: string;
  dst_device_id: string;
  src_fp256?: string;
  proto: 'tls_mtls' | 'e2ee_web_v1' | string;
  expires_at_ms: number;
}

export interface RelayV2Status {
  connected: boolean;
  mode: 'v2';
  nodeId: string | null;
  endpointUrl: string | null;
  lastError: string | null;
  lastRegisteredAt: number | null;
}

export interface RelayV2WebE2eeAccepted {
  offer: RelayV2LinkOffer;
  session: WebE2eeSession;
  ws: WebSocket;
  nodeId: string;
}

export interface RelayV2TransportOptions {
  networkClient: DenvUnifiedNetworkClient;
  displayName?: () => string;
  localFingerprint: () => string;
  extraCandidates?: () => UnifiedEndpointCandidate[];
  preferredNodeId?: string;
  allowCommunity?: boolean;
  capabilities?: string[];
  verifyWebE2eeClient?: (clientDeviceId: string, clientPubJwk: JsonWebKey) => Promise<boolean> | boolean;
  onWebE2eeSession?: (accepted: RelayV2WebE2eeAccepted) => void;
  onStatusChange?: (status: RelayV2Status) => void;
  openWebSocket?: (url: string) => WebSocket;
}

class RelayV2WsDuplex extends Duplex implements PeerTransportStream {
  readonly transportKind = 'relay' as const;
  readonly remoteAddressLabel: string;
  private wsClosed = false;

  constructor(private readonly ws: WebSocket, label: string) {
    super();
    this.remoteAddressLabel = label;
    ws.binaryType = 'arraybuffer';

    ws.addEventListener('message', (ev) => {
      if (this.wsClosed) return;
      const data = (ev as MessageEvent).data;
      if (data instanceof ArrayBuffer) {
        this.push(Buffer.from(data));
      } else if (data instanceof Uint8Array) {
        this.push(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
      } else if (typeof data === 'string') {
        this.push(Buffer.from(data, 'utf8'));
      }
    });
    ws.addEventListener('close', () => {
      if (this.wsClosed) return;
      this.wsClosed = true;
      this.push(null);
      this.destroy();
    });
    ws.addEventListener('error', () => {
      if (this.wsClosed) return;
      this.wsClosed = true;
      this.destroy(new Error('Relay v2 WebSocket error'));
    });
  }

  override _read(_size: number): void {
    // Push-driven from WebSocket message events.
  }

  override _write(
    chunk: Buffer | Uint8Array | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    if (this.wsClosed || this.ws.readyState !== WebSocket.OPEN) {
      callback(new Error('Relay v2 WebSocket is not open'));
      return;
    }
    try {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      const copy = new Uint8Array(buf.byteLength);
      copy.set(buf);
      this.ws.send(copy);
      callback(null);
    } catch (err) {
      callback(err instanceof Error ? err : new Error(String(err)));
    }
  }

  override _final(callback: (error?: Error | null) => void): void {
    if (!this.wsClosed) {
      this.wsClosed = true;
      try {
        this.ws.close(1000, 'eof');
      } catch {
        // Ignore close errors
      }
    }
    callback(null);
  }

  override _destroy(error: Error | null, callback: (error: Error | null) => void): void {
    if (!this.wsClosed) {
      this.wsClosed = true;
      try {
        this.ws.close(1000, error ? 'error' : 'closed');
      } catch {
        // Ignore close errors
      }
    }
    callback(error);
  }
}

export function createRelayV2WebSocketDuplex(ws: WebSocket, label = 'relay-v2'): PeerTransportStream {
  return new RelayV2WsDuplex(ws, label);
}

function bridgeDuplex(raw: PeerTransportStream, tcp: NetSocket): void {
  raw.pipe(tcp);
  tcp.pipe(raw);
  const cleanup = () => {
    raw.unpipe(tcp);
    tcp.unpipe(raw);
    if (!raw.destroyed) raw.destroy();
    if (!tcp.destroyed) tcp.destroy();
  };
  raw.once('error', cleanup);
  raw.once('close', cleanup);
  tcp.once('error', cleanup);
  tcp.once('close', cleanup);
}

function certPemToDer(certPem: string): Uint8Array {
  const b64 = certPem
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\s+/g, '');
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function openWsWithTimeout(url: string, openWebSocket?: (url: string) => WebSocket, timeoutMs = 10_000): Promise<WebSocket> {
  return new Promise<WebSocket>((resolve, reject) => {
    let settled = false;
    const ws = openWebSocket ? openWebSocket(url) : new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new PeerProtocolError('unreachable', `Relay v2 WebSocket timed out (${url})`));
    }, timeoutMs);
    ws.addEventListener('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ws);
    });
    ws.addEventListener('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new PeerProtocolError('unreachable', `Relay v2 WebSocket failed (${url})`));
    });
  });
}

export class RelayV2Transport implements IPeerTransportChannel {
  readonly kind = 'relay' as const;
  private webIdentity: WebE2eeIdentityKeyPair | null = null;
  private status: RelayV2Status = {
    connected: false,
    mode: 'v2',
    nodeId: null,
    endpointUrl: null,
    lastError: null,
    lastRegisteredAt: null,
  };

  constructor(private readonly options: RelayV2TransportOptions) {}

  getStatus(): RelayV2Status {
    return { ...this.status };
  }

  private updateStatus(patch: Partial<RelayV2Status>): void {
    this.status = { ...this.status, ...patch };
    this.options.onStatusChange?.({ ...this.status });
  }

  canHandleAddress(address: string): boolean {
    return address.trim().toLowerCase().startsWith('relay+');
  }

  async connect(_options: PeerTransportConnectOptions): Promise<PeerTransportConnectedTunnel> {
    throw new PeerProtocolError('unreachable', 'RelayV2Transport is an inbound acceptor transport; use DenvUnifiedNetworkClient for outbound dialing.');
  }

  async listen(options: PeerTransportListenOptions): Promise<PeerTransportListenerHandle> {
    const alpn = [...(options.alpnProtocols ?? PEER_ALPN_PROTOCOLS)];
    if (!this.webIdentity) {
      this.webIdentity = await generateWebE2eeIdentity(false);
    }
    const serverIdentity = this.webIdentity;
    const serverCertDer = certPemToDer(options.certPem);

    const pendingStreamsByPort = new Map<number, PeerTransportStream>();
    const bridgeSockets = new Set<NetSocket>();
    const activeStreams = new Set<PeerTransportStream>();

    const internalTlsServer = tls.createServer(
      {
        cert: options.certPem,
        key: options.privateKeyPem,
        requestCert: true,
        rejectUnauthorized: false,
        ALPNProtocols: alpn,
      },
      (tlsSocket: TLSSocket) => {
        const remotePort = tlsSocket.remotePort ?? 0;
        const rawStream = pendingStreamsByPort.get(remotePort) ?? (tlsSocket as PeerTransportStream);
        pendingStreamsByPort.delete(remotePort);
        options.onConnection({ transport: 'relay', tlsSocket, rawStream });
      },
    );

    const internalTlsPort = await new Promise<number>((resolve, reject) => {
      internalTlsServer.once('error', reject);
      internalTlsServer.listen(0, '127.0.0.1', () => {
        const addr = internalTlsServer.address();
        resolve(typeof addr === 'object' && addr ? addr.port : 0);
      });
    });

    let stopped = false;
    let activeInboxWs: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let currentTicket: RelayTicketV2Response | null = null;
    let backoffMs = 1000;

    const acceptWebE2eeOffer = async (offer: RelayV2LinkOffer, linkWs: WebSocket, nodeId: string): Promise<void> => {
      const helloRaw = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('ClientHello timeout')), 10_000);
        const onMsg = (ev: Event) => {
          clearTimeout(timer);
          linkWs.removeEventListener('message', onMsg);
          const data = (ev as MessageEvent).data;
          if (typeof data === 'string') resolve(data);
          else if (data instanceof ArrayBuffer) resolve(Buffer.from(data).toString('utf8'));
          else if (data instanceof Uint8Array) resolve(Buffer.from(data).toString('utf8'));
          else reject(new Error('Unsupported ClientHello frame'));
        };
        linkWs.addEventListener('message', onMsg);
        linkWs.addEventListener('close', () => {
          clearTimeout(timer);
          reject(new Error('Link closed before ClientHello'));
        }, { once: true });
      });

      const clientHello = JSON.parse(helloRaw) as WebE2eeClientHello;
      const { serverHello, session } = await acceptWebE2eeHandshake({
        linkId: offer.link_id,
        serverDeviceId: options.localDeviceId,
        serverIdentity,
        serverCertDer,
        clientHello,
        verifyClientGrant: this.options.verifyWebE2eeClient,
      });
      linkWs.send(JSON.stringify(serverHello));
      this.options.onWebE2eeSession?.({ offer, session, ws: linkWs, nodeId });
    };

    const acceptOffer = async (offer: RelayV2LinkOffer, ticket: RelayTicketV2Response): Promise<void> => {
      if (stopped || !offer.link_id) return;
      const wsUrl = buildRelayV2WebSocketUrl(
        ticket.endpoint_url,
        `/v2/links/${encodeURIComponent(offer.link_id)}`,
        { role: 'acceptor', ticket: ticket.ticket },
      );

      let linkWs: WebSocket;
      try {
        linkWs = await openWsWithTimeout(wsUrl, this.options.openWebSocket, 10_000);
      } catch {
        return;
      }
      if (stopped) {
        try {
          linkWs.close();
        } catch {
          // ignore
        }
        return;
      }

      if (offer.proto === 'e2ee_web_v1') {
        try {
          await acceptWebE2eeOffer(offer, linkWs, ticket.node_id);
        } catch (err) {
          const reason = err instanceof PeerProtocolError ? err.code : 'web_e2ee_handshake_failed';
          void this.options.networkClient
            .reportNodeIncident(ticket.node_id, reason, offer.ticket_id)
            .catch(() => {});
          try {
            linkWs.close(1008, reason);
          } catch {
            // ignore
          }
        }
        return;
      }

      // Default: tls_mtls blind-forwarded stream bridged into loopback TLS server socket.
      const rawStream = createRelayV2WebSocketDuplex(linkWs, wsUrl);
      activeStreams.add(rawStream);
      rawStream.once('close', () => activeStreams.delete(rawStream));

      const bridgeSock = net.connect({ host: '127.0.0.1', port: internalTlsPort }, () => {
        bridgeSock.setNoDelay(true);
        const localPort = bridgeSock.localPort;
        if (localPort) {
          pendingStreamsByPort.set(localPort, rawStream);
          bridgeSock.once('close', () => pendingStreamsByPort.delete(localPort));
        }
        bridgeDuplex(rawStream, bridgeSock);
      });
      bridgeSockets.add(bridgeSock);
      bridgeSock.once('close', () => bridgeSockets.delete(bridgeSock));
    };

    const connectLoop = async (): Promise<void> => {
      if (stopped) return;
      try {
        const candidates: UnifiedEndpointCandidate[] = [
          ...(this.options.extraCandidates?.() ?? []),
        ];
        const registered = await this.options.networkClient.registerDevice({
          device_id: options.localDeviceId,
          device_kind: 'office_desktop',
          display_name: this.options.displayName?.() || options.localDeviceId,
          cert_fingerprint256: this.options.localFingerprint(),
          web_e2ee_pubkey_jwk: serverIdentity.publicJwk,
          capabilities: this.options.capabilities ?? ['peer_http', 'peer_ws', 'web_e2ee'],
          candidates,
          active_relay_node_id: this.options.preferredNodeId,
          online: true,
        });

        const ticket = await this.options.networkClient.requestTicket({
          purpose: 'inbox',
          dst_device_id: registered.device_id || options.localDeviceId,
          node_id: this.options.preferredNodeId,
          allow_community: this.options.allowCommunity ?? false,
        });
        currentTicket = ticket;

        const inboxUrl = buildRelayV2WebSocketUrl(ticket.endpoint_url, '/v2/inbox', {
          ticket: ticket.ticket,
        });
        const ws = await openWsWithTimeout(inboxUrl, this.options.openWebSocket, 10_000);
        if (stopped) {
          ws.close();
          return;
        }
        activeInboxWs = ws;
        backoffMs = 1000;
        this.updateStatus({
          connected: true,
          nodeId: ticket.node_id,
          endpointUrl: ticket.endpoint_url,
          lastError: null,
          lastRegisteredAt: Date.now(),
        });

        ws.addEventListener('message', (ev) => {
          if (stopped) return;
          const raw = (ev as MessageEvent).data;
          const text = typeof raw === 'string'
            ? raw
            : raw instanceof ArrayBuffer
              ? Buffer.from(raw).toString('utf8')
              : '';
          if (!text) return;
          try {
            const parsed = JSON.parse(text) as RelayV2LinkOffer;
            if (parsed.type === 'link_offer' && parsed.link_id) {
              void acceptOffer(parsed, ticket);
            }
          } catch {
            // Ignore non-JSON control messages
          }
        });

        ws.addEventListener('close', () => {
          if (activeInboxWs === ws) activeInboxWs = null;
          this.updateStatus({ connected: false });
          if (!stopped) {
            const delay = backoffMs;
            backoffMs = Math.min(15_000, backoffMs * 2);
            reconnectTimer = setTimeout(() => void connectLoop(), delay);
          }
        });
      } catch (err) {
        this.updateStatus({
          connected: false,
          lastError: err instanceof Error ? err.message : String(err),
        });
        if (!stopped) {
          const delay = backoffMs;
          backoffMs = Math.min(15_000, backoffMs * 2);
          reconnectTimer = setTimeout(() => void connectLoop(), delay);
        }
      }
    };

    // Perform initial connection attempt without blocking LAN listener indefinitely if offline.
    await connectLoop();

    return {
      transport: 'relay',
      boundPort: null,
      get relayDeviceId() {
        return options.localDeviceId;
      },
      get relayAddress() {
        return currentTicket?.endpoint_url
          ? `relay+${currentTicket.endpoint_url}/${options.localDeviceId}`
          : undefined;
      },
      async close(reason = 'RelayV2Transport shutting down'): Promise<void> {
        stopped = true;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        if (activeInboxWs) {
          try {
            activeInboxWs.close(1000, reason);
          } catch {
            // ignore
          }
          activeInboxWs = null;
        }
        for (const s of activeStreams) s.destroy();
        activeStreams.clear();
        for (const sock of bridgeSockets) sock.destroy();
        bridgeSockets.clear();
        pendingStreamsByPort.clear();
        await new Promise<void>((resolve) => internalTlsServer.close(() => resolve()));
      },
    };
  }
}
