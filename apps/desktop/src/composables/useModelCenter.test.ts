// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent } from 'vue'
import { createI18n } from 'vue-i18n'
import zhCN from '@/locales/zh-CN'
import { setHostAccessStatus } from '@/lib/hostAccess'
import { invalidateReadCache } from '@/lib/readCache'
import { setSelectedStorage } from '@/lib/storageScope'
import { useModelCenter, type ModelCenterContext } from './useModelCenter'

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
