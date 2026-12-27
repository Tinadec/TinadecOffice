/**
 * Browser / Mobile PWA Zero-Trust E2EE Relay Client (`tinadec-peer-e2ee-web/1`).
 *
 * - Generates and persists a non-extractable ECDSA P-256 device keypair in IndexedDB.
 * - Authenticates against `https://denv.lincube.top` using Lincube Logto access tokens.
 * - Connects to any four-tier relay node (official / space / personal / community) via
 *   stateless Ed25519 v2 tickets and runs forward-secret ECDH P-256 + AES-256-GCM over the
 *   blind-forwarding WebSocket, pinning the desktop host's SHA-256 X.509 fingerprint to
 *   prevent relay MITM attacks and reporting anomalies for automatic node quarantine.
 */

export const WEB_E2EE_PROTOCOL_ID = 'tinadec-peer-e2ee-web/1';
export const DEFAULT_DENV_CONTROL_URL = 'https://denv.lincube.top';

const IDB_NAME = 'tinadec-web-e2ee-v1';
const IDB_STORE = 'identity';
const IDB_KEY = 'device_ecdsa_p256';
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface PwaDeviceIdentity {
  deviceId: string;
  publicKey: CryptoKey;
  privateKey: CryptoKey;
  publicJwk: JsonWebKey;
  fingerprint256: string;
}

export interface PwaRemoteDevice {
  device_id: string;
  device_kind: string;
  display_name: string;
  cert_fingerprint256: string;
  online: boolean;
  candidates: Array<{ kind: string; address: string; healthy: boolean }>;
}

export interface PwaRelayNode {
  node_id: string;
  scope: 'official' | 'space' | 'personal' | 'community';
  transport_backend: string;
  endpoint_url: string;
  region: string;
  reputation_score: number;
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i]!.toString(16).padStart(2, '0');
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.byteLength;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  if (na.length !== nb.length || na.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < na.length; i++) diff |= na.charCodeAt(i) ^ nb.charCodeAt(i);
  return diff === 0;
}

function toBuf(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes as Uint8Array<ArrayBuffer>;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', toBuf(bytes));
  return toHex(new Uint8Array(digest));
}

function openIdentityDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Loads or generates a non-extractable ECDSA P-256 identity keypair persisted in IndexedDB.
 */
export async function loadOrCreatePwaIdentity(): Promise<PwaDeviceIdentity> {
  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openIdentityDb();
      const existing = await new Promise<PwaDeviceIdentity | undefined>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
        req.onsuccess = () => resolve(req.result as PwaDeviceIdentity | undefined);
        req.onerror = () => reject(req.error);
      });
      if (existing?.privateKey && existing?.publicKey && existing?.fingerprint256) {
        return existing;
      }
      const generated = await createEphemeralPwaIdentity();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(generated, IDB_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return generated;
    } catch {
      // Fallback to in-memory identity in private browsing modes without IndexedDB.
    }
  }
  return createEphemeralPwaIdentity();
}

export async function createEphemeralPwaIdentity(): Promise<PwaDeviceIdentity> {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false, // non-extractable private key
    ['sign', 'verify'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));
  const publicJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  const fingerprint256 = await sha256Hex(spki);
  const randBytes = crypto.getRandomValues(new Uint8Array(6));
  return {
    deviceId: `dev_pwa_${toHex(randBytes)}`,
    publicKey: kp.publicKey,
    privateKey: kp.privateKey,
    publicJwk,
    fingerprint256,
  };
}

export class PwaZeroTrustRelayClient {
  private readonly controlUrl: string;

  constructor(
    private readonly getAccessToken: () => Promise<string> | string,
    options?: { controlUrl?: string },
  ) {
    this.controlUrl = (options?.controlUrl || DEFAULT_DENV_CONTROL_URL).replace(/\/+$/, '');
  }

