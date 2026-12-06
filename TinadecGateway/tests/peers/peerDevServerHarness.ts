/**
 * Wave 2 Same-Port TLS ALPN (`tinadec-peer-devserver/1`) DevServer Preview Tunnel Tests
 * (Spec §5.1, §5.3, §6.1, §8 Gate #10):
 *
 * 1. Real local HTTP + WebSocket HMR DevServer mapped over the shared `PeerTlsServer` port
 *    via `ALPN = 'tinadec-peer-devserver/1'` onto `127.0.0.1:<localMappedPort>`, verifying
 *    concurrent HTTP GET/POST, binary responses, WebSocket HMR text/binary bidirectional
 *    streaming, and in-place lease renewal alongside `tinadec-peer-http/1` control traffic.
 * 2. Hard SSRF & privilege blocklist: non-loopback `target_host` (`192.168.*`, `10.*`,
 *    `172.16.*`, `169.254.169.254`, `0.0.0.0`, external domain), management ports (`48730`,
 *    `48731`, `48732`, `48735..48755`, dynamic Worker ports), privileged ports (`< 1024`),
 *    unreachable ports, direct non-tunnel HTTP requests, and `observer` role all rejected.
 * 3. Zero-trust ALPN wire verification: forged client X.509 DER certificate, forged server
 *    certificate, tampered ticket, wrong controller_device_id, or `observer` downgrade on
 *    raw `tinadec-peer-devserver/1` connections immediately rejected & destroyed.
 * 4. Sub-second (`< 1s`) port & socket cleanup on lease TTL expiry, explicit `DELETE` close,
 *    Worker grant revocation (`kickController`), and Controller `disconnectDevice`.
 */

import { describe, expect, test } from 'bun:test';
import net from 'node:net';
import tls from 'node:tls';
import { Elysia } from 'elysia';
import { createWebAuthRuntime } from '../../src/webAuth.js';
import { PeerClientPool, type PeerDeviceRecord } from '../../src/peers/peerClientPool.js';
import {
  DevServerFramedStream,
  type MappedDevServerLeaseDto,
  openClientDevServerAlpnStream,
  type WorkerDevServerLeaseDto,
} from '../../src/peers/peerDevServerTunnel.js';
import type { PeerAccessPolicy, PeerPolicyEvent } from '../../src/peers/peerPolicyGuard.js';
import {
  generateSelfSignedP256TlsMaterial,
  PEER_ALPN_DEVSERVER,
  PeerProtocolError,
   type PeerRole,
} from '../../src/peers/peerProtocol.js';
import { registerPeerRoutes } from '../../src/peers/peerProxyRoutes.js';
import { PeerTlsServer } from '../../src/peers/peerTlsServer.js';

// ── Test Harnesses ────────────────────────────────────────────────────────────

interface HarnessGrant {
  controllerDeviceId: string;
  displayName: string;
  fingerprint: string;
  policy: PeerAccessPolicy;
}

export function createWorkerCoreHarness(options?: {
  inboundEnabled?: boolean;
  pairingCode?: string;
  corePort?: number;
}) {
  const workerTls = generateSelfSignedP256TlsMaterial('worker-dev-host-b');
  let inboundEnabled = options?.inboundEnabled ?? true;
  let listenPort = 0;
  let displayName = 'Worker-Dev-B';
  const localDeviceId = 'dev-worker-b';
  let activePairingCode: { code: string; remaining: number; expiresAt: number } | null =
    options?.pairingCode
      ? { code: options.pairingCode, remaining: 5, expiresAt: Date.now() + 300_000 }
      : { code: '842917', remaining: 5, expiresAt: Date.now() + 300_000 };

  const grants = new Map<string, HarnessGrant>();
  const policyStreamControllers = new Set<ReadableStreamDefaultController<Uint8Array>>();
  let policySeq = 1;
  const encoder = new TextEncoder();
  const coreOrigin = `http://127.0.0.1:${options?.corePort ?? 49831}`;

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
    let bodyText = '';
    if (typeof init?.body === 'string') {
      bodyText = init.body;
    } else if (init?.body instanceof Uint8Array || Buffer.isBuffer(init?.body)) {
      bodyText = Buffer.from(init.body).toString('utf8');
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
          { code: 'inbound_disabled', detail: 'Inbound peer connections disabled.' },
          { status: 403 },
        );
      }
      const mode = String(req.pairing_mode ?? '');
      const ctrlId = String(req.controller_device_id ?? '');
      const ctrlName = String(req.display_name ?? ctrlId);
      const remoteFp = String(req.remote_fingerprint ?? '').toLowerCase();

      if (mode === 'code') {
        if (!activePairingCode || String(req.pairing_code ?? '') !== activePairingCode.code) {
          return Response.json(
            { code: 'pairing_code_rejected', detail: 'Invalid pairing code.' },
            { status: 403 },
          );
        }
        activePairingCode = null;
        const policy: PeerAccessPolicy = {
          controller_device_id: ctrlId,
          role: 'operator',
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
          return Response.json(
            { code: 'unauthorized', detail: 'Grant revoked or unknown controller.' },
            { status: 401 },
          );
        }
        if (grant.fingerprint !== remoteFp) {
          return Response.json(
            {
              code: 'fingerprint_mismatch',
              detail: 'Client TLS certificate does not match pinned grant fingerprint.',
            },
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

      return Response.json({ code: 'handshake_failed', detail: 'Unsupported mode.' }, { status: 400 });
    }

    if (url.pathname === '/api/v1/peers/inbound') {
      if (method === 'PUT') {
        const patch = JSON.parse(bodyText || '{}') as Record<string, unknown>;
        if (typeof patch.enabled === 'boolean') inboundEnabled = patch.enabled;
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
      return Response.json([{ id: 'proj-vite-app', name: 'Vite Preview App', path: '/srv/vite-app' }]);
    }

    return Response.json({ code: 'not_found', detail: `Unhandled ${method} ${url.pathname}` }, { status: 404 });
  }) as unknown as typeof fetch;

  return {
    coreUrl: () => coreOrigin,
    workerTls,
    localDeviceId,
    grants,
    fetchImpl,
    setControllerRole(controllerId: string, role: PeerRole) {
      const grant = grants.get(controllerId);
      if (!grant) throw new Error(`Unknown grant ${controllerId}`);
      grant.policy = {
        ...grant.policy,
        role,
        revision: `rev-${policySeq++}`,
      };
      emitPolicyEvent({
        type: 'policy_updated',
        controller_device_id: controllerId,
        revision: grant.policy.revision,
        policy: grant.policy,
      });
    },
    revokeControllerGrant(controllerId: string) {
      grants.delete(controllerId);
      emitPolicyEvent({
        type: 'grant_revoked',
        controller_device_id: controllerId,
      });
    },
  };
}

