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

describe('DevServer tunnel policy boundary', () => {
  test('2. Strict SSRF blocklist: rejects non-loopback hosts, management ports, privileged ports, closed ports, direct HTTP, and observer role', { timeout: 20_000 }, async () => {
    const devServer = createLocalHttpAndWsDevServer();
    const workerCore = createWorkerCoreHarness({
      inboundEnabled: true,
      pairingCode: '998877',
      corePort: 49831,
    });
    const ctrlCore = createControllerCoreHarness();

    const workerTlsServer = new PeerTlsServer({
      coreUrl: workerCore.coreUrl,
      fetchImpl: workerCore.fetchImpl,
      bindHost: '127.0.0.1',
      listenPortOverride: 0,
      devServerAllowedPorts: [devServer.port, 5173, 3000],
    });
    const clientPool = new PeerClientPool({
      coreUrl: () => 'http://127.0.0.1:49731',
      fetchImpl: ctrlCore.fetchImpl,
    });
    const gatewayApp = buildControllerGatewayApp(workerTlsServer, clientPool, ctrlCore);

    try {
      const status = await workerTlsServer.start();
      const sharedTlsPort = status.actualListenPort!;

      const pairRes = await gatewayApp.handle(
        new Request('http://127.0.0.1:48730/api/v1/peers/devices/pair', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            address: `127.0.0.1:${sharedTlsPort}`,
            pairing_code: '998877',
            expected_fingerprint: workerCore.workerTls.fingerprint,
          }),
        }),
      );
      expect(pairRes.status).toBe(201);
      const paired = (await pairRes.json()) as PeerDeviceRecord;

      const requestLease = async (body: Record<string, unknown>) => {
        const res = await gatewayApp.handle(
          new Request(
            `http://127.0.0.1:48730/api/v1/peers/devices/${paired.device_id}/devserver-lease`,
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            },
          ),
        );
        const json = (await res.json()) as Record<string, unknown>;
        return { status: res.status, json };
      };

      // 2A. Non-loopback SSRF target_host vectors MUST ALL be blocked with 403 policy_denied!
      for (const badHost of [
        '192.168.1.10',
        '10.0.0.8',
        '172.16.5.4',
        '169.254.169.254',
        '0.0.0.0',
        '::',
        '127.0.0.2',
        'example.com',
        'localhost.attacker.tld',
        'http://127.0.0.1',
        '2130706433',
      ]) {
        const res = await requestLease({ target_host: badHost, target_port: devServer.port });
        expect(res.status).toBe(403);
        expect(res.json.code).toBe('policy_denied');
      }

      // 2B. Management & privileged ports MUST ALL be blocked with 403 policy_denied!
      for (const badPort of [
        22, // SSH privileged
        80, // HTTP privileged
        443, // HTTPS privileged
        48730, // TinadecGateway default
        48731, // TinadecCore default
        48732, // ToolRuntime default
        48735, // PeerTlsServer default
        48742, // PeerTlsServer probe range
        48755, // PeerTlsServer probe ceiling
        sharedTlsPort, // Dynamic actual PeerTlsServer port
        49831, // Dynamic Worker Core port
        8088, // Outside devServerAllowedPorts whitelist
      ]) {
        const res = await requestLease({ target_port: badPort });
        expect(res.status).toBe(403);
        expect(res.json.code).toBe('policy_denied');
      }

      // 2C. Unreachable closed loopback port (in whitelist 5173 or unused ephemeral) returns 502 unreachable.
      // Pick an unused port via temporary bind+close and create a server without whitelist restriction to verify reachability error.
      const closedPort = await new Promise<number>((resolve) => {
        const tmp = net.createServer();
        tmp.listen(0, '127.0.0.1', () => {
          const p = (tmp.address() as net.AddressInfo).port;
          tmp.close(() => resolve(p));
        });
      });
      const workerUnrestricted = new PeerTlsServer({
        coreUrl: workerCore.coreUrl,
        fetchImpl: workerCore.fetchImpl,
        bindHost: '127.0.0.1',
        listenPortOverride: 0,
      });
      // Direct internal lease manager check on closed port -> 502 unreachable.
      const closedDecision = await workerUnrestricted.devServerTunnel.handleInternalLeaseHttpRequest(
        {
          controllerDeviceId: ctrlCore.controllerDeviceId,
          displayName: 'Controller-A',
          clientFingerprint: ctrlCore.controllerTls.fingerprint,
          policy: {
            controller_device_id: ctrlCore.controllerDeviceId,
            role: 'operator',
            workspace_mode: 'all',
            revision: 'rev-1',
          },
        },
        'POST',
        '/api/v1/peers/internal/devserver-lease',
        { target_port: closedPort },
      );
      expect(closedDecision.ok).toBe(false);
      if (!closedDecision.ok) {
        expect(closedDecision.status).toBe(502);
        expect(closedDecision.code).toBe('unreachable');
      }

      // 2D. Direct non-tunnel HTTP call to `/api/v1/peers/internal/devserver-lease` MUST be rejected 403!
      const directInternal = await gatewayApp.handle(
        new Request('http://127.0.0.1:48730/api/v1/peers/internal/devserver-lease', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ target_port: devServer.port }),
        }),
      );
      expect(directInternal.status).toBe(403);
      expect(((await directInternal.json()) as { code: string }).code).toBe('policy_denied');

      // 2E. Downgrading controller policy to `observer` blocks DevServer lease requests with 403 `policy_denied`!
      workerCore.setControllerRole(ctrlCore.controllerDeviceId, 'observer');
      // Wait briefly for disconnect + reconnect under `observer` role.
      await new Promise((r) => setTimeout(r, 40));
      await clientPool.connectDevice(paired.device_id);

      const observerRes = await requestLease({ target_port: devServer.port });
      expect(observerRes.status).toBe(403);
      expect(observerRes.json.code).toBe('policy_denied');
    } finally {
      await clientPool.stop();
      await workerTlsServer.stop();
      devServer.stop();
    }
  });

});
