/** Relay transport tests use real relay sockets and the same E2EE handshake. */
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
import { encodePeerFrame, generateSelfSignedP256TlsMaterial, PEER_ALPN_PROTOCOLS, PeerFrameConnection, PeerFrameDecoder, PeerProtocolError } from '../../src/peers/peerProtocol.js';
import { registerPeerRoutes } from '../../src/peers/peerProxyRoutes.js';
import { PeerTlsServer } from '../../src/peers/peerTlsServer.js';
import { BlindRelayTransport, type IPeerTransportChannel, type PeerTransportConnectOptions, type PeerTransportConnectedTunnel, type PeerTransportListenOptions, type PeerTransportListenerHandle, type PeerTransportStream, upgradeStreamToClientTls } from '../../src/peers/peerTransport.js';
import { createRelayControllerCoreHarness, createRelayWorkerCoreHarness } from './peerRelayHarness.js';
const RELAY_SCRIPT_PATH = resolve(import.meta.dir, '../../../scripts/peer-relay-server.mjs');

describe('Relay E2E transport', () => {
  test(
    '2. Pure-Relay E2EE mTLS + 4-step handshake + transparent HTTP/SSE/ALPN DevServer proxy + wire-tap proves ZERO plaintext exposure',
    async () => {
    const PAIRING_CODE = '739184';
    const REQUEST_CANARY = 'SUPER_SECRET_PLAINTEXT_PAYLOAD_ALPHA_90210';
    const REPLY_CANARY = 'SUPER_SECRET_WORKER_REPLY_BETA_77889';

    const relay = await startPeerRelayServer({
      port: 0,
      host: '127.0.0.1',
      recordWireTap: true,
    });

    // Start a tiny local DevServer on Worker side to verify ALPN `tinadec-peer-devserver/1` over Relay too
    const localDevServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('DEVSERVER_PREVIEW_OVER_BLIND_RELAY_OK');
    });
    await new Promise<void>((r) => localDevServer.listen(0, '127.0.0.1', r));
    const devServerPort = (localDevServer.address() as net.AddressInfo).port;

    const workerCore = createRelayWorkerCoreHarness({
      inboundEnabled: true,
      pairingCode: PAIRING_CODE,
      secretReplyCanary: REPLY_CANARY,
    });
    const ctrlCore = createRelayControllerCoreHarness();

    // Worker listens EXCLUSIVELY via Relay (`disableLanListen: true` -> zero LAN TCP port bound!)
    const workerServer = new PeerTlsServer({
      coreUrl: () => 'http://worker-core.internal',
      fetchImpl: workerCore.fetchImpl,
      relayTransport: new BlindRelayTransport({ relayUrl: relay.httpUrl }),
      disableLanListen: true,
      heartbeatIntervalMs: 5_000,
      heartbeatTimeoutMs: 15_000,
    });

    const controllerPool = new PeerClientPool({
      coreUrl: () => 'http://ctrl-core.internal',
      fetchImpl: ctrlCore.fetchImpl,
      relayTransport: new BlindRelayTransport({ relayUrl: relay.httpUrl }),
      heartbeatIntervalMs: 5_000,
      heartbeatTimeoutMs: 15_000,
    });

    const controllerGatewayApp = registerPeerRoutes(new Elysia(), {
      peerTlsServer: new PeerTlsServer({
        coreUrl: () => 'http://ctrl-core.internal',
        fetchImpl: ctrlCore.fetchImpl,
      }),
      peerClientPool: controllerPool,
      forwardHeaders: () => ({
        'x-request-id': crypto.randomUUID(),
        'x-tinadec-principal': 'dev@local',
      }),
      keepStreamOpen: () => undefined,
      webAuthRuntime: createWebAuthRuntime(),
      mode: 'local',
      trustProxy: 'false',
      proxyCoreJson: async (path, opts) => {
        const res = await ctrlCore.fetchImpl(`http://ctrl-core.internal${path}`, {
          method: opts?.method ?? 'GET',
          headers: opts?.headers,
          body: opts?.body ? JSON.stringify(opts.body) : undefined,
        });
        return {
          status: res.status,
          data: await res.json(),
          headers: res.headers,
        };
      },
    });

    try {
      const workerStatus = await workerServer.start();
      expect(workerStatus.enabled).toBe(true);
      expect(workerStatus.listening).toBe(true);
      expect(workerStatus.actualListenPort).toBeNull(); // Proves NO direct LAN TCP port exists!
      expect(workerStatus.relayConnected).toBe(true);
      expect(workerStatus.relayDeviceId).toBe(workerCore.localDeviceId);

      // Worker publishes short-lived pairing code to Relay rendezvous
      const rvPublished = await workerServer.publishRelayRendezvous(PAIRING_CODE, 120);
      expect(rvPublished.relay_device_id).toBe(workerCore.localDeviceId);

      // Step A: Probe Worker over Relay without consuming the pairing code
      const probeRes = await controllerGatewayApp.handle(
        new Request('http://127.0.0.1/api/v1/peers/devices/probe', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ address: `relay:${workerCore.localDeviceId}` }),
        }),
      );
      expect(probeRes.status).toBe(200);
      const probeDto = (await probeRes.json()) as {
        reachable: boolean;
        remote_device_id: string;
        certificate_fingerprint: string;
      };
      expect(probeDto.reachable).toBe(true);
      expect(probeDto.remote_device_id).toBe(workerCore.localDeviceId);
      expect(probeDto.certificate_fingerprint).toBe(workerCore.fingerprint);

      // Step B: Pair via Relay short-code rendezvous (`relay:rendezvous:<code`>)
      const pairRes = await controllerGatewayApp.handle(
        new Request('http://127.0.0.1/api/v1/peers/devices/pair', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            address: `relay:rendezvous:${PAIRING_CODE}`,
            pairing_code: PAIRING_CODE,
            expected_fingerprint: workerCore.fingerprint,
            display_name: 'Cloud Relay Worker',
          }),
        }),
      );
      expect(pairRes.status).toBe(201);
      const pairedDevice = (await pairRes.json()) as PeerDeviceRecord;
      expect(pairedDevice.transport).toBe('relay');
      expect(pairedDevice.address).toContain(workerCore.localDeviceId);
      expect(pairedDevice.last_state).toBe('ready');
      expect(workerCore.verifyCalls[0]?.transport).toBe('relay');

      // Step C: Transparent HTTP GET & POST over the E2EE Relay mTLS tunnel
      const projRes = await controllerGatewayApp.handle(
        new Request(
          `http://127.0.0.1/api/v1/peers/${pairedDevice.device_id}/proxy/api/v1/projects`,
        ),
      );
      expect(projRes.status).toBe(200);
      const projects = (await projRes.json()) as Array<{ id: string }>;
      expect(projects[0]?.id).toBe('proj-relay-1');

      // Verify Gateway BFF tool aliases (`/api/v1/code/tools/ls/execute`, `/api/v1/code/tools`, `/api/v1/tool-runtime/health`)
      // rewrite to canonical Core paths (`/api/v1/tools/ls/execute`, `/api/v1/tools`, `/api/v1/tool-layer-readiness`)
      const lsExecRes = await controllerGatewayApp.handle(
        new Request(
          `http://127.0.0.1/api/v1/peers/${pairedDevice.device_id}/proxy/api/v1/code/tools/ls/execute`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ arguments: { path: '.' } }),
          },
        ),
      );
      expect(lsExecRes.status).toBe(200);
      expect(await lsExecRes.json()).toEqual({
        status: 'completed',
        tool_id: 'ls',
        rewritten_path: '/api/v1/tools/ls/execute',
      });

      const codeToolsRes = await controllerGatewayApp.handle(
        new Request(
          `http://127.0.0.1/api/v1/peers/${pairedDevice.device_id}/proxy/api/v1/code/tools`,
        ),
      );
      expect(codeToolsRes.status).toBe(200);

      const trHealthRes = await controllerGatewayApp.handle(
        new Request(
          `http://127.0.0.1/api/v1/peers/${pairedDevice.device_id}/proxy/api/v1/tool-runtime/health`,
        ),
      );
      expect(trHealthRes.status).toBe(200);

      const msgRes = await controllerGatewayApp.handle(
        new Request(
          `http://127.0.0.1/api/v1/peers/${pairedDevice.device_id}/proxy/api/v1/sessions/sess-relay/messages`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              content: REQUEST_CANARY,
              client_request_id: 'req-relay-001',
            }),
          },
        ),
      );
      expect(msgRes.status).toBe(201);
      const msgBody = (await msgRes.json()) as {
        echoed_content: string;
        secret_worker_reply: string;
        controller_id: string;
      };
      expect(msgBody.echoed_content).toBe(REQUEST_CANARY);
      expect(msgBody.secret_worker_reply).toBe(REPLY_CANARY);
      expect(msgBody.controller_id).toBe(ctrlCore.localDeviceId);

      // Step D: ALPN `tinadec-peer-devserver/1` preview lease over BlindRelayTransport!
      const lease = await controllerPool.requestDevServerLease(pairedDevice.device_id, {
        target_port: devServerPort,
      });
      const previewRes = await fetch(lease.preview_url);
      expect(previewRes.status).toBe(200);
      expect(await previewRes.text()).toBe('DEVSERVER_PREVIEW_OVER_BLIND_RELAY_OK');
      await controllerPool.releaseDevServerLease(pairedDevice.device_id, lease.lease_id);

      // Step E: Disconnect and reconnect using persistent `grant` (pairing code already burned!)
      await controllerPool.disconnectDevice(pairedDevice.device_id);
      expect(controllerPool.getLiveState(pairedDevice.device_id)?.state).toBe('disconnected');

      const reconnected = await controllerPool.connectDevice(pairedDevice.device_id);
      expect(reconnected.last_state).toBe('ready');

      // Step F: Open SSE stream over Relay & verify < 1000ms instant teardown on grant revocation
      const sseAbort = new AbortController();
      const sseRes = await controllerGatewayApp.handle(
        new Request(
          `http://127.0.0.1/api/v1/peers/${pairedDevice.device_id}/proxy/api/v1/events?after_seq=41`,
          { signal: sseAbort.signal },
        ),
      );
      expect(sseRes.status).toBe(200);
      const sseReader = sseRes.body!.getReader();
      const firstChunk = await sseReader.read();
      expect(new TextDecoder().decode(firstChunk.value)).toContain(REPLY_CANARY);

      // Inspect Relay wire-tap BEFORE revocation: 100% TLS ciphertext, ZERO plaintext leakage!
      const captured = relay.getCapturedFrames();
      expect(captured.length).toBeGreaterThan(6);
      expect(captured.every((f) => f.opcode === 0x02)).toBe(true);
      expect(captured.some((f) => f.direction === 'initiator->acceptor')).toBe(true);
      expect(captured.some((f) => f.direction === 'acceptor->initiator')).toBe(true);

      // First relayed frame from initiator MUST start with TLS Handshake ContentType 0x16 (22) and Legacy Version 0x03
      const firstInitiatorFrame = captured.find((f) => f.direction === 'initiator->acceptor')!;
      expect(firstInitiatorFrame.payload[0]).toBe(0x16);
      expect(firstInitiatorFrame.payload[1]).toBe(0x03);

      // Concatenate EVERY byte the Relay ever touched in both directions and scan for forbidden plaintext
      const rawRelayBytesUtf8 = Buffer.concat(captured.map((f) => f.payload)).toString('utf8');
      const rawRelayBytesLatin1 = Buffer.concat(captured.map((f) => f.payload)).toString('latin1');
      for (const forbiddenPlaintext of [
        REQUEST_CANARY,
        REPLY_CANARY,
        PAIRING_CODE,
        'DEVSERVER_PREVIEW_OVER_BLIND_RELAY_OK',
        'peer.hello',
        'peer.hello-ack',
        'peer.ready',
        'http.req',
        'x-tinadec-peer-controller-id',
      ]) {
        expect(rawRelayBytesUtf8.includes(forbiddenPlaintext)).toBe(false);
        expect(rawRelayBytesLatin1.includes(forbiddenPlaintext)).toBe(false);
      }

      // Trigger instant revocation on Worker and assert SSE stream terminates in < 500ms
      const t0 = performance.now();
      workerCore.revokeController(ctrlCore.localDeviceId, 'relay');
      while (true) {
        const next = await sseReader.read();
        if (next.done) break;
      }
      expect(performance.now() - t0).toBeLessThan(500);
    } finally {
      await controllerPool.stop();
      await workerServer.stop();
      localDevServer.close();
      await relay.close();
    }
    },
    25_000,
  );
});
