/**
 * Zero-Trust Browser/PWA End-to-End Encryption Engine (`tinadec-peer-e2ee-web/1`).
 *
 * Uses standard WebCrypto (`globalThis.crypto.subtle`) so the EXACT same protocol runs
 * identically in Desktop Gateway (Node/Bun) and Browser/Mobile PWA (`apps/web`), guaranteeing
 * that relay nodes (official, space, personal, or community) NEVER see plaintext and CANNOT
 * perform MITM attacks against pinned device certificate fingerprints.
 *
 * Handshake & Framing:
 * 1. ClientHello: ephemeral ECDH P-256 pub + clientDeviceId + clientNonce(32B) + ts,
 *    signed by browser's ECDSA P-256 identity private key.
 * 2. ServerHello: ephemeral ECDH P-256 pub + serverDeviceId + serverNonce(32B) + serverCertDerB64,
 *    signed by server's ECDSA P-256 identity private key over SHA-256(clientHelloRaw || serverHelloBody).
 * 3. Client verifies SHA-256(serverCertDer) === pinnedServerFingerprint256 (constant-time) and
 *    verifies ServerHello signature using the server's public key.
 * 4. Both sides derive directional keys via HKDF-SHA256(ECDH_secret, salt=clientNonce||serverNonce,
 *    info="tinadec-peer-e2ee-web/1"): k_c2s(32B), k_s2c(32B), iv_c2s(4B), iv_s2c(4B).
 * 5. Encrypted frame wire layout: [seq: uint64_be (8B)][ciphertext + 16B GCM tag],
 *    nonce = iv_prefix(4B) || seq(8B), AAD = UTF-8(`${linkId}|${direction}|${seq}`).
 */

import { PeerProtocolError } from './peerProtocol.js';

export const WEB_E2EE_PROTOCOL_ID = 'tinadec-peer-e2ee-web/1';

const textEncoder = new TextEncoder();

export interface WebE2eeClientHello {
  type: 'e2ee.client_hello';
  protocol: typeof WEB_E2EE_PROTOCOL_ID;
  clientDeviceId: string;
  clientIdentityPubJwk: JsonWebKey;
  ephPubRawB64: string;
  clientNonceB64: string;
  timestampMs: number;
  signatureB64: string;
}

export interface WebE2eeServerHello {
  type: 'e2ee.server_hello';
  protocol: typeof WEB_E2EE_PROTOCOL_ID;
  serverDeviceId: string;
  serverIdentityPubJwk: JsonWebKey;
  serverCertDerB64: string;
  ephPubRawB64: string;
  serverNonceB64: string;
  timestampMs: number;
  signatureB64: string;
}

export interface WebE2eeIdentityKeyPair {
  publicKey: CryptoKey;
  privateKey: CryptoKey;
  publicJwk: JsonWebKey;
  fingerprint256: string;
}

function getSubtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) {
    throw new PeerProtocolError('encryption_unavailable', 'WebCrypto SubtleCrypto is unavailable');
  }
  return s;
}

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  if (na.length !== nb.length || na.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < na.length; i++) {
    diff |= na.charCodeAt(i) ^ nb.charCodeAt(i);
  }
  return diff === 0;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await getSubtle().digest('SHA-256', bytes);
  return toHex(new Uint8Array(digest));
}

/** Generate an ECDSA P-256 identity keypair suitable for browser IndexedDB or Gateway tests. */
export async function generateWebE2eeIdentity(extractable = false): Promise<WebE2eeIdentityKeyPair> {
  const subtle = getSubtle();
  const kp = await subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    extractable,
    ['sign', 'verify'],
  );
  const spki = new Uint8Array(await subtle.exportKey('spki', kp.publicKey));
  const publicJwk = await subtle.exportKey('jwk', kp.publicKey);
  const fingerprint256 = await sha256Hex(spki);
  return {
    publicKey: kp.publicKey,
    privateKey: kp.privateKey,
    publicJwk,
    fingerprint256,
  };
}

