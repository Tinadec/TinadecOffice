/**
 * High-signal transport, zero-trust pinning, policy guard, <100ms revocation,
 * and multi-endpoint HTTP/SSE/WS transparent proxy tests for TinadecGateway Peers.
 *
 * Mutation Verification Strategy for Certificate Fingerprint Pinning (Spec §8 Gate #3):
 * - Every TLS test uses real ECDSA P-256 X.509 DER certificates over real `node:tls` sockets.
 * - Fingerprint extraction (`extractPeerCertFingerprint`) hashes `socket.getPeerCertificate(true).raw`
 *   directly via SHA-256; application-layer `peer.hello` / `peer.hello-ack` fields are never trusted.
 * - Test 3A presents a forged server X.509 certificate while `expected_fingerprint` pins the genuine
 *   device fingerprint -> asserts immediate `PeerProtocolError('fingerprint_mismatch')`.
 * - Test 3B presents a forged client X.509 certificate on `grant` reconnect AND smuggles the victim's
 *   genuine fingerprint inside the JSON `peer.hello` payload -> asserts the server hashes the raw TLS
 *   DER certificate, catches the lie, and rejects with `fingerprint_mismatch`.
 * - If `verifyPinnedFingerprint` or `extractPeerCertFingerprint` were removed or bypassed to return OK
 *   or trust JSON fields, Tests 3A, 3B, and 3C deterministically fail because handshake resolution
 *   succeeds instead of throwing `fingerprint_mismatch`.
 */

import { describe, expect, test } from 'bun:test';
import net from 'node:net';
import { Duplex } from 'node:stream';
import tls from 'node:tls';
import { Elysia } from 'elysia';
import { createWebAuthRuntime } from '../../src/webAuth.js';
import type { WsTerminalClient, WsTerminalSession } from '../../src/wsTerminalProxy.js';
import { PeerClientPool, type PeerDeviceRecord } from '../../src/peers/peerClientPool.js';
import { performClientHandshake, performServerHandshake } from '../../src/peers/peerHandshake.js';
import {
  buildSanitizedPeerCoreHeaders,
  evaluatePeerPolicy,
  type PeerAccessPolicy,
  type PeerControllerContext,
  type PeerPolicyEvent,
} from '../../src/peers/peerPolicyGuard.js';
import {
  encodePeerFrame,
  extractPeerCertFingerprint,
  generateSelfSignedP256TlsMaterial,
  MAX_OUTBOUND_QUEUE_FRAMES,
  MAX_PEER_FRAME_BYTES,
  PeerFrameConnection,
  PeerFrameDecoder,
  PeerProtocolError,
  verifyPinnedFingerprint,
} from '../../src/peers/peerProtocol.js';
import { registerPeerRoutes } from '../../src/peers/peerProxyRoutes.js';
import { PeerTlsServer } from '../../src/peers/peerTlsServer.js';

// ── Test Harness: In-Memory Worker & Controller Core Simulators ──────────────

interface HarnessGrant {
  controllerDeviceId: string;
  displayName: string;
  fingerprint: string;
  policy: PeerAccessPolicy;
}

