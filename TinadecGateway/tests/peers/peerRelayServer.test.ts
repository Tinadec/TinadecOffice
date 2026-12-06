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

describe('Stateless blind relay server', () => {
  test(
    '1. peer-relay-server.mjs standalone CLI & REST/WS primitives enforce token auth, single-use tickets, and mutual teardown',
    async () => {
      // 1A. Verify standalone CLI execution (`bun scripts/peer-relay-server.mjs --port 0`)
      const cliChild = spawn(process.execPath, [RELAY_SCRIPT_PATH, '--port', '0'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      try {
        const startupLine = await new Promise<string>((resolveLine, rejectLine) => {
          let buf = '';
          const timer = setTimeout(() => rejectLine(new Error('CLI relay startup timed out.')), 15_000);
        cliChild.stdout.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          const nl = buf.indexOf('\n');
          if (nl >= 0) {
            clearTimeout(timer);
            resolveLine(buf.slice(0, nl).trim());
          }
        });
        cliChild.once('error', (err) => {
          clearTimeout(timer);
          rejectLine(err);
        });
      });

      const started = JSON.parse(startupLine) as {
        event: string;
        port: number;
        http_url: string;
      };
      expect(started.event).toBe('peer_relay_started');
      expect(started.port).toBeGreaterThan(0);

      const healthRes = await fetch(`${started.http_url}/health`);
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as { status: string; mode: string };
      expect(healthBody.status).toBe('ok');
      expect(healthBody.mode).toBe('blind_ciphertext_only');
    } finally {
      cliChild.kill();
    }

    // 1B. Library mode: registration anti-hijack, rendezvous lifecycle, single-use link ticket & mutual close
    const relay = await startPeerRelayServer({ port: 0, host: '127.0.0.1' });
    try {
      const regRes = await fetch(`${relay.httpUrl}/v1/devices/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ relay_device_id: 'worker-alpha' }),
      });
      expect(regRes.status).toBe(200);
      const reg = (await regRes.json()) as { relay_device_id: string; relay_token: string };
      expect(reg.relay_device_id).toBe('worker-alpha');
      expect(reg.relay_token.length).toBeGreaterThanOrEqual(32);

      // Unauthenticated attempt to hijack an active registered device_id must be rejected 403
      const hijackRes = await fetch(`${relay.httpUrl}/v1/devices/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ relay_device_id: 'worker-alpha', relay_token: 'forged-token-1234567890' }),
      });
      expect(hijackRes.status).toBe(403);

      // Publish & resolve short-lived rendezvous code
      const pubRes = await fetch(`${relay.httpUrl}/v1/rendezvous`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${reg.relay_token}`,
        },
        body: JSON.stringify({
          action: 'publish',
          pairing_code: '492817',
          relay_device_id: 'worker-alpha',
        }),
      });
      expect(pubRes.status).toBe(200);

      const resolveRes = await fetch(`${relay.httpUrl}/v1/rendezvous`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'resolve', pairing_code: '492817' }),
      });
      expect(resolveRes.status).toBe(200);
      expect(((await resolveRes.json()) as { relay_device_id: string }).relay_device_id).toBe('worker-alpha');

      // Ticket allocation before inbox is connected -> 503 unreachable
      const offlineTicket = await fetch(`${relay.httpUrl}/v1/links/tickets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ target_device_id: 'worker-alpha' }),
      });
      expect(offlineTicket.status).toBe(503);

      // Connect authenticated /v1/inbox and verify single-use binary link + mutual close
      const inboxWs = new WebSocket(
        `${relay.wsUrl}/v1/inbox?device_id=worker-alpha&token=${encodeURIComponent(reg.relay_token)}`,
      );
      await new Promise<void>((res, rej) => {
        inboxWs.addEventListener('message', (e) => {
          const msg = JSON.parse(String(e.data)) as { type?: string };
          if (msg.type === 'relay.inbox_ready') res();
        });
        inboxWs.addEventListener('error', rej, { once: true });
      });

      const inboxNotificationPromise = new Promise<{ ticket_id: string; acceptor_token: string }>((res) => {
        inboxWs.addEventListener('message', (e) => {
          const msg = JSON.parse(String(e.data)) as {
            type?: string;
            ticket_id?: string;
            acceptor_token?: string;
          };
          if (msg.type === 'relay.link_requested' && msg.ticket_id && msg.acceptor_token) {
            res({ ticket_id: msg.ticket_id, acceptor_token: msg.acceptor_token });
          }
        });
      });

      const tktRes = await fetch(`${relay.httpUrl}/v1/links/tickets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ target_device_id: 'worker-alpha' }),
      });
      expect(tktRes.status).toBe(201);
      const tkt = (await tktRes.json()) as { ticket_id: string; initiator_token: string };
      const notified = await inboxNotificationPromise;
      expect(notified.ticket_id).toBe(tkt.ticket_id);

      const initiatorWs = new WebSocket(
        `${relay.wsUrl}/v1/links/${tkt.ticket_id}?role=initiator&token=${tkt.initiator_token}`,
      );
      initiatorWs.binaryType = 'arraybuffer';
      await new Promise<void>((r) => initiatorWs.addEventListener('open', () => r(), { once: true }));

      // Replaying the same initiator slot must fail immediately
      const replayWs = new WebSocket(
        `${relay.wsUrl}/v1/links/${tkt.ticket_id}?role=initiator&token=${tkt.initiator_token}`,
      );
      const replayClosed = await new Promise<boolean>((r) => {
        replayWs.addEventListener('error', () => r(true), { once: true });
        replayWs.addEventListener('close', () => r(true), { once: true });
      });
      expect(replayClosed).toBe(true);

      const acceptorWs = new WebSocket(
        `${relay.wsUrl}/v1/links/${tkt.ticket_id}?role=acceptor&token=${notified.acceptor_token}`,
      );
      acceptorWs.binaryType = 'arraybuffer';
      await new Promise<void>((r) => acceptorWs.addEventListener('open', () => r(), { once: true }));

      // Mutual teardown: closing initiator closes acceptor and destroys the ticket
      const acceptorClosedPromise = new Promise<void>((r) =>
        acceptorWs.addEventListener('close', () => r(), { once: true }),
      );
      initiatorWs.close(1000, 'done');
      await acceptorClosedPromise;
      expect(relay.getStats().activeTickets).toBe(0);
      expect(relay.getStats().activeBridges).toBe(0);

      inboxWs.close();
    } finally {
      await relay.close();
    }
    },
    20_000,
  );
});
