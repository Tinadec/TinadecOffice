import { describe, expect, it } from 'bun:test'
import { createWebRemoteRelayBridge } from './webRemoteRelayBridge'
import { createEphemeralPwaIdentity, type PwaZeroTrustRelayClient } from './webRelayE2eeTransport'

describe('createWebRemoteRelayBridge', () => {
  it('lists devices, connects E2EE tunnel, correlates http.req/http.res, emits raw messages, and disconnects cleanly', async () => {
    let onPlaintextHandler: ((payload: Uint8Array) => void) | null = null
    let closed = false
    const sent: Uint8Array[] = []
    const enc = new TextEncoder()
    const dec = new TextDecoder()

    const fakeClient = {
      async discoverNetwork() {
        return {
          user_id: 'usr_1',
          devices: [{
            device_id: 'dev_desktop_1',
            device_kind: 'office_desktop',
            display_name: 'Studio-PC',
            cert_fingerprint256: 'abc123',
            online: true,
            candidates: [],
          }],
          relay_nodes: [{
            node_id: 'node_us_cap',
            scope: 'official' as const,
            transport_backend: 'wss',
            endpoint_url: 'https://us-cap.relay.lincube.top',
            region: 'us-west',
            reputation_score: 100,
          }],
        }
      },
      async connectEncrypted() {
        return {
          linkId: 'lnk_web_1',
          nodeId: 'node_us_cap',
          async sendPlaintext(payload: Uint8Array) {
            sent.push(payload)
            const msg = JSON.parse(dec.decode(payload))
            if (msg.type === 'http.req') {
              queueMicrotask(() => {
                onPlaintextHandler?.(
                  enc.encode(JSON.stringify({
                    type: 'http.res',
                    id: msg.id,
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                    body: { ok: true, path: msg.path },
                  })),
                )
              })
            }
          },
          onPlaintext(handler: (payload: Uint8Array) => void) {
            onPlaintextHandler = handler
          },
          close() {
            closed = true
          },
        }
      },
    } as unknown as PwaZeroTrustRelayClient

    const bridge = createWebRemoteRelayBridge({
      getAccessToken: () => 'tok_1',
      loadIdentity: () => createEphemeralPwaIdentity(),
      clientFactory: () => fakeClient,
    })

    expect(bridge.status().connected).toBe(false)
    const dir = await bridge.listDevices()
    expect(dir.devices[0]?.device_id).toBe('dev_desktop_1')

    const conn = await bridge.connectDevice({
      targetDeviceId: 'dev_desktop_1',
      pinnedDesktopFingerprint256: 'abc123',
    })
    expect(conn.linkId).toBe('lnk_web_1')
    expect(bridge.status().connected).toBe(true)

    const rawSeen: string[] = []
    const unsub = bridge.onMessage((p) => rawSeen.push(dec.decode(p)))

    const res = await bridge.request<{ ok: boolean; path: string }>({
      method: 'GET',
      path: '/api/v1/health',
    })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, path: '/api/v1/health' })
    expect(rawSeen.length).toBe(0) // http.res consumed by request()

    onPlaintextHandler?.(enc.encode('raw-event-frame'))
    expect(rawSeen).toEqual(['raw-event-frame'])

    unsub()
    bridge.disconnect()
    expect(closed).toBe(true)
    expect(bridge.status().connected).toBe(false)
    expect(sent.length).toBe(1)
  })
})
