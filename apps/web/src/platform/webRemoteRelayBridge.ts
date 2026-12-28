import {
  DEFAULT_DENV_CONTROL_URL,
  loadOrCreatePwaIdentity,
  PwaZeroTrustRelayClient,
  type PwaDeviceIdentity,
  type PwaRelayNode,
  type PwaRemoteDevice,
} from './webRelayE2eeTransport'

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export interface WebRemoteRelayBridge {
  setAccessToken(token: string): void
  setControlUrl(url: string): void
  listDevices(allowCommunity?: boolean): Promise<{
    user_id: string
    devices: PwaRemoteDevice[]
    relay_nodes: PwaRelayNode[]
  }>
  connectDevice(params: {
    targetDeviceId: string
    pinnedDesktopFingerprint256: string
    preferredNodeId?: string
    allowCommunity?: boolean
  }): Promise<{ linkId: string; nodeId: string; deviceId: string }>
  request<T = unknown>(req: {
    method: string
    path: string
    body?: unknown
    headers?: Record<string, string>
    timeoutMs?: number
  }): Promise<{ status: number; headers: Record<string, string>; body: T }>
  sendRaw(payload: Uint8Array): Promise<void>
  onMessage(handler: (payload: Uint8Array) => void): () => void
  status(): { connected: boolean; linkId: string | null; nodeId: string | null; deviceId: string | null }
  disconnect(): void
}

