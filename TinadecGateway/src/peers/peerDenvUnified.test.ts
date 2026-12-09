import { describe, expect, test } from 'bun:test';
import { Elysia } from 'elysia';
import { createWebAuthRuntime } from '../webAuth.js';
import { PeerClientPool, type PeerDeviceRecord } from './peerClientPool.js';
import { normalizePeerAccessPolicy, parseAllowedCompanionIds, type PeerAccessPolicy } from './peerPolicyGuard.js';
import { PeerProtocolError } from './peerProtocol.js';
import { registerPeerRoutes } from './peerProxyRoutes.js';
import type { PeerTlsServer } from './peerTlsServer.js';
import { inferPeerTransportKind } from './peerTransport.js';

function createStubTlsServer(): { server: PeerTlsServer; kicked: string[] } {
  const kicked: string[] = [];
  const server = {
    providerProxy: {
      maybeAttachOutboundProxyToken: async () => undefined,
      registerEndpoints: () => undefined,
    },
    getRuntimeStatus: () => ({
      enabled: false,
      listening: false,
      displayName: 'Local-Host',
      configuredPort: 48735,
      actualListenPort: null,
      portConflict: false,
      localDeviceId: 'dev_local_1',
      localFingerprint: 'a'.repeat(64),
    }),
    syncFromCore: async () => ({
      enabled: false,
      listening: false,
      displayName: 'Local-Host',
      configuredPort: 48735,
      actualListenPort: null,
      portConflict: false,
      localDeviceId: 'dev_local_1',
      localFingerprint: 'a'.repeat(64),
    }),
    kickController: (id: string) => {
      kicked.push(id);
    },
  } as unknown as PeerTlsServer;
  return { server, kicked };
}

