<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Globe,
  Link2,
  Loader2,
  RefreshCw,
  Server,
  Trash2,
} from '@lucide/vue'
import { UiBadge, UiButton, UiSwitch } from '@/components/ui'
import CompanionAvatar from './CompanionAvatar.vue'
import { ApiError } from '@/lib/apiError'
import { useNotifications } from '@/composables/useNotifications'
import { useDenvWindow } from '@/composables/useDenvWindow'
import { toErrorState } from '@/composables/useErrorState'
import {
  companionDenvBridgeApi,
  parsePairingInput,
  type CompanionDenvSyncItemDto,
  type OfficeDenvBindingDto,
} from '@/lib/companionDenvBridgeApi'
import type { CompanionSummary } from '@/lib/companionApi'

const props = withDefaults(defineProps<{
  companions?: readonly CompanionSummary[]
  live2dSlugs?: readonly string[]
}>(), {
  companions: () => [],
  live2dSlugs: () => [],
})

const emit = defineEmits<{
  back: []
  'bindings-changed': [bindings: OfficeDenvBindingDto[]]
}>()

const { t } = useI18n()
const { confirm, notify } = useNotifications()
const { denvStatus, denvOpening, openDenvWindow } = useDenvWindow()

const bindings = ref<OfficeDenvBindingDto[]>([])
const loading = ref(false)
const loadError = ref('')
const storeCorrupt = ref(false)
const storeErrorDetail = ref<string | null>(null)

const pairing = ref(false)
const pairError = ref('')
const form = reactive({
  serverUrl: '',
  code: '',
  nodeName: '',
})

const busyBindingIds = ref<Record<string, boolean>>({})
const expandedBindingId = ref<string | null>(null)
const syncMapByBinding = ref<Record<string, Record<string, boolean>>>({})
const syncLoadingBinding = ref<string | null>(null)
const syncSavingKey = ref<Record<string, boolean>>({})

const activeCompanions = computed(() =>
  props.companions.filter((bot) => bot.status !== 'archived'),
)

function statusLabel(binding: OfficeDenvBindingDto): { text: string; cls: string } {
  if (binding.paused) {
    return { text: t('companionCenter.denvBridge.statusPaused'), cls: 'is-paused' }
  }
  switch (binding.status) {
    case 'connected':
      return { text: t('companionCenter.denvBridge.statusConnected'), cls: 'is-connected' }
    case 'connecting':
      return { text: t('companionCenter.denvBridge.statusConnecting'), cls: 'is-reconnecting' }
    case 'reconnecting':
      return { text: t('companionCenter.denvBridge.statusReconnecting'), cls: 'is-reconnecting' }
    case 'paused':
      return { text: t('companionCenter.denvBridge.statusPaused'), cls: 'is-paused' }
    case 'credential_error':
      return { text: t('companionCenter.denvBridge.statusCredentialError'), cls: 'is-error' }
    case 'binding_store_corrupt':
      return { text: t('companionCenter.denvBridge.statusStoreCorrupt'), cls: 'is-error' }
    case 'error':
      return { text: t('companionCenter.denvBridge.statusError'), cls: 'is-error' }
    default:
      return { text: t('companionCenter.denvBridge.statusOffline'), cls: 'is-offline' }
  }
}

function isStoreCorruptError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  return error.code === 'binding_store_corrupt'
}

async function loadBindings() {
  loading.value = true
  loadError.value = ''
  storeCorrupt.value = false
  storeErrorDetail.value = null
  try {
    if (typeof companionDenvBridgeApi.listBindingsWithDiagnostics === 'function') {
      const diag = await companionDenvBridgeApi.listBindingsWithDiagnostics()
      bindings.value = diag.items
      storeCorrupt.value = diag.storeCorrupt
      storeErrorDetail.value = diag.storeError
    } else {
      bindings.value = await companionDenvBridgeApi.listBindings()
      storeCorrupt.value = bindings.value.some((item) => item.status === 'binding_store_corrupt')
    }
    emit('bindings-changed', bindings.value)
  } catch (error) {
    if (isStoreCorruptError(error)) {
      storeCorrupt.value = true
      storeErrorDetail.value = toErrorState(error, t('companionCenter.denvBridge.storeCorruptAlert')).message
      bindings.value = []
      return
    }
    loadError.value = toErrorState(error, t('settings.companions.loadFailed')).message
  } finally {
    loading.value = false
  }
}