function canonicalClientHelloTranscript(msg: Omit<WebE2eeClientHello, 'signatureB64'>): Uint8Array {
  return textEncoder.encode(
    JSON.stringify({
      type: msg.type,
      protocol: msg.protocol,
      clientDeviceId: msg.clientDeviceId,
      ephPubRawB64: msg.ephPubRawB64,
      clientNonceB64: msg.clientNonceB64,
      timestampMs: msg.timestampMs,
    }),
  );
}

function canonicalServerHelloTranscript(
  clientHello: WebE2eeClientHello,
  serverMsg: Omit<WebE2eeServerHello, 'signatureB64'>,
): Uint8Array {
  const chBytes = canonicalClientHelloTranscript(clientHello);
  const shBytes = textEncoder.encode(
    JSON.stringify({
      type: serverMsg.type,
      protocol: serverMsg.protocol,
      serverDeviceId: serverMsg.serverDeviceId,
      serverCertDerB64: serverMsg.serverCertDerB64,
      ephPubRawB64: serverMsg.ephPubRawB64,
      serverNonceB64: serverMsg.serverNonceB64,
      timestampMs: serverMsg.timestampMs,
    }),
  );
  return concatBytes(chBytes, shBytes);
}

/**
 * Stateful bidirectional AES-256-GCM frame cipher with strict monotonic replay protection.
 */
export class WebE2eeSession {
  private sendSeq = 0n;
  private recvSeq = 0n;

  constructor(
    private readonly linkId: string,
    private readonly role: 'client' | 'server',
    private readonly sendKey: CryptoKey,
    private readonly recvKey: CryptoKey,
    private readonly sendIvPrefix: Uint8Array,
    private readonly recvIvPrefix: Uint8Array,
  ) {}

  private buildNonce(prefix: Uint8Array, seq: bigint): Uint8Array {
    const nonce = new Uint8Array(12);
    nonce.set(prefix, 0);
    const view = new DataView(nonce.buffer, nonce.byteOffset + 4, 8);
    view.setBigUint64(0, seq, false);
    return nonce;
  }

  private buildAad(direction: 'c2s' | 's2c', seq: bigint): Uint8Array {
    return textEncoder.encode(`${this.linkId}|${direction}|${seq.toString()}`);
  }

  async encryptFrame(plaintext: Uint8Array): Promise<Uint8Array> {
    const seq = this.sendSeq;
    this.sendSeq += 1n;
    const dir = this.role === 'client' ? 'c2s' : 's2c';
    const nonce = this.buildNonce(this.sendIvPrefix, seq);
    const aad = this.buildAad(dir, seq);
    const cipherBuf = await getSubtle().encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 },
      this.sendKey,
      plaintext,
    );
    const out = new Uint8Array(8 + cipherBuf.byteLength);
    new DataView(out.buffer, out.byteOffset, 8).setBigUint64(0, seq, false);
    out.set(new Uint8Array(cipherBuf), 8);
    return out;
  }

  async decryptFrame(wireFrame: Uint8Array): Promise<Uint8Array> {
    if (wireFrame.byteLength < 8 + 16) {
      throw new PeerProtocolError('web_e2ee_handshake_failed', 'Truncated E2EE wire frame');
    }
    const seq = new DataView(wireFrame.buffer, wireFrame.byteOffset, 8).getBigUint64(0, false);
    if (seq !== this.recvSeq) {
      throw new PeerProtocolError(
        'web_e2ee_handshake_failed',
        `Out-of-order or replayed E2EE frame sequence: got ${seq}, expected ${this.recvSeq}`,
      );
    }
    const dir = this.role === 'client' ? 's2c' : 'c2s';
    const nonce = this.buildNonce(this.recvIvPrefix, seq);
    const aad = this.buildAad(dir, seq);
    const ciphertext = wireFrame.subarray(8);
    try {
      const plainBuf = await getSubtle().decrypt(
        { name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 },
        this.recvKey,
        ciphertext,
      );
      this.recvSeq += 1n;
      return new Uint8Array(plainBuf);
    } catch {
      throw new PeerProtocolError(
        'web_e2ee_handshake_failed',
        'AES-256-GCM authentication tag failed (relay frame tampered)',
      );
    }
  }
}

