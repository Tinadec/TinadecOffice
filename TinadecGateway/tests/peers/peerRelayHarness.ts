/**
 * Wave 3 Pluggable `IPeerTransportChannel` & Stateless Blind-Forwarding Relay Tests
 * (Spec §5.1, §6.2.3, §8 Gate #3):
 *
 * Covers:
 * 1. Real `scripts/peer-relay-server.mjs` startup (library & standalone CLI), `/health`,
 *    `/v1/devices/register` anti-hijack, `/v1/rendezvous` short-code mapping, `/v1/links/tickets`,
 *    and single-use mutual-close binary WebSocket links.
 * 2. Pure-Relay E2EE mTLS (`disableLanListen: true` -> zero direct LAN TCP ports):
 *    Rendezvous pairing (`code`), persistent `grant` reconnect after pairing code burn,
 *    transparent HTTP/SSE proxy, ALPN `tinadec-peer-devserver/1` preview over Relay, and
 *    `< 100ms` instant grant revocation over Relay.
 * 3. Relay Wire-Tap Ciphertext Verification:
 *    Proves 100% of `/v1/links/:ticketId` frames observed by the Relay are opaque TLS
 *    records (`0x16` / `0x17`) and zero plaintext headers, pairing codes, or canary payloads
 *    ever appear in Relay memory or network captures.
 * 4. Active Malicious Relay MITM Certificate Substitution Attacks (Both Directions):
 *    - Rogue Relay substituting server X.509 certificate -> Controller aborts immediately with
 *      `PeerProtocolError('fingerprint_mismatch')` BEFORE transmitting `peer.hello` / `pairing_code`.
 *    - Rogue Relay substituting client X.509 certificate & spoofing `controllerDeviceId` ->
 *      Worker rejects immediately with `peer.hello-reject` (`code: 'fingerprint_mismatch'`).
 * 5. Custom `IPeerTransportChannel` plugin injection over in-memory `Duplex` streams.
 */

import { describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { resolve } from 'node:path';
import { Duplex } from 'node:stream';
import tls from 'node:tls';
import { Elysia } from 'elysia';
import { startPeerRelayServer } from '../../../scripts/peer-relay-server.mjs';
import { createWebAuthRuntime } from '../../src/webAuth.js';
import { PeerClientPool, type PeerDeviceRecord } from '../../src/peers/peerClientPool.js';
import type { PeerAccessPolicy, PeerPolicyEvent } from '../../src/peers/peerPolicyGuard.js';
import {
  encodePeerFrame,
  generateSelfSignedP256TlsMaterial,
  PEER_ALPN_PROTOCOLS,
  PeerFrameConnection,
  PeerFrameDecoder,
  PeerProtocolError,
} from '../../src/peers/peerProtocol.js';
import { registerPeerRoutes } from '../../src/peers/peerProxyRoutes.js';
import { PeerTlsServer } from '../../src/peers/peerTlsServer.js';
import {
  BlindRelayTransport,
  type IPeerTransportChannel,
  type PeerTransportConnectOptions,
  type PeerTransportConnectedTunnel,
  type PeerTransportListenOptions,
  type PeerTransportListenerHandle,
  type PeerTransportStream,
  upgradeStreamToClientTls,
} from '../../src/peers/peerTransport.js';

const RELAY_SCRIPT_PATH = resolve(import.meta.dir, '../../../scripts/peer-relay-server.mjs');

// ── Test Harnesses (Worker & Controller Core Simulators with Relay Support) ──

export function createRelayWorkerCoreHarness(options?: {
  inboundEnabled?: boolean;
  pairingCode?: string;
  secretReplyCanary?: string;
}) {
  const workerTls = generateSelfSignedP256TlsMaterial('worker-relay-b');
  let inboundEnabled = options?.inboundEnabled ?? true;
  const localDeviceId = 'dev-relay-worker-b';
  const displayName = 'Relay-Worker-B';
  const secretReplyCanary = options?.secretReplyCanary ?? 'SUPER_SECRET_WORKER_REPLY_BETA_77889';

  let activePairingCode: { code: string; remaining: number; expiresAt: number } | null =
    options?.pairingCode
      ? { code: options.pairingCode, remaining: 5, expiresAt: Date.now() + 300_000 }
      : null;

  const grants = new Map<
    string,
    {
      transport: string;
      controllerDeviceId: string;
      displayName: string;
      fingerprint: string;
      policy: PeerAccessPolicy;
    }
  >();
  const verifyCalls: Array<Record<string, unknown>> = [];
  const policyStreamControllers = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const sseControllers = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  let policyRev = 1;

  function emitPolicyEvent(event: PeerPolicyEvent): void {
    const chunk = encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
    for (const ctrl of policyStreamControllers) {
      try {
        ctrl.enqueue(chunk);
      } catch {
        policyStreamControllers.delete(ctrl);
      }
    }
  }

  const fetchImpl: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
    );
    const method = (init?.method ?? 'GET').toUpperCase();
    const headersObj: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headersObj[k.toLowerCase()] = v;
    });

    let bodyText = '';
    if (typeof init?.body === 'string') {
      bodyText = init.body;
    } else if (init?.body instanceof Uint8Array || Buffer.isBuffer(init?.body)) {
      bodyText = Buffer.from(init.body).toString('utf8');
    } else if (init?.body instanceof ReadableStream) {
      const reader = init.body.getReader();
      const parts: Uint8Array[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) parts.push(value);
      }
      bodyText = Buffer.concat(parts.map((p) => Buffer.from(p))).toString('utf8');
    }

    if (url.pathname === '/api/v1/peers/internal/local-tls-material') {
      return Response.json({
        inbound_enabled: inboundEnabled,
        local_device_id: localDeviceId,
        display_name: displayName,
        listen_port: 0,
        local_fingerprint: workerTls.fingerprint,
        cert_pem: workerTls.certPem,
        private_key_pem: workerTls.privateKeyPem,
      });
    }

    if (url.pathname === '/api/v1/peers/internal/policy-events') {
      let ctrlRef: ReadableStreamDefaultController<Uint8Array> | null = null;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          ctrlRef = c;
          policyStreamControllers.add(c);
          c.enqueue(encoder.encode(': connected\n\n'));
        },
        cancel() {
          if (ctrlRef) policyStreamControllers.delete(ctrlRef);
        },
      });
      init?.signal?.addEventListener(
        'abort',
        () => {
          if (ctrlRef) {
            policyStreamControllers.delete(ctrlRef);
            try {
              ctrlRef.close();
            } catch {
              // ignore
            }
          }
        },
        { once: true },
      );
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }

    if (url.pathname === '/api/v1/peers/internal/handshake/verify' && method === 'POST') {
      const req = JSON.parse(bodyText || '{}') as Record<string, unknown>;
      verifyCalls.push(req);
      if (!inboundEnabled) {
        return Response.json({ code: 'inbound_disabled', detail: 'Disabled.' }, { status: 403 });
      }
      const transport = String(req.transport ?? 'lan');
      const mode = String(req.pairing_mode ?? '');
      const ctrlId = String(req.controller_device_id ?? '');
      const ctrlName = String(req.display_name ?? ctrlId);
      const remoteFp = String(req.remote_fingerprint ?? '').toLowerCase();
      const grantKey = `${transport}:${ctrlId}`;

      if (mode === 'code') {
        if (!activePairingCode) {
          return Response.json({ code: 'pairing_code_expired', detail: 'No pairing code.' }, { status: 403 });
        }
        if (String(req.pairing_code ?? '') !== activePairingCode.code) {
          return Response.json({ code: 'pairing_code_rejected', detail: 'Wrong code.' }, { status: 403 });
        }
        activePairingCode = null;
        const policy: PeerAccessPolicy = {
          controller_device_id: ctrlId,
          role: 'operator',
          workspace_mode: 'all',
          workspace_ids: [],
          allow_non_workspace_sessions: true,
          sync_all_sessions: true,
          allow_agent_delegation: true,
          allow_provider_proxy: true,
          revision: `rev-${policyRev++}`,
        };
        grants.set(grantKey, {
          transport,
          controllerDeviceId: ctrlId,
          displayName: ctrlName,
          fingerprint: remoteFp,
          policy,
        });
        return Response.json({
          accepted: true,
          grant_id: `grant-${grantKey}`,
          controller_device_id: ctrlId,
          display_name: ctrlName,
          policy_revision: policy.revision,
          policy,
        });
      }

      if (mode === 'grant') {
        const grant = grants.get(grantKey);
        if (!grant) {
          return Response.json({ code: 'unauthorized', detail: 'Unknown grant.' }, { status: 401 });
        }
        if (grant.fingerprint !== remoteFp) {
          return Response.json(
            { code: 'fingerprint_mismatch', detail: 'Client cert does not match pinned grant.' },
            { status: 403 },
          );
        }
        return Response.json({
          accepted: true,
          grant_id: `grant-${grantKey}`,
          controller_device_id: ctrlId,
          display_name: grant.displayName,
          policy_revision: grant.policy.revision,
          policy: grant.policy,
        });
      }

      return Response.json({ code: 'handshake_failed', detail: 'Invalid mode.' }, { status: 400 });
    }

    if (url.pathname === '/api/v1/projects' && method === 'GET') {
      return Response.json([
        { id: 'proj-relay-1', name: 'Relay Workspace', path: '/workspace/relay-1' },
      ]);
    }

    if (url.pathname === '/api/v1/tools' && method === 'GET') {
      return Response.json([{ id: 'ls' }, { id: 'stat' }, { id: 'file_search' }]);
    }

    if (url.pathname === '/api/v1/tool-layer-readiness' && method === 'GET') {
      return Response.json({ ready: true });
    }

    const toolExecMatch = /^\/api\/v1\/tools\/([^/]+)\/execute$/i.exec(url.pathname);
    if (toolExecMatch && method === 'POST') {
      return Response.json({
        status: 'completed',
        tool_id: decodeURIComponent(toolExecMatch[1]!),
        rewritten_path: url.pathname,
      });
    }

    if (url.pathname === '/api/v1/sessions/sess-relay/messages' && method === 'POST') {
      const parsed = JSON.parse(bodyText || '{}') as Record<string, unknown>;
      return Response.json(
        {
          id: 'msg-relay-1',
          echoed_content: parsed.content,
          secret_worker_reply: secretReplyCanary,
          controller_id: headersObj['x-tinadec-peer-controller-id'] ?? null,
        },
        { status: 201 },
      );
    }

    if (url.pathname === '/api/v1/events' && method === 'GET') {
      const afterSeq = url.searchParams.get('after_seq') ?? '0';
      let ctrlRef: ReadableStreamDefaultController<Uint8Array> | null = null;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          ctrlRef = c;
          sseControllers.add(c);
          c.enqueue(
            encoder.encode(
              `id: ${Number(afterSeq) + 1}\nevent: relay.ready\ndata: ${JSON.stringify({ secret_sse: secretReplyCanary })}\n\n`,
            ),
          );
        },
        cancel() {
          if (ctrlRef) sseControllers.delete(ctrlRef);
        },
      });
      init?.signal?.addEventListener(
        'abort',
        () => {
          if (ctrlRef) {
            sseControllers.delete(ctrlRef);
            try {
              ctrlRef.close();
            } catch {
              // ignore
            }
          }
        },
        { once: true },
      );
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }

    return Response.json({ code: 'not_found', detail: url.pathname }, { status: 404 });
  }) as typeof fetch;

  return {
    localDeviceId,
    fingerprint: workerTls.fingerprint,
    certPem: workerTls.certPem,
    privateKeyPem: workerTls.privateKeyPem,
    verifyCalls,
    grants,
    fetchImpl,
    revokeController(controllerDeviceId: string, transport = 'relay') {
      grants.delete(`${transport}:${controllerDeviceId}`);
      emitPolicyEvent({
        type: 'grant_revoked',
        controller_device_id: controllerDeviceId,
      });
    },
  };
}