function onPairingCodeInput(event: Event) {
  const value = (event.target as HTMLInputElement).value
  const parsed = parsePairingInput(value)
  if (parsed) {
    if (parsed.server_url) form.serverUrl = parsed.server_url
    if (parsed.code) form.code = parsed.code
  } else {
    form.code = value
  }
}

async function submitPair() {
  const serverUrl = form.serverUrl.trim()
  const code = form.code.trim()
  if (!serverUrl || !code) {
    pairError.value = t('companionCenter.denvBridge.pairRequired')
    return
  }
  pairing.value = true
  pairError.value = ''
  try {
    const created = await companionDenvBridgeApi.pair({
      server_url: serverUrl,
      code,
      node_name: form.nodeName.trim() || null,
    })
    const rest = bindings.value.filter((item) => item.id !== created.id)
    bindings.value = [created, ...rest]
    form.code = ''
    form.nodeName = ''
    emit('bindings-changed', bindings.value)
    notify.success({ title: t('companionCenter.denvBridge.pairSuccess'), message: created.space_name })
  } catch (error) {
    pairError.value = toErrorState(error, t('settings.companions.saveFailed')).message
  } finally {
    pairing.value = false
  }
}

async function reconnect(binding: OfficeDenvBindingDto) {
  if (busyBindingIds.value[binding.id]) return
  busyBindingIds.value = { ...busyBindingIds.value, [binding.id]: true }
  try {
    const updated = await companionDenvBridgeApi.reconnectBinding(binding.id)
    bindings.value = bindings.value.map((item) => (item.id === updated.id ? updated : item))
    emit('bindings-changed', bindings.value)
  } catch (error) {
    notify.error(error)
  } finally {
    busyBindingIds.value = { ...busyBindingIds.value, [binding.id]: false }
  }
}

async function unbind(binding: OfficeDenvBindingDto) {
  if (busyBindingIds.value[binding.id]) return
  const ok = await confirm({
    title: t('companionCenter.denvBridge.unbindConfirmTitle'),
    message: t('companionCenter.denvBridge.unbindConfirmMessage'),
    confirmLabel: t('companionCenter.denvBridge.unbind'),
    cancelLabel: t('common.cancel'),
    destructive: true,
  })
  if (!ok) return
  busyBindingIds.value = { ...busyBindingIds.value, [binding.id]: true }
  try {
    await companionDenvBridgeApi.unbindBinding(binding.id)
    bindings.value = bindings.value.filter((item) => item.id !== binding.id)
    if (expandedBindingId.value === binding.id) expandedBindingId.value = null
    emit('bindings-changed', bindings.value)
  } catch (error) {
    notify.error(error)
  } finally {
    busyBindingIds.value = { ...busyBindingIds.value, [binding.id]: false }
  }
}

async function loadSyncOverviewForBinding(bindingId: string) {
  syncLoadingBinding.value = bindingId
  try {
    const entries: Record<string, boolean> = {}
    await Promise.all(
      activeCompanions.value.map(async (bot) => {
        try {
          const items: CompanionDenvSyncItemDto[] = await companionDenvBridgeApi.listCompanionSyncSettings(bot.id)
          const match = items.find((row) => row.binding_id === bindingId)
          entries[bot.id] = match ? match.sync_enabled : true
        } catch {
          entries[bot.id] = true
        }
      }),
    )
    syncMapByBinding.value = {
      ...syncMapByBinding.value,
      [bindingId]: entries,
    }
  } finally {
    if (syncLoadingBinding.value === bindingId) syncLoadingBinding.value = null
  }
}

function toggleExpandBinding(bindingId: string) {
  if (expandedBindingId.value === bindingId) {
    expandedBindingId.value = null
    return
  }
  expandedBindingId.value = bindingId
  void loadSyncOverviewForBinding(bindingId)
}

function isCompanionSynced(bindingId: string, companionId: string): boolean {
  const map = syncMapByBinding.value[bindingId]
  if (!map || typeof map[companionId] !== 'boolean') return true
  return map[companionId]!
}

