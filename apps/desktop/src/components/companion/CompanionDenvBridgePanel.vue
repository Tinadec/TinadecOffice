<script setup lang="ts">
import { computed, getCurrentInstance, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Server,
} from '@lucide/vue'
import { UiBadge, UiButton, UiSwitch } from '@/components/ui'
import CompanionAvatar from './CompanionAvatar.vue'
import ExternalImBotsPanel from './ExternalImBotsPanel.vue'
import CompanionConnectionPanel from '@/settings/sections/companion/CompanionConnectionPanel.vue'
import DenvUnifiedNodeStatusCard from '@/components/peers/DenvUnifiedNodeStatusCard.vue'
import { useNotifications } from '@/composables/useNotifications'
import {
  useDenvBindings,
  type CompanionDenvSyncItemDto,
  type OfficeDenvBindingDto,
} from '@/composables/useDenvBindings'
import {
  companionDenvBridgeApi,
  type DenvNetworkDirectoryDto,
  type DenvNetworkDirectoryItemDto,
} from '@/lib/companionDenvBridgeApi'
import { requestSettingsSection } from '@/lib/pageRequests'
import { toErrorState } from '@/composables/useErrorState'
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
  'manage-network': []
  'bindings-changed': [bindings: OfficeDenvBindingDto[]]
}>()

const { t } = useI18n()
const { notify } = useNotifications()
const instance = getCurrentInstance()

const {
  bindings,
  storeCorrupt,
  storeError: storeErrorDetail,
  loading,
  refreshBindings,
  getCompanionSyncStates,
  setCompanionSync,
  updateBindingSyncedCount,
} = useDenvBindings()
const loadError = ref('')

const expandedBindingId = ref<string | null>(null)
const syncMapByBinding = ref<Record<string, Record<string, boolean>>>({})
const syncLoadingBinding = ref<string | null>(null)
const syncSavingKey = ref<Record<string, boolean>>({})

const directory = ref<DenvNetworkDirectoryDto | null>(null)
const directoryLoading = ref(false)
const directoryError = ref('')
const connectingKey = ref<string | null>(null)
const customNetworkUrl = ref('')
const activeChannelTab = ref<'external_im' | 'denv' | 'local_caps'>('denv')
const defaultLocalCompanionId = computed(() => activeCompanions.value[0]?.id ?? '')

async function loadNetworkDirectory() {
  directoryLoading.value = true
  directoryError.value = ''
  try {
    directory.value = await companionDenvBridgeApi.listNetworks()
  } catch (error) {
    directory.value = null
    const msg = error instanceof Error ? error.message : String(error)
    directoryError.value = msg.includes('account_required') ? '' : msg
  } finally {
    directoryLoading.value = false
  }
}

async function connectDirectoryNetwork(net: DenvNetworkDirectoryItemDto) {
  const key = `${net.server_url}:${net.space_id}`
  if (connectingKey.value) return
  connectingKey.value = key
  directoryError.value = ''
  try {
    await companionDenvBridgeApi.connectNetwork({
      server_url: net.server_url,
      space_id: net.space_id,
      channel_id: net.channel_id,
    })
    await Promise.all([loadBindings(), loadNetworkDirectory()])
    notify.success(t('companionCenter.denvBridge.directoryConnectSuccess', { name: net.name }))
  } catch (error) {
    directoryError.value = toErrorState(error, t('companionCenter.denvBridge.directoryConnectFailed')).message
  } finally {
    connectingKey.value = null
  }
}

async function connectCustomNetwork() {
  const url = customNetworkUrl.value.trim()
  if (!url || connectingKey.value) return
  connectingKey.value = url
  directoryError.value = ''
  try {
    const binding = await companionDenvBridgeApi.connectNetwork({ server_url: url })
    customNetworkUrl.value = ''
    await Promise.all([loadBindings(), loadNetworkDirectory()])
    notify.success(t('companionCenter.denvBridge.directoryConnectSuccess', { name: binding.space_name }))
  } catch (error) {
    directoryError.value = toErrorState(error, t('companionCenter.denvBridge.directoryConnectCustomFailed')).message
  } finally {
    connectingKey.value = null
  }
}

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
    case 'account_required':
      return { text: t('companionCenter.denvBridge.statusAccountRequired'), cls: 'is-paused' }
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

async function loadBindings() {
  loadError.value = ''
  try {
    const items = await refreshBindings()
    emit('bindings-changed', items)
  } catch (error) {
    loadError.value = toErrorState(error, t('settings.companions.loadFailed')).message
  }
  void loadNetworkDirectory()
}