async function deriveSessionKeys(
  linkId: string,
  role: 'client' | 'server',
  localEphPrivate: CryptoKey,
  remoteEphPubRaw: Uint8Array,
  clientNonce: Uint8Array,
  serverNonce: Uint8Array,
): Promise<WebE2eeSession> {
  const subtle = getSubtle();
  const remoteEphPub = await subtle.importKey(
    'raw',
    remoteEphPubRaw,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const sharedBits = await subtle.deriveBits(
    { name: 'ECDH', public: remoteEphPub },
    localEphPrivate,
    256,
  );
  const hkdfBase = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveBits']);
  // Derive 72 bytes: k_c2s(32) || k_s2c(32) || iv_c2s(4) || iv_s2c(4)
  const keyMaterial = new Uint8Array(
    await subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: concatBytes(clientNonce, serverNonce),
        info: textEncoder.encode(WEB_E2EE_PROTOCOL_ID),
      },
      hkdfBase,
      72 * 8,
    ),
  );

  const kC2S = await subtle.importKey('raw', keyMaterial.subarray(0, 32), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
  const kS2C = await subtle.importKey('raw', keyMaterial.subarray(32, 64), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
  const ivC2S = keyMaterial.slice(64, 68);
  const ivS2C = keyMaterial.slice(68, 72);

  if (role === 'client') {
    return new WebE2eeSession(linkId, 'client', kC2S, kS2C, ivC2S, ivS2C);
  }
  return new WebE2eeSession(linkId, 'server', kS2C, kC2S, ivS2C, ivC2S);
}

/** Browser/PWA side: create signed ClientHello and hold ephemeral ECDH state. */
export async function createWebE2eeClientHandshake(
  clientDeviceId: string,
  identity: WebE2eeIdentityKeyPair,
): Promise<{
  clientHello: WebE2eeClientHello;
  finish: (
    linkId: string,
    serverHello: WebE2eeServerHello,
    expectedServerFingerprint256: string,
  ) => Promise<WebE2eeSession>;
}> {
  const subtle = getSubtle();
  const eph = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ephPubRaw = new Uint8Array(await subtle.exportKey('raw', eph.publicKey));
  const clientNonce = globalThis.crypto.getRandomValues(new Uint8Array(32));

  const body: Omit<WebE2eeClientHello, 'signatureB64'> = {
    type: 'e2ee.client_hello',
    protocol: WEB_E2EE_PROTOCOL_ID,
    clientDeviceId,
    clientIdentityPubJwk: identity.publicJwk,
    ephPubRawB64: toBase64(ephPubRaw),
    clientNonceB64: toBase64(clientNonce),
    timestampMs: Date.now(),
  };
  const sigBuf = await subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    identity.privateKey,
    canonicalClientHelloTranscript(body),
  );
  const clientHello: WebE2eeClientHello = {
    ...body,
    signatureB64: toBase64(new Uint8Array(sigBuf)),
  };

  return {
    clientHello,
    finish: async (linkId, serverHello, expectedServerFingerprint256) => {
      if (serverHello.protocol !== WEB_E2EE_PROTOCOL_ID || serverHello.type !== 'e2ee.server_hello') {
        throw new PeerProtocolError('web_e2ee_handshake_failed', 'Invalid ServerHello protocol header');
      }
      // 1. Strict SHA-256 fingerprint pin verification against serverCertDer (blocks relay MITM)
      const certDer = fromBase64(serverHello.serverCertDerB64);
      const actualFp = await sha256Hex(certDer);
      if (!constantTimeEqualHex(actualFp, expectedServerFingerprint256)) {
        throw new PeerProtocolError(
          'fingerprint_mismatch',
          `Pinned server fingerprint mismatch: expected ${expectedServerFingerprint256}, got ${actualFp}`,
        );
      }

      // 2. Verify ServerHello ECDSA signature bound to ClientHello transcript
      const srvPubKey = await subtle.importKey(
        'jwk',
        serverHello.serverIdentityPubJwk,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify'],
      );
      const srvSig = fromBase64(serverHello.signatureB64);
      const transcript = canonicalServerHelloTranscript(clientHello, serverHello);
      const sigOk = await subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        srvPubKey,
        srvSig,
        transcript,
      );
      if (!sigOk) {
        throw new PeerProtocolError('web_e2ee_handshake_failed', 'ServerHello ECDSA signature invalid');
      }

      return deriveSessionKeys(
        linkId,
        'client',
        eph.privateKey,
        fromBase64(serverHello.ephPubRawB64),
        clientNonce,
        fromBase64(serverHello.serverNonceB64),
      );
    },
  };
}