async function toggleCompanionSync(bindingId: string, companionId: string, nextValue: boolean) {
  const key = `${bindingId}:${companionId}`
  if (syncSavingKey.value[key]) return
  syncSavingKey.value = { ...syncSavingKey.value, [key]: true }
  const prev = isCompanionSynced(bindingId, companionId)
  syncMapByBinding.value = {
    ...syncMapByBinding.value,
    [bindingId]: { ...(syncMapByBinding.value[bindingId] ?? {}), [companionId]: nextValue },
  }
  try {
    const res = await companionDenvBridgeApi.setCompanionSyncEnabled(companionId, bindingId, nextValue)
    syncMapByBinding.value = {
      ...syncMapByBinding.value,
      [bindingId]: { ...(syncMapByBinding.value[bindingId] ?? {}), [companionId]: res.sync_enabled },
    }
    const syncedCount = Object.values(syncMapByBinding.value[bindingId] ?? {}).filter(Boolean).length
    bindings.value = bindings.value.map((row) =>
      row.id === bindingId ? { ...row, synced_companion_count: syncedCount } : row,
    )
    emit('bindings-changed', bindings.value)
  } catch (error) {
    syncMapByBinding.value = {
      ...syncMapByBinding.value,
      [bindingId]: { ...(syncMapByBinding.value[bindingId] ?? {}), [companionId]: prev },
    }
    notify.error(error)
  } finally {
    syncSavingKey.value = { ...syncSavingKey.value, [key]: false }
  }
}

watch(
  () => activeCompanions.value.map((c) => c.id).join(','),
  () => {
    if (expandedBindingId.value) {
      void loadSyncOverviewForBinding(expandedBindingId.value)
    }
  },
)

onMounted(() => {
  void loadBindings()
})
</script>