async function loadSyncOverviewForBinding(bindingId: string) {
  syncLoadingBinding.value = bindingId
  try {
    const entries: Record<string, boolean> = {}
    await Promise.all(
      activeCompanions.value.map(async (bot) => {
        try {
          const items: CompanionDenvSyncItemDto[] = await getCompanionSyncStates(bot.id)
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
    const res = await setCompanionSync(companionId, bindingId, nextValue)
    syncMapByBinding.value = {
      ...syncMapByBinding.value,
      [bindingId]: { ...(syncMapByBinding.value[bindingId] ?? {}), [companionId]: res.sync_enabled },
    }
    const syncedCount = Object.values(syncMapByBinding.value[bindingId] ?? {}).filter(Boolean).length
    updateBindingSyncedCount(bindingId, syncedCount)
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

function handleManageNetwork() {
  requestSettingsSection('peers')
  emit('manage-network')
  const router = instance?.appContext.config.globalProperties.$router as
    | { push: (to: string) => Promise<unknown> | void }
    | undefined
  if (router && typeof router.push === 'function') {
    void router.push('/settings')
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
          class="bridge-manage-network-btn"
          data-testid="denv-bridge-manage-network-btn"
          @click="handleManageNetwork"
        >
          <span>{{ t('companionCenter.denvBridge.manageNetwork') }}</span>
          <ArrowRight :size="13" aria-hidden="true" />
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
        <!-- Unified 3-tab "Channels & Network" bar (defaults to Denv tab to keep existing UX & tests intact) -->
        <div
          role="tablist"
          data-testid="channels-network-tabs"
          style="display:flex;gap:6px;margin-bottom:12px;flex-wrap:wrap;"
        >
          <UiButton
            size="sm"
            :variant="activeChannelTab === 'external_im' ? 'default' : 'outline'"
            data-testid="channels-tab-external-im"
            @click="activeChannelTab = 'external_im'"
          >
            {{ t('companionCenter.denvBridge.tabExternalIm') }}
          </UiButton>
          <UiButton
            size="sm"
            :variant="activeChannelTab === 'denv' ? 'default' : 'outline'"
            data-testid="channels-tab-denv"
            @click="activeChannelTab = 'denv'"
          >
            {{ t('companionCenter.denvBridge.tabDenvNetwork') }}
          </UiButton>
          <UiButton
            size="sm"
            :variant="activeChannelTab === 'local_caps' ? 'default' : 'outline'"
            data-testid="channels-tab-local-caps"
            @click="activeChannelTab = 'local_caps'"
          >
            {{ t('companionCenter.denvBridge.tabLocalCaps') }}
          </UiButton>
        </div>

        <ExternalImBotsPanel
          v-if="activeChannelTab === 'external_im'"
          :companions="activeCompanions"
        />

        <div v-else-if="activeChannelTab === 'local_caps'" class="bridge-card">
          <CompanionConnectionPanel
            v-if="defaultLocalCompanionId"
            :companion-id="defaultLocalCompanionId"
          />
          <div v-else class="bridge-empty">{{ t('companionCenter.denvBridge.noLocalCompanion') }}</div>
        </div>

        <template v-else>
        <!-- Lincube Account Multi-Network Discovery & Custom URL Connect -->
        <section class="bridge-card" data-testid="denv-network-directory-section">
          <div class="bridge-card-head">
            <h3>{{ t('companionCenter.denvBridge.directoryTitle') }}</h3>
            <UiBadge v-if="directory?.device_id" variant="secondary">
              {{ directory.device_id.slice(0, 14) }}
            </UiBadge>
          </div>

          <p v-if="directoryError" role="alert" class="bridge-error" data-testid="denv-directory-error">
            {{ directoryError }}
          </p>

          <div v-if="directoryLoading && !directory" class="bridge-empty" role="status">
            {{ t('common.loading') }}
          </div>

          <div v-else-if="directory" class="bridge-binding-list">
            <div class="binding-meta" style="padding: 2px 0 6px;">
              <span>{{ t('companionCenter.denvBridge.directoryCurrentAccount', { name: directory.account.display_name || directory.account.handle }) }}</span>
              <span v-if="directory.account.email">{{ directory.account.email }}</span>
            </div>

            <div
              v-for="net in directory.networks"
              :key="`${net.server_url}:${net.space_id}`"
              class="bridge-binding-item"
              style="padding: 10px 12px;"
            >
              <div class="binding-main-row">
                <div class="binding-info">
                  <div class="binding-title-row">
                    <strong class="binding-name">{{ net.name }}</strong>
                    <span class="binding-status-pill" :class="net.connected ? 'is-connected' : 'is-offline'">
                      {{ net.host_mode === 'official_cloud' ? t('companionCenter.denvBridge.directoryHostOfficial') : t('companionCenter.denvBridge.directoryHostSelfHosted') }}
                    </span>
                  </div>
                  <div class="binding-meta">
                    <span class="binding-url">{{ net.server_url }}</span>
                  </div>
                </div>
                <UiButton
                  size="sm"
                  :variant="net.connected ? 'outline' : 'default'"
                  :disabled="net.connected || connectingKey === `${net.server_url}:${net.space_id}`"
                  @click="connectDirectoryNetwork(net)"
                >
                  {{ net.connected ? t('companionCenter.denvBridge.directoryConnected') : (connectingKey === `${net.server_url}:${net.space_id}` ? t('companionCenter.denvBridge.directoryConnecting') : t('companionCenter.denvBridge.directoryConnect')) }}
                </UiButton>
              </div>
            </div>

            <form
              style="display:flex;gap:8px;margin-top:6px;align-items:center;"
              @submit.prevent="connectCustomNetwork"
            >
              <input
                v-model="customNetworkUrl"
                type="url"
                :placeholder="t('companionCenter.denvBridge.directoryCustomPlaceholder')"
                style="flex:1;min-width:0;height:32px;padding:0 10px;border-radius:6px;border:1px solid var(--border);background:var(--background);color:var(--foreground);font-size:12px;"
              >
              <UiButton
                type="submit"
                size="sm"
                variant="outline"
                :disabled="!customNetworkUrl.trim() || Boolean(connectingKey)"
              >
                {{ connectingKey === customNetworkUrl.trim() ? t('companionCenter.denvBridge.directoryConnecting') : t('companionCenter.denvBridge.directoryConnectWithLincube') }}
              </UiButton>
            </form>
          </div>

          <div v-else class="bridge-empty" style="padding: 12px 0;">
            <span>{{ t('companionCenter.denvBridge.directoryEmptyHint') }}</span>
          </div>
        </section>

        <!-- Lightweight Connected Denv Channels & Companion Quick Sync -->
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
            <button
              type="button"
              class="bridge-manage-network-btn"
              data-testid="denv-bridge-empty-manage-btn"
              @click="handleManageNetwork"
            >
              <span>{{ t('companionCenter.denvBridge.manageNetwork') }}</span>
              <ArrowRight :size="13" aria-hidden="true" />
            </button>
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

        <DenvUnifiedNodeStatusCard />
        </template>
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
  padding: 12px 18px 8px;
  flex-shrink: 0;
}

.bridge-header-left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.bridge-back-btn,
.bridge-manage-network-btn {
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
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.bridge-back-btn:hover,
.bridge-manage-network-btn:hover {
  background: var(--surface-raised);
  color: var(--text-primary);
}

.bridge-manage-network-btn {
  background: var(--surface-raised);
  color: var(--text-primary);
}

.bridge-back-btn :deep(svg),
.bridge-manage-network-btn :deep(svg) {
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

.bridge-diagnostic-alert {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--accent-danger, #ef4444) 35%, transparent);
  background: color-mix(in srgb, var(--accent-danger, #ef4444) 8%, transparent);
  color: var(--accent-danger, #ef4444);
}

.bridge-diagnostic-alert :deep(svg) {
  flex-shrink: 0;
  margin-top: 2px;
}

.bridge-diagnostic-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
}

.bridge-diagnostic-copy strong {
  font-weight: 600;
}

.bridge-diagnostic-copy p {
  margin: 0;
  color: var(--text-secondary);
}

.bridge-error {
  margin: 0;
  font-size: 12px;
  color: var(--accent-danger, #ef4444);
}

.bridge-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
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
  border-radius: 10px;
  border: 1px solid var(--border-muted);
  background: var(--surface-section);
}

.binding-main-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.binding-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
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
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
  color: var(--text-secondary);
}

.binding-status-pill.is-connected {
  color: var(--accent-success, #22c55e);
  border-color: color-mix(in srgb, var(--accent-success, #22c55e) 35%, transparent);
}

.binding-status-pill.is-reconnecting {
  color: var(--accent-warning, #f59e0b);
  border-color: color-mix(in srgb, var(--accent-warning, #f59e0b) 35%, transparent);
}

.binding-status-pill.is-error {
  color: var(--accent-danger, #ef4444);
  border-color: color-mix(in srgb, var(--accent-danger, #ef4444) 35%, transparent);
}

.binding-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-muted);
}

.binding-url {
  font-family: var(--font-mono, monospace);
  font-size: 11.5px;
}

.binding-last-error {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--accent-danger, #ef4444);
}

.binding-actions {
  display: inline-flex;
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
  padding: 0 10px;
  border: 1px solid var(--border-muted);
  border-radius: var(--radius-control, 6px);
  background: var(--surface-raised);
  color: var(--text-primary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}

.binding-expand-btn:hover {
  background: var(--surface-hover);
}

.binding-expand-btn :deep(svg) {
  flex-shrink: 0;
}

.binding-sync-drawer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
}

.sync-drawer-head {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

.sync-loading {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.sync-companion-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sync-companion-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 8px;
  border-radius: 7px;
  background: var(--surface-raised);
}

.sync-companion-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.sync-companion-name {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
}
</style>
