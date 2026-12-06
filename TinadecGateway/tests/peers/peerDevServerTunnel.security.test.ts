/** Same-port mTLS DevServer preview tunnel contracts. */
import { describe, expect, test } from 'bun:test';
import net from 'node:net';
import tls from 'node:tls';
import { Elysia } from 'elysia';
import { createWebAuthRuntime } from '../../src/webAuth.js';
import { PeerClientPool, type PeerDeviceRecord } from '../../src/peers/peerClientPool.js';
import { DevServerFramedStream, openClientDevServerAlpnStream } from '../../src/peers/peerDevServerTunnel.js';
import type { PeerAccessPolicy, PeerControllerContext, PeerPolicyEvent } from '../../src/peers/peerPolicyGuard.js';
import { generateSelfSignedP256TlsMaterial, PEER_ALPN_DEVSERVER, PeerProtocolError } from '../../src/peers/peerProtocol.js';
import { registerPeerRoutes } from '../../src/peers/peerProxyRoutes.js';
import { PeerTlsServer } from '../../src/peers/peerTlsServer.js';
import type { MappedDevServerLeaseDto } from '../../src/peers/peerDevServerProxy.js';
import { createControllerCoreHarness, createLocalHttpAndWsDevServer, createWorkerCoreHarness, waitForPortClosed, buildControllerGatewayApp } from './peerDevServerHarness.js';

describe('DevServer tunnel ALPN security', () => {
  test('3. Zero-trust ALPN wire security: forged client/server X.509 certs, bad tickets, and observer role rejected on tinadec-peer-devserver/1', async () => {
    const devServer = createLocalHttpAndWsDevServer();
    const workerCore = createWorkerCoreHarness({ inboundEnabled: true, pairingCode: '334455' });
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

    try {
      const status = await workerTlsServer.start();
      const sharedTlsPort = status.actualListenPort!;

      const paired = await clientPool.pairWithPeer({
        address: `127.0.0.1:${sharedTlsPort}`,
        pairing_code: '334455',
        expected_fingerprint: workerCore.workerTls.fingerprint,
      });

      // Obtain a genuine remote lease over the authenticated control tunnel.
      const rawLeaseRes = await clientPool.proxyHttpRequest(paired.device_id, {
        method: 'POST',
        path: '/api/v1/peers/internal/devserver-lease',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ target_port: devServer.port }),
      });
      expect(rawLeaseRes.status).toBe(200);
      const genuineLease = (await rawLeaseRes.json()) as WorkerDevServerLeaseDto;

      // Helper to send a raw ALPN `devserver.open` frame and inspect the server rejection.
      const attemptRawAlpnOpen = async (opts: {
        certPem: string;
        privateKeyPem: string;
        leaseId: string;
        ticket: string;
        controllerDeviceId: string;
      }) => {
        const sock = await new Promise<tls.TLSSocket>((resolve, reject) => {
          const s = tls.connect(
            {
              host: '127.0.0.1',
              port: sharedTlsPort,
              cert: opts.certPem,
              key: opts.privateKeyPem,
              rejectUnauthorized: false,
              ALPNProtocols: [PEER_ALPN_DEVSERVER],
            },
            () => {
              resolve(s);
            },
          );
          s.once('error', reject);
        });
        const stream = new DevServerFramedStream(sock);
        try {
          expect(sock.alpnProtocol).toBe(PEER_ALPN_DEVSERVER);
          stream.sendHandshake({
            type: 'devserver.open',
            lease_id: opts.leaseId,
            ticket: opts.ticket,
            controller_device_id: opts.controllerDeviceId,
          });
          return await stream.readHandshake(3_000);
        } finally {
          stream.destroy();
        }
      };

      // 3A. Forged client X.509 DER certificate presenting stolen valid lease_id + ticket -> fingerprint_mismatch!
      const attackerTls = generateSelfSignedP256TlsMaterial('mitm-attacker');
      const forgedCertFrame = await attemptRawAlpnOpen({
        certPem: attackerTls.certPem,
        privateKeyPem: attackerTls.privateKeyPem,
        leaseId: genuineLease.lease_id,
        ticket: genuineLease.ticket,
        controllerDeviceId: ctrlCore.controllerDeviceId,
      });
      expect(forgedCertFrame).toMatchObject({
        type: 'devserver.open-reject',
        code: 'fingerprint_mismatch',
      });

      // 3B. Genuine client cert but tampered ticket -> unauthorized!
      const badTicketFrame = await attemptRawAlpnOpen({
        certPem: ctrlCore.controllerTls.certPem,
        privateKeyPem: ctrlCore.controllerTls.privateKeyPem,
        leaseId: genuineLease.lease_id,
        ticket: '0'.repeat(64),
        controllerDeviceId: ctrlCore.controllerDeviceId,
      });
      expect(badTicketFrame).toMatchObject({
        type: 'devserver.open-reject',
        code: 'unauthorized',
      });

      // 3C. Controller-side server cert pinning: forged server fingerprint MUST throw PeerProtocolError('fingerprint_mismatch')!
      let caught3C: unknown = null;
      try {
        await openClientDevServerAlpnStream({
          host: '127.0.0.1',
          port: sharedTlsPort,
          certPem: ctrlCore.controllerTls.certPem,
          privateKeyPem: ctrlCore.controllerTls.privateKeyPem,
          pinnedServerFingerprint: attackerTls.fingerprint,
          leaseId: genuineLease.lease_id,
          ticket: genuineLease.ticket,
          controllerDeviceId: ctrlCore.controllerDeviceId,
        });
      } catch (err) {
        caught3C = err;
      }
      expect(caught3C).toBeInstanceOf(PeerProtocolError);
      expect((caught3C as PeerProtocolError).code).toBe('fingerprint_mismatch');

      // 3D. Policy downgraded to `observer` -> existing lease is revoked & new ALPN streams are rejected!
      workerCore.setControllerRole(ctrlCore.controllerDeviceId, 'observer');
      await new Promise((r) => setTimeout(r, 30));
      const observerFrame = await attemptRawAlpnOpen({
        certPem: ctrlCore.controllerTls.certPem,
        privateKeyPem: ctrlCore.controllerTls.privateKeyPem,
        leaseId: genuineLease.lease_id,
        ticket: genuineLease.ticket,
        controllerDeviceId: ctrlCore.controllerDeviceId,
      });
      expect(observerFrame.type).toBe('devserver.open-reject');
      if (observerFrame.type === 'devserver.open-reject') {
        expect(['policy_denied', 'unauthorized']).toContain(observerFrame.code);
      }
    } finally {
      await clientPool.stop();
      await workerTlsServer.stop();
      devServer.stop();
    }
  });

});
