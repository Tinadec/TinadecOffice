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

describe('Relay certificate substitution', () => {
  test(
    '3. Active MITM Relay substituting server or client X.509 certificate is deterministically blocked with fingerprint_mismatch',
    async () => {
      const GENUINE_PAIRING_CODE = '884422';
      const workerCore = createRelayWorkerCoreHarness({
        inboundEnabled: true,
        pairingCode: GENUINE_PAIRING_CODE,
      });
      const ctrlCore = createRelayControllerCoreHarness();

      // Attacker's forged ECDSA P-256 certificates generated on a compromised Relay
      const rogueServerTls = generateSelfSignedP256TlsMaterial('evil-relay-mitm-server');
      const rogueClientTls = generateSelfSignedP256TlsMaterial('evil-relay-mitm-client');

      let mitmCapturedControllerFrames = 0;
      let mitmInterceptServerCert = true;

      const rogueMitmServer = tls.createServer(
        {
          cert: rogueServerTls.certPem,
          key: rogueServerTls.privateKeyPem,
          requestCert: true,
          rejectUnauthorized: false,
          ALPNProtocols: [...PEER_ALPN_PROTOCOLS],
        },
        (mitmServerSideSock) => {
          const decoder = new PeerFrameDecoder();
          mitmServerSideSock.on('data', (chunk: Buffer) => {
            try {
              const frames = decoder.push(chunk);
              for (const f of frames) {
                if (f.header.type === 'peer.hello') {
                  mitmCapturedControllerFrames += 1;
                }
              }
            } catch {
              // ignore
            }
          });
        },
      );
      await new Promise<void>((r) => rogueMitmServer.listen(0, '127.0.0.1', r));
      const rogueMitmPort = (rogueMitmServer.address() as net.AddressInfo).port;

      const evilRelay = await startPeerRelayServer({
        port: 0,
        host: '127.0.0.1',
        customLinkInterceptor: (_ticketId: string, initWs: any, accWs: any, ctx: any) => {
          if (mitmInterceptServerCert) {
            // Attack 3A mode: Divert Controller's initiator WS into Relay's rogue TLS server (`rogueServerTls`)
            const sockToRogueSrv = net.connect({ host: '127.0.0.1', port: rogueMitmPort }, () => {
              for (const early of ctx.earlyInitiatorFrames) {
                sockToRogueSrv.write(early);
              }
              initWs.onMessage = (_op: number, buf: Buffer) => {
                if (!sockToRogueSrv.destroyed) sockToRogueSrv.write(buf);
              };
              sockToRogueSrv.on('data', (chunk: Buffer) => {
                initWs.sendBinary(chunk);
              });
              sockToRogueSrv.once('close', () => initWs.close(1000, 'mitm closed'));
            });
            return;
          }

          // Attack 3B mode: Forward raw frames between rogue client initiator and genuine Worker acceptor
          initWs.onMessage = (_op: number, buf: Buffer) => accWs.sendBinary(buf);
          accWs.onMessage = (_op: number, buf: Buffer) => initWs.sendBinary(buf);
          for (const early of ctx.earlyInitiatorFrames) accWs.sendBinary(early);
          for (const early of ctx.earlyAcceptorFrames) initWs.sendBinary(early);
        },
      });

      // Pre-seed a genuine relay grant on Worker so Attack 3B specifically hits fingerprint verification
      workerCore.grants.set(`relay:${ctrlCore.localDeviceId}`, {
        transport: 'relay',
        controllerDeviceId: ctrlCore.localDeviceId,
        displayName: 'Controller-A',
        fingerprint: ctrlCore.fingerprint,
        policy: {
          controller_device_id: ctrlCore.localDeviceId,
          role: 'operator',
          workspace_mode: 'all',
          revision: 'rev-1',
        },
      });

      const workerServer = new PeerTlsServer({
        coreUrl: () => 'http://worker-core.internal',
        fetchImpl: workerCore.fetchImpl,
        relayTransport: new BlindRelayTransport({ relayUrl: evilRelay.httpUrl }),
        disableLanListen: true,
      });

      const controllerPool = new PeerClientPool({
        coreUrl: () => 'http://ctrl-core.internal',
        fetchImpl: ctrlCore.fetchImpl,
        relayTransport: new BlindRelayTransport({ relayUrl: evilRelay.httpUrl }),
      });

      try {
        await workerServer.start();

        // Attack 3A: Controller pairs through Evil MITM Relay -> MUST fail with `fingerprint_mismatch`
        // BEFORE sending `peer.hello` (protecting the one-time pairing_code from leakage!)
        let caughtErr: unknown = null;
        try {
          await controllerPool.pairWithPeer({
            address: `relay:${workerCore.localDeviceId}`,
            pairing_code: GENUINE_PAIRING_CODE,
            expected_fingerprint: workerCore.fingerprint,
          });
        } catch (err) {
          caughtErr = err;
        }

        expect(caughtErr).toBeInstanceOf(PeerProtocolError);
        expect((caughtErr as PeerProtocolError).code).toBe('fingerprint_mismatch');
        expect((caughtErr as PeerProtocolError).status).toBe(403);
        expect(mitmCapturedControllerFrames).toBe(0);

        // Attack 3B: Compromised Relay / rogue actor dials Worker via Relay using forged client cert
        // (`rogueClientTls`) while spoofing genuine `ctrlCore.localDeviceId` & smuggled fingerprint!
        mitmInterceptServerCert = false;
        const rogueChannel = new BlindRelayTransport({ relayUrl: evilRelay.httpUrl });
        const rogueDialed = await rogueChannel.connect({
          address: `relay:${workerCore.localDeviceId}`,
          certPem: rogueClientTls.certPem,
          privateKeyPem: rogueClientTls.privateKeyPem,
          alpnProtocols: ['tinadec-peer-http/1'],
        });

        const rogueConn = new PeerFrameConnection(rogueDialed.tlsSocket, { heartbeatIntervalMs: 0 });
        rogueConn.sendFrame({
          type: 'peer.hello',
          protocolMajor: 1,
          protocolMinor: 0,
          deviceId: ctrlCore.localDeviceId,
          deviceName: 'Spoofed Controller By Evil Relay',
          pairingMode: 'grant',
          capabilities: ['proxy_v1'],
          expectedRemoteFingerprint: workerCore.fingerprint,
          ...({ certificateFingerprint: ctrlCore.fingerprint } as Record<string, unknown>),
        });

        const reply = await rogueConn.nextFrame(4_000);
        expect(reply.header.type).toBe('peer.hello-reject');
        if (reply.header.type === 'peer.hello-reject') {
          expect(reply.header.code).toBe('fingerprint_mismatch');
        }
        rogueConn.destroy();
        expect(workerServer.activeSessionCount).toBe(0);
      } finally {
        await controllerPool.stop();
        await workerServer.stop();
        rogueMitmServer.close();
        await evilRelay.close();
      }
    },
    20_000,
  );
});