export function createWebRemoteRelayBridge(options?: {
  getAccessToken?: () => string | Promise<string>
  controlUrl?: string
  loadIdentity?: () => Promise<PwaDeviceIdentity>
  clientFactory?: (
    getAccessToken: () => Promise<string> | string,
    opts: { controlUrl?: string },
  ) => PwaZeroTrustRelayClient
}): WebRemoteRelayBridge {
  let tokenOverride = ''
  let controlUrlOverride = options?.controlUrl?.trim() || ''
  let cachedIdentity: PwaDeviceIdentity | null = null
  let activeTunnel: Awaited<ReturnType<PwaZeroTrustRelayClient['connectEncrypted']>> | null = null
  let activeTargetDeviceId: string | null = null
  let reqSeq = 0
  const listeners = new Set<(payload: Uint8Array) => void>()
  const pendingHttp = new Map<
    string,
    {
      resolve: (res: { status: number; headers: Record<string, string>; body: unknown }) => void
      reject: (err: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  const getToken = () => {
    if (tokenOverride) return tokenOverride
    if (options?.getAccessToken) return options.getAccessToken()
    try {
      return typeof localStorage !== 'undefined'
        ? localStorage.getItem('tinadec.denv.access-token') || ''
        : ''
    } catch {
      return ''
    }
  }

  const getControlUrl = () => {
    if (controlUrlOverride) return controlUrlOverride
    try {
      return typeof localStorage !== 'undefined'
        ? localStorage.getItem('tinadec.denv.control-url') || DEFAULT_DENV_CONTROL_URL
        : DEFAULT_DENV_CONTROL_URL
    } catch {
      return DEFAULT_DENV_CONTROL_URL
    }
  }

  const makeClient = () =>
    options?.clientFactory
      ? options.clientFactory(getToken, { controlUrl: getControlUrl() })
      : new PwaZeroTrustRelayClient(getToken, { controlUrl: getControlUrl() })

  const rejectAllPending = (reason: string) => {
    for (const [id, entry] of pendingHttp.entries()) {
      clearTimeout(entry.timer)
      entry.reject(new Error(reason))
      pendingHttp.delete(id)
    }
  }

  return {
    setAccessToken(token: string) {
      tokenOverride = token.trim()
      try {
        if (typeof localStorage === 'undefined') return
        if (tokenOverride) localStorage.setItem('tinadec.denv.access-token', tokenOverride)
        else localStorage.removeItem('tinadec.denv.access-token')
      } catch {
        // ignore storage errors
      }
    },
    setControlUrl(url: string) {
      controlUrlOverride = url.trim().replace(/\/+$/, '')
      try {
        if (typeof localStorage === 'undefined') return
        if (controlUrlOverride) localStorage.setItem('tinadec.denv.control-url', controlUrlOverride)
        else localStorage.removeItem('tinadec.denv.control-url')
      } catch {
        // ignore storage errors
      }
    },
    async listDevices(allowCommunity = false) {
      return await makeClient().discoverNetwork(allowCommunity)
    },
    async connectDevice(params) {
      if (activeTunnel) {
        activeTunnel.close()
        activeTunnel = null
        activeTargetDeviceId = null
        rejectAllPending('Remote relay reconnected')
      }
      if (!cachedIdentity) {
        cachedIdentity = await (options?.loadIdentity ? options.loadIdentity() : loadOrCreatePwaIdentity())
      }
      const tunnel = await makeClient().connectEncrypted({
        identity: cachedIdentity,
        targetDeviceId: params.targetDeviceId,
        pinnedDesktopFingerprint256: params.pinnedDesktopFingerprint256,
        preferredNodeId: params.preferredNodeId,
        allowCommunity: params.allowCommunity,
      })
      tunnel.onPlaintext((payload) => {
        try {
          const decoded = JSON.parse(textDecoder.decode(payload)) as {
            type?: string
            id?: string
            status?: number
            headers?: Record<string, string>
            body?: unknown
          }
          if (decoded?.type === 'http.res' && decoded.id && pendingHttp.has(decoded.id)) {
            const waiter = pendingHttp.get(decoded.id)!
            pendingHttp.delete(decoded.id)
            clearTimeout(waiter.timer)
            waiter.resolve({
              status: Number(decoded.status ?? 200),
              headers: decoded.headers ?? {},
              body: decoded.body,
            })
            return
          }
        } catch {
          // Non-JSON raw payload forwarded directly to subscribers.
        }
        for (const fn of listeners) fn(payload)
      })
      activeTunnel = tunnel
      activeTargetDeviceId = params.targetDeviceId
      return { linkId: tunnel.linkId, nodeId: tunnel.nodeId, deviceId: params.targetDeviceId }
    },
    async request<T = unknown>(req: {
      method: string
      path: string
      body?: unknown
      headers?: Record<string, string>
      timeoutMs?: number
    }) {
      if (!activeTunnel) {
        throw new Error('No active remote E2EE relay connection')
      }
      const id = `wreq_${++reqSeq}`
      const timeoutMs = req.timeoutMs ?? 20_000
      const responsePromise = new Promise<{ status: number; headers: Record<string, string>; body: T }>(
        (resolve, reject) => {
          const timer = setTimeout(() => {
            pendingHttp.delete(id)
            reject(new Error(`Remote relay request timed out (${req.method} ${req.path})`))
          }, timeoutMs)
          pendingHttp.set(id, {
            resolve: resolve as (res: { status: number; headers: Record<string, string>; body: unknown }) => void,
            reject,
            timer,
          })
        },
      )
      const frame = textEncoder.encode(
        JSON.stringify({
          type: 'http.req',
          id,
          method: req.method,
          path: req.path,
          headers: req.headers ?? {},
          body: req.body ?? null,
        }),
      )
      await activeTunnel.sendPlaintext(frame)
      return await responsePromise
    },
    async sendRaw(payload: Uint8Array) {
      if (!activeTunnel) throw new Error('No active remote E2EE relay connection')
      await activeTunnel.sendPlaintext(payload)
    },
    onMessage(handler) {
      listeners.add(handler)
      return () => {
        listeners.delete(handler)
      }
    },
    status() {
      return {
        connected: activeTunnel !== null,
        linkId: activeTunnel?.linkId ?? null,
        nodeId: activeTunnel?.nodeId ?? null,
        deviceId: activeTargetDeviceId,
      }
    },
    disconnect() {
      if (activeTunnel) {
        activeTunnel.close()
        activeTunnel = null
      }
      activeTargetDeviceId = null
      rejectAllPending('Remote relay disconnected')
    },
  }
}