export function createControllerCoreHarness() {
  const controllerTls = generateSelfSignedP256TlsMaterial('controller-dev-host-a');
  const controllerDeviceId = 'dev-ctrl-a';
  const devices = new Map<string, PeerDeviceRecord>();
  const shadowSessions = new Map<string, Array<Record<string, unknown>>>();

  const fetchImpl: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
    );
    const method = (init?.method ?? 'GET').toUpperCase();
    const bodyText = typeof init?.body === 'string' ? init.body : '';

    if (url.pathname === '/api/v1/peers/internal/local-tls-material') {
      return Response.json({
        inbound_enabled: false,
        local_device_id: controllerDeviceId,
        display_name: 'Controller-A',
        listen_port: 48735,
        local_fingerprint: controllerTls.fingerprint,
        cert_pem: controllerTls.certPem,
        private_key_pem: controllerTls.privateKeyPem,
      });
    }

    if (url.pathname === '/api/v1/peers/devices/pair' && method === 'POST') {
      const req = JSON.parse(bodyText || '{}') as Record<string, unknown>;
      const remoteId = String(req.remote_device_id ?? 'remote');
      const record: PeerDeviceRecord = {
        device_id: `peer-${remoteId}`,
        display_name: String(req.display_name ?? remoteId),
        transport: 'lan',
        address: String(req.address ?? ''),
        remote_device_id: remoteId,
        certificate_fingerprint: String(req.certificate_fingerprint ?? ''),
        protocol_major: Number(req.protocol_major ?? 1),
        protocol_minor: Number(req.protocol_minor ?? 0),
        paired_at: Date.now(),
        last_connected_at: Date.now(),
        connection_desired: req.connection_desired !== false,
        adopt_sessions: req.adopt_sessions !== false,
        last_state: 'ready',
        last_failure_code: null,
        access_revision: typeof req.access_revision === 'string' ? req.access_revision : 'rev-1',
      };
      devices.set(record.device_id, record);
      return Response.json(record, { status: 201 });
    }

    if (url.pathname === '/api/v1/peers/devices' && method === 'GET') {
      return Response.json({ devices: [...devices.values()] });
    }

    if (url.pathname === '/api/v1/peers/internal/controller-state' && method === 'POST') {
      const req = JSON.parse(bodyText || '{}') as Record<string, unknown>;
      const dev = devices.get(String(req.device_id ?? ''));
      if (dev) {
        if (typeof req.last_state === 'string') {
          dev.last_state = req.last_state as PeerDeviceRecord['last_state'];
        }
        dev.last_failure_code =
          typeof req.last_failure_code === 'string' ? req.last_failure_code : null;
      }
      return Response.json({ ok: true });
    }

    const shadowSyncMatch = /^\/api\/v1\/peers\/devices\/([^/]+)\/shadow\/sync$/i.exec(url.pathname);
    if (shadowSyncMatch && method === 'POST') {
      const devId = decodeURIComponent(shadowSyncMatch[1]!);
      const req = JSON.parse(bodyText || '{}') as { sessions?: Array<Record<string, unknown>> };
      shadowSessions.set(devId, req.sessions ?? []);
      return Response.json({ synced: true, count: (req.sessions ?? []).length });
    }

    const shadowListMatch = /^\/api\/v1\/peers\/devices\/([^/]+)\/shadow\/sessions$/i.exec(url.pathname);
    if (shadowListMatch && method === 'GET') {
      const devId = decodeURIComponent(shadowListMatch[1]!);
      const pid = url.searchParams.get('project_id');
      const rows = (shadowSessions.get(devId) ?? []).filter(
        (s) => !pid || s.remote_project_id === pid,
      );
      return Response.json({ sessions: rows });
    }

    return Response.json({ ok: true });
  }) as unknown as typeof fetch;

  return {
    controllerTls,
    controllerDeviceId,
    devices,
    fetchImpl,
  };
}

