/** Peer transport contract tests. */
import { describe, expect, test } from 'bun:test';
import net from 'node:net';
import { Duplex } from 'node:stream';
import tls from 'node:tls';
import { Elysia } from 'elysia';
import { createWebAuthRuntime } from '../../src/webAuth.js';
import type { WsTerminalClient, WsTerminalSession } from '../../src/wsTerminalProxy.js';
import { PeerClientPool, type PeerDeviceRecord } from '../../src/peers/peerClientPool.js';
import { performClientHandshake, performServerHandshake } from '../../src/peers/peerHandshake.js';
import { buildSanitizedPeerCoreHeaders, evaluatePeerPolicy, type PeerAccessPolicy, type PeerControllerContext, type PeerPolicyEvent } from '../../src/peers/peerPolicyGuard.js';
import { encodePeerFrame, extractPeerCertFingerprint, generateSelfSignedP256TlsMaterial, MAX_OUTBOUND_QUEUE_FRAMES, MAX_PEER_FRAME_BYTES, PeerFrameConnection, PeerFrameDecoder, PeerProtocolError, verifyPinnedFingerprint } from '../../src/peers/peerProtocol.js';
import { registerPeerRoutes } from '../../src/peers/peerProxyRoutes.js';
import { PeerTlsServer } from '../../src/peers/peerTlsServer.js';
import { createControllerCoreHarness, createWorkerCoreHarness } from './peerTransportHarness.js';