<template>
  <section class="denv-bridge-stage" data-testid="companion-denv-bridge-panel">
    <header class="bridge-header">
      <div class="bridge-header-left">
        <button
          type="button"
          class="bridge-back-btn"
          :aria-label="t('companionCenter.profile.back')"
          data-testid="denv-bridge-back-btn"
          @click="emit('back')"
        >
          <ArrowLeft :size="15" aria-hidden="true" />
          <span>{{ t('companionCenter.profile.back') }}</span>
        </button>
        <div class="bridge-title-wrap">
          <Server :size="16" aria-hidden="true" />
          <h2>{{ t('companionCenter.denvBridge.title') }}</h2>
        </div>
      </div>

      <div class="bridge-header-actions">
        <button
          type="button"
          class="bridge-open-denv-btn"
          :class="{ 'is-open': denvStatus.open }"
          :disabled="denvOpening"
          :title="denvStatus.open ? `${t('companionCenter.denvBridge.openWindow')} · ${t('sidebar.denvOpenDot')}` : t('companionCenter.denvBridge.openWindow')"
          data-testid="denv-bridge-open-window-btn"
          @click="openDenvWindow"
        >
          <Globe :size="14" aria-hidden="true" />
          <span>{{ t('companionCenter.denvBridge.openWindow') }}</span>
          <span
            v-if="denvStatus.open"
            class="bridge-open-denv-dot"
            data-testid="denv-bridge-window-online-dot"
            aria-hidden="true"
          />
        </button>
        <UiButton
          variant="ghost"
          size="icon"
          :disabled="loading"
          :title="t('common.refresh')"
          :aria-label="t('common.refresh')"
          data-testid="denv-bridge-refresh-btn"
          @click="loadBindings"
        >
          <RefreshCw :size="14" :class="{ 'animate-spin': loading }" />
        </UiButton>
      </div>
    </header>

    <div class="bridge-scroll">
      <div class="bridge-inner">
        <!-- Pair New Denv Server Card -->
        <form
          class="bridge-card"
          data-testid="denv-bridge-pair-form"
          @submit.prevent="submitPair"
        >
          <div class="bridge-card-head">
            <Link2 :size="15" aria-hidden="true" />
            <h3>{{ t('companionCenter.denvBridge.pairTitle') }}</h3>
          </div>

          <div class="bridge-form-grid">
            <div class="bridge-field">
              <label for="denv-pair-url">{{ t('companionCenter.denvBridge.serverUrl') }}</label>
              <input
                id="denv-pair-url"
                v-model="form.serverUrl"
                type="text"
                class="bridge-input"
                :placeholder="t('companionCenter.denvBridge.serverUrlPlaceholder')"
                data-testid="denv-pair-server-url"
              />
            </div>

            <div class="bridge-field">
              <label for="denv-pair-code">{{ t('companionCenter.denvBridge.pairingCode') }}</label>
              <input
                id="denv-pair-code"
                :value="form.code"
                type="text"
                class="bridge-input"
                :placeholder="t('companionCenter.denvBridge.pairingCodePlaceholder')"
                data-testid="denv-pair-code"
                @input="onPairingCodeInput"
              />
            </div>

            <div class="bridge-field bridge-field--full">
              <label for="denv-pair-node-name">{{ t('companionCenter.denvBridge.nodeName') }}</label>
              <input
                id="denv-pair-node-name"
                v-model="form.nodeName"
                type="text"
                class="bridge-input"
                :placeholder="t('companionCenter.denvBridge.nodeNamePlaceholder')"
                data-testid="denv-pair-node-name"
              />
            </div>
          </div>

          <p v-if="pairError" role="alert" class="bridge-error" data-testid="denv-pair-error">
            {{ pairError }}
          </p>

          <div class="bridge-form-actions">
            <UiButton
              type="submit"
              size="sm"
              class="bridge-inline-btn"
              :disabled="pairing"
              data-testid="denv-pair-submit"
            >
              <Loader2 v-if="pairing" :size="13" class="animate-spin" aria-hidden="true" />
              <Link2 v-else :size="13" aria-hidden="true" />
              <span>{{ pairing ? t('companionCenter.denvBridge.pairing') : t('companionCenter.denvBridge.pairSubmit') }}</span>
            </UiButton>
          </div>
        </form>

        <!-- Bound Denv Servers List -->
        <section class="bridge-card" data-testid="denv-bridge-bindings-section">
          <div class="bridge-card-head">
            <h3>{{ t('companionCenter.denvBridge.boundServersTitle') }}</h3>
            <UiBadge variant="secondary">{{ bindings.length }}</UiBadge>
          </div>

          <div
            v-if="storeCorrupt"
            role="alert"
            class="bridge-diagnostic-alert"
            data-testid="denv-store-corrupt-alert"
          >
            <AlertTriangle :size="15" aria-hidden="true" />
            <div class="bridge-diagnostic-copy">
              <strong>{{ t('companionCenter.denvBridge.statusStoreCorrupt') }}</strong>
              <p>{{ storeErrorDetail || t('companionCenter.denvBridge.storeCorruptAlert') }}</p>
            </div>
          </div>

          <p v-if="loadError" role="alert" class="bridge-error" data-testid="denv-bindings-error">
            {{ loadError }}
          </p>

          <div v-else-if="loading && bindings.length === 0" class="bridge-empty" role="status">
            {{ t('common.loading') }}
          </div>

          <div v-else-if="bindings.length === 0 && !storeCorrupt" class="bridge-empty" data-testid="denv-bindings-empty">
            <Server :size="20" aria-hidden="true" />
            <span>{{ t('companionCenter.denvBridge.emptyBindings') }}</span>
          </div>

          <div v-else class="bridge-binding-list">
            <article
              v-for="binding in bindings"
              :key="binding.id"
              class="bridge-binding-item"
              :data-testid="`denv-binding-row-${binding.id}`"
            >
              <div class="binding-main-row">
                <div class="binding-info">
                  <div class="binding-title-row">
                    <strong class="binding-name">{{ binding.space_name }}</strong>
                    <span
                      class="binding-status-pill"
                      :class="statusLabel(binding).cls"
                      :data-testid="`denv-binding-status-${binding.id}`"
                    >
                      {{ statusLabel(binding).text }}
                    </span>
                  </div>
                  <div class="binding-meta">
                    <span class="binding-url">{{ binding.server_url }}</span>
                    <span class="binding-dot" aria-hidden="true">·</span>
                    <span :data-testid="`denv-binding-count-${binding.id}`">
                      {{
                        t('companionCenter.denvBridge.syncedCount', {
                          synced: binding.synced_companion_count,
                          total: binding.total_companion_count || activeCompanions.length,
                        })
                      }}
                    </span>
                  </div>
                  <p
                    v-if="binding.status === 'credential_error'"
                    role="alert"
                    class="binding-last-error"
                    :data-testid="`denv-binding-credential-error-${binding.id}`"
                  >
                    {{ binding.last_error || t('companionCenter.denvBridge.credentialErrorHint') }}
                  </p>
                  <p v-else-if="binding.last_error" class="binding-last-error">{{ binding.last_error }}</p>
                </div>

                <div class="binding-actions">
                  <button
                    type="button"
                    class="binding-expand-btn"
                    :aria-expanded="expandedBindingId === binding.id"
                    :data-testid="`denv-binding-sync-toggle-${binding.id}`"
                    @click="toggleExpandBinding(binding.id)"
                  >
                    <ChevronDown v-if="expandedBindingId === binding.id" :size="13" aria-hidden="true" />
                    <ChevronRight v-else :size="13" aria-hidden="true" />
                    <span>{{ t('companionCenter.denvBridge.manageSync') }}</span>
                  </button>

                  <UiButton
                    variant="outline"
                    size="sm"
                    class="bridge-inline-btn"
                    :disabled="busyBindingIds[binding.id]"
                    :title="t('companionCenter.denvBridge.reconnect')"
                    :data-testid="`denv-binding-reconnect-${binding.id}`"
                    @click="reconnect(binding)"
                  >
                    <RefreshCw :size="13" aria-hidden="true" />
                    <span>{{ t('companionCenter.denvBridge.reconnect') }}</span>
                  </UiButton>

                  <UiButton
                    variant="ghost"
                    size="icon"
                    :disabled="busyBindingIds[binding.id]"
                    :title="t('companionCenter.denvBridge.unbind')"
                    :aria-label="t('companionCenter.denvBridge.unbind')"
                    :data-testid="`denv-binding-unbind-${binding.id}`"
                    @click="unbind(binding)"
                  >
                    <Trash2 :size="14" aria-hidden="true" />
                  </UiButton>
                </div>
              </div>

              <!-- Quick Per-Companion Sync Overview -->
              <div
                v-if="expandedBindingId === binding.id"
                class="binding-sync-drawer"
                :data-testid="`denv-binding-sync-list-${binding.id}`"
              >
                <div class="sync-drawer-head">
                  <span>{{ t('companionCenter.denvBridge.companionSyncOverview') }}</span>
                </div>
                <p v-if="syncLoadingBinding === binding.id" class="sync-loading">
                  {{ t('common.loading') }}
                </p>
                <div v-else class="sync-companion-list">
                  <div
                    v-for="bot in activeCompanions"
                    :key="bot.id"
                    class="sync-companion-row"
                    :data-testid="`denv-overview-sync-${binding.id}-${bot.id}`"
                  >
                    <div class="sync-companion-meta">
                      <CompanionAvatar :companion="bot" :live2d-ids="live2dSlugs" :size="24" />
                      <span class="sync-companion-name">{{ bot.name }}</span>
                    </div>
                    <UiSwitch
                      :model-value="isCompanionSynced(binding.id, bot.id)"
                      :disabled="Boolean(syncSavingKey[`${binding.id}:${bot.id}`])"
                      :aria-label="t('companionCenter.profile.denvSyncToggle')"
                      :data-testid="`denv-overview-switch-${binding.id}-${bot.id}`"
                      @update:model-value="(val: boolean) => toggleCompanionSync(binding.id, bot.id, val)"
                    />
                  </div>
                </div>
              </div>
            </article>
          </div>
        </section>
      </div>
    </div>
  </section>