describe('Unified Peers + Denv Gateway proxy routes', () => {
  test('routes transport=denv pair, devices list, connect/disconnect, and companion_mode policy straight to Core without mTLS dialing', async () => {
    const coreCalls: Array<{ path: string; method: string; body?: unknown }> = [];
    const denvDevice: PeerDeviceRecord = {
      device_id: 'denv:bind_1',
      display_name: 'Acme Workspace',
      transport: 'denv',
      address: 'https://denv.acme.test',
      remote_device_id: 'ofn_node_1',
      certificate_fingerprint: 'a'.repeat(64),
      protocol_major: 1,
      protocol_minor: 0,
      account_identity: 'https://denv.acme.test',
      organization_id: 'chn_acme',
      paired_at: 1700000000000,
      last_connected_at: 1700000001000,
      connection_desired: true,
      adopt_sessions: false,
      last_state: 'ready',
      last_failure_code: null,
      access_revision: 'rev_1',
      denv_binding_id: 'bind_1',
      denv_node_id: 'ofn_node_1',
      denv_space_name: 'Acme Workspace',
      denv_status: 'connected',
      denv_paused: false,
      synced_companion_count: 2,
      total_companion_count: 3,
    };

    let mTlsPairCalled = false;
    let mTlsConnectCalled = false;
    const pool = {
      setProviderProxyRuntime: () => undefined,
      getLiveState: () => null,
      pairWithPeer: async () => {
        mTlsPairCalled = true;
        throw new Error('mTLS pairWithPeer must NOT be called for transport=denv');
      },
      connectDevice: async () => {
        mTlsConnectCalled = true;
        throw new Error('mTLS connectDevice must NOT be called for denv: devices');
      },
      disconnectDevice: async () => {
        throw new Error('mTLS disconnectDevice must NOT be called for denv: devices');
      },
      removeDevice: () => undefined,
      upsertMetadata: () => undefined,
      proxyHttpRequest: async () => new Response('not used', { status: 500 }),
    } as unknown as PeerClientPool;

    const { server: tlsServer } = createStubTlsServer();
    const app = new Elysia();
    registerPeerRoutes(app, {
      peerTlsServer: tlsServer,
      peerClientPool: pool,
      forwardHeaders: () => ({ 'x-tinadec-principal': 'local-user' }),
      keepStreamOpen: () => undefined,
      webAuthRuntime: createWebAuthRuntime(),
      mode: 'local',
      trustProxy: 'none',
      proxyCoreJson: async (path: string, opts?: { method?: string; body?: unknown }) => {
        coreCalls.push({ path, method: opts?.method ?? 'GET', body: opts?.body });
        if (path === '/api/v1/peers/devices/pair' && opts?.method === 'POST') {
          return { status: 201, data: denvDevice };
        }
        if (path === '/api/v1/peers/devices' && (opts?.method ?? 'GET') === 'GET') {
          return { status: 200, data: { devices: [denvDevice] } };
        }
        if (path === '/api/v1/peers/devices/denv%3Abind_1/connect' && opts?.method === 'POST') {
          return { status: 200, data: { ...denvDevice, last_state: 'ready', denv_status: 'connected' } };
        }
        if (path === '/api/v1/peers/devices/denv%3Abind_1/disconnect' && opts?.method === 'POST') {
          return { status: 200, data: { ...denvDevice, last_state: 'disconnected', denv_status: 'offline' } };
        }
        if (path === '/api/v1/peers/grants/denv%3Abind_1/policy' && opts?.method === 'PUT') {
          return {
            status: 200,
            data: {
              grant_id: 'grant_1',
              controller_device_id: 'denv:bind_1',
              display_name: 'Acme Workspace',
              transport: 'denv',
              certificate_fingerprint: 'a'.repeat(64),
              account_identity: 'https://denv.acme.test',
              organization_id: 'chn_acme',
              granted_at: 1700000000000,
              last_controlled_at: null,
              revoked_at: null,
              policy: {
                controller_device_id: 'denv:bind_1',
                role: 'operator',
                workspace_mode: 'selected',
                workspace_ids: ['proj_1'],
                allow_non_workspace_sessions: false,
                sync_all_sessions: false,
                allow_agent_delegation: true,
                allow_provider_proxy: false,
                companion_mode: 'selected',
                companion_ids: ['cmp_1'],
                revision: 'rev_2',
                updated_at: 1700000002000,
              },
            },
          };
        }
        return { status: 404, data: { code: 'not_found' } };
      },
    });

    // 1. Pair Denv channel via unified /api/v1/peers/devices/pair
    const pairResp = await app.handle(
      new Request('http://127.0.0.1/api/v1/peers/devices/pair', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          transport: 'denv',
          server_url: 'https://denv.acme.test',
          code: 'TND-ABCDE-FGHIJ-KLMNO-PQRST',
        }),
      }),
    );
    expect(pairResp.status).toBe(201);
    expect(mTlsPairCalled).toBe(false);
    const pairJson = (await pairResp.json()) as PeerDeviceRecord;
    expect(pairJson.transport).toBe('denv');
    expect(pairJson.device_id).toBe('denv:bind_1');
    expect(pairJson.synced_companion_count).toBe(2);

    // 2. List unified devices preserves transport=denv live metadata
    const listResp = await app.handle(new Request('http://127.0.0.1/api/v1/peers/devices'));
    expect(listResp.status).toBe(200);
    const listJson = (await listResp.json()) as { devices: PeerDeviceRecord[] };
    expect(listJson.devices).toHaveLength(1);
    expect(listJson.devices[0]?.transport).toBe('denv');
    expect(listJson.devices[0]?.denv_status).toBe('connected');

    // 3. Connect & disconnect denv: device routes straight to Core
    const connResp = await app.handle(
      new Request('http://127.0.0.1/api/v1/peers/devices/denv:bind_1/connect', { method: 'POST' }),
    );
    expect(connResp.status).toBe(200);
    expect(mTlsConnectCalled).toBe(false);

    const discResp = await app.handle(
      new Request('http://127.0.0.1/api/v1/peers/devices/denv:bind_1/disconnect', { method: 'POST' }),
    );
    expect(discResp.status).toBe(200);
    const discJson = (await discResp.json()) as PeerDeviceRecord;
    expect(discJson.last_state).toBe('disconnected');

    // 4. Unified policy PUT forwards companion_mode + companion_ids verbatim
    const policyResp = await app.handle(
      new Request('http://127.0.0.1/api/v1/peers/grants/denv:bind_1/policy', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          role: 'operator',
          workspace_mode: 'selected',
          workspace_ids: ['proj_1'],
          allow_agent_delegation: true,
          companion_mode: 'selected',
          companion_ids: ['cmp_1'],
        }),
      }),
    );
    expect(policyResp.status).toBe(200);
    const policyCall = coreCalls.find((c) => c.path === '/api/v1/peers/grants/denv%3Abind_1/policy');
    expect(policyCall?.body).toMatchObject({
      companion_mode: 'selected',
      companion_ids: ['cmp_1'],
      allow_agent_delegation: true,
    });
  });

  test('PeerClientPool.start skips mTLS dialing for transport=denv devices', async () => {
    let dialAttempted = false;
    const pool = new PeerClientPool({
      coreUrl: () => 'http://127.0.0.1:48731',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            devices: [
              {
                device_id: 'denv:bind_1',
                display_name: 'Denv Space',
                transport: 'denv',
                address: 'https://denv.acme.test',
                remote_device_id: 'ofn_1',
                certificate_fingerprint: 'a'.repeat(64),
                protocol_major: 1,
                protocol_minor: 0,
                paired_at: 1,
                last_connected_at: 1,
                connection_desired: true,
                adopt_sessions: false,
                last_state: 'ready',
                last_failure_code: null,
                access_revision: null,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch,
      lanTransport: {
        kind: 'lan',
        canHandleAddress: () => true,
        connect: async () => {
          dialAttempted = true;
          throw new Error('LAN mTLS must never dial transport=denv');
        },
      },
    });

    await pool.start();
    await pool.stop();
    expect(dialAttempted).toBe(false);
    expect(pool.getLiveState('denv:bind_1')).toBeNull();
  });

  test('mTLS peerTransport & PeerClientPool explicitly reject transport=denv with unsupported_transport (NEVER fall back to LAN)', async () => {
    // 1. inferPeerTransportKind strictly rejects 'denv' and 'denv:' addresses
    try {
      inferPeerTransportKind('https://denv.acme.test', 'denv');
      throw new Error('Expected inferPeerTransportKind to reject explicit denv transport');
    } catch (err) {
      expect(err).toBeInstanceOf(PeerProtocolError);
      expect((err as PeerProtocolError).code).toBe('unsupported_transport');
    }

    try {
      inferPeerTransportKind('denv:bind_1');
      throw new Error('Expected inferPeerTransportKind to reject denv: address');
    } catch (err) {
      expect(err).toBeInstanceOf(PeerProtocolError);
      expect((err as PeerProtocolError).code).toBe('unsupported_transport');
    }

    // 2. PeerClientPool pairWithPeer / probeAddress / connectDevice reject 'denv' with unsupported_transport (0 LAN calls!)
    let lanDialed = false;
    const pool = new PeerClientPool({
      coreUrl: () => 'http://127.0.0.1:48731',
      lanTransport: {
        kind: 'lan',
        canHandleAddress: () => true,
        connect: async () => {
          lanDialed = true;
          throw new Error('defaultLanTransport must NEVER be reached for denv');
        },
      },
    });

    await expect(
      pool.pairWithPeer({
        transport: 'denv',
        address: 'https://denv.acme.test',
        pairing_code: 'TND-12345',
        expected_fingerprint: 'a'.repeat(64),
      }),
    ).rejects.toMatchObject({ code: 'unsupported_transport' });

    await expect(pool.probeAddress('https://denv.acme.test', 'denv')).rejects.toMatchObject({
      code: 'unsupported_transport',
    });

    await expect(pool.connectDevice('denv:bind_1')).rejects.toMatchObject({
      code: 'unsupported_transport',
    });

    expect(lanDialed).toBe(false);
  });

  test('peerPolicyGuard normalizes and preserves companion_mode and companion_ids on PeerAccessPolicy', () => {
    const rawSelected: PeerAccessPolicy = {
      controller_device_id: 'denv:bind_1',
      role: 'operator',
      workspace_mode: 'all',
      companion_mode: 'selected',
      companion_ids: ['cmp_1', 'cmp_2', 'cmp_1'],
      revision: 'rev_10',
    };
    const normalizedSelected = normalizePeerAccessPolicy(rawSelected);
    expect(normalizedSelected.companion_mode).toBe('selected');
    expect(normalizedSelected.companion_ids).toEqual(['cmp_1', 'cmp_2']);
    expect([...parseAllowedCompanionIds(normalizedSelected)]).toEqual(['cmp_1', 'cmp_2']);

    const rawNone = normalizePeerAccessPolicy({
      controller_device_id: 'denv:bind_1',
      role: 'operator',
      workspace_mode: 'all',
      companion_mode: 'none',
      companion_ids: ['cmp_1'],
      revision: 'rev_11',
    });
    expect(rawNone.companion_mode).toBe('none');
    expect(rawNone.companion_ids).toEqual([]);

    const rawDefault = normalizePeerAccessPolicy({
      controller_device_id: 'lan_ctrl_1',
      role: 'operator',
      workspace_mode: 'all',
      revision: 'rev_12',
    });
    expect(rawDefault.companion_mode).toBe('all');
    expect(rawDefault.companion_ids).toEqual([]);
  });
});
