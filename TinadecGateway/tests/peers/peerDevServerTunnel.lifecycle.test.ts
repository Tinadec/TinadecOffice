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
import { createControllerCoreHarness, createLocalHttpAndWsDevServer, createWorkerCoreHarness, waitForPortClosed, isTcpPortAcceptingConnections, buildControllerGatewayApp } from './peerDevServerHarness.js';

describe('DevServer tunnel lifecycle', () => {
  test('4. Sub-second (< 1s) port & active socket teardown on TTL expiry, explicit DELETE, Worker grant revoke, and disconnectDevice', { timeout: 20_000 }, async () => {
    const devServer = createLocalHttpAndWsDevServer();
    const workerCore = createWorkerCoreHarness({ inboundEnabled: true, pairingCode: '776655' });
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
      const paired = await clientPool.pairWithPeer({
        address: `127.0.0.1:${status.actualListenPort!}`,
        pairing_code: '776655',
        expected_fingerprint: workerCore.workerTls.fingerprint,
      });

      // ── 4A. Lease TTL expiry closes mapped port in < 1s ─────────────────────
      const shortLease = await clientPool.requestDevServerLease(paired.device_id, {
        target_port: devServer.port,
        ttl_ms: 350,
      });
      const okBeforeExpiry = await fetch(`${shortLease.preview_url}/index.html`);
      expect(okBeforeExpiry.status).toBe(200);

      const expiryCloseMs = await waitForPortClosed(shortLease.local_port, 900);
      expect(expiryCloseMs).toBeLessThan(900);
      expect(await isTcpPortAcceptingConnections(shortLease.local_port)).toBe(false);

      // ── 4B. Explicit DELETE closes mapped port & active WS in < 1s ──────────
      const deleteLease = await clientPool.requestDevServerLease(paired.device_id, {
        target_port: devServer.port,
        ttl_seconds: 1800,
      });
      const wsBClosed = new Promise<void>((resolve) => {
        const wsB = new WebSocket(`ws://127.0.0.1:${deleteLease.local_port}/__vite_hmr`);
        wsB.onopen = () => {
          void gatewayApp
            .handle(
              new Request(
                `http://127.0.0.1:48730/api/v1/peers/devices/${paired.device_id}/devserver-lease/${deleteLease.lease_id}`,
                { method: 'DELETE' },
              ),
            )
            .then(async (res) => {
              expect(res.status).toBe(200);
              const body = (await res.json()) as { released: boolean };
              expect(body.released).toBe(true);
            });
        };
        wsB.onclose = () => resolve();
      });
      const deleteStart = performance.now();
      await wsBClosed;
      const deletePortClosedMs = await waitForPortClosed(deleteLease.local_port, 500);
      expect(performance.now() - deleteStart).toBeLessThan(900);
      expect(deletePortClosedMs).toBeLessThan(500);

      // ── 4C. Controller `disconnectDevice` closes mapped port in < 1s ────────
      const disconnectLease = await clientPool.requestDevServerLease(paired.device_id, {
        target_port: devServer.port,
      });
      expect(await isTcpPortAcceptingConnections(disconnectLease.local_port)).toBe(true);

      const discStart = performance.now();
      await clientPool.disconnectDevice(paired.device_id);
      const discCloseMs = await waitForPortClosed(disconnectLease.local_port, 500);
      expect(performance.now() - discStart).toBeLessThan(500);
      expect(discCloseMs).toBeLessThan(500);

      // ── 4D. Worker grant revocation (`kickController`) tears down WS & closes Controller mapped port in < 1s ──
      await clientPool.connectDevice(paired.device_id);
      const revokeLease = await clientPool.requestDevServerLease(paired.device_id, {
        target_port: devServer.port,
      });

      let wsDClosedAt = 0;
      const wsDOpened = new Promise<WebSocket>((resolve, reject) => {
        const wsD = new WebSocket(`ws://127.0.0.1:${revokeLease.local_port}/__vite_hmr`);
        wsD.onopen = () => resolve(wsD);
        wsD.onerror = () => reject(new Error('wsD open failed'));
        wsD.onclose = () => {
          wsDClosedAt = performance.now();
        };
      });
      const wsD = await wsDOpened;
      const wsDClosePromise = new Promise<void>((resolve) => {
        if (wsD.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        wsD.addEventListener('close', () => resolve(), { once: true });
      });

      const revokeStart = performance.now();
      workerCore.revokeControllerGrant(ctrlCore.controllerDeviceId);
      workerTlsServer.kickController(ctrlCore.controllerDeviceId, 'Grant revoked in test.');

      await wsDClosePromise;
      const revokePortClosedMs = await waitForPortClosed(revokeLease.local_port, 500);
      expect(wsDClosedAt - revokeStart).toBeLessThan(500);
      expect(revokePortClosedMs).toBeLessThan(500);

      // Bonus check: local shadow management passthrough routes on Gateway forward cleanly to Core.
      const syncShadowRes = await gatewayApp.handle(
        new Request(
          `http://127.0.0.1:48730/api/v1/peers/devices/${paired.device_id}/shadow/sync`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              sessions: [{ remote_session_id: 's-1', remote_project_id: 'proj-vite-app', title: 'Offline Shadow' }],
            }),
          },
        ),
      );
      expect(syncShadowRes.status).toBe(200);

      const listShadowRes = await gatewayApp.handle(
        new Request(
          `http://127.0.0.1:48730/api/v1/peers/devices/${paired.device_id}/shadow/sessions?project_id=proj-vite-app`,
        ),
      );
      expect(listShadowRes.status).toBe(200);
      expect(await listShadowRes.json()).toEqual({
        sessions: [{ remote_session_id: 's-1', remote_project_id: 'proj-vite-app', title: 'Offline Shadow' }],
      });
    } finally {
      await clientPool.stop();
      await workerTlsServer.stop();
      devServer.stop();
    }
  });
});
