import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { ApiError } from '@/lib/apiError'
import {
  companionDenvBridgeApi,
  type CompanionDenvSyncItemDto,
  type CompanionDenvSyncToggleResponse,
  type OfficeDenvBindingDto,
  type OfficeDenvPairInput,
} from '@/lib/companionDenvBridgeApi'

export type DenvBindingStoreStatus = 'ok' | 'binding_store_corrupt'

export type {
  OfficeDenvBindingDto,
  OfficeDenvPairInput,
  CompanionDenvSyncItemDto,
  CompanionDenvSyncToggleResponse,
}

const bindings = ref<OfficeDenvBindingDto[]>([])
const storeStatus = ref<DenvBindingStoreStatus>('ok')
const storeError = ref<string | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)

function isStoreCorruptError(caught: unknown): boolean {
  return caught instanceof ApiError && caught.code === 'binding_store_corrupt'
}

function errorMessageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

function upsertBinding(next: OfficeDenvBindingDto): OfficeDenvBindingDto {
  const rest = bindings.value.filter((item) => item.id !== next.id)
  bindings.value = [next, ...rest]
  return next
}

export function resetDenvBindingsStateForTests(): void {
  bindings.value = []
  storeStatus.value = 'ok'
  storeError.value = null
  loading.value = false
  error.value = null
}

export function useDenvBindings(): {
  bindings: Ref<OfficeDenvBindingDto[]>
  storeStatus: Ref<DenvBindingStoreStatus>
  storeCorrupt: ComputedRef<boolean>
  storeError: Ref<string | null>
  loading: Ref<boolean>
  error: Ref<string | null>
  refreshBindings: () => Promise<OfficeDenvBindingDto[]>
  pairBinding: (input: OfficeDenvPairInput) => Promise<OfficeDenvBindingDto>
  reconnectBinding: (bindingId: string) => Promise<OfficeDenvBindingDto>
  unbindBinding: (bindingId: string) => Promise<{ ok: boolean; binding_id: string }>
  getCompanionSyncStates: (companionId: string) => Promise<CompanionDenvSyncItemDto[]>
  setCompanionSync: (
    companionId: string,
    bindingId: string,
    syncEnabled: boolean,
  ) => Promise<CompanionDenvSyncToggleResponse>
  updateBindingSyncedCount: (bindingId: string, syncedCount: number) => void
} {
  const storeCorrupt = computed(() => storeStatus.value === 'binding_store_corrupt')

  async function refreshBindings(): Promise<OfficeDenvBindingDto[]> {
    loading.value = true
    error.value = null
    storeStatus.value = 'ok'
    storeError.value = null
    try {
      if (typeof companionDenvBridgeApi.listBindingsWithDiagnostics === 'function') {
        const diag = await companionDenvBridgeApi.listBindingsWithDiagnostics()
        bindings.value = diag.items
        storeStatus.value = diag.storeCorrupt ? 'binding_store_corrupt' : 'ok'
        storeError.value = diag.storeError
      } else {
        const list = await companionDenvBridgeApi.listBindings()
        bindings.value = list
        storeStatus.value = list.some((item) => item.status === 'binding_store_corrupt')
          ? 'binding_store_corrupt'
          : 'ok'
      }
      return bindings.value
    } catch (caught) {
      if (isStoreCorruptError(caught)) {
        bindings.value = []
        storeStatus.value = 'binding_store_corrupt'
        storeError.value = errorMessageOf(caught)
        return []
      }
      error.value = errorMessageOf(caught)
      throw caught
    } finally {
      loading.value = false
    }
  }

  async function pairBinding(input: OfficeDenvPairInput): Promise<OfficeDenvBindingDto> {
    error.value = null
    const created = await companionDenvBridgeApi.pair(input)
    storeStatus.value = 'ok'
    storeError.value = null
    return upsertBinding(created)
  }

  async function reconnectBinding(bindingId: string): Promise<OfficeDenvBindingDto> {
    error.value = null
    const updated = await companionDenvBridgeApi.reconnectBinding(bindingId)
    const exists = bindings.value.some((item) => item.id === updated.id)
    bindings.value = exists
      ? bindings.value.map((item) => (item.id === updated.id ? updated : item))
      : [updated, ...bindings.value]
    return updated
  }

  async function unbindBinding(bindingId: string): Promise<{ ok: boolean; binding_id: string }> {
    error.value = null
    const res = await companionDenvBridgeApi.unbindBinding(bindingId)
    bindings.value = bindings.value.filter((item) => item.id !== bindingId)
    return res
  }

  async function getCompanionSyncStates(companionId: string): Promise<CompanionDenvSyncItemDto[]> {
    return companionDenvBridgeApi.listCompanionSyncSettings(companionId)
  }

  async function setCompanionSync(
    companionId: string,
    bindingId: string,
    syncEnabled: boolean,
  ): Promise<CompanionDenvSyncToggleResponse> {
    return companionDenvBridgeApi.setCompanionSyncEnabled(companionId, bindingId, syncEnabled)
  }

  function updateBindingSyncedCount(bindingId: string, syncedCount: number): void {
    bindings.value = bindings.value.map((row) =>
      row.id === bindingId ? { ...row, synced_companion_count: syncedCount } : row,
    )
  }

  return {
    bindings,
    storeStatus,
    storeCorrupt,
    storeError,
    loading,
    error,
    refreshBindings,
    pairBinding,
    reconnectBinding,
    unbindBinding,
    getCompanionSyncStates,
    setCompanionSync,
    updateBindingSyncedCount,
  }
}