describe('Peer TLS transport and protocol contracts', () => {
  test('1. Default inbound disabled: never binds port when inbound_enabled === false; rejects unauthorized handshake with inbound_disabled', async () => {
    const workerCore = createWorkerCoreHarness({ inboundEnabled: false, listenPort: 0 });
    const server = new PeerTlsServer({
      coreUrl: () => 'http://worker-core.local',
      fetchImpl: workerCore.fetchImpl,
      bindHost: '127.0.0.1',
      listenPortOverride: 0,
    });

    try {
      const status = await server.start();
      expect(status.enabled).toBe(false);
      expect(status.listening).toBe(false);
      expect(status.actualListenPort).toBeNull();
      expect(server.boundPort).toBeNull();

      // Enable inbound to bind port, then flip Core inbound switch OFF before handshake verify:
      // handshake must deterministically return `inbound_disabled`.
      workerCore.setInboundEnabled(true);
      const liveStatus = await server.syncFromCore();
      expect(liveStatus.listening).toBe(true);
      expect(typeof liveStatus.actualListenPort).toBe('number');

      workerCore.setInboundEnabled(false);
      const ctrlCore = createControllerCoreHarness();
      const pool = new PeerClientPool({
        coreUrl: () => 'http://ctrl-core.local',
        fetchImpl: ctrlCore.fetchImpl,
      });

      try {
        await expect(
          pool.pairWithPeer({
            address: `127.0.0.1:${liveStatus.actualListenPort}`,
            pairing_code: '123456',
            expected_fingerprint: workerCore.workerTls.fingerprint,
          }),
        ).rejects.toMatchObject({
          code: 'inbound_disabled',
        });
      } finally {
        await pool.stop();
      }
    } finally {
      await server.stop();
    }
  });

  test('2. Port conflict auto-probing: increments port on EADDRINUSE and notifies Core of selected listen_port', async () => {
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
    const occupiedPort = (blocker.address() as net.AddressInfo).port;

    const workerCore = createWorkerCoreHarness({
      inboundEnabled: true,
      listenPort: occupiedPort,
    });
    const server = new PeerTlsServer({
      coreUrl: () => 'http://worker-core.local',
      fetchImpl: workerCore.fetchImpl,
      bindHost: '127.0.0.1',
      listenPortOverride: occupiedPort,
      maxProbePortOffset: 10,
    });

    try {
      const status = await server.start();
      expect(status.listening).toBe(true);
      expect(status.portConflict).toBe(true);
      expect(status.actualListenPort).toBeGreaterThan(occupiedPort);
      expect(status.actualListenPort).toBeLessThanOrEqual(occupiedPort + 10);
      // Core was notified of the newly selected port.
      expect(workerCore.getListenPort()).toBe(status.actualListenPort!);
    } finally {
      await server.stop();
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  test('3. SHA-256 DER certificate pinning: forged server cert, forged client cert + spoofed hello, and pinning primitive mutation guard', async () => {
    // 3C: Direct unit verification of verifyPinnedFingerprint & extractPeerCertFingerprint
    const genuineMat = generateSelfSignedP256TlsMaterial('genuine-peer');
    const forgedMat = generateSelfSignedP256TlsMaterial('forged-attacker');
    expect(genuineMat.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(forgedMat.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(genuineMat.fingerprint).not.toBe(forgedMat.fingerprint);

    expect(() => verifyPinnedFingerprint(genuineMat.fingerprint, genuineMat.fingerprint)).not.toThrow();
    expect(() => verifyPinnedFingerprint(forgedMat.fingerprint, genuineMat.fingerprint)).toThrow(
      PeerProtocolError,
    );

    // Real mTLS server with Worker-B certificate
    const workerCore = createWorkerCoreHarness({
      inboundEnabled: true,
      pairingCode: '884422',
    });
    const server = new PeerTlsServer({
      coreUrl: () => 'http://worker-core.local',
      fetchImpl: workerCore.fetchImpl,
      bindHost: '127.0.0.1',
      listenPortOverride: 0,
    });

    const ctrlCore = createControllerCoreHarness();
    const pool = new PeerClientPool({
      coreUrl: () => 'http://ctrl-core.local',
      fetchImpl: ctrlCore.fetchImpl,
    });

    try {
      const status = await server.start();
      const addr = `127.0.0.1:${status.actualListenPort}`;

      // 3A: Forged server certificate vs pinned expected_fingerprint -> `fingerprint_mismatch`
      // (Simulates MITM presenting Worker-B's cert when Controller expects `forgedMat.fingerprint`,
      // AND pairing code is NOT consumed!)
      await expect(
        pool.pairWithPeer({
          address: addr,
          pairing_code: '884422',
          expected_fingerprint: forgedMat.fingerprint,
        }),
      ).rejects.toMatchObject({
        code: 'fingerprint_mismatch',
      });

      // Genuine pair now succeeds because pairing_code was preserved!
      const paired = await pool.pairWithPeer({
        address: addr,
        pairing_code: '884422',
        expected_fingerprint: workerCore.workerTls.fingerprint,
      });
      expect(paired.certificate_fingerprint).toBe(workerCore.workerTls.fingerprint);
      expect(paired.last_state).toBe('ready');

      // Re-using the single-use pairing code must fail with `pairing_code_expired`!
      await expect(
        pool.pairWithPeer({
          address: addr,
          pairing_code: '884422',
          expected_fingerprint: workerCore.workerTls.fingerprint,
        }),
      ).rejects.toMatchObject({
        code: 'pairing_code_expired',
      });

      // 3B: Forged client certificate attempting `grant` reconnect as `dev-ctrl-a` while
      // smuggling `certificateFingerprint: ctrlCore.controllerTls.fingerprint` inside JSON `peer.hello`!
      const rogueSocket = await new Promise<tls.TLSSocket>((resolve, reject) => {
        const s = tls.connect(
          {
            host: '127.0.0.1',
            port: status.actualListenPort!,
            cert: forgedMat.certPem,
            key: forgedMat.privateKeyPem,
            rejectUnauthorized: false,
            ALPNProtocols: ['tinadec-peer-http/1'],
          },
          () => resolve(s),
        );
        s.once('error', reject);
      });

      // Confirm TLS layer reports ALPN and real DER SHA-256 of server
      expect(rogueSocket.alpnProtocol).toBe('tinadec-peer-http/1');
      expect(extractPeerCertFingerprint(rogueSocket)).toBe(workerCore.workerTls.fingerprint);

      const rogueConn = new PeerFrameConnection(rogueSocket, { heartbeatIntervalMs: 0 });
      rogueConn.sendFrame({
        type: 'peer.hello',
        protocolMajor: 1,
        protocolMinor: 0,
        deviceId: 'dev-ctrl-a',
        deviceName: 'Spoofed Controller-A',
        pairingMode: 'grant',
        capabilities: ['proxy_v1'],
        expectedRemoteFingerprint: workerCore.workerTls.fingerprint,
        // Smuggled spoofed self-reported fingerprint in JSON:
        ...({ certificateFingerprint: ctrlCore.controllerTls.fingerprint } as Record<string, unknown>),
      });

      const reply = await rogueConn.nextFrame(3_000);
      expect(reply.header.type).toBe('peer.hello-reject');
      if (reply.header.type === 'peer.hello-reject') {
        expect(reply.header.code).toBe('fingerprint_mismatch');
      }
      rogueConn.destroy();
    } finally {
      await pool.stop();
      await server.stop();
    }
  });

  test('4. Wire framing limits: 32 MB max frame guard, 256-frame outbound backpressure ceiling, and 15s/45s heartbeat timeout', async () => {
    // 4A: 4-byte BE JSON + binary envelope round-trip
    const decoder = new PeerFrameDecoder();
    const binPayload = new Uint8Array([1, 2, 3, 254, 255]);
    const encodedJson = encodePeerFrame({ type: 'peer.ping', ts: 12345 });
    const encodedBin = encodePeerFrame({ type: 'http.res.chunk', streamId: 's1' }, binPayload);

    // Feed fragmented chunks across frame boundaries
    const combined = Buffer.concat([encodedJson, encodedBin]);
    const f1 = decoder.push(combined.subarray(0, 3));
    expect(f1).toHaveLength(0);
    const f2 = decoder.push(combined.subarray(3));
    expect(f2).toHaveLength(2);
    expect(f2[0]!.header).toEqual({ type: 'peer.ping', ts: 12345 });
    expect(f2[1]!.header).toEqual({ type: 'http.res.chunk', streamId: 's1' });
    expect(Array.from(f2[1]!.payload ?? [])).toEqual([1, 2, 3, 254, 255]);

    // 4B: > 32 MB header rejected immediately before buffering
    const oversizedHeader = Buffer.alloc(8);
    oversizedHeader.writeUInt32BE(MAX_PEER_FRAME_BYTES + 1, 0);
    expect(() => decoder.push(oversizedHeader)).toThrow(/violates bounds/);

    // 4C: 256-frame outbound backpressure queue ceiling
    const stalledDuplex = new Duplex({
      read() {},
      write(_chunk, _encoding, _callback) {
        // Never invoke callback -> socket.write() returns false after highWaterMark (1 byte)
      },
      writableHighWaterMark: 1,
    });
    const bpConn = new PeerFrameConnection(stalledDuplex, {
      maxOutboundQueueFrames: MAX_OUTBOUND_QUEUE_FRAMES,
      heartbeatIntervalMs: 0,
    });

    // First write triggers `draining = true`; next 256 frames fill queue; 257th throws `timeout`!
    bpConn.sendFrame({ type: 'peer.ping', ts: 0 });
    for (let i = 0; i < MAX_OUTBOUND_QUEUE_FRAMES; i++) {
      bpConn.sendFrame({ type: 'peer.ping', ts: i + 1 });
    }
    expect(bpConn.queuedOutboundFrames).toBe(MAX_OUTBOUND_QUEUE_FRAMES);
    expect(() => bpConn.sendFrame({ type: 'peer.ping', ts: 999 })).toThrow(PeerProtocolError);
    bpConn.destroy();

    // 4D: Dead peer timeout when remote stops responding to pings
    const silentDuplex = new Duplex({
      read() {},
      write(_chunk, _encoding, cb) {
        cb();
      },
    });
    const hbConn = new PeerFrameConnection(silentDuplex, {
      heartbeatIntervalMs: 30,
      heartbeatTimeoutMs: 90,
    });
    const closePromise = new Promise<Error | undefined>((resolve) => {
      hbConn.onClose((err) => resolve(err));
    });
    hbConn.startSteadyState(() => {});
    const closeErr = await closePromise;
    expect(closeErr).toBeInstanceOf(PeerProtocolError);
    expect((closeErr as PeerProtocolError).code).toBe('timeout');
  });

});
