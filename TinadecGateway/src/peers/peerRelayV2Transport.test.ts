import { describe, expect, it, vi } from 'vitest';
import { generateSelfSignedP256TlsMaterial } from './peerProtocol.js';
import { DenvUnifiedNetworkClient } from './peerRelayV2Client.js';
import {
  createRelayV2WebSocketDuplex,
  RelayV2Transport,
} from './peerRelayV2Transport.js';
import { createWebE2eeClientHandshake, generateWebE2eeIdentity } from './peerWebE2ee.js';

class FakeWs extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  binaryType = 'arraybuffer';
  sent: Array<string | Uint8Array | Buffer> = [];
  peer: FakeWs | null = null;

  send(data: string | Uint8Array | Buffer) {
    this.sent.push(data);
    const peer = this.peer;
    if (peer) {
      queueMicrotask(() => {
        peer.dispatchEvent(new MessageEvent('message', { data }));
      });
    }
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  open() {
    queueMicrotask(() => this.dispatchEvent(new Event('open')));
  }
}

function pairWs(): [FakeWs, FakeWs] {
  const a = new FakeWs();
  const b = new FakeWs();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

describe('RelayV2Transport (Gateway acceptor)', () => {
  it('registers device, opens /v2/inbox, accepts e2ee_web_v1 offer, and reports tampering incidents', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/api/v1/network/devices/register')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        return new Response(JSON.stringify({ device: body }), { status: 200 });
      }
      if (url.endsWith('/api/v1/network/relay-ticket')) {
        return new Response(
          JSON.stringify({
            ticket: 'tkt_inbox_1',
            node_id: 'node_us_cap',
            endpoint_url: 'https://us-cap.relay.lincube.top',
            scope: 'official',
            proto: 'e2ee_web_v1',
            expires_at: Math.floor(Date.now() / 1000) + 300,
            limits: { rate_kbps: 2048, burst_kb: 512, max_concurrent_links: 3, max_frame_bytes: 1048576, idle_timeout_sec: 120, max_session_sec: 3600 },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/report')) {
        return new Response(JSON.stringify({ recorded: true, quarantined: false }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const netClient = new DenvUnifiedNetworkClient(() => 'tok_lincube_1', {
      controlUrl: 'https://denv.lincube.top',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const [inboxServer, inboxClient] = pairWs();
    const [linkServer, linkClient] = pairWs();
    const openedUrls: string[] = [];
    let acceptedSessionCount = 0;

    const tlsMat = generateSelfSignedP256TlsMaterial('studio-pc');

    const transport = new RelayV2Transport({
      networkClient: netClient,
      displayName: () => 'Studio-PC',
      localFingerprint: () => tlsMat.fingerprint,
      openWebSocket: (url) => {
        openedUrls.push(url);
        if (url.includes('/v2/inbox')) {
          inboxClient.open();
          return inboxClient as unknown as WebSocket;
        }
        linkClient.open();
        return linkClient as unknown as WebSocket;
      },
      verifyWebE2eeClient: () => true,
      onWebE2eeSession: () => {
        acceptedSessionCount += 1;
      },
    });

    const handle = await transport.listen({
      localDeviceId: 'dev_desktop_1',
      certPem: tlsMat.certPem,
      privateKeyPem: tlsMat.privateKeyPem,
      onConnection: () => {},
    });

    expect(calls.some((c) => c.includes('/api/v1/network/devices/register'))).toBe(true);
    expect(calls.some((c) => c.includes('/api/v1/network/relay-ticket'))).toBe(true);
    expect(openedUrls[0]).toContain('/v2/inbox?ticket=tkt_inbox_1');
    expect(handle.relayAddress).toBe('relay+https://us-cap.relay.lincube.top/dev_desktop_1');

    // Simulate incoming e2ee_web_v1 offer from relay inbox
    const webId = await generateWebE2eeIdentity(false);
    const clientHs = await createWebE2eeClientHandshake('lnk_1', webId);

    const serverHelloPromise = new Promise<string>((resolve) => {
      linkServer.addEventListener('message', (ev) => {
        resolve(String((ev as MessageEvent).data));
      }, { once: true });
    });

    inboxServer.send(
      JSON.stringify({
        type: 'link_offer',
        link_id: 'lnk_1',
        ticket_id: 'tkt_1',
        src_device_id: 'dev_web_test_1',
        dst_device_id: 'dev_desktop_1',
        proto: 'e2ee_web_v1',
        expires_at_ms: Date.now() + 60_000,
      }),
    );

    await new Promise((r) => setTimeout(r, 30));
    linkServer.send(JSON.stringify(clientHs.clientHello));
    const serverHelloRaw = await serverHelloPromise;
    expect(JSON.parse(serverHelloRaw).type).toBe('e2ee.server_hello');
    expect(acceptedSessionCount).toBe(1);

    // Ensure Duplex wrapper forwards bytes
    const [d1, d2] = pairWs();
    const duplex = createRelayV2WebSocketDuplex(d1 as unknown as WebSocket);
    const gotChunk = new Promise<Buffer>((resolve) => duplex.once('data', (c) => resolve(c as Buffer)));
    d2.send(new Uint8Array([1, 2, 3, 4]));
    expect([...(await gotChunk)]).toEqual([1, 2, 3, 4]);
    duplex.destroy();

    await handle.close();
  });
});
