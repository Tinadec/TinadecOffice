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

describe('Pluggable peer transport channel', () => {
  test('4. Custom IPeerTransportChannel implementation plugs into PeerClientPool & PeerTlsServer without touching handshake/protocol', async () => {
    const workerCore = createRelayWorkerCoreHarness({
      inboundEnabled: true,
      pairingCode: '551199',
    });
    const ctrlCore = createRelayControllerCoreHarness();

    // Custom in-memory transport channel (`mem://worker`) built purely on IPeerTransportChannel
    let onInboundStream: ((raw: Duplex) => void) | null = null;
    class InMemoryDuplexTransport implements IPeerTransportChannel {
      readonly kind = 'lan' as const;
      private internalSrv: tls.Server | null = null;

      canHandleAddress(address: string): boolean {
        return address.startsWith('mem://');
      }

      async connect(options: PeerTransportConnectOptions): Promise<PeerTransportConnectedTunnel> {
        if (!onInboundStream) {
          throw new PeerProtocolError('unreachable', 'In-memory listener is offline.');
        }
        let cSide!: Duplex;
        let sSide!: Duplex;
        cSide = new Duplex({
          read() {},
          write(chunk, _enc, cb) {
            queueMicrotask(() => sSide.push(Buffer.from(chunk)));
            cb(null);
          },
          final(cb) {
            queueMicrotask(() => sSide.push(null));
            cb(null);
          },
        });
        sSide = new Duplex({
          read() {},
          write(chunk, _enc, cb) {
            queueMicrotask(() => cSide.push(Buffer.from(chunk)));
            cb(null);
          },
          final(cb) {
            queueMicrotask(() => cSide.push(null));
            cb(null);
          },
        });
        onInboundStream(sSide);
        const tlsSocket = await upgradeStreamToClientTls(cSide, {
          certPem: options.certPem,
          privateKeyPem: options.privateKeyPem,
          alpnProtocols: options.alpnProtocols,
        });
        return {
          transport: 'lan',
          normalizedAddress: options.address,
          tlsSocket,
          rawStream: cSide as PeerTransportStream,
        };
      }

      async listen(options: PeerTransportListenOptions): Promise<PeerTransportListenerHandle> {
        const srv = tls.createServer(
          {
            cert: options.certPem,
            key: options.privateKeyPem,
            requestCert: true,
            rejectUnauthorized: false,
            ALPNProtocols: [...(options.alpnProtocols ?? PEER_ALPN_PROTOCOLS)],
          },
          (tlsSocket) => {
            options.onConnection({
              transport: 'lan',
              tlsSocket,
              rawStream: tlsSocket as PeerTransportStream,
            });
          },
        );
        await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
        const port = (srv.address() as net.AddressInfo).port;
        this.internalSrv = srv;

        onInboundStream = (sSide: Duplex) => {
          const bridge = net.connect({ host: '127.0.0.1', port }, () => {
            sSide.on('data', (c) => {
              if (!bridge.destroyed) bridge.write(c);
            });
            bridge.on('data', (c) => {
              if (!sSide.destroyed) sSide.write(c);
            });
            sSide.once('close', () => bridge.destroy());
            bridge.once('close', () => sSide.destroy());
          });
        };

        return {
          transport: 'lan',
          boundPort: port,
          async close() {
            onInboundStream = null;
            await new Promise<void>((r) => srv.close(() => r()));
          },
        };
      }
    }

    const memTransport = new InMemoryDuplexTransport();
    const workerServer = new PeerTlsServer({
      coreUrl: () => 'http://worker-core.internal',
      fetchImpl: workerCore.fetchImpl,
      lanTransport: memTransport,
    });
    const controllerPool = new PeerClientPool({
      coreUrl: () => 'http://ctrl-core.internal',
      fetchImpl: ctrlCore.fetchImpl,
      customTransports: [memTransport],
    });

    try {
      await workerServer.start();
      const paired = await controllerPool.pairWithPeer({
        address: 'mem://worker-node',
        pairing_code: '551199',
        expected_fingerprint: workerCore.fingerprint,
      });
      expect(paired.last_state).toBe('ready');
      expect(paired.address).toBe('mem://worker-node');

      const res = await controllerPool.proxyHttpRequest(paired.device_id, {
        method: 'GET',
        path: '/api/v1/projects',
      });
      expect(res.status).toBe(200);
      const list = (await res.json()) as Array<{ id: string }>;
      expect(list[0]?.id).toBe('proj-relay-1');
    } finally {
      await controllerPool.stop();
      await workerServer.stop();
    }
  });
});