  private async authedFetch<T>(path: string, init?: RequestInit): Promise<T> {
    const token = (await this.getAccessToken()).trim();
    const resp = await fetch(`${this.controlUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(init?.headers ?? {}),
      },
    });
    if (!resp.ok) {
      throw new Error(`Denv network control error (${resp.status})`);
    }
    return (await resp.json()) as T;
  }

  async discoverNetwork(allowCommunity = false): Promise<{
    user_id: string;
    devices: PwaRemoteDevice[];
    relay_nodes: PwaRelayNode[];
  }> {
    const q = allowCommunity ? '?allow_community=true' : '';
    return this.authedFetch(`/api/v1/network/devices${q}`, { method: 'GET' });
  }

  async reportTamperedNode(nodeId: string, reason: string, ticketId?: string): Promise<void> {
    await this.authedFetch(`/api/v1/network/nodes/${encodeURIComponent(nodeId)}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason, ticket_id: ticketId ?? '' }),
    }).catch(() => undefined);
  }

  /**
   * Opens an end-to-end encrypted (`tinadec-peer-e2ee-web/1`) tunnel over a v2 blind relay node
   * to a paired Office desktop host, strictly verifying `pinnedDesktopFingerprint256`.
   */
  async connectEncrypted(params: {
    identity: PwaDeviceIdentity;
    targetDeviceId: string;
    pinnedDesktopFingerprint256: string;
    preferredNodeId?: string;
    allowCommunity?: boolean;
  }): Promise<{
    linkId: string;
    nodeId: string;
    sendPlaintext: (payload: Uint8Array) => Promise<void>;
    onPlaintext: (handler: (payload: Uint8Array) => void) => void;
    close: () => void;
  }> {
    // 1. Mint stateless v2 ticket from denv.lincube.top
    const ticketResp = await this.authedFetch<{
      ticket: string;
      node_id: string;
      endpoint_url: string;
    }>('/api/v1/network/relay-ticket', {
      method: 'POST',
      body: JSON.stringify({
        purpose: 'link',
        src_device_id: params.identity.deviceId,
        dst_device_id: params.targetDeviceId,
        node_id: params.preferredNodeId ?? '',
        proto: 'e2ee_web_v1',
        allow_community: Boolean(params.allowCommunity),
      }),
    });

    // 2. Open blind-forwarding slot on the selected relay node
    const relayBase = ticketResp.endpoint_url.replace(/\/+$/, '');
    const openResp = await fetch(`${relayBase}/v2/links/open`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ticketResp.ticket}`,
      },
      body: '{}',
    });
    if (!openResp.ok) {
      throw new Error(`Relay open failed (${openResp.status})`);
    }
    const { link_id: linkId } = (await openResp.json()) as { link_id: string };

    // 3. Connect binary WebSocket & perform tinadec-peer-e2ee-web/1 handshake
    const wsUrl = new URL(`/v2/links/${encodeURIComponent(linkId)}`, `${relayBase}/`);
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    wsUrl.searchParams.set('role', 'initiator');
    wsUrl.searchParams.set('ticket', ticketResp.ticket);

    const ws = new WebSocket(wsUrl.toString());
    ws.binaryType = 'arraybuffer';

    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('Relay WebSocket connection failed'));
    });

    const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
      'deriveBits',
    ]);
    const ephPubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
    const clientNonce = crypto.getRandomValues(new Uint8Array(32));
    const helloBody = {
      type: 'e2ee.client_hello',
      protocol: WEB_E2EE_PROTOCOL_ID,
      clientDeviceId: params.identity.deviceId,
      clientIdentityPubJwk: params.identity.publicJwk,
      ephPubRawB64: toBase64(ephPubRaw),
      clientNonceB64: toBase64(clientNonce),
      timestampMs: Date.now(),
    };
    const chTranscript = textEncoder.encode(
      JSON.stringify({
        type: helloBody.type,
        protocol: helloBody.protocol,
        clientDeviceId: helloBody.clientDeviceId,
        ephPubRawB64: helloBody.ephPubRawB64,
        clientNonceB64: helloBody.clientNonceB64,
        timestampMs: helloBody.timestampMs,
      }),
    );
    const chSig = new Uint8Array(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        params.identity.privateKey,
        toBuf(chTranscript),
      ),
    );
    ws.send(textEncoder.encode(JSON.stringify({ ...helloBody, signatureB64: toBase64(chSig) })));

    // Wait for ServerHello
    const serverHelloRaw = await new Promise<Uint8Array>((resolve, reject) => {
      const onMsg = (ev: MessageEvent) => {
        ws.removeEventListener('message', onMsg);
        if (ev.data instanceof ArrayBuffer) {
          resolve(new Uint8Array(ev.data));
        } else if (typeof ev.data === 'string') {
          resolve(textEncoder.encode(ev.data));
        } else {
          reject(new Error('Unexpected ServerHello frame type'));
        }
      };
      ws.addEventListener('message', onMsg);
      ws.addEventListener('close', () => reject(new Error('Relay closed during E2EE handshake')), {
        once: true,
      });
    });

    const serverHello = JSON.parse(textDecoder.decode(serverHelloRaw)) as {
      type: string;
      protocol: string;
      serverDeviceId: string;
      serverIdentityPubJwk: JsonWebKey;
      serverCertDerB64: string;
      ephPubRawB64: string;
      serverNonceB64: string;
      timestampMs: number;
      signatureB64: string;
    };

    // Pinning check: blocks malicious/community relay MITM
    const certDer = fromBase64(serverHello.serverCertDerB64);
    const actualFp = await sha256Hex(certDer);
    if (!constantTimeEqualHex(actualFp, params.pinnedDesktopFingerprint256)) {
      ws.close(1008, 'fingerprint_mismatch');
      await this.reportTamperedNode(ticketResp.node_id, 'fingerprint_mismatch');
      throw new Error('fingerprint_mismatch: server certificate did not match pinned desktop fingerprint');
    }

    const srvPubKey = await crypto.subtle.importKey(
      'jwk',
      serverHello.serverIdentityPubJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const shTranscript = concatBytes(
      chTranscript,
      textEncoder.encode(
        JSON.stringify({
          type: serverHello.type,
          protocol: serverHello.protocol,
          serverDeviceId: serverHello.serverDeviceId,
          serverCertDerB64: serverHello.serverCertDerB64,
          ephPubRawB64: serverHello.ephPubRawB64,
          serverNonceB64: serverHello.serverNonceB64,
          timestampMs: serverHello.timestampMs,
        }),
      ),
    );
    const sigValid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      srvPubKey,
      toBuf(fromBase64(serverHello.signatureB64)),
      toBuf(shTranscript),
    );
    if (!sigValid) {
      ws.close(1008, 'web_e2ee_handshake_failed');
      await this.reportTamperedNode(ticketResp.node_id, 'web_e2ee_handshake_failed');
      throw new Error('web_e2ee_handshake_failed: invalid ServerHello signature');
    }

    // Derive directional AES-256-GCM keys via HKDF-SHA256
    const remoteEph = await crypto.subtle.importKey(
      'raw',
      toBuf(fromBase64(serverHello.ephPubRawB64)),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    );
    const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: remoteEph }, eph.privateKey, 256);
    const hkdfKey = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits']);
    const material = new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: toBuf(concatBytes(clientNonce, fromBase64(serverHello.serverNonceB64))),
          info: toBuf(textEncoder.encode(WEB_E2EE_PROTOCOL_ID)),
        },
        hkdfKey,
        72 * 8,
      ),
    );
    const kC2S = await crypto.subtle.importKey('raw', toBuf(material.subarray(0, 32)), 'AES-GCM', false, ['encrypt']);
    const kS2C = await crypto.subtle.importKey('raw', toBuf(material.subarray(32, 64)), 'AES-GCM', false, ['decrypt']);
    const ivC2S = material.slice(64, 68);
    const ivS2C = material.slice(68, 72);

    let sendSeq = 0n;
    let recvSeq = 0n;
    let listener: ((payload: Uint8Array) => void) | null = null;

    ws.addEventListener('message', async (ev: MessageEvent) => {
      try {
        const wire = ev.data instanceof ArrayBuffer ? new Uint8Array(ev.data) : textEncoder.encode(String(ev.data));
        if (wire.byteLength < 24) throw new Error('truncated');
        const seq = new DataView(wire.buffer, wire.byteOffset, 8).getBigUint64(0, false);
        if (seq !== recvSeq) throw new Error('replay');
        const nonce = new Uint8Array(12);
        nonce.set(ivS2C, 0);
        new DataView(nonce.buffer, 4, 8).setBigUint64(0, seq, false);
        const aad = textEncoder.encode(`${linkId}|s2c|${seq.toString()}`);
        const plain = new Uint8Array(
          await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: toBuf(nonce), additionalData: toBuf(aad), tagLength: 128 },
            kS2C,
            toBuf(wire.subarray(8)),
          ),
        );
        recvSeq += 1n;
        listener?.(plain);
      } catch {
        ws.close(1008, 'web_e2ee_handshake_failed');
        await this.reportTamperedNode(ticketResp.node_id, 'web_e2ee_frame_tampered');
      }
    });

    return {
      linkId,
      nodeId: ticketResp.node_id,
      sendPlaintext: async (payload: Uint8Array) => {
        const seq = sendSeq;
        sendSeq += 1n;
        const nonce = new Uint8Array(12);
        nonce.set(ivC2S, 0);
        new DataView(nonce.buffer, 4, 8).setBigUint64(0, seq, false);
        const aad = textEncoder.encode(`${linkId}|c2s|${seq.toString()}`);
        const cipher = new Uint8Array(
          await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: toBuf(nonce), additionalData: toBuf(aad), tagLength: 128 },
            kC2S,
            toBuf(payload),
          ),
        );
        const frame = new Uint8Array(8 + cipher.byteLength);
        new DataView(frame.buffer, 0, 8).setBigUint64(0, seq, false);
        frame.set(cipher, 8);
        ws.send(frame);
      },
      onPlaintext: (handler) => {
        listener = handler;
      },
      close: () => {
        ws.close(1000, 'closed');
      },
    };
  }
}