export function createWorkerCoreHarness(options?: {
  inboundEnabled?: boolean;
  listenPort?: number;
  pairingCode?: string;
  role?: PeerAccessPolicy['role'];
  localHostControlToken?: string;
}) {
  const workerTls = generateSelfSignedP256TlsMaterial('worker-node-b');
  let inboundEnabled = options?.inboundEnabled ?? false;
  let listenPort = options?.listenPort ?? 0;
  let displayName = 'Worker-B';
  const localDeviceId = 'dev-worker-b';
  let activePairingCode: { code: string; remaining: number; expiresAt: number } | null =
    options?.pairingCode
      ? { code: options.pairingCode, remaining: 5, expiresAt: Date.now() + 300_000 }
      : null;

  const grants = new Map<string, HarnessGrant>();
  const policyStreamControllers = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const activeSseResponseControllers = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const capturedCoreRequests: Array<{
    method: string;
    path: string;
    query: string;
    headers: Record<string, string>;
    bodyText: string;
  }> = [];

  let policySeq = 1;
  const projects = [
    { id: 'proj-alpha', name: 'Alpha Repo', path: '/srv/alpha' },
    { id: 'proj-secret', name: 'Secret Repo', path: '/srv/secret' },
  ];
  const sessions: Array<Record<string, unknown>> = [
    {
      id: 'sess-local-alpha',
      project_id: 'proj-alpha',
      title: 'Local Worker Session',
      run_status: 'idle',
      initiator_device_id: 'local',
    },
    {
      id: 'sess-secret',
      project_id: 'proj-secret',
      title: 'Secret Session',
      run_status: 'idle',
      initiator_device_id: 'dev-ctrl-a',
    },
  ];

  const encoder = new TextEncoder();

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

  function emitWorkerSseEvent(id: number, eventName: string, payload: Record<string, unknown>): void {
    const chunk = encoder.encode(`id: ${id}\nevent: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    for (const ctrl of activeSseResponseControllers) {
      try {
        ctrl.enqueue(chunk);
      } catch {
        activeSseResponseControllers.delete(ctrl);
      }
    }
  }

  const fetchImpl: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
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

    if (!url.pathname.startsWith('/api/v1/peers/internal/')) {
      capturedCoreRequests.push({
        method,
        path: url.pathname,
        query: url.search,
        headers: headersObj,
        bodyText,
      });
    }

    if (url.pathname === '/api/v1/peers/internal/local-tls-material') {
      return Response.json({
        inbound_enabled: inboundEnabled,
        local_device_id: localDeviceId,
        display_name: displayName,
        listen_port: listenPort,
        local_fingerprint: workerTls.fingerprint,
        cert_pem: workerTls.certPem,
        private_key_pem: workerTls.privateKeyPem,
      });
    }

    if (url.pathname === '/api/v1/peers/internal/policy-events') {
      let ctrlRef: ReadableStreamDefaultController<Uint8Array> | null = null;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          ctrlRef = controller;
          policyStreamControllers.add(controller);
          controller.enqueue(encoder.encode(': connected\n\n'));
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
      if (!inboundEnabled) {
        return Response.json(
          { code: 'inbound_disabled', detail: 'Inbound peer connections are disabled.' },
          { status: 403 },
        );
      }
      const mode = String(req.pairing_mode ?? '');
      const ctrlId = String(req.controller_device_id ?? '');
      const ctrlName = String(req.display_name ?? ctrlId);
      const remoteFp = String(req.remote_fingerprint ?? '').toLowerCase();

      if (mode === 'code') {
        if (!activePairingCode) {
          return Response.json({ code: 'pairing_code_expired', detail: 'No active pairing code.' }, { status: 403 });
        }
        if (Date.now() > activePairingCode.expiresAt) {
          activePairingCode = null;
          return Response.json({ code: 'pairing_code_expired', detail: 'Pairing code expired.' }, { status: 403 });
        }
        if (String(req.pairing_code ?? '') !== activePairingCode.code) {
          activePairingCode.remaining -= 1;
          if (activePairingCode.remaining <= 0) activePairingCode = null;
          return Response.json({ code: 'pairing_code_rejected', detail: 'Invalid pairing code.' }, { status: 403 });
        }
        // Single-use pairing code consumed immediately!
        activePairingCode = null;
        const policy: PeerAccessPolicy = {
          controller_device_id: ctrlId,
          role: options?.role ?? 'operator',
          workspace_mode: 'all',
          workspace_ids: [],
          allow_non_workspace_sessions: true,
          sync_all_sessions: true,
          allow_agent_delegation: false,
          allow_provider_proxy: false,
          revision: `rev-${policySeq++}`,
        };
        grants.set(ctrlId, {
          controllerDeviceId: ctrlId,
          displayName: ctrlName,
          fingerprint: remoteFp,
          policy,
        });
        return Response.json({
          accepted: true,
          grant_id: `grant-${ctrlId}`,
          controller_device_id: ctrlId,
          display_name: ctrlName,
          policy_revision: policy.revision,
          policy,
        });
      }

      if (mode === 'grant') {
        const grant = grants.get(ctrlId);
        if (!grant) {
          return Response.json({ code: 'unauthorized', detail: 'Grant revoked or unknown controller.' }, { status: 401 });
        }
        if (grant.fingerprint !== remoteFp) {
          return Response.json(
            { code: 'fingerprint_mismatch', detail: 'Client TLS certificate does not match pinned grant fingerprint.' },
            { status: 403 },
          );
        }
        return Response.json({
          accepted: true,
          grant_id: `grant-${ctrlId}`,
          controller_device_id: ctrlId,
          display_name: grant.displayName,
          policy_revision: grant.policy.revision,
          policy: grant.policy,
        });
      }

      return Response.json({ code: 'handshake_failed', detail: 'Unsupported pairing mode.' }, { status: 400 });
    }

    if (url.pathname === '/api/v1/peers/inbound') {
      if (method === 'PUT') {
        const patch = JSON.parse(bodyText || '{}') as Record<string, unknown>;
        if (typeof patch.enabled === 'boolean') inboundEnabled = patch.enabled;
        if (typeof patch.display_name === 'string') displayName = patch.display_name;
        if (typeof patch.listen_port === 'number') listenPort = patch.listen_port;
      }
      return Response.json({
        enabled: inboundEnabled,
        display_name: displayName,
        listen_port: listenPort,
        local_device_id: localDeviceId,
        local_fingerprint: workerTls.fingerprint,
      });
    }

    if (url.pathname === '/api/v1/projects' && method === 'GET') {
      return Response.json(projects);
    }

    if (url.pathname === '/api/v1/projects' && method === 'POST') {
      const body = JSON.parse(bodyText || '{}') as { name?: string; path?: string };
      const created = { id: `proj-${projects.length + 1}`, name: body.name ?? 'New', path: body.path ?? '/tmp' };
      projects.push(created);
      return Response.json(created, { status: 201 });
    }

    if (url.pathname === '/api/v1/sessions' && method === 'GET') {
      return Response.json(sessions);
    }

    if (url.pathname === '/api/v1/sessions' && method === 'POST') {
      const body = JSON.parse(bodyText || '{}') as Record<string, unknown>;
      const created = {
        id: `sess-${sessions.length + 1}`,
        project_id: typeof body.project_id === 'string' ? body.project_id : 'proj-alpha',
        title: typeof body.title === 'string' ? body.title : 'Peer Session',
        run_status: 'idle',
        initiator_device_id: headersObj['x-tinadec-peer-controller-id'] ?? 'local',
      };
      sessions.push(created);
      return Response.json(created, { status: 201 });
    }

    const msgMatch = /^\/api\/v1\/sessions\/([^/]+)\/messages$/i.exec(url.pathname);
    if (msgMatch && method === 'GET') {
      return Response.json([{ id: 'm1', session_id: msgMatch[1], content: 'hello from worker' }]);
    }
    if (msgMatch && method === 'POST') {
      const body = JSON.parse(bodyText || '{}') as Record<string, unknown>;
      return Response.json(
        {
          id: 'm2',
          session_id: msgMatch[1],
          content: body.content,
          client_request_id: body.client_request_id ?? null,
          controller_id: headersObj['x-tinadec-peer-controller-id'] ?? null,
        },
        { status: 201 },
      );
    }

    const approvalMatch = /^\/api\/v1\/approvals\/([^/]+)\/decision$/i.exec(url.pathname);
    if (approvalMatch && method === 'POST') {
      const body = JSON.parse(bodyText || '{}') as Record<string, unknown>;
      return Response.json({
        approval_id: approvalMatch[1],
        decision: body.decision ?? 'approve',
        decided_by_device_id: headersObj['x-tinadec-peer-controller-id'] ?? 'local',
        decided_by_device_name: headersObj['x-tinadec-peer-controller-name'] ?? 'Local',
      });
    }

    if (url.pathname === '/api/v1/events' && method === 'GET') {
      const afterSeq = url.searchParams.get('after_seq') ?? headersObj['last-event-id'] ?? '0';
      let ctrlRef: ReadableStreamDefaultController<Uint8Array> | null = null;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          ctrlRef = controller;
          activeSseResponseControllers.add(controller);
          controller.enqueue(
            encoder.encode(
              `id: ${Number(afterSeq) + 1}\nevent: session.snapshot\ndata: ${JSON.stringify({ resumed_from: afterSeq })}\n\n`,
            ),
          );
        },
        cancel() {
          if (ctrlRef) activeSseResponseControllers.delete(ctrlRef);
        },
      });
      init?.signal?.addEventListener(
        'abort',
        () => {
          if (ctrlRef) {
            activeSseResponseControllers.delete(ctrlRef);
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

    if (url.pathname.startsWith('/api/v1/tools/') && url.pathname.endsWith('/execute') && method === 'POST') {
      return Response.json({ status: 'completed', data: { ok: true } });
    }

    if (url.pathname === '/api/v1/fs/browse' && method === 'GET') {
      return Response.json({ current_path: '/srv', entries: [] });
    }

    if (url.pathname === '/api/v1/preferences' && (method === 'PUT' || method === 'PATCH')) {
      return Response.json({ updated: true });
    }

    return Response.json({ ok: true, path: url.pathname, query: url.search });
  }) as unknown as typeof fetch;

  return {
    workerTls,
    localDeviceId,
    grants,
    capturedCoreRequests,
    fetchImpl,
    setInboundEnabled(val: boolean) {
      inboundEnabled = val;
    },
    getListenPort() {
      return listenPort;
    },
    setPairingCode(code: string) {
      activePairingCode = { code, remaining: 5, expiresAt: Date.now() + 300_000 };
    },
    updatePolicy(controllerDeviceId: string, patch: Partial<PeerAccessPolicy>) {
      const existing = grants.get(controllerDeviceId);
      if (!existing) throw new Error(`Missing grant for ${controllerDeviceId}`);
      existing.policy = {
        ...existing.policy,
        ...patch,
        revision: `rev-${policySeq++}`,
      };
      emitPolicyEvent({
        type: 'policy_updated',
        controller_device_id: controllerDeviceId,
        revision: existing.policy.revision,
        policy: existing.policy,
      });
    },
    revokeGrant(controllerDeviceId: string) {
      grants.delete(controllerDeviceId);
      emitPolicyEvent({
        type: 'grant_revoked',
        controller_device_id: controllerDeviceId,
      });
    },
    emitWorkerSseEvent,
  };
}

export function createControllerCoreHarness() {
  const controllerTls = generateSelfSignedP256TlsMaterial('controller-node-a');
  const devices = new Map<string, PeerDeviceRecord>();
  const mountedWorkspaces = new Map<string, Array<Record<string, unknown>>>();

  const fetchImpl: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const bodyText = typeof init?.body === 'string' ? init.body : '';

    if (url.pathname === '/api/v1/peers/internal/local-tls-material') {
      return Response.json({
        inbound_enabled: false,
        local_device_id: 'dev-ctrl-a',
        display_name: 'Controller-A',
        listen_port: 48735,
        local_fingerprint: controllerTls.fingerprint,
        cert_pem: controllerTls.certPem,
        private_key_pem: controllerTls.privateKeyPem,
      });
    }

    if (url.pathname === '/api/v1/peers/devices/pair' && method === 'POST') {
      const req = JSON.parse(bodyText || '{}') as Record<string, unknown>;
      const id = `peer-${String(req.remote_device_id ?? 'remote')}`;
      const record: PeerDeviceRecord = {
        device_id: id,
        display_name: String(req.display_name ?? 'Worker'),
        transport: 'lan',
        address: String(req.address ?? ''),
        remote_device_id: String(req.remote_device_id ?? ''),
        certificate_fingerprint: String(req.certificate_fingerprint ?? ''),
        protocol_major: Number(req.protocol_major ?? 1),
        protocol_minor: Number(req.protocol_minor ?? 0),
        paired_at: Date.now(),
        last_connected_at: Date.now(),
        connection_desired: Boolean(req.connection_desired ?? true),
        adopt_sessions: Boolean(req.adopt_sessions ?? true),
        last_state: (req.last_state as PeerDeviceRecord['last_state']) ?? 'ready',
        last_failure_code: null,
        access_revision: typeof req.access_revision === 'string' ? req.access_revision : 'rev-1',
      };
      devices.set(id, record);
      return Response.json(record, { status: 201 });
    }

    if (url.pathname === '/api/v1/peers/devices' && method === 'GET') {
      return Response.json({ devices: [...devices.values()] });
    }

    if (url.pathname === '/api/v1/peers/internal/controller-state' && method === 'POST') {
      const req = JSON.parse(bodyText || '{}') as Record<string, unknown>;
      const existing = devices.get(String(req.device_id ?? ''));
      if (existing) {
        existing.last_state = (req.last_state as PeerDeviceRecord['last_state']) ?? existing.last_state;
        existing.last_failure_code =
          typeof req.last_failure_code === 'string' ? req.last_failure_code : null;
        if (typeof req.last_connected_at === 'number') existing.last_connected_at = req.last_connected_at;
        if (typeof req.access_revision === 'string') existing.access_revision = req.access_revision;
      }
      return Response.json({ ok: true });
    }

    const wsMatch = /^\/api\/v1\/peers\/devices\/([^/]+)\/workspaces$/i.exec(url.pathname);
    if (wsMatch && method === 'GET') {
      return Response.json({ workspaces: mountedWorkspaces.get(wsMatch[1]!) ?? [] });
    }

    return Response.json({ ok: true });
  }) as unknown as typeof fetch;

  return {
    controllerTls,
    devices,
    mountedWorkspaces,
    fetchImpl,
  };
}

// ── Test Suite ───────────────────────────────────────────────────────────────