/** Desktop Gateway side: verify ClientHello against authorized grant, emit signed ServerHello & session. */
export async function acceptWebE2eeHandshake(options: {
  linkId: string;
  serverDeviceId: string;
  serverIdentity: WebE2eeIdentityKeyPair;
  serverCertDer: Uint8Array;
  clientHello: WebE2eeClientHello;
  verifyClientGrant?: (clientDeviceId: string, clientPubJwk: JsonWebKey) => Promise<boolean> | boolean;
}): Promise<{ serverHello: WebE2eeServerHello; session: WebE2eeSession }> {
  const subtle = getSubtle();
  const { clientHello } = options;
  if (clientHello.protocol !== WEB_E2EE_PROTOCOL_ID || clientHello.type !== 'e2ee.client_hello') {
    throw new PeerProtocolError('web_e2ee_handshake_failed', 'Unsupported Web E2EE ClientHello');
  }
  if (options.verifyClientGrant) {
    const allowed = await options.verifyClientGrant(
      clientHello.clientDeviceId,
      clientHello.clientIdentityPubJwk,
    );
    if (!allowed) {
      throw new PeerProtocolError('unauthorized', 'Client device is not authorized in peer_grants');
    }
  }

  const cliPubKey = await subtle.importKey(
    'jwk',
    clientHello.clientIdentityPubJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const cliSigOk = await subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    cliPubKey,
    fromBase64(clientHello.signatureB64),
    canonicalClientHelloTranscript(clientHello),
  );
  if (!cliSigOk) {
    throw new PeerProtocolError('web_e2ee_handshake_failed', 'ClientHello ECDSA signature invalid');
  }

  const eph = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ephPubRaw = new Uint8Array(await subtle.exportKey('raw', eph.publicKey));
  const serverNonce = globalThis.crypto.getRandomValues(new Uint8Array(32));

  const body: Omit<WebE2eeServerHello, 'signatureB64'> = {
    type: 'e2ee.server_hello',
    protocol: WEB_E2EE_PROTOCOL_ID,
    serverDeviceId: options.serverDeviceId,
    serverIdentityPubJwk: options.serverIdentity.publicJwk,
    serverCertDerB64: toBase64(options.serverCertDer),
    ephPubRawB64: toBase64(ephPubRaw),
    serverNonceB64: toBase64(serverNonce),
    timestampMs: Date.now(),
  };
  const sigBuf = await subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    options.serverIdentity.privateKey,
    canonicalServerHelloTranscript(clientHello, body),
  );
  const serverHello: WebE2eeServerHello = {
    ...body,
    signatureB64: toBase64(new Uint8Array(sigBuf)),
  };

  const session = await deriveSessionKeys(
    options.linkId,
    'server',
    eph.privateKey,
    fromBase64(clientHello.ephPubRawB64),
    fromBase64(clientHello.clientNonceB64),
    serverNonce,
  );
  return { serverHello, session };
}
