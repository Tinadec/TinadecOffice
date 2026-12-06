/** Peer proxy integration tests exercise the user-visible HTTP/SSE/WS journey. */
import { describe, expect, test } from 'bun:test';
import { Elysia } from 'elysia';
import { createWebAuthRuntime } from '../../src/webAuth.js';
import type { WsTerminalClient, WsTerminalSession } from '../../src/wsTerminalProxy.js';
import { PeerClientPool, type PeerDeviceRecord } from '../../src/peers/peerClientPool.js';
import { performClientHandshake, performServerHandshake } from '../../src/peers/peerHandshake.js';
import { encodePeerFrame, generateSelfSignedP256TlsMaterial, PeerFrameConnection, PeerFrameDecoder, PeerProtocolError } from '../../src/peers/peerProtocol.js';
import { registerPeerRoutes } from '../../src/peers/peerProxyRoutes.js';
import { PeerTlsServer } from '../../src/peers/peerTlsServer.js';
import { createControllerCoreHarness, createWorkerCoreHarness } from './peerTransportHarness.js';

describe('Peer transparent proxy integration', () => {
  test('6. End-to-end transparent proxy (probe -> pair -> HTTP/JSON -> SSE after_seq -> WS terminal) & <100ms policy revocation kick', async () => {
    const workerCore = createWorkerCoreHarness({
      inboundEnabled: true,
      pairingCode: '776655',
      role: 'owner',
    });

    // Deterministic fake interactive shell on Worker so WS terminal test is fast & OS-independent
    const createFakeWorkerShell = ({ ws }: { ws: WsTerminalClient }): WsTerminalSession => {
      ws.send(JSON.stringify({ type: 'ready', mode: 'interactive', shell: 'mock-sh', cwd: '/srv/alpha' }));
      return {
        onMessage(raw) {
          const text = typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
          const parsed = JSON.parse(text) as { type?: string; data?: string };
          if (parsed.type === 'input') {
            ws.send(JSON.stringify({ type: 'data', data: `ECHO:${parsed.data}` }));
          }
        },
        close() {
          ws.send(JSON.stringify({ type: 'exit', code: 0 }));
        },
      };
    };

    const workerTlsServer = new PeerTlsServer({
      coreUrl: () => 'http://worker-core.local',
      fetchImpl: workerCore.fetchImpl,
      hostControlToken: () => 'worker-secret-host-token',
      bindHost: '127.0.0.1',
      listenPortOverride: 0,
      createInteractiveShell: createFakeWorkerShell as never,
    });

    const ctrlCore = createControllerCoreHarness();
    const ctrlPool = new PeerClientPool({
      coreUrl: () => 'http://ctrl-core.local',
      fetchImpl: ctrlCore.fetchImpl,
      reconnectBaseDelayMs: 5_000,
    });

    // Spin up a real Elysia Controller Gateway to exercise HTTP, SSE, and real WebSocket `/ws/peers/:id/terminal`!
    const webAuthRuntime = createWebAuthRuntime();
    const ctrlApp = new Elysia();
    registerPeerRoutes(ctrlApp, {
      peerTlsServer: workerTlsServer, // unused for outbound controller calls
      peerClientPool: ctrlPool,
      forwardHeaders: () => ({ 'x-request-id': 'req-test', 'x-tinadec-principal': 'dev@local' }),
      keepStreamOpen: () => {},
      webAuthRuntime,
      mode: 'local',
      trustProxy: 'false',
      proxyCoreJson: async (path, opts) => {
        const res = await ctrlCore.fetchImpl(`http://ctrl-core.local${path}`, {
          method: opts?.method ?? 'GET',
          headers: opts?.headers,
          body:
            typeof opts?.body === 'string'
              ? opts.body
              : opts?.body
                ? JSON.stringify(opts.body)
                : undefined,
          signal: opts?.signal,
        });
        const data = await res.json().catch(() => null);
        return { status: res.status, data, headers: res.headers };
      },
    });
    ctrlApp.listen({ port: 0, hostname: '127.0.0.1' });
    const gwPort = ctrlApp.server!.port!;
    const gwBase = `http://127.0.0.1:${gwPort}`;

    try {
      const workerStatus = await workerTlsServer.start();
      const workerAddress = `127.0.0.1:${workerStatus.actualListenPort}`;

      // Step 1: Probe via management API (does NOT consume pairing code!)
      const probeRes = await fetch(`${gwBase}/api/v1/peers/devices/probe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address: workerAddress }),
      });
      expect(probeRes.status).toBe(200);
      const probeJson = (await probeRes.json()) as Record<string, unknown>;
      expect(probeJson.reachable).toBe(true);
      expect(probeJson.certificate_fingerprint).toBe(workerCore.workerTls.fingerprint);
      expect(probeJson.remote_device_id).toBe('dev-worker-b');

      // Step 2: Pair via management API using probed fingerprint + pairing code
      const pairRes = await fetch(`${gwBase}/api/v1/peers/devices/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          address: workerAddress,
          pairing_code: '776655',
          expected_fingerprint: String(probeJson.certificate_fingerprint),
          display_name: 'Office Worker B',
        }),
      });
      expect(pairRes.status).toBe(201);
      const pairedDevice = (await pairRes.json()) as PeerDeviceRecord;
      const deviceId = pairedDevice.device_id;
      expect(pairedDevice.last_state).toBe('ready');

      // Step 3: Fetch remote workspaces via management route
      const wsRes = await fetch(`${gwBase}/api/v1/peers/devices/${deviceId}/workspaces`);
      expect(wsRes.status).toBe(200);
      const wsJson = (await wsRes.json()) as { workspaces: Array<{ remote_project_id: string }> };
      expect(wsJson.workspaces.map((w) => w.remote_project_id)).toEqual(['proj-alpha', 'proj-secret']);

      // Step 4: Transparent HTTP POST proxy + verify forged header stripped & audit headers injected!
      const msgRes = await fetch(
        `${gwBase}/api/v1/peers/${deviceId}/proxy/api/v1/sessions/sess-local-alpha/messages?trace=1`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-tinadec-host-control': 'evil-client-header',
          },
          body: JSON.stringify({ content: 'cross-device prompt', client_request_id: 'req-uuid-1' }),
        },
      );
      expect(msgRes.status).toBe(201);
      const msgBody = (await msgRes.json()) as Record<string, unknown>;
      expect(msgBody.content).toBe('cross-device prompt');
      expect(msgBody.controller_id).toBe('dev-ctrl-a');

      const lastCoreReq = workerCore.capturedCoreRequests.at(-1)!;
      expect(lastCoreReq.query).toBe('?trace=1');
      expect(lastCoreReq.headers['x-tinadec-host-control']).toBe('worker-secret-host-token');
      expect(lastCoreReq.headers['x-tinadec-peer-controller-id']).toBe('dev-ctrl-a');
      expect(lastCoreReq.headers['x-tinadec-peer-controller-name']).toBe('Controller-A');
      expect(lastCoreReq.headers['x-tinadec-peer-role']).toBe('owner');

      // Step 5: Remote peer attempting to call Worker's `/api/v1/peers/inbound` over proxy -> 403 policy_denied
      const selfSecRes = await fetch(`${gwBase}/api/v1/peers/${deviceId}/proxy/api/v1/peers/inbound`);
      expect(selfSecRes.status).toBe(403);
      expect(((await selfSecRes.json()) as { code: string }).code).toBe('policy_denied');

      // Step 6: Transparent WebSocket terminal bridge `/ws/peers/:deviceId/terminal`
      const wsFrames: Array<Record<string, unknown>> = [];
      const wsClosedPromise = new Promise<{ code: number }>((resolve) => {
        const termWs = new WebSocket(`ws://127.0.0.1:${gwPort}/ws/peers/${deviceId}/terminal?shell=pwsh`);
        termWs.onmessage = (ev) => {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          wsFrames.push(msg);
          if (msg.type === 'ready') {
            termWs.send(JSON.stringify({ type: 'input', data: 'whoami' }));
          }
        };
        termWs.onclose = (ev) => resolve({ code: ev.code });
      });

      // Wait until terminal echoed back over the mTLS tunnel
      const echoDeadline = Date.now() + 3_000;
      while (Date.now() < echoDeadline && !wsFrames.some((f) => f.type === 'data')) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(wsFrames).toContainEqual({
        type: 'ready',
        mode: 'interactive',
        shell: 'mock-sh',
        cwd: '/srv/alpha',
      });
      expect(wsFrames).toContainEqual({
        type: 'data',
        data: 'ECHO:whoami',
      });

      // Step 7: Open live SSE stream with `Last-Event-ID` / `after_seq`, read live events,
      // then trigger Core policy revocation via `/api/v1/peers/internal/policy-events` SSE and
      // verify < 100ms hard teardown of BOTH the SSE stream AND the WS terminal AND the mTLS socket!
      const sseRes = await fetch(
        `${gwBase}/api/v1/peers/${deviceId}/proxy/api/v1/events?after_seq=10`,
        {
          headers: { accept: 'text/event-stream', 'last-event-id': '10' },
        },
      );
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

      const sseReader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      const firstChunk = await sseReader.read();
      expect(firstChunk.done).toBe(false);
      expect(decoder.decode(firstChunk.value)).toContain('"resumed_from":"10"');

      // Push another live SSE event from Worker Core across mTLS tunnel
      workerCore.emitWorkerSseEvent(12, 'approval.requested', { approval_id: 'app-99' });
      const secondChunk = await sseReader.read();
      expect(decoder.decode(secondChunk.value)).toContain('app-99');

      // Now revoke grant on Worker Core -> broadcasts over `/api/v1/peers/internal/policy-events` SSE!
      const kickStart = performance.now();
      workerCore.revokeGrant('dev-ctrl-a');

      // Both the SSE stream and WebSocket terminal MUST terminate in < 100ms!
      await Promise.all([
        sseReader.read().catch(() => ({ done: true, value: undefined })),
        wsClosedPromise,
      ]);
      const kickElapsedMs = performance.now() - kickStart;
      expect(kickElapsedMs).toBeLessThan(100);
      expect(workerTlsServer.activeSessionCount).toBe(0);
    } finally {
      try {
        ctrlApp.server?.stop(true);
      } catch {
        // ignore
      }
      await ctrlPool.stop();
      await workerTlsServer.stop();
    }
  });

  test('7. Full Gateway app route precedence: GET/HEAD /api/v1/peers/:deviceId/proxy/* is never shadowed by webServerPlugin /* catch-all', async () => {
    const { app } = await import('../../src/index.js');
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      if (u.pathname === '/api/v1/peers/devices') {
        return Response.json({ devices: [] });
      }
      return Response.json({});
    }) as unknown as typeof fetch;

    try {
      const getProjectsRes = await app.handle(
        new Request('http://127.0.0.1/api/v1/peers/nonexistent/proxy/api/v1/projects'),
      );
      expect(getProjectsRes.status).toBe(503);
      const getProjectsBody = (await getProjectsRes.json()) as { code: string };
      expect(getProjectsBody.code).toBe('device_offline');

      const getEventsRes = await app.handle(
        new Request('http://127.0.0.1/api/v1/peers/nonexistent/proxy/api/v1/events?after_seq=0', {
          headers: { accept: 'text/event-stream' },
        }),
      );
      expect(getEventsRes.status).toBe(503);
      expect(((await getEventsRes.json()) as { code: string }).code).toBe('device_offline');

      const headProjectsRes = await app.handle(
        new Request('http://127.0.0.1/api/v1/peers/nonexistent/proxy/api/v1/projects', {
          method: 'HEAD',
        }),
      );
      expect(headProjectsRes.status).toBe(503);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
