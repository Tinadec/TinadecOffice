// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent } from 'vue'
import { createI18n } from 'vue-i18n'
import zhCN from '@/locales/zh-CN'
import { setHostAccessStatus } from '@/lib/hostAccess'
import { invalidateReadCache } from '@/lib/readCache'
import { setSelectedStorage } from '@/lib/storageScope'
import { modelCatalogRevision, useModelCenter, type ModelCenterContext } from './useModelCenter'
import { resolveConfirmation, useNotifications } from './useNotifications'

const ready = { state: 'ready', managed: true } as const
const fetchMock = vi.fn()
const getHostStatus = vi.fn()

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function baseSnapshotParts(acpAdaptersPart: unknown) {
  return {
    providers: { ok: true, status: 200, data: [] },
    templates: { ok: true, status: 200, data: [] },
    routes: { ok: true, status: 200, data: [] },
    acp_adapters: acpAdaptersPart,
    model_readiness: { ok: true, status: 200, data: { status: 'ready', generated_at: '', receipt_id: 'r1', provider_count: 0, ready_provider_count: 0, warning_provider_count: 0, blocked_provider_count: 0, route_count: 0, ready_route_count: 0, warning_route_count: 0, blocked_route_count: 0, providers: [], routes: [], design_notes: [] } },
    catalog_readiness: { ok: true, status: 200, data: { status: 'ready', generated_at: '', receipt_id: 'r2', template_count: 0, ready_template_count: 0, warning_template_count: 0, blocked_template_count: 0, runtime_module_count: 0, configured_provider_count: 0, advisory_probe_template_count: 0, templates: [], design_notes: [] } },
    readiness: { ok: true, status: 200, data: { status: 'ready', items: [] } },
  }
}

function mountModelCenter() {
  let ctx!: ModelCenterContext
  const host = document.createElement('div')
  const app = createApp(defineComponent({
    setup() {
      ctx = useModelCenter()
      return () => null
    },
  }))
  app.use(createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhCN } }))
  app.mount(host)
  return { ctx, unmount: () => app.unmount() }
}

beforeEach(() => {
  invalidateReadCache()
  setHostAccessStatus(ready)
  setSelectedStorage('user')
  getHostStatus.mockReset().mockResolvedValue(ready)
  Object.defineProperty(window, 'tinadec', {
    configurable: true,
    value: { gatewayUrl: () => 'http://127.0.0.1:48730', getHostStatus, onHostStatusChanged: () => () => {} },
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  invalidateReadCache()
  setHostAccessStatus(ready)
  setSelectedStorage('user')
  vi.unstubAllGlobals()
  delete (window as unknown as { tinadec?: unknown }).tinadec
  fetchMock.mockReset()
})

describe('useModelCenter acp-adapters 501 handling', () => {
  it('treats snapshot acp_adapters 501 NOT_IMPLEMENTED as unsupported rather than a section failure', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/model-center/snapshot') {
        return json({
          parts: baseSnapshotParts({
            ok: false,
            status: 501,
            error: { status: 501, code: 'not_implemented', detail: 'Request failed.' },
          }),
        })
      }
      return json([])
    })

    const { ctx, unmount } = mountModelCenter()
    try {
      await ctx.loadModelCenter()
      expect(ctx.modelCenterFailure.value).toBeNull()
      expect(ctx.modelCenterPartialFailureSources.value).toEqual([])
      expect(ctx.modelCenterOverview.value?.capabilities.acp_adapter_read).toBe(false)
      expect(ctx.modelCenterOverview.value?.acp_runtimes).toEqual([])
    } finally {
      unmount()
    }
  })

  it('still reports real snapshot acp_adapters errors as partial failures', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/model-center/snapshot') {
        return json({
          parts: baseSnapshotParts({
            ok: false,
            status: 500,
            error: { status: 500, code: 'internal_error', detail: 'Core crashed' },
          }),
        })
      }
      return json([])
    })

    const { ctx, unmount } = mountModelCenter()
    try {
      await ctx.loadModelCenter()
      expect(ctx.modelCenterPartialFailureSources.value).toEqual(['acp-adapters'])
      expect(ctx.modelCenterFailure.value?.message).toContain('acp-adapters')
    } finally {
      unmount()
    }
  })

  it('treats fallback listAcpAdapters 501 NOT_IMPLEMENTED as unsupported rather than a section failure', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/model-center/snapshot') return json({ code: 'not_found' }, 404)
      if (path === '/api/v1/acp/adapters') {
        return json({ status: 501, code: 'not_implemented', detail: 'Not implemented' }, 501)
      }
      if (path === '/api/v1/readiness') return json({ status: 'ready', items: [] })
      if (path === '/api/v1/model-readiness' || path === '/api/v1/model-catalog-readiness') {
        return json({ status: 'ready', providers: [], routes: [], templates: [], design_notes: [] })
      }
      return json([])
    })

    const { ctx, unmount } = mountModelCenter()
    try {
      await ctx.loadModelCenter()
      expect(ctx.modelCenterFailure.value).toBeNull()
      expect(ctx.modelCenterPartialFailureSources.value).toEqual([])
      expect(ctx.modelCenterOverview.value?.capabilities.acp_adapter_read).toBe(false)
    } finally {
      unmount()
    }
  })
})