</template>

<style scoped>
.denv-bridge-stage {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-muted));
  background: var(--surface-section);
  box-shadow: var(--shadow-card-subtle, var(--shadow-panel));
  overflow: hidden;
}

.bridge-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--border-muted);
  flex-shrink: 0;
}

.bridge-header-left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.bridge-back-btn {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border-muted);
  border-radius: var(--radius-control, 6px);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}

.bridge-back-btn:hover {
  background: var(--surface-raised);
  color: var(--text-primary);
}

.bridge-back-btn :deep(svg) {
  flex-shrink: 0;
}

.bridge-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-primary);
}

.bridge-title-wrap h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

.bridge-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.bridge-open-denv-btn {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border-muted);
  border-radius: var(--radius-control, 6px);
  background: var(--surface-raised);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.bridge-open-denv-btn:hover:not(:disabled) {
  background: var(--surface-hover);
  border-color: var(--border-default, var(--border-muted));
}

.bridge-open-denv-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.bridge-open-denv-btn :deep(svg) {
  flex-shrink: 0;
}

.bridge-open-denv-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent-success, #22c55e);
  flex-shrink: 0;
}

.bridge-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px;
}

.bridge-inner {
  max-width: 780px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.bridge-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 18px;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-muted));
  background: var(--surface-raised);
}

