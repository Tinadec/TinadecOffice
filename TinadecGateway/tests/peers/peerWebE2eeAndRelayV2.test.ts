import { describe, expect, test } from 'bun:test';
import {
  acceptWebE2eeHandshake,
  createWebE2eeClientHandshake,
  generateWebE2eeIdentity,
  sha256Hex,
} from '../../src/peers/peerWebE2ee.js';
import { DenvUnifiedNetworkClient } from '../../src/peers/peerRelayV2Client.js';
import { PeerProtocolError } from '../../src/peers/peerProtocol.js';

describe('Web/PWA Zero-Trust E2EE (`tinadec-peer-e2ee-web/1`) & Tamper Mutation Tests', () => {
  test('establishes forward-secret bidirectional AES-256-GCM session and rejects replay + relay byte tampering', async () => {
    const clientId = await generateWebE2eeIdentity(false);
    const serverId = await generateWebE2eeIdentity(false);
    const serverCertDer = new TextEncoder().encode('synthetic-desktop-x509-der-bytes-v1');
    const pinnedServerFp = await sha256Hex(serverCertDer);

    const cliHs = await createWebE2eeClientHandshake('dev_pwa_phone', clientId);
    const { serverHello, session: serverSession } = await acceptWebE2eeHandshake({
      linkId: 'lnk_web_01',
      serverDeviceId: 'dev_office_pc',
      serverIdentity: serverId,
      serverCertDer,
      clientHello: cliHs.clientHello,
      verifyClientGrant: (devId) => devId === 'dev_pwa_phone',
    });

    const clientSession = await cliHs.finish('lnk_web_01', serverHello, pinnedServerFp);

    // 1. Bidirectional encrypted frames round-trip cleanly
    const reqPlain = new TextEncoder().encode('{"action":"approve","id":"apr_42"}');
    const wire1 = await clientSession.encryptFrame(reqPlain);
    expect(new TextDecoder().decode(wire1)).not.toContain('apr_42'); // Relay sees ciphertext only
    const decryptedReq = await serverSession.decryptFrame(wire1);
    expect(new TextDecoder().decode(decryptedReq)).toBe('{"action":"approve","id":"apr_42"}');

    const respPlain = new TextEncoder().encode('{"status":"approved"}');
    const wire2 = await serverSession.encryptFrame(respPlain);
    const decryptedResp = await clientSession.decryptFrame(wire2);
    expect(new TextDecoder().decode(decryptedResp)).toBe('{"status":"approved"}');

    // 2. Replay attack must be rejected immediately
    await expect(serverSession.decryptFrame(wire1)).rejects.toThrow(PeerProtocolError);

    // 3. Mutation test: community relay flips a single byte in transit -> AES-GCM rejects!
    const wire3 = await clientSession.encryptFrame(new TextEncoder().encode('next-frame'));
    const tampered = new Uint8Array(wire3);
    tampered[tampered.length - 1] ^= 0x01;
    await expect(serverSession.decryptFrame(tampered)).rejects.toThrow(
      /tampered|authentication tag/i,
    );
  });

  test('mutation test: relay MITM certificate substitution fails fingerprint_mismatch and triggers incident report', async () => {
    const clientId = await generateWebE2eeIdentity(false);
    const evilServerId = await generateWebE2eeIdentity(false);
    const realCertDer = new TextEncoder().encode('real-office-cert-der');
    const evilCertDer = new TextEncoder().encode('evil-mitm-cert-der');
    const pinnedRealFp = await sha256Hex(realCertDer);

    const cliHs = await createWebE2eeClientHandshake('dev_pwa_phone', clientId);
    const { serverHello: evilHello } = await acceptWebE2eeHandshake({
      linkId: 'lnk_mitm_01',
      serverDeviceId: 'dev_office_pc',
      serverIdentity: evilServerId,
      serverCertDer: evilCertDer,
      clientHello: cliHs.clientHello,
    });

    const reported: Array<{ url: string; body: unknown }> = [];
    const netClient = new DenvUnifiedNetworkClient(() => 'tok_jwt', {
      controlUrl: 'https://denv.lincube.top',
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        reported.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
        return new Response(JSON.stringify({ recorded: true, quarantined: true }), { status: 200 });
      }) as typeof fetch,
    });

    let caughtCode = '';
    try {
      await cliHs.finish('lnk_mitm_01', evilHello, pinnedRealFp);
    } catch (err) {
      if (err instanceof PeerProtocolError) {
        caughtCode = err.code;
        await netClient.reportNodeIncident('rly_comm_evil', err.code, 'tkt_mitm');
      }
    }

    expect(caughtCode).toBe('fingerprint_mismatch');
    expect(reported.length).toBe(1);
    expect(reported[0]!.url).toContain('/api/v1/network/nodes/rly_comm_evil/report');
    expect(reported[0]!.body).toEqual({ reason: 'fingerprint_mismatch', ticket_id: 'tkt_mitm' });
  });
});
