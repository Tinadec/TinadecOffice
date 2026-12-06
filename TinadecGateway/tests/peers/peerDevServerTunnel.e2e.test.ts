/** Same-port mTLS DevServer preview tunnel contracts. */
import { describe, expect, test } from 'bun:test';
import net from 'node:net';
import { Elysia } from 'elysia';
import { createWebAuthRuntime } from '../../src/webAuth.js';
import { PeerClientPool, type PeerDeviceRecord } from '../../src/peers/peerClientPool.js';
import type { PeerAccessPolicy, PeerControllerContext, PeerPolicyEvent } from '../../src/peers/peerPolicyGuard.js';
import { generateSelfSignedP256TlsMaterial, PeerProtocolError } from '../../src/peers/peerProtocol.js';
import { registerPeerRoutes } from '../../src/peers/peerProxyRoutes.js';
import { PeerTlsServer } from '../../src/peers/peerTlsServer.js';
import type { MappedDevServerLeaseDto } from '../../src/peers/peerDevServerProxy.js';
import { createControllerCoreHarness, createLocalHttpAndWsDevServer, createWorkerCoreHarness, waitForPortClosed, buildControllerGatewayApp } from './peerDevServerHarness.js';

describe('DevServer preview tunnel journey', () => {
  test('1. End-to-end HTTP + WebSocket HMR preview over shared mTLS port with ALPN tinadec-peer-devserver/1 & lease renewal', async () => {
    const devServer = createLocalHttpAndWsDevServer();
    const workerCore = createWorkerCoreHarness({ inboundEnabled: true, pairingCode: '517300' });
    const ctrlCore = createControllerCoreHarness();

    const workerTlsServer = new PeerTlsServer({
      coreUrl: workerCore.coreUrl,
      fetchImpl: workerCore.fetchImpl,
      bindHost: '127.0.0.1',
      listenPortOverride: 0,
    });
    const clientPool = new PeerClientPool({
      coreUrl: () => 'http://127.0.0.1:49731',
      fetchImpl: ctrlCore.fetchImpl,
    });
    const gatewayApp = buildControllerGatewayApp(workerTlsServer, clientPool, ctrlCore);

    try {
      const status = await workerTlsServer.start();
      expect(status.listening).toBe(true);
      const sharedTlsPort = status.actualListenPort!;
      expect(sharedTlsPort).toBeGreaterThan(0);

      // Pair Controller A -> Worker B over sharedTlsPort (ALPN tinadec-peer-http/1).
      const pairRes = await gatewayApp.handle(
        new Request('http://127.0.0.1:48730/api/v1/peers/devices/pair', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            address: `127.0.0.1:${sharedTlsPort}`,
            pairing_code: '517300',
            expected_fingerprint: workerCore.workerTls.fingerprint,
            display_name: 'Worker B',
          }),
        }),
      );
      expect(pairRes.status).toBe(201);
      const pairedDevice = (await pairRes.json()) as PeerDeviceRecord;

      // Request DevServer preview lease via Controller management route.
      const leaseRes = await gatewayApp.handle(
        new Request(
          `http://127.0.0.1:48730/api/v1/peers/devices/${pairedDevice.device_id}/devserver-lease`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ target_port: devServer.port }),
          },
        ),
      );
      expect(leaseRes.status).toBe(200);
      const mapped = (await leaseRes.json()) as MappedDevServerLeaseDto;
      expect(mapped.device_id).toBe(pairedDevice.device_id);
      expect(mapped.target_port).toBe(devServer.port);
      expect(mapped.local_port).toBeGreaterThan(1024);
      expect(mapped.local_port).not.toBe(devServer.port);
      expect(mapped.local_port).not.toBe(sharedTlsPort);
      expect(mapped.preview_url).toBe(`http://127.0.0.1:${mapped.local_port}`);
      expect(mapped.ttl_seconds).toBe(1800);
      expect(mapped.expires_at_ms).toBeGreaterThan(Date.now() + 1_700_000);

      // 1A. Real HTTP GET HTML + binary asset + POST JSON through mapped loopback port.
      const htmlRes = await fetch(`${mapped.preview_url}/index.html`);
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain('<h1>Vite Remote Preview</h1>');

      const postRes = await fetch(`${mapped.preview_url}/api/echo?tag=wave2`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ framework: 'vite', hmr: true }),
      });
      expect(postRes.status).toBe(200);
      const postJson = (await postRes.json()) as { mirrored: unknown; query: string };
      expect(postJson.mirrored).toEqual({ framework: 'vite', hmr: true });
      expect(postJson.query).toBe('wave2');

      const binRes = await fetch(`${mapped.preview_url}/assets/chunk.bin`);
      expect(binRes.status).toBe(200);
      const binBytes = new Uint8Array(await binRes.arrayBuffer());
      expect(binBytes.byteLength).toBe(4096);
      expect(binBytes[0]).toBe(0);
      expect(binBytes[1]).toBe(31);
      expect(binBytes[10]).toBe((10 * 31) & 0xff);

      // 1B. Real WebSocket HMR Upgrade + bidirectional text & binary frames over the same mapped port!
      const wsMessages: Array<string | Uint8Array> = [];
      let resolveNextMsg: (() => void) | null = null;
      const waitForMsgCount = async (count: number) => {
        const deadline = Date.now() + 3_000;
        while (wsMessages.length < count && Date.now() < deadline) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 30);
            resolveNextMsg = () => {
              clearTimeout(t);
              resolve();
            };
          });
        }
        expect(wsMessages.length).toBeGreaterThanOrEqual(count);
      };

      const ws = new WebSocket(`ws://127.0.0.1:${mapped.local_port}/__vite_hmr`);
      ws.binaryType = 'arraybuffer';
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error('WebSocket failed to open over ALPN DevServer tunnel'));
      });
      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          wsMessages.push(ev.data);
        } else {
          wsMessages.push(new Uint8Array(ev.data as ArrayBuffer));
        }
        resolveNextMsg?.();
      };

      // Server greeting frame
      await waitForMsgCount(1);
      expect(JSON.parse(wsMessages[0] as string)).toEqual({
        type: 'connected',
        path: '/__vite_hmr',
      });

      // Client -> Server -> Client text HMR frame
      ws.send(JSON.stringify({ event: 'vite:ping', seq: 42 }));
      await waitForMsgCount(2);
      expect(JSON.parse(wsMessages[1] as string)).toEqual({
        type: 'hmr-echo',
        payload: { event: 'vite:ping', seq: 42 },
      });

      // Server-initiated HMR push broadcast
      devServer.broadcastHmrUpdate('/src/App.vue');
      await waitForMsgCount(3);
      expect(JSON.parse(wsMessages[2] as string)).toMatchObject({
        type: 'update',
        updates: [{ path: '/src/App.vue' }],
      });

      // Binary WebSocket frame round-trip
      ws.send(new Uint8Array([0x00, 0x55, 0xaa, 0xff]));
      await waitForMsgCount(4);
      expect(Array.from(wsMessages[3] as Uint8Array)).toEqual([0xff, 0xaa, 0x55, 0x00]);

      // 1C. Control-plane proxy (`tinadec-peer-http/1`) continues working concurrently on the same port.
      const proxyRes = await gatewayApp.handle(
        new Request(
          `http://127.0.0.1:48730/api/v1/peers/${pairedDevice.device_id}/proxy/api/v1/projects`,
        ),
      );
      expect(proxyRes.status).toBe(200);
      expect(await proxyRes.json()).toEqual([
        { id: 'proj-vite-app', name: 'Vite Preview App', path: '/srv/vite-app' },
      ]);

      // 1D. In-place lease renewal preserves `lease_id` and `local_port` without interrupting WS!
      const renewRes = await gatewayApp.handle(
        new Request(
          `http://127.0.0.1:48730/api/v1/peers/devices/${pairedDevice.device_id}/devserver-lease`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ target_port: devServer.port, ttl_seconds: 3600 }),
          },
        ),
      );
      expect(renewRes.status).toBe(200);
      const renewed = (await renewRes.json()) as MappedDevServerLeaseDto;
      expect(renewed.lease_id).toBe(mapped.lease_id);
      expect(renewed.local_port).toBe(mapped.local_port);
      expect(renewed.expires_at_ms).toBeGreaterThan(mapped.expires_at_ms);

      // Existing WS is still open after renewal!
      ws.send(JSON.stringify({ event: 'after-renew' }));
      await waitForMsgCount(5);
      expect(JSON.parse(wsMessages[4] as string)).toEqual({
        type: 'hmr-echo',
        payload: { event: 'after-renew' },
      });

      const wsClosed = new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        ws.addEventListener('close', () => resolve(), { once: true });
      });
      ws.close();
      await wsClosed;
    } finally {
      await clientPool.stop();
      await workerTlsServer.stop();
      devServer.stop();
    }
  });

});