export function createRelayControllerCoreHarness() {
  const ctrlTls = generateSelfSignedP256TlsMaterial('controller-relay-a');
  const localDeviceId = 'dev-relay-ctrl-a';
  const devices = new Map<string, PeerDeviceRecord>();
  let seq = 1;

  const fetchImpl: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
    );
    const method = (init?.method ?? 'GET').toUpperCase();
    let bodyText = '';
    if (typeof init?.body === 'string') {
      bodyText = init.body;
    } else if (init?.body instanceof Uint8Array || Buffer.isBuffer(init?.body)) {
      bodyText = Buffer.from(init.body).toString('utf8');
    }

    if (url.pathname === '/api/v1/peers/internal/local-tls-material') {
      return Response.json({
        inbound_enabled: false,
        local_device_id: localDeviceId,
        display_name: 'Controller-A',
        listen_port: 48735,
        local_fingerprint: ctrlTls.fingerprint,
        cert_pem: ctrlTls.certPem,
        private_key_pem: ctrlTls.privateKeyPem,
      });
    }

    if (url.pathname === '/api/v1/peers/devices' && method === 'GET') {
      return Response.json({ devices: [...devices.values()] });
    }

    if (url.pathname === '/api/v1/peers/devices/pair' && method === 'POST') {
      const payload = JSON.parse(bodyText || '{}') as Record<string, unknown>;
      const remoteId = String(payload.remote_device_id ?? '');
      const transport = (payload.transport === 'relay' ? 'relay' : 'lan') as 'lan' | 'relay';
      let existing = [...devices.values()].find(
        (d) => d.remote_device_id === remoteId && d.transport === transport,
      );
      const now = Date.now();
      if (!existing) {
        existing = {
          device_id: `peer-dev-${seq++}`,
          display_name: String(payload.display_name ?? remoteId),
          transport,
          address: String(payload.address ?? ''),
          remote_device_id: remoteId,
          certificate_fingerprint: String(payload.certificate_fingerprint ?? ''),
          protocol_major: Number(payload.protocol_major ?? 1),
          protocol_minor: Number(payload.protocol_minor ?? 0),
          paired_at: now,
          last_connected_at: now,
          connection_desired: Boolean(payload.connection_desired ?? true),
          adopt_sessions: Boolean(payload.adopt_sessions ?? true),
          last_state: (payload.last_state as PeerDeviceRecord['last_state']) ?? 'ready',
          last_failure_code: null,
          access_revision: (payload.access_revision as string) ?? 'rev-1',
        };
      } else {
        existing.address = String(payload.address ?? existing.address);
        existing.certificate_fingerprint = String(
          payload.certificate_fingerprint ?? existing.certificate_fingerprint,
        );
        existing.last_state = (payload.last_state as PeerDeviceRecord['last_state']) ?? 'ready';
        existing.last_connected_at = now;
      }
      devices.set(existing.device_id, existing);
      return Response.json(existing, { status: 201 });
    }

    if (url.pathname === '/api/v1/peers/internal/controller-state' && method === 'POST') {
      const patch = JSON.parse(bodyText || '{}') as Record<string, unknown>;
      const target = devices.get(String(patch.device_id ?? ''));
      if (target) {
        if (typeof patch.last_state === 'string') {
          target.last_state = patch.last_state as PeerDeviceRecord['last_state'];
        }
        target.last_failure_code =
          typeof patch.last_failure_code === 'string' ? patch.last_failure_code : null;
      }
      return Response.json({ ok: true });
    }

    return Response.json({ code: 'not_found' }, { status: 404 });
  }) as typeof fetch;

  return {
    localDeviceId,
    fingerprint: ctrlTls.fingerprint,
    certPem: ctrlTls.certPem,
    privateKeyPem: ctrlTls.privateKeyPem,
    devices,
    fetchImpl,
  };
}

// ── Test Suite ───────────────────────────────────────────────────────────────