.bridge-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-primary);
}

.bridge-card-head h3 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
}

.bridge-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.bridge-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.bridge-field--full {
  grid-column: 1 / -1;
}

.bridge-field label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

.bridge-input {
  width: 100%;
  height: 34px;
  padding: 0 10px;
  box-sizing: border-box;
  border-radius: var(--radius-control, 6px);
  border: 1px solid var(--border-muted);
  background: var(--surface-input, var(--surface-section));
  color: var(--text-primary);
  font-size: 12.5px;
}

.bridge-input:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 55%, transparent);
  outline-offset: 1px;
  border-color: var(--accent-primary);
}

.bridge-form-actions {
  display: flex;
  justify-content: flex-end;
}

.bridge-inline-btn {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.bridge-inline-btn :deep(svg) {
  flex-shrink: 0;
}

.bridge-error {
  margin: 0;
  font-size: 12px;
  color: var(--accent-danger, #ef4444);
}

.bridge-diagnostic-alert {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-card, 10px);
  border: 1px solid color-mix(in srgb, var(--accent-danger, #ef4444) 36%, var(--border-muted));
  background: color-mix(in srgb, var(--accent-danger, #ef4444) 8%, var(--surface-section));
  color: var(--text-primary);
  font-size: 12px;
}

.bridge-diagnostic-alert :deep(svg) {
  color: var(--accent-danger, #ef4444);
  flex-shrink: 0;
  margin-top: 1px;
}

.bridge-diagnostic-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.bridge-diagnostic-copy p {
  margin: 0;
  color: var(--text-secondary);
  line-height: 1.45;
}

.bridge-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 28px 16px;
  color: var(--text-muted);
  font-size: 12.5px;
}

.bridge-binding-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bridge-binding-item {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--radius-card, 10px);
  border: 1px solid var(--border-muted);
  background: var(--surface-section);
}

.binding-main-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.binding-info {
  flex: 1;
  min-width: 220px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.binding-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.binding-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.binding-status-pill {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  white-space: nowrap;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
  color: var(--text-secondary);
}

.binding-status-pill.is-connected {
  color: var(--accent-success, #22c55e);
  border-color: color-mix(in srgb, var(--accent-success, #22c55e) 35%, var(--border-muted));
}

.binding-status-pill.is-reconnecting,
.binding-status-pill.is-paused {
  color: var(--accent-warning, #eab308);
  border-color: color-mix(in srgb, var(--accent-warning, #eab308) 35%, var(--border-muted));
}

.binding-status-pill.is-error {
  color: var(--accent-danger, #ef4444);
  border-color: color-mix(in srgb, var(--accent-danger, #ef4444) 35%, var(--border-muted));
}

.binding-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
  flex-wrap: wrap;
}

.binding-url {
  font-family: var(--font-mono);
  font-size: 11px;
}

.binding-last-error {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--accent-danger, #ef4444);
}

.binding-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.binding-expand-btn {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--border-muted);
  border-radius: var(--radius-control, 6px);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.binding-expand-btn:hover {
  background: var(--surface-raised);
  color: var(--text-primary);
}

.binding-expand-btn :deep(svg) {
  flex-shrink: 0;
}

.binding-sync-drawer {
  padding-top: 10px;
  border-top: 1px solid var(--border-muted);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sync-drawer-head {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
}

.sync-loading {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.sync-companion-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 8px;
}

.sync-companion-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
}

.sync-companion-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.sync-companion-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 680px) {
  .bridge-form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