export function buildControllerGatewayApp(
  workerTlsServer: PeerTlsServer,
  clientPool: PeerClientPool,
  ctrlCore: ReturnType<typeof createControllerCoreHarness>,
) {
  const app = new Elysia();
  registerPeerRoutes(app, {
    peerTlsServer: workerTlsServer,
    peerClientPool: clientPool,
    forwardHeaders: () => ({
      'x-request-id': crypto.randomUUID(),
      'x-tinadec-principal': 'dev@local',
    }),
    keepStreamOpen: () => undefined,
    webAuthRuntime: createWebAuthRuntime(),
    mode: 'local',
    trustProxy: 'false',
    proxyCoreJson: async (path, opts) => {
      const res = await ctrlCore.fetchImpl(`http://127.0.0.1:48731${path}`, {
        method: opts?.method ?? 'GET',
        headers: {
          ...(opts?.headers ?? {}),
          ...(opts?.body ? { 'content-type': 'application/json' } : {}),
        },
        body: opts?.body ? JSON.stringify(opts.body) : undefined,
        signal: opts?.signal,
      });
      const data = await res.json().catch(() => null);
      return { status: res.status, data, headers: res.headers };
    },
  });
  return app;
}

export function createLocalHttpAndWsDevServer() {
  const connectedHmrSockets = new Set<import('bun').ServerWebSocket<{ path: string }>>();

  const server = Bun.serve<{ path: string }>({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
        const ok = srv.upgrade(req, { data: { path: url.pathname } });
        if (ok) return undefined as unknown as Response;
        return new Response('WebSocket upgrade failed', { status: 400 });
      }

      if (url.pathname === '/index.html' && req.method === 'GET') {
        return new Response('<!doctype html><html><body><h1>Vite Remote Preview</h1></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }

      if (url.pathname === '/api/echo' && req.method === 'POST') {
        const body = await req.json();
        return Response.json({
          mirrored: body,
          query: url.searchParams.get('tag'),
          host_header: req.headers.get('host'),
        });
      }

      if (url.pathname === '/assets/chunk.bin' && req.method === 'GET') {
        const bytes = new Uint8Array(4096);
        for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 0xff;
        return new Response(bytes, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        });
      }

      return new Response('Not Found', { status: 404 });
    },
    websocket: {
      open(ws) {
        connectedHmrSockets.add(ws);
        ws.send(JSON.stringify({ type: 'connected', path: ws.data.path }));
      },
      message(ws, message) {
        if (typeof message === 'string') {
          const parsed = JSON.parse(message) as Record<string, unknown>;
          ws.send(JSON.stringify({ type: 'hmr-echo', payload: parsed }));
        } else {
          const view = message instanceof Uint8Array ? message : new Uint8Array(message);
          const inverted = new Uint8Array(view.length);
          for (let i = 0; i < view.length; i++) inverted[i] = view[i]! ^ 0xff;
          ws.send(inverted);
        }
      },
      close(ws) {
        connectedHmrSockets.delete(ws);
      },
    },
  });

  return {
    port: server.port!,
    broadcastHmrUpdate(file: string) {
      const msg = JSON.stringify({ type: 'update', updates: [{ path: file, timestamp: Date.now() }] });
      for (const ws of connectedHmrSockets) {
        ws.send(msg);
      }
    },
    stop() {
      for (const ws of connectedHmrSockets) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      connectedHmrSockets.clear();
      server.stop(true);
    },
  };
}

export async function isTcpPortAcceptingConnections(port: number, host = '127.0.0.1'): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const sock = net.connect({ host, port });
    const timer = setTimeout(() => {
      sock.destroy();
      resolve(false);
    }, 150);
    sock.once('connect', () => {
      clearTimeout(timer);
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => {
      clearTimeout(timer);
      sock.destroy();
      resolve(false);
    });
  });
}

export async function waitForPortClosed(port: number, maxWaitMs = 950): Promise<number> {
  const startedAt = performance.now();
  while (performance.now() - startedAt < maxWaitMs) {
    const open = await isTcpPortAcceptingConnections(port);
    if (!open) {
      return performance.now() - startedAt;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  const stillOpen = await isTcpPortAcceptingConnections(port);
  if (stillOpen) {
    throw new Error(`Mapped port 127.0.0.1:${port} was still accepting TCP connections after ${maxWaitMs}ms!`);
  }
  return performance.now() - startedAt;
}

// ── Test Suite ────────────────────────────────────────────────────────────────