describe('removeModel', () => {
  function providerDto(models: string[]) {
    return {
      id: 'p1', driver: 'openai-compatible', display_name: 'Prov', connection_kind: 'api-key', enabled: true,
      model: models[0] ?? null, models, capabilities: ['chat'], status: 'configured', revision: 4,
    }
  }

  function installFetchMock(initialModels: string[], routes: unknown[], options: { failProviderPut?: boolean } = {}) {
    let currentModels = [...initialModels]
    let currentRoutes = JSON.parse(JSON.stringify(routes)) as Array<{ purpose: string; revision: number; candidates: Array<{ provider_instance_id: string; model: string | null; position: number }> }>
    const writes: Array<{ method: string; path: string }> = []
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname
      const method = init?.method ?? 'GET'
      if (method !== 'GET') writes.push({ method, path })
      if (path === '/api/v1/model-providers' && method === 'GET') return json([providerDto(currentModels)])
      if (path === '/api/v1/model-routes' && method === 'GET') return json(currentRoutes)
      if (path.startsWith('/api/v1/model-routes/') && method === 'PUT') {
        const purpose = decodeURIComponent(path.split('/').pop()!)
        const body = JSON.parse(String(init?.body)) as { candidates: Array<{ provider_instance_id: string; model: string | null }> }
        const route = currentRoutes.find((r) => r.purpose === purpose)!
        route.candidates = body.candidates.map((c, position) => ({ ...c, position }))
        route.revision += 1
        return json(route)
      }
      if (path === '/api/v1/model-providers/p1' && method === 'PUT') {
        if (options.failProviderPut) return json({ message: 'provider write failed' }, 500)
        const body = JSON.parse(String(init?.body)) as { models: string[]; model: string | null }
        currentModels = [...body.models]
        return json(providerDto(currentModels))
      }
      if (path === '/api/v1/model-center/snapshot') return json({ code: 'not_found' }, 404)
      if (path === '/api/v1/acp/adapters' || path === '/api/v1/model-provider-templates') return json([])
      return json({ status: 'ready', items: [] })
    })
    return { writes, models: () => currentModels, routes: () => currentRoutes }
  }

  async function confirmPending() {
    await vi.waitFor(() => expect(useNotifications().currentConfirmation.value).not.toBeNull())
    const id = useNotifications().currentConfirmation.value!.id
    resolveConfirmation(id, true)
  }

  it('removes the model from provider and routes using fresh rows and reports modelRemoved', async () => {
    const state = installFetchMock(['m1', 'm2'], [
      { purpose: 'chat', revision: 2, updated_at: '', candidates: [{ provider_instance_id: 'p1', model: 'm1', position: 0 }, { provider_instance_id: 'p1', model: 'm2', position: 1 }] },
    ])
    const { ctx, unmount } = mountModelCenter()
    try {
      await ctx.loadModelCenter()
      const pending = ctx.removeModel('p1', 'm1')
      await confirmPending()
      await pending
      expect(state.models()).toEqual(['m2'])
      expect(state.routes()[0].candidates.map((c) => c.model)).toEqual(['m2'])
    } finally {
      unmount()
    }
  })

  it('refuses before any write when removal empties a route', async () => {
    const state = installFetchMock(['m1'], [
      { purpose: 'chat', revision: 2, updated_at: '', candidates: [{ provider_instance_id: 'p1', model: 'm1', position: 0 }] },
    ])
    const { ctx, unmount } = mountModelCenter()
    try {
      await ctx.loadModelCenter()
      const pending = ctx.removeModel('p1', 'm1')
      await confirmPending()
      await pending
      expect(state.writes).toEqual([])
      expect(state.models()).toEqual(['m1'])
    } finally {
      unmount()
    }
  })

  it('does not claim removal succeeded when provider save fails after route cleanup', async () => {
    const state = installFetchMock(['m1', 'm2'], [
      { purpose: 'chat', revision: 2, updated_at: '', candidates: [{ provider_instance_id: 'p1', model: 'm1', position: 0 }, { provider_instance_id: 'p1', model: 'm2', position: 1 }] },
    ], { failProviderPut: true })
    const { ctx, unmount } = mountModelCenter()
    try {
      await ctx.loadModelCenter()
      const pending = ctx.removeModel('p1', 'm1')
      await confirmPending()
      await pending
      expect(state.routes()[0].candidates).toHaveLength(1)
      expect(state.models()).toEqual(['m1', 'm2'])
      expect(useNotifications().items.value.some((item) => item.message.includes('模型仍保留在供应商中'))).toBe(true)
    } finally {
      unmount()
    }
  })
})

describe('setDefaultChatModel', () => {
  it('bumps modelCatalogRevision so the composer selector re-reads the new default', async () => {
    const route = { purpose: 'chat', revision: 2, updated_at: '', candidates: [{ provider_instance_id: 'p1', model: 'm2', position: 0 }] }
    const providers = [{
      id: 'p1', driver: 'openai-compatible', display_name: 'Prov', connection_kind: 'api-key', enabled: true,
      model: 'm2', models: ['m1', 'm2'], capabilities: ['chat'], status: 'configured', revision: 4,
    }]
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname
      const method = init?.method ?? 'GET'
      if (path === '/api/v1/model-routes/chat' && method === 'PUT') {
        route.revision += 1
        route.candidates = [{ provider_instance_id: 'p1', model: 'm1', position: 0 }, { provider_instance_id: 'p1', model: 'm2', position: 1 }]
        return json(route)
      }
      if (path === '/api/v1/model-center/snapshot') {
        return json({
          parts: {
            ...baseSnapshotParts({ ok: true, status: 200, data: [] }),
            providers: { ok: true, status: 200, data: providers },
            routes: { ok: true, status: 200, data: [route] },
          },
        })
      }
      return json([])
    })
    const { ctx, unmount } = mountModelCenter()
    try {
      await ctx.loadModelCenter()
      const before = modelCatalogRevision.value
      await ctx.setDefaultChatModel('p1', 'm1')
      expect(route.candidates[0].model).toBe('m1')
      expect(modelCatalogRevision.value).toBe(before + 1)
    } finally {
      unmount()
    }
  })
})
