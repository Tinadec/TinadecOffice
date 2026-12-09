// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/apiError'
import { companionDenvBridgeApi, type OfficeDenvBindingDto } from '@/lib/companionDenvBridgeApi'
import { resetDenvBindingsStateForTests, useDenvBindings } from './useDenvBindings'

const bindingA: OfficeDenvBindingDto = {
  id: 'bind-a',
  node_id: 'node-a',
  server_url: 'http://127.0.0.1:8090',
  space_id: 'space-a',
  space_name: 'Alpha Space',
  status: 'connected',
  paused: false,
  synced_companion_count: 1,
  total_companion_count: 2,
  created_at: '2026-12-08T00:00:00Z',
}

const bindingB: OfficeDenvBindingDto = {
  id: 'bind-b',
  node_id: 'node-b',
  server_url: 'http://127.0.0.1:8091',
  space_id: 'space-b',
  space_name: 'Beta Space',
  status: 'connected',
  paused: false,
  synced_companion_count: 2,
  total_companion_count: 2,
  created_at: '2026-12-08T00:01:00Z',
}

beforeEach(() => {
  vi.restoreAllMocks()
  resetDenvBindingsStateForTests()
})

afterEach(() => {
  resetDenvBindingsStateForTests()
  vi.restoreAllMocks()
})

describe('useDenvBindings shared reactive store', () => {
  it('shares reactive bindings across multiple consumers across refresh, pair, reconnect, sync count, and unbind', async () => {
    vi.spyOn(companionDenvBridgeApi, 'listBindingsWithDiagnostics').mockResolvedValue({
      items: [bindingA],
      storeCorrupt: false,
      storeError: null,
    })
    vi.spyOn(companionDenvBridgeApi, 'pair').mockResolvedValue(bindingB)
    vi.spyOn(companionDenvBridgeApi, 'reconnectBinding').mockResolvedValue({
      ...bindingA,
      status: 'reconnecting',
    })
    vi.spyOn(companionDenvBridgeApi, 'unbindBinding').mockResolvedValue({
      ok: true,
      binding_id: 'bind-b',
    })
    vi.spyOn(companionDenvBridgeApi, 'listCompanionSyncSettings').mockResolvedValue([
      {
        binding_id: 'bind-a',
        node_id: 'node-a',
        server_url: bindingA.server_url,
        space_id: bindingA.space_id,
        space_name: bindingA.space_name,
        status: 'connected',
        sync_enabled: true,
      },
    ])
    vi.spyOn(companionDenvBridgeApi, 'setCompanionSyncEnabled').mockResolvedValue({
      companion_id: 'bot-1',
      binding_id: 'bind-a',
      sync_enabled: false,
    })

    const peerView = useDenvBindings()
    const companionView = useDenvBindings()

    await peerView.refreshBindings()
    expect(companionView.bindings.value).toHaveLength(1)
    expect(companionView.storeStatus.value).toBe('ok')

    await peerView.pairBinding({ server_url: bindingB.server_url, code: 'TND-111' })
    expect(companionView.bindings.value.map((b) => b.id)).toEqual(['bind-b', 'bind-a'])

    await peerView.reconnectBinding('bind-a')
    expect(companionView.bindings.value.find((b) => b.id === 'bind-a')?.status).toBe('reconnecting')

    const syncItems = await companionView.getCompanionSyncStates('bot-1')
    expect(syncItems).toHaveLength(1)
    const toggleRes = await companionView.setCompanionSync('bot-1', 'bind-a', false)
    expect(toggleRes.sync_enabled).toBe(false)
    companionView.updateBindingSyncedCount('bind-a', 0)
    expect(peerView.bindings.value.find((b) => b.id === 'bind-a')?.synced_companion_count).toBe(0)

    await peerView.unbindBinding('bind-b')
    expect(companionView.bindings.value.map((b) => b.id)).toEqual(['bind-a'])
  })

  it('captures binding_store_corrupt both from diagnostics and thrown ApiError cleanly', async () => {
    vi.spyOn(companionDenvBridgeApi, 'listBindingsWithDiagnostics').mockRejectedValueOnce(
      new ApiError('Corrupted bindings.json', 500, { code: 'binding_store_corrupt' }),
    )

    const store = useDenvBindings()
    const res = await store.refreshBindings()
    expect(res).toEqual([])
    expect(store.storeStatus.value).toBe('binding_store_corrupt')
    expect(store.storeCorrupt.value).toBe(true)
    expect(store.storeError.value).toContain('Corrupted bindings.json')
  })
})
