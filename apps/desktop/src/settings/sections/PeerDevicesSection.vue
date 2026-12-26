<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  AlertTriangle,
  AppWindow,
  Ban,
  Copy,
  Eraser,
  ExternalLink,
  FolderSync,
  Globe,
  KeyRound,
  Link2,
  Loader2,
  MonitorSmartphone,
  Plus,
  Plug,
  QrCode,
  Radar,
  RefreshCw,
  Save,
  Server,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  Unplug,
} from '@lucide/vue'
import {
  UiBadge,
  UiButton,
  UiCheckbox,
  UiInput,
  UiLabel,
  UiSelectField,
  UiSwitch,
} from '@/components/ui'
import InfoTip from '@/components/ui/InfoTip.vue'
import { api as baseApi, type ProjectDto } from '@/api'
import { companionApi, type CompanionSummary } from '@/lib/companionApi'
import { parsePairingInput } from '@/lib/companionDenvBridgeApi'
import { useDenvBindings } from '@/composables/useDenvBindings'
import { openDenvExternalTarget } from '@/lib/denvExternalTarget'
import { endpointScopedApi } from '@/lib/endpointScope'
import {
  formatPeerFingerprint,
  usePeerDevices,
  type PeerCompanionMode,
  type PeerDeviceDto,
  type PeerGrantDto,
  type PeerRole,
  type PeerTransportKind,
  type PeerWorkspaceMode,
  type UpdatePeerGrantPolicyInput,
} from '@/composables/usePeerDevices'
import PeerDeviceBadge from '@/components/peers/PeerDeviceBadge.vue'
import PeerPairingModal from '@/components/peers/PeerPairingModal.vue'
import PeerMountWorkspaceModal from '@/components/peers/PeerMountWorkspaceModal.vue'
import DenvUnifiedNodeStatusCard from '@/components/peers/DenvUnifiedNodeStatusCard.vue'
import { useHostAccess } from '@/lib/hostAccess'
import { useNotifications } from '@/composables/useNotifications'
import { errorCodeMessage } from '@/lib/apiError'
import { toErrorState } from '@/composables/useErrorState'
import { homeController } from '@/controllers/HomeController'
import {
  buildMobilePairingUri,
  encodeQrMatrix,
  qrMatrixToSvgPath,
  type MobileRelayMode,
} from '@/lib/mobilePairingUri'

const MOBILE_RELAY_PREF_KEY = 'tinadec.peer.mobileRelayPref.v1'

const PEERS_NOTIFY_KEY = 'peer-devices-settings'
const localApi = endpointScopedApi(baseApi, () => 'local')

const { t, te } = useI18n()
const { canAccessBackend } = useHostAccess()
const { notify, confirm, dismissByKey } = useNotifications()

const {
  loading,
  inboundSettings,
  pairingCode,
  devices,
  grants,
  activeEndpoint,
  activePeerDevice,
  refreshAll,
  updateInbound,
  generatePairingCode,
  revokePairingCode,
  probeDevice,
  connectDevice,
  disconnectDevice,
  updateDevice,
  deleteDevice,
  clearDeviceLocalCache,
  updateGrantPolicy,
  revokeGrant,
  switchEndpoint,
} = usePeerDevices()

// ---- Modals & Unified Pairing Mode ----
const pairingModalOpen = ref(false)
const mountModalOpen = ref(false)
const mountTargetDevice = ref<PeerDeviceDto | null>(null)
const pairTab = ref<'lan' | 'denv'>('lan')

// ---- Unified Denv Channel state (shared reactive store via useDenvBindings) ----
const {
  bindings: denvBindings,
  storeCorrupt: denvStoreCorrupt,
  storeError: denvStoreErrorDetail,
  refreshBindings,
  pairBinding,
  reconnectBinding,
  unbindBinding,
} = useDenvBindings()
const denvPairing = ref(false)
const denvPairError = ref('')
const denvPairForm = reactive({
  serverUrl: '',
  code: '',
  nodeName: '',
})
const denvBusyIds = ref<Record<string, boolean>>({})
const denvLaunchingKey = ref<Record<string, boolean>>({})

// ---- Block 1: Inbound & Pairing Credentials state ----
const displayNameDraft = ref('')
const listenPortDraft = ref('48735')
const selectedAddress = ref('')
const savingInbound = ref(false)
const issuingCode = ref(false)
const nowMs = ref(Date.now())
let countdownTimer: ReturnType<typeof setInterval> | null = null

// ---- Block 2: Paired Remote Devices action locks ----
const deviceBusyId = ref<string | null>(null)

// ---- Block 3: Worker Grants & Governance Policies ----
const localProjects = ref<ProjectDto[]>([])
const localCompanions = ref<CompanionSummary[]>([])
const grantBusyId = ref<string | null>(null)

interface GrantPolicyDraft {
  role: PeerRole
  workspace_mode: PeerWorkspaceMode
  workspace_ids: string[]
  sync_all_sessions: boolean
  allow_agent_delegation: boolean
  allow_provider_proxy: boolean
  companion_mode: PeerCompanionMode
  companion_ids: string[]
}

const grantDrafts = reactive<Record<string, GrantPolicyDraft>>({})

function syncInboundDrafts() {
  displayNameDraft.value = inboundSettings.value.display_name || ''
  listenPortDraft.value = String(inboundSettings.value.listen_port || 48735)
  const addrs = inboundSettings.value.reachable_addresses ?? []
  if (addrs.length > 0 && (!selectedAddress.value || !addrs.includes(selectedAddress.value))) {
    selectedAddress.value = addrs[0]!
  } else if (addrs.length === 0) {
    selectedAddress.value = ''
  }
}

function syncGrantDrafts(list: readonly PeerGrantDto[]) {
  for (const grant of list) {
    if (grant.revoked_at) continue
    const policy = grant.policy
    grantDrafts[grant.controller_device_id] = {
      role: policy?.role ?? 'operator',
      workspace_mode: policy?.workspace_mode ?? 'all',
      workspace_ids: [...(policy?.workspace_ids ?? [])],
      sync_all_sessions: Boolean(policy?.sync_all_sessions),
      allow_agent_delegation: Boolean(policy?.allow_agent_delegation),
      allow_provider_proxy: Boolean(policy?.allow_provider_proxy),
      companion_mode: policy?.companion_mode ?? 'all',
      companion_ids: [...(policy?.companion_ids ?? [])],
    }
  }
}

watch(inboundSettings, syncInboundDrafts, { immediate: true, deep: true })
watch(grants, syncGrantDrafts, { immediate: true, deep: true })

const localFingerprintChunks = computed(() =>
  formatPeerFingerprint(inboundSettings.value.local_fingerprint || '')
    .split(/\s+/)
    .filter(Boolean),
)

const reachableOptions = computed(() =>
  (inboundSettings.value.reachable_addresses ?? []).map((addr) => ({
    value: addr,
    label: addr,
  })),
)

const portConflictDetected = computed(() => {
  const s = inboundSettings.value
  return Boolean(
    s.port_conflict || (s.configured_port && s.configured_port !== s.listen_port),
  )
})

const activePairingCodeValid = computed(() => {
  const code = pairingCode.value
  if (!code || !code.active || !code.pairing_code) return false
  if (code.expires_at_ms && code.expires_at_ms <= nowMs.value) return false
  return true
})

const pairingCountdownText = computed(() => {
  const expiresAt = pairingCode.value?.expires_at_ms
  if (!expiresAt) return ''
  const diffSec = Math.max(0, Math.ceil((expiresAt - nowMs.value) / 1000))
  if (diffSec <= 0) return t('peers.inbound.codeExpired')
  const mins = Math.floor(diffSec / 60)
  const secs = diffSec % 60
  return t('peers.inbound.codeExpiresIn', {
    time: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
  })
})

const activeGrants = computed(() => grants.value.filter((g) => !g.revoked_at))

const roleOptions = computed(() => [
  { value: 'observer', label: t('peers.grants.roleObserver') },
  { value: 'operator', label: t('peers.grants.roleOperator') },
  { value: 'owner', label: t('peers.grants.roleOwner') },
])

const workspaceModeOptions = computed(() => [
  { value: 'all', label: t('peers.grants.workspaceModeAll') },
  { value: 'selected', label: t('peers.grants.workspaceModeSelected') },
])

const companionModeOptions = computed(() => [
  { value: 'all', label: t('peers.grants.companionModeAll') },
  { value: 'selected', label: t('peers.grants.companionModeSelected') },
  { value: 'none', label: t('peers.grants.companionModeNone') },
])

const lanRelayDevices = computed(() =>
  devices.value.filter((device) => device.transport !== 'denv'),
)

interface UnifiedDenvChannelItem {
  id: string
  bindingId: string | null
  projectedDeviceId: string | null
  spaceId: string
  spaceName: string
  serverUrl: string
  status: string
  paused: boolean
  syncedCount: number
  totalCount: number
  lastError: string | null
  lastConnectedAt: number | null
}

const unifiedDenvChannels = computed<UnifiedDenvChannelItem[]>(() => {
  const result: UnifiedDenvChannelItem[] = []
  const seenKeys = new Set<string>()
  const activeCompanionsCount = localCompanions.value.filter((c) => c.status !== 'archived').length

  for (const binding of denvBindings.value) {
    const projected = devices.value.find(
      (d) =>
        d.transport === 'denv'
        && (d.device_id === binding.id
          || d.remote_device_id === binding.node_id
          || d.device_id === `denv:${binding.id}`
          || (d.address === binding.server_url && (d.organization_id ?? '') === (binding.space_id ?? ''))),
    )
    const item: UnifiedDenvChannelItem = {
      id: binding.id,
      bindingId: binding.id,
      projectedDeviceId: projected?.device_id ?? null,
      spaceId: binding.space_id,
      spaceName: binding.space_name || projected?.display_name || binding.server_url,
      serverUrl: binding.server_url,
      status: binding.status,
      paused: Boolean(binding.paused),
      syncedCount: binding.synced_companion_count,
      totalCount: binding.total_companion_count || activeCompanionsCount,
      lastError: binding.last_error ?? null,
      lastConnectedAt: projected?.last_connected_at ?? null,
    }
    result.push(item)
    seenKeys.add(binding.id)
    if (binding.node_id) seenKeys.add(binding.node_id)
    if (projected?.device_id) seenKeys.add(projected.device_id)
    seenKeys.add(`${binding.server_url}::${binding.space_id}`)
  }

  // Also include any projected Denv peer devices returned directly by /api/v1/peers/devices
  for (const device of devices.value) {
    if (device.transport !== 'denv') continue
    const keyByUrlSpace = `${device.address || device.account_identity || ''}::${device.organization_id || ''}`
    if (
      seenKeys.has(device.device_id)
      || (device.remote_device_id && seenKeys.has(device.remote_device_id))
      || seenKeys.has(keyByUrlSpace)
    ) {
      continue
    }
    const status = device.denv_status
      || (device.last_state === 'ready'
        ? 'connected'
        : device.last_state === 'connecting' || device.last_state === 'handshaking'
          ? 'connecting'
          : device.last_state === 'unauthorized'
            ? 'credential_error'
            : device.last_state === 'error'
              ? 'error'
              : 'offline')
    result.push({
      id: device.denv_binding_id || device.device_id,
      bindingId: device.denv_binding_id ?? null,
      projectedDeviceId: device.device_id,
      spaceId: device.organization_id ?? '',
      spaceName: device.denv_space_name || device.display_name || device.organization_id || device.address,
      serverUrl: device.account_identity || device.address,
      status,
      paused: Boolean(device.denv_paused),
      syncedCount: typeof device.synced_companion_count === 'number' ? device.synced_companion_count : activeCompanionsCount,
      totalCount: typeof device.total_companion_count === 'number' ? device.total_companion_count : activeCompanionsCount,
      lastError: device.last_failure_code ?? null,
      lastConnectedAt: device.last_connected_at,
    })
  }

  return result
})

const totalConnectedEntities = computed(() => lanRelayDevices.value.length + unifiedDenvChannels.value.length)

function transportLabel(transport: PeerTransportKind): string {
  if (transport === 'denv') return t('peers.devices.transportDenv')
  if (transport === 'relay') return t('peers.devices.transportRelay')
  return t('peers.devices.transportLan')
}

function denvChannelStatusBadge(channel: UnifiedDenvChannelItem): { text: string; cls: string } {
  if (channel.paused || channel.status === 'paused') {
    return { text: t('companionCenter.denvBridge.statusPaused'), cls: 'is-paused' }
  }
  switch (channel.status) {
    case 'connected':
      return { text: t('companionCenter.denvBridge.statusConnected'), cls: 'is-connected' }
    case 'connecting':
      return { text: t('companionCenter.denvBridge.statusConnecting'), cls: 'is-reconnecting' }
    case 'reconnecting':
      return { text: t('companionCenter.denvBridge.statusReconnecting'), cls: 'is-reconnecting' }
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

function formatError(err: unknown, fallbackKey: string): string {
  const code = (err as { code?: string | null })?.code
  const mapped = errorCodeMessage(code, undefined, { t, te })
  if (mapped) return mapped
  if (err instanceof Error && err.message) return err.message
  return t(fallbackKey)
}

function formatTimestamp(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return t('peers.neverConnected')
  try {
    return new Date(ms).toLocaleString()
  } catch {
    return t('peers.neverConnected')
  }
}

async function loadDenvBindings() {
  try {
    await refreshBindings()
  } catch {
    // Keep peers page functional even if Denv bridge endpoint is unavailable in older cores
  }
}

async function loadEverything() {
  if (!canAccessBackend.value) return
  try {
    await Promise.all([
      refreshAll(),
      loadDenvBindings(),
      localApi.listProjects().then((rows) => {
        localProjects.value = rows
      }).catch(() => {}),
      companionApi.listCompanions().then((rows) => {
        localCompanions.value = rows.filter((c) => c.status !== 'archived')
      }).catch(() => {}),
    ])
    dismissByKey(PEERS_NOTIFY_KEY)
  } catch (err) {
    notify.error(formatError(err, 'peers.loadFailed'), {
      key: PEERS_NOTIFY_KEY,
      title: t('peers.loadFailed'),
      action: { label: t('common.retry'), run: () => loadEverything() },
    })
  }
}

function onDenvPairingCodeInput(event: Event) {
  const value = (event.target as HTMLInputElement).value
  const parsed = parsePairingInput(value)
  if (parsed) {
    if (parsed.server_url) denvPairForm.serverUrl = parsed.server_url
    if (parsed.code) denvPairForm.code = parsed.code
  } else {
    denvPairForm.code = value
  }
}

async function handlePairDenvChannel() {
  const serverUrl = denvPairForm.serverUrl.trim()
  const code = denvPairForm.code.trim()
  if (!serverUrl || !code) {
    denvPairError.value = t('companionCenter.denvBridge.pairRequired')
    return
  }
  denvPairing.value = true
  denvPairError.value = ''
  try {
    const created = await pairBinding({
      server_url: serverUrl,
      code,
      node_name: denvPairForm.nodeName.trim() || null,
    })
    denvPairForm.code = ''
    denvPairForm.nodeName = ''
    notify.success({ title: t('companionCenter.denvBridge.pairSuccess'), message: created.space_name })
    await loadEverything()
  } catch (err) {
    denvPairError.value = toErrorState(err, t('peers.saveFailed')).message
  } finally {
    denvPairing.value = false
  }
}

async function handleReconnectDenvChannel(channel: UnifiedDenvChannelItem) {
  if (denvBusyIds.value[channel.id]) return
  denvBusyIds.value = { ...denvBusyIds.value, [channel.id]: true }
  try {
    if (channel.bindingId) {
      await reconnectBinding(channel.bindingId)
    } else if (channel.projectedDeviceId) {
      await connectDevice(channel.projectedDeviceId)
    }
    await loadEverything()
  } catch (err) {
    notify.error(formatError(err, 'peers.saveFailed'), { title: channel.spaceName })
  } finally {
    denvBusyIds.value = { ...denvBusyIds.value, [channel.id]: false }
  }
}

async function handleUnbindDenvChannel(channel: UnifiedDenvChannelItem) {
  if (denvBusyIds.value[channel.id]) return
  const ok = await confirm({
    title: t('companionCenter.denvBridge.unbindConfirmTitle'),
    message: t('companionCenter.denvBridge.unbindConfirmMessage'),
    confirmLabel: t('companionCenter.denvBridge.unbind'),
    cancelLabel: t('common.cancel'),
    destructive: true,
  })
  if (!ok) return
  denvBusyIds.value = { ...denvBusyIds.value, [channel.id]: true }
  try {
    if (channel.bindingId) {
      await unbindBinding(channel.bindingId)
    } else if (channel.projectedDeviceId) {
      await deleteDevice(channel.projectedDeviceId)
    }
    await loadEverything()
  } catch (err) {
    notify.error(formatError(err, 'peers.saveFailed'), { title: channel.spaceName })
  } finally {
    denvBusyIds.value = { ...denvBusyIds.value, [channel.id]: false }
  }
}

async function handleLaunchDenvChannel(channel: UnifiedDenvChannelItem, mode: 'client' | 'web') {
  const key = `${channel.id}:${mode}`
  if (denvLaunchingKey.value[key]) return
  denvLaunchingKey.value = { ...denvLaunchingKey.value, [key]: true }
  try {
    const result = await openDenvExternalTarget({
      mode,
      serverUrl: channel.serverUrl,
      spaceId: channel.spaceId || undefined,
    })
    if (result.ok && result.openedMode === 'web_fallback') {
      notify.info({
        title: t('companionCenter.denvBridge.openClient'),
        message: t('companionCenter.denvBridge.openClientFallbackWeb'),
      })
    } else if (!result.ok) {
      notify.info({
        title: mode === 'client'
          ? t('companionCenter.denvBridge.openClient')
          : t('companionCenter.denvBridge.openWeb'),
        message: t('companionCenter.denvBridge.openTargetFailed'),
      })
    }
  } finally {
    denvLaunchingKey.value = { ...denvLaunchingKey.value, [key]: false }
  }
}

async function handleToggleInbound(enabled: boolean) {
  if (savingInbound.value) return
  savingInbound.value = true
  try {
    await updateInbound({ enabled })
    notify.success(t('peers.inbound.inboundSaved'))
  } catch (err) {
    notify.error(formatError(err, 'peers.saveFailed'), { title: t('peers.saveFailed') })
  } finally {
    savingInbound.value = false
  }
}

async function handleSaveInboundConfig() {
  if (savingInbound.value) return
  const parsedPort = Number.parseInt(listenPortDraft.value.trim(), 10)
  const port = Number.isFinite(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535 ? parsedPort : 48735
  savingInbound.value = true
  try {
    await updateInbound({
      display_name: displayNameDraft.value.trim() || undefined,
      listen_port: port,
    })
    notify.success(t('peers.inbound.inboundSaved'))
  } catch (err) {
    notify.error(formatError(err, 'peers.saveFailed'), { title: t('peers.saveFailed') })
  } finally {
    savingInbound.value = false
  }
}

async function copyText(text: string, toastMessage: string) {
  if (!text) return
  try {
    await navigator.clipboard?.writeText(text)
    notify.success(toastMessage)
  } catch {
    // Clipboard unavailable
  }
}

async function handleGenerateCode() {
  if (issuingCode.value) return
  issuingCode.value = true
  try {
    await generatePairingCode({ ttl_seconds: 300 })
    nowMs.value = Date.now()
    notify.success(t('peers.inbound.codeGenerated'))
  } catch (err) {
    notify.error(formatError(err, 'peers.saveFailed'), { title: t('peers.saveFailed') })
  } finally {
    issuingCode.value = false
  }
}

async function handleRevokeCode() {
  if (issuingCode.value) return
  issuingCode.value = true
  try {
    await revokePairingCode()
    notify.success(t('peers.inbound.codeRevoked'))
  } catch (err) {
    notify.error(formatError(err, 'peers.saveFailed'), { title: t('peers.saveFailed') })
  } finally {
    issuingCode.value = false
  }
}

async function copyAddressAndCode() {
  const code = pairingCode.value?.pairing_code
  const addr = selectedAddress.value || inboundSettings.value.reachable_addresses[0] || ''
  const bundle = addr && code ? `${addr} (${code})` : code || addr
  await copyText(bundle, t('peers.copiedBundle'))
}

// ---- Mobile QR & Relay Fallback preference ----
function loadMobileRelayPref(): { mode: MobileRelayMode; customUrl: string } {
  try {
    const raw = window.localStorage.getItem(MOBILE_RELAY_PREF_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { mode?: unknown; customUrl?: unknown }
      if (parsed.mode === 'official' || parsed.mode === 'custom' || parsed.mode === 'off') {
        return {
          mode: parsed.mode,
          customUrl: typeof parsed.customUrl === 'string' ? parsed.customUrl : '',
        }
      }
    }
  } catch {
    // ignore storage failures
  }
  return { mode: 'official', customUrl: '' }
}

const initialRelayPref = loadMobileRelayPref()
const mobileRelayMode = ref<MobileRelayMode>(initialRelayPref.mode)
const mobileCustomRelayUrl = ref<string>(initialRelayPref.customUrl)

watch([mobileRelayMode, mobileCustomRelayUrl], ([mode, customUrl]) => {
  try {
    window.localStorage.setItem(MOBILE_RELAY_PREF_KEY, JSON.stringify({ mode, customUrl }))
  } catch {
    // ignore storage failures
  }
})

const mobilePairingUri = computed(() => {
  if (!activePairingCodeValid.value || !pairingCode.value?.pairing_code) return ''
  const addr = selectedAddress.value || inboundSettings.value.reachable_addresses[0] || ''
  return buildMobilePairingUri({
    address: addr,
    fallbackPort: inboundSettings.value.listen_port || 48735,
    code: pairingCode.value.pairing_code,
    fingerprint: inboundSettings.value.local_fingerprint || '',
    displayName: inboundSettings.value.display_name || '',
    relayMode: mobileRelayMode.value,
    customRelayUrl: mobileCustomRelayUrl.value,
  })
})

const mobileQrSvg = computed(() => {
  const uri = mobilePairingUri.value
  if (!uri) return null
  try {
    return qrMatrixToSvgPath(encodeQrMatrix(uri), 2)
  } catch {
    return null
  }
})

async function copyMobilePairingUri() {
  if (!mobilePairingUri.value) return
  await copyText(mobilePairingUri.value, t('peers.inbound.copiedMobileUri'))
}

// ---- Block 2 handlers ----
async function handleConnectDevice(device: PeerDeviceDto) {
  if (deviceBusyId.value) return
  deviceBusyId.value = device.device_id
  try {
    const updated = await connectDevice(device.device_id)
    notify.success(t('peers.devices.connectedToast', { name: updated.display_name }))
  } catch (err) {
    notify.error(formatError(err, 'peers.saveFailed'), { title: device.display_name })
  } finally {
    deviceBusyId.value = null
  }
}

async function handleDisconnectDevice(device: PeerDeviceDto) {
  if (deviceBusyId.value) return
  deviceBusyId.value = device.device_id
  try {
    const updated = await disconnectDevice(device.device_id)
    if (activeEndpoint.value.kind === 'peer' && activeEndpoint.value.deviceId === device.device_id) {
      switchEndpoint('local')
      await homeController.refreshProjectsAndSessions().catch(() => {})
    }
    notify.success(t('peers.devices.disconnectedToast', { name: updated.display_name }))
  } catch (err) {
    notify.error(formatError(err, 'peers.saveFailed'), { title: device.display_name })
  } finally {
    deviceBusyId.value = null
  }
}

async function handleProbeExistingDevice(device: PeerDeviceDto) {
  if (deviceBusyId.value) return
  deviceBusyId.value = device.device_id
  try {
    const res = await probeDevice(device.device_id)
    notify.success(t('peers.devices.probeOkToast', { name: res.display_name, address: res.address }))
    await refreshAll().catch(() => {})
  } catch (err) {
    notify.error(formatError(err, 'peers.loadFailed'), { title: device.display_name })
  } finally {
    deviceBusyId.value = null
  }
}

async function handleToggleDeviceFlag(
  device: PeerDeviceDto,
  patch: { connection_desired?: boolean; adopt_sessions?: boolean },
) {
  if (deviceBusyId.value) return
  deviceBusyId.value = device.device_id
  try {
    await updateDevice(device.device_id, patch)
  } catch (err) {
    notify.error(formatError(err, 'peers.saveFailed'), { title: device.display_name })
  } finally {
    deviceBusyId.value = null
  }
}

function openMountModal(device: PeerDeviceDto) {
  mountTargetDevice.value = device
  mountModalOpen.value = true
}

async function handleClearCache(device: PeerDeviceDto) {
  const ok = await confirm({
    title: t('peers.devices.clearCacheConfirmTitle'),
    message: t('peers.devices.clearCacheConfirmMessage', { name: device.display_name }),
    confirmLabel: t('peers.devices.clearCache'),
    destructive: true,
  })
  if (!ok) return
  deviceBusyId.value = device.device_id
  try {
    await clearDeviceLocalCache(device.device_id)
    notify.success(t('peers.devices.cacheClearedToast', { name: device.display_name }))
  } catch (err) {
    notify.error(formatError(err, 'peers.saveFailed'), { title: device.display_name })
  } finally {
    deviceBusyId.value = null
  }
}

async function handleDeleteDevice(device: PeerDeviceDto) {
  const ok = await confirm({
    title: t('peers.devices.unpairConfirmTitle'),
    message: t('peers.devices.unpairConfirmMessage', { name: device.display_name }),
    confirmLabel: t('peers.devices.unpair'),
    destructive: true,
  })
  if (!ok) return
  deviceBusyId.value = device.device_id
  try {
    if (activeEndpoint.value.kind === 'peer' && activeEndpoint.value.deviceId === device.device_id) {
      switchEndpoint('local')
      await homeController.refreshProjectsAndSessions().catch(() => {})
    }
    await deleteDevice(device.device_id)
    notify.success(t('peers.devices.unpairedToast', { name: device.display_name }))
  } catch (err) {
    notify.error(formatError(err, 'peers.saveFailed'), { title: device.display_name })
  } finally {
    deviceBusyId.value = null
  }
}

// ---- Block 3 handlers ----
function ensureGrantDraft(grant: PeerGrantDto): GrantPolicyDraft {
  let draft = grantDrafts[grant.controller_device_id]
  if (!draft) {
    draft = {
      role: grant.policy?.role ?? 'operator',
      workspace_mode: grant.policy?.workspace_mode ?? 'all',
      workspace_ids: [...(grant.policy?.workspace_ids ?? [])],
      sync_all_sessions: Boolean(grant.policy?.sync_all_sessions),
      allow_agent_delegation: Boolean(grant.policy?.allow_agent_delegation),
      allow_provider_proxy: Boolean(grant.policy?.allow_provider_proxy),
      companion_mode: grant.policy?.companion_mode ?? 'all',
      companion_ids: [...(grant.policy?.companion_ids ?? [])],
    }
    grantDrafts[grant.controller_device_id] = draft
  }
  return draft
}

function toggleGrantWorkspace(grant: PeerGrantDto, projectId: string, checked?: boolean) {
  const draft = ensureGrantDraft(grant)
  const set = new Set(draft.workspace_ids)
  const next = checked ?? !set.has(projectId)
  if (next) set.add(projectId)
  else set.delete(projectId)
  draft.workspace_ids = [...set]
}

function toggleGrantCompanion(grant: PeerGrantDto, companionId: string, checked?: boolean) {
  const draft = ensureGrantDraft(grant)
  const set = new Set(draft.companion_ids)
  const next = checked ?? !set.has(companionId)
  if (next) set.add(companionId)
  else set.delete(companionId)
  draft.companion_ids = [...set]
}

async function handleSaveGrantPolicy(grant: PeerGrantDto) {
  if (grantBusyId.value) return
  const draft = ensureGrantDraft(grant)
  const payload: UpdatePeerGrantPolicyInput = {
    role: draft.role,
    workspace_mode: draft.workspace_mode,
    workspace_ids: draft.workspace_mode === 'selected' ? draft.workspace_ids : [],
    sync_all_sessions: draft.sync_all_sessions,
    allow_agent_delegation: draft.allow_agent_delegation,
    allow_provider_proxy: draft.allow_provider_proxy,
    companion_mode: draft.companion_mode,
    companion_ids: draft.companion_mode === 'selected' ? draft.companion_ids : [],
  }
  grantBusyId.value = grant.controller_device_id
  try {
    await updateGrantPolicy(grant.controller_device_id, payload)
    notify.success(t('peers.grants.policySavedToast', { name: grant.display_name }))
  } catch (err) {
    notify.error(formatError(err, 'peers.saveFailed'), { title: grant.display_name })
  } finally {
    grantBusyId.value = null
  }
}

async function handleRevokeGrant(grant: PeerGrantDto) {
  const ok = await confirm({
    title: t('peers.grants.revokeConfirmTitle'),
    message: t('peers.grants.revokeConfirmMessage', { name: grant.display_name }),
    confirmLabel: t('peers.grants.revokeBtn'),
    destructive: true,
  })
  if (!ok) return
  grantBusyId.value = grant.controller_device_id
  try {
    await revokeGrant(grant.controller_device_id)
    notify.success(t('peers.grants.revokedToast', { name: grant.display_name }))
  } catch (err) {
    notify.error(formatError(err, 'peers.saveFailed'), { title: grant.display_name })
  } finally {
    grantBusyId.value = null
  }
}

async function handleSwitchBackLocal() {
  switchEndpoint('local')
  await homeController.refreshProjectsAndSessions().catch(() => {})
  notify.success(t('peers.switchedToLocal'))
}

watch(canAccessBackend, (ready, wasReady) => {
  if (ready && !wasReady) {
    dismissByKey(PEERS_NOTIFY_KEY)
    void loadEverything()
  }
})

onMounted(() => {
  countdownTimer = setInterval(() => {
    nowMs.value = Date.now()
  }, 1000)
  if (canAccessBackend.value) {
    void loadEverything()
  }
})

onBeforeUnmount(() => {
  if (countdownTimer) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
  dismissByKey(PEERS_NOTIFY_KEY)
})

defineExpose({
  canLeave: async () => true,
})
</script>

<template>
  <section class="settings-section peer-devices-section" data-testid="peer-devices-section">
    <!-- Top Section Header -->
    <header class="peer-section-header">
      <div class="peer-section-title">
        <MonitorSmartphone :size="18" aria-hidden="true" />
        <div>
          <h2>{{ t('peers.title') }}</h2>
        </div>
      </div>

      <div class="peer-section-actions">
        <UiBadge variant="outline">
          {{
            activeEndpoint.kind === 'peer'
              ? t('peers.activeEndpointPeer', { name: activePeerDevice?.display_name ?? activeEndpoint.deviceId })
              : t('peers.activeEndpointLocal')
          }}
        </UiBadge>
        <UiButton
          v-if="activeEndpoint.kind === 'peer'"
          variant="outline"
          size="sm"
          @click="handleSwitchBackLocal"
        >
          {{ t('peers.switchBackLocal') }}
        </UiButton>
        <UiButton
          variant="ghost"
          size="icon"
          :disabled="loading || !canAccessBackend"
          :title="t('common.refresh')"
          :aria-label="t('common.refresh')"
          @click="loadEverything"
        >
          <RefreshCw :size="14" />
        </UiButton>
        <UiButton
          size="sm"
          :disabled="!canAccessBackend"
          data-testid="peer-open-pair-modal-btn"
          @click="pairingModalOpen = true"
        >
          <Plus :size="14" />
          <span>{{ t('peers.pairNewDevice') }}</span>
        </UiButton>
      </div>
    </header>

    <!-- =======================================================================
         UNIFIED PAIRING PANEL: LAN/Relay Peer Devices + Denv Collaboration Channels
         ======================================================================= -->
    <section class="peer-surface-card" data-testid="peer-block-pair">
      <div class="peer-card-head">
        <Link2 :size="16" aria-hidden="true" />
        <div class="peer-card-head-text">
          <h3>{{ t('peers.pairPanel.title') }}</h3>
        </div>
        <div class="peer-pair-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            class="peer-pair-tab"
            :class="{ active: pairTab === 'lan' }"
            :aria-selected="pairTab === 'lan'"
            data-testid="peer-pair-tab-lan"
            @click="pairTab = 'lan'"
          >
            <MonitorSmartphone :size="13" aria-hidden="true" />
            <span>{{ t('peers.pairPanel.tabLan') }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="peer-pair-tab"
            :class="{ active: pairTab === 'denv' }"
            :aria-selected="pairTab === 'denv'"
            data-testid="peer-pair-tab-denv"
            @click="pairTab = 'denv'"
          >
            <Globe :size="13" aria-hidden="true" />
            <span>{{ t('peers.pairPanel.tabDenv') }}</span>
          </button>
        </div>
      </div>

      <div v-if="pairTab === 'lan'" class="peer-pair-lan-row" data-testid="peer-pair-lan-panel">
        <p class="peer-pair-hint">{{ t('peers.pairPanel.lanHint') }}</p>
        <UiButton
          type="button"
          size="sm"
          :disabled="!canAccessBackend"
          data-testid="peer-pair-lan-open-btn"
          @click="pairingModalOpen = true"
        >
          <Plus :size="14" aria-hidden="true" />
          <span>{{ t('peers.pairNewDevice') }}</span>
        </UiButton>
      </div>

      <form
        v-else
        class="peer-denv-pair-form"
        data-testid="peer-denv-pair-form"
        @submit.prevent="handlePairDenvChannel"
      >
        <div class="peer-form-grid">
          <div class="peer-field">
            <UiLabel for="peer-denv-server-url">{{ t('companionCenter.denvBridge.serverUrl') }}</UiLabel>
            <UiInput
              id="peer-denv-server-url"
              v-model="denvPairForm.serverUrl"
              :disabled="denvPairing || !canAccessBackend"
              :placeholder="t('companionCenter.denvBridge.serverUrlPlaceholder')"
              data-testid="peer-denv-server-url"
            />
          </div>
          <div class="peer-field">
            <UiLabel for="peer-denv-code">{{ t('companionCenter.denvBridge.pairingCode') }}</UiLabel>
            <input
              id="peer-denv-code"
              :value="denvPairForm.code"
              type="text"
              class="peer-denv-text-input"
              :disabled="denvPairing || !canAccessBackend"
              :placeholder="t('companionCenter.denvBridge.pairingCodePlaceholder')"
              data-testid="peer-denv-code"
              @input="onDenvPairingCodeInput"
            />
          </div>
        </div>
        <div class="peer-field">
          <UiLabel for="peer-denv-node-name">{{ t('companionCenter.denvBridge.nodeName') }}</UiLabel>
          <UiInput
            id="peer-denv-node-name"
            v-model="denvPairForm.nodeName"
            :disabled="denvPairing || !canAccessBackend"
            :placeholder="t('companionCenter.denvBridge.nodeNamePlaceholder')"
            data-testid="peer-denv-node-name"
          />
        </div>
        <p v-if="denvPairError" class="peer-callout-danger" role="alert" data-testid="peer-denv-pair-error">
          {{ denvPairError }}
        </p>
        <div class="peer-denv-pair-actions">
          <UiButton
            type="submit"
            size="sm"
            :disabled="denvPairing || !canAccessBackend"
            data-testid="peer-denv-pair-submit"
          >
            <Loader2 v-if="denvPairing" :size="13" class="animate-spin" aria-hidden="true" />
            <Link2 v-else :size="13" aria-hidden="true" />
            <span>{{ denvPairing ? t('companionCenter.denvBridge.pairing') : t('companionCenter.denvBridge.pairSubmit') }}</span>
          </UiButton>
        </div>
      </form>
    </section>

    <DenvUnifiedNodeStatusCard />

    <!-- =======================================================================
         BLOCK 1: Local Inbound Listener & Pairing Credentials
         ======================================================================= -->
    <section class="peer-surface-card" data-testid="peer-block-inbound">
      <div class="peer-card-head">
        <Server :size="16" aria-hidden="true" />
        <div class="peer-card-head-text">
          <h3>{{ t('peers.inbound.title') }}</h3>
        </div>
        <UiBadge :variant="inboundSettings.enabled ? 'default' : 'outline'">
          {{
            inboundSettings.enabled
              ? t('peers.inbound.statusListening', { port: inboundSettings.listen_port })
              : t('peers.inbound.statusDisabled')
          }}
        </UiBadge>
      </div>

      <div class="peer-setting-row">
        <div>
          <strong>{{ t('peers.inbound.masterSwitch') }}</strong>
        </div>
        <UiSwitch
          :model-value="inboundSettings.enabled"
          :disabled="savingInbound || !canAccessBackend"
          :aria-label="t('peers.inbound.masterSwitch')"
          data-testid="peer-inbound-switch"
          @update:model-value="handleToggleInbound"
        />
      </div>

      <div class="peer-form-grid">
        <div class="peer-field">
          <UiLabel for="peer-local-display-name">{{ t('peers.inbound.deviceName') }}</UiLabel>
          <UiInput
            id="peer-local-display-name"
            v-model="displayNameDraft"
            :placeholder="t('peers.inbound.deviceNamePlaceholder')"
            :disabled="savingInbound"
          />
        </div>

        <div class="peer-field">
          <UiLabel for="peer-local-listen-port">{{ t('peers.inbound.listenPort') }}</UiLabel>
          <div class="peer-inline-controls">
            <UiInput
              id="peer-local-listen-port"
              v-model="listenPortDraft"
              type="number"
              class="font-mono"
              :disabled="savingInbound"
            />
            <UiButton
              type="button"
              variant="outline"
              size="sm"
              :disabled="savingInbound || !canAccessBackend"
              data-testid="peer-save-inbound-btn"
              @click="handleSaveInboundConfig"
            >
              <Save :size="14" />
              <span>{{ t('peers.inbound.saveInbound') }}</span>
            </UiButton>
          </div>
          <span class="peer-field-meta">
            {{ t('peers.inbound.actualPortNote', { port: inboundSettings.listen_port }) }}
          </span>
        </div>
      </div>

      <p v-if="portConflictDetected" class="peer-callout-notice" role="status">
        {{
          t('peers.inbound.portConflictNote', {
            configured: inboundSettings.configured_port ?? 48735,
            actual: inboundSettings.listen_port,
          })
        }}
      </p>

      <p v-if="inboundSettings.firewall_hint" class="peer-callout-notice" role="status">
        {{ inboundSettings.firewall_hint }}
      </p>

      <!-- Local SHA-256 Certificate Fingerprint -->
      <div class="peer-subpanel">
        <div class="peer-subpanel-head">
          <div>
            <strong>{{ t('peers.inbound.localFingerprint') }}</strong>
          </div>
          <UiButton
            v-if="inboundSettings.local_fingerprint"
            type="button"
            variant="ghost"
            size="icon"
            :title="t('peers.inbound.copyFingerprint')"
            :aria-label="t('peers.inbound.copyFingerprint')"
            @click="copyText(formatPeerFingerprint(inboundSettings.local_fingerprint), t('peers.copiedFingerprint'))"
          >
            <Copy :size="13" />
          </UiButton>
        </div>
        <div v-if="localFingerprintChunks.length" class="peer-fp-grid" data-testid="peer-local-fingerprint">
          <code v-for="(chunk, idx) in localFingerprintChunks" :key="idx" class="peer-fp-pill">
            {{ chunk }}
          </code>
        </div>
      </div>

      <!-- Reachable LAN & Tailscale / WireGuard IP:Port Direct Copy (No mDNS auto-discovery) -->
      <div class="peer-subpanel">
        <div class="peer-subpanel-head">
          <div>
            <strong>{{ t('peers.inbound.reachableAddresses') }}</strong>
          </div>
        </div>

        <template v-if="reachableOptions.length > 0">
          <div class="peer-address-selector">
            <UiSelectField
              v-model="selectedAddress"
              :options="reachableOptions"
              :aria-label="t('peers.inbound.reachableAddresses')"
              class="peer-address-select"
            />
            <UiButton
              type="button"
              variant="ghost"
              size="icon"
              :title="t('peers.inbound.copySelectedAddress')"
              :aria-label="t('peers.inbound.copySelectedAddress')"
              data-testid="peer-copy-selected-address-btn"
              @click="copyText(selectedAddress, t('peers.copiedAddress', { address: selectedAddress }))"
            >
              <Copy :size="13" />
            </UiButton>
          </div>

          <div class="peer-address-chips">
            <button
              v-for="addr in inboundSettings.reachable_addresses"
              :key="addr"
              type="button"
              class="peer-address-chip"
              :title="addr"
              @click="selectedAddress = addr; copyText(addr, t('peers.copiedAddress', { address: addr }))"
            >
              <code>{{ addr }}</code>
              <Copy :size="12" aria-hidden="true" />
            </button>
          </div>
        </template>
        <p v-else class="peer-empty-inline">{{ t('peers.inbound.reachableEmpty') }}</p>
      </div>

      <!-- One-Time 6-8 Digit Pairing Code (5-Minute Countdown) -->
      <div class="peer-subpanel" data-testid="peer-pairing-code-panel">
        <div class="peer-subpanel-head">
          <div class="peer-subpanel-title-inline">
            <KeyRound :size="15" aria-hidden="true" />
            <div>
              <strong>{{ t('peers.inbound.pairingCodeTitle') }}</strong>
            </div>
          </div>
          <div class="peer-inline-controls">
            <UiButton
              type="button"
              variant="outline"
              size="sm"
              :disabled="issuingCode || !canAccessBackend"
              data-testid="peer-generate-code-btn"
              @click="handleGenerateCode"
            >
              <KeyRound :size="13" />
              <span>
                {{ activePairingCodeValid ? t('peers.inbound.regenerateCode') : t('peers.inbound.generateCode') }}
              </span>
            </UiButton>
            <UiButton
              v-if="activePairingCodeValid"
              type="button"
              variant="ghost"
              size="icon"
              :disabled="issuingCode"
              :title="t('peers.inbound.revokeCode')"
              :aria-label="t('peers.inbound.revokeCode')"
              data-testid="peer-revoke-code-btn"
              @click="handleRevokeCode"
            >
              <Ban :size="13" />
            </UiButton>
          </div>
        </div>

        <div v-if="activePairingCodeValid && pairingCode?.pairing_code" class="peer-code-display">
          <code class="peer-code-digits" data-testid="peer-active-code">{{ pairingCode.pairing_code }}</code>
          <div class="peer-code-badges">
            <UiBadge variant="secondary">{{ pairingCountdownText }}</UiBadge>
            <UiBadge v-if="pairingCode.remaining_attempts != null" variant="outline">
              {{ t('peers.inbound.attemptsRemaining', { count: pairingCode.remaining_attempts }) }}
            </UiBadge>
          </div>
          <div class="peer-inline-controls">
            <UiButton
              type="button"
              variant="ghost"
              size="icon"
              :title="t('peers.inbound.copyCode')"
              :aria-label="t('peers.inbound.copyCode')"
              @click="copyText(pairingCode.pairing_code, t('peers.copiedPairingCode'))"
            >
              <Copy :size="13" />
            </UiButton>
            <UiButton
              v-if="selectedAddress || inboundSettings.reachable_addresses.length"
              type="button"
              size="sm"
              @click="copyAddressAndCode"
            >
              <Copy :size="13" />
              <span>{{ t('peers.inbound.copyAddressAndCode') }}</span>
            </UiButton>
          </div>
        </div>
        <div v-if="activePairingCodeValid && pairingCode?.pairing_code && mobilePairingUri" class="peer-mobile-pair-card" data-testid="peer-mobile-pair-card">
          <div v-if="mobileQrSvg" class="peer-mobile-qr-frame" data-testid="peer-mobile-qr">
            <svg
              :viewBox="`0 0 ${mobileQrSvg.viewBoxSize} ${mobileQrSvg.viewBoxSize}`"
              class="peer-mobile-qr-svg"
              role="img"
              :aria-label="t('peers.inbound.mobilePairTitle')"
              shape-rendering="crispEdges"
            >
              <rect width="100%" height="100%" fill="#ffffff" />
              <path :d="mobileQrSvg.path" fill="#0f172a" />
            </svg>
          </div>

          <div class="peer-mobile-pair-body">
            <div class="peer-mobile-pair-head">
              <Smartphone :size="15" aria-hidden="true" />
              <strong>{{ t('peers.inbound.mobilePairTitle') }}</strong>
            </div>
            <p class="peer-mobile-pair-hint">{{ t('peers.inbound.mobilePairHint') }}</p>

            <div class="peer-mobile-relay-row">
              <span class="peer-mobile-relay-label">{{ t('peers.inbound.mobileRelayLabel') }}</span>
              <div class="peer-pair-tabs" role="radiogroup" :aria-label="t('peers.inbound.mobileRelayLabel')">
                <button
                  type="button"
                  role="radio"
                  :aria-checked="mobileRelayMode === 'official'"
                  class="peer-pair-tab"
                  :class="{ active: mobileRelayMode === 'official' }"
                  data-testid="peer-mobile-relay-official"
                  @click="mobileRelayMode = 'official'"
                >
                  {{ t('peers.inbound.mobileRelayOfficial') }}
                </button>
                <button
                  type="button"
                  role="radio"
                  :aria-checked="mobileRelayMode === 'custom'"
                  class="peer-pair-tab"
                  :class="{ active: mobileRelayMode === 'custom' }"
                  data-testid="peer-mobile-relay-custom"
                  @click="mobileRelayMode = 'custom'"
                >
                  {{ t('peers.inbound.mobileRelayCustom') }}
                </button>
                <button
                  type="button"
                  role="radio"
                  :aria-checked="mobileRelayMode === 'off'"
                  class="peer-pair-tab"
                  :class="{ active: mobileRelayMode === 'off' }"
                  data-testid="peer-mobile-relay-off"
                  @click="mobileRelayMode = 'off'"
                >
                  {{ t('peers.inbound.mobileRelayOff') }}
                </button>
              </div>
            </div>

            <UiInput
              v-if="mobileRelayMode === 'custom'"
              v-model="mobileCustomRelayUrl"
              :placeholder="t('peers.inbound.mobileRelayCustomPlaceholder')"
              class="font-mono"
              data-testid="peer-mobile-relay-custom-input"
            />

            <div class="peer-inline-controls">
              <UiButton
                type="button"
                variant="outline"
                size="sm"
                data-testid="peer-copy-mobile-uri-btn"
                @click="copyMobilePairingUri"
              >
                <QrCode :size="13" />
                <span>{{ t('peers.inbound.copyMobileUri') }}</span>
              </UiButton>
            </div>
          </div>
        </div>
        <p v-else-if="!activePairingCodeValid || !pairingCode?.pairing_code" class="peer-empty-inline">{{ t('peers.inbound.codeInactive') }}</p>
      </div>
    </section>

    <!-- =======================================================================
         BLOCK 2: Paired Remote Devices & Bound Denv Collaboration Channels
         ======================================================================= -->
    <section class="peer-surface-card" data-testid="peer-block-devices">
      <div class="peer-card-head">
        <MonitorSmartphone :size="16" aria-hidden="true" />
        <div class="peer-card-head-text">
          <h3>{{ t('peers.devices.title') }}</h3>
        </div>
        <UiBadge variant="outline">{{ totalConnectedEntities }}</UiBadge>
      </div>

      <div
        v-if="denvStoreCorrupt"
        role="alert"
        class="peer-callout-danger"
        data-testid="peer-denv-store-corrupt-alert"
      >
        <AlertTriangle :size="15" aria-hidden="true" />
        <span>{{ denvStoreErrorDetail || t('companionCenter.denvBridge.storeCorruptAlert') }}</span>
      </div>

      <div v-if="totalConnectedEntities > 0" class="peer-entity-list">
        <!-- LAN / Relay Peer Devices -->
        <article
          v-for="device in lanRelayDevices"
          :key="device.device_id"
          class="peer-entity-card"
          :data-testid="`peer-device-card-${device.device_id}`"
        >
          <div class="peer-entity-top">
            <div class="peer-entity-identity">
              <strong>{{ device.display_name }}</strong>
              <PeerDeviceBadge :state="device.last_state" />
              <UiBadge variant="outline">
                {{ transportLabel(device.transport) }}
              </UiBadge>
            </div>

            <div class="peer-entity-actions">
              <UiButton
                v-if="device.last_state !== 'ready'"
                type="button"
                size="sm"
                :disabled="deviceBusyId === device.device_id"
                @click="handleConnectDevice(device)"
              >
                <Plug :size="13" />
                <span>{{ t('peers.devices.connect') }}</span>
              </UiButton>
              <UiButton
                v-else
                type="button"
                variant="ghost"
                size="icon"
                :disabled="deviceBusyId === device.device_id"
                :title="t('peers.devices.disconnect')"
                :aria-label="t('peers.devices.disconnect')"
                @click="handleDisconnectDevice(device)"
              >
                <Unplug :size="13" />
              </UiButton>

              <UiButton
                type="button"
                variant="ghost"
                size="icon"
                :disabled="deviceBusyId === device.device_id"
                :title="t('peers.devices.probe')"
                :aria-label="t('peers.devices.probe')"
                @click="handleProbeExistingDevice(device)"
              >
                <Radar :size="13" />
              </UiButton>

              <UiButton
                type="button"
                variant="ghost"
                size="icon"
                :disabled="deviceBusyId === device.device_id"
                :title="t('peers.devices.mountWorkspaces')"
                :aria-label="t('peers.devices.mountWorkspaces')"
                data-testid="peer-open-mount-modal-btn"
                @click="openMountModal(device)"
              >
                <FolderSync :size="13" />
              </UiButton>

              <UiButton
                type="button"
                variant="ghost"
                size="icon"
                :disabled="deviceBusyId === device.device_id"
                :title="t('peers.devices.clearCache')"
                :aria-label="t('peers.devices.clearCache')"
                @click="handleClearCache(device)"
              >
                <Eraser :size="13" />
              </UiButton>

              <UiButton
                type="button"
                variant="ghost"
                size="icon"
                :disabled="deviceBusyId === device.device_id"
                :title="t('peers.devices.unpair')"
                :aria-label="t('peers.devices.unpair')"
                @click="handleDeleteDevice(device)"
              >
                <Trash2 :size="13" />
              </UiButton>
            </div>
          </div>

          <div class="peer-entity-meta-row">
            <span>{{ t('peers.devices.addressLabel') }}: <code>{{ device.address }}</code></span>
            <span>{{ t('peers.devices.lastConnectedLabel', { time: formatTimestamp(device.last_connected_at) }) }}</span>
          </div>

          <div class="peer-entity-fp-line">
            <span class="peer-meta-label">{{ t('peers.devices.fingerprintLabel') }}:</span>
            <code>{{ formatPeerFingerprint(device.certificate_fingerprint) }}</code>
          </div>

          <p
            v-if="device.last_state === 'fingerprint_mismatch'"
            class="peer-callout-danger"
            role="alert"
          >
            <ShieldAlert :size="14" aria-hidden="true" />
            <span>{{ t('peers.devices.mismatchWarning') }}</span>
          </p>
          <p v-else-if="device.last_failure_code" class="peer-callout-danger" role="status">
            <span>{{ errorCodeMessage(device.last_failure_code, undefined, { t, te }) ?? device.last_failure_code }}</span>
          </p>

          <div class="peer-device-toggles">
            <div class="peer-toggle-inline">
              <span>{{ t('peers.devices.autoConnect') }}</span>
              <UiSwitch
                :model-value="device.connection_desired"
                :disabled="deviceBusyId === device.device_id"
                :aria-label="t('peers.devices.autoConnect')"
                @update:model-value="handleToggleDeviceFlag(device, { connection_desired: $event })"
              />
            </div>
            <div class="peer-toggle-inline">
              <span>{{ t('peers.devices.adoptSessions') }}</span>
              <UiSwitch
                :model-value="device.adopt_sessions"
                :disabled="deviceBusyId === device.device_id"
                :aria-label="t('peers.devices.adoptSessions')"
                @update:model-value="handleToggleDeviceFlag(device, { adopt_sessions: $event })"
              />
            </div>
          </div>
        </article>

        <!-- Bound Denv Collaboration Channels (transport = 'denv') -->
        <article
          v-for="channel in unifiedDenvChannels"
          :key="`denv:${channel.id}`"
          class="peer-entity-card peer-denv-channel-card"
          :data-testid="`peer-denv-channel-card-${channel.id}`"
        >
          <div class="peer-entity-top">
            <div class="peer-entity-identity">
              <strong>{{ channel.spaceName }}</strong>
              <span
                class="peer-denv-status-pill"
                :class="denvChannelStatusBadge(channel).cls"
                :data-testid="`peer-denv-status-${channel.id}`"
              >
                {{ denvChannelStatusBadge(channel).text }}
              </span>
              <UiBadge variant="outline" :data-testid="`peer-denv-transport-badge-${channel.id}`">
                {{ t('peers.devices.transportDenv') }}
              </UiBadge>
            </div>

            <div class="peer-entity-actions">
              <UiButton
                type="button"
                variant="outline"
                size="sm"
                :disabled="Boolean(denvBusyIds[channel.id])"
                :title="t('companionCenter.denvBridge.reconnect')"
                :data-testid="`peer-denv-reconnect-${channel.id}`"
                @click="handleReconnectDenvChannel(channel)"
              >
                <RefreshCw :size="13" aria-hidden="true" />
                <span>{{ t('companionCenter.denvBridge.reconnect') }}</span>
              </UiButton>
              <UiButton
                type="button"
                variant="ghost"
                size="icon"
                :disabled="Boolean(denvBusyIds[channel.id])"
                :title="t('companionCenter.denvBridge.unbind')"
                :aria-label="t('companionCenter.denvBridge.unbind')"
                :data-testid="`peer-denv-unbind-${channel.id}`"
                @click="handleUnbindDenvChannel(channel)"
              >
                <Trash2 :size="13" aria-hidden="true" />
              </UiButton>
            </div>
          </div>

          <div class="peer-entity-meta-row">
            <span>{{ t('companionCenter.denvBridge.serverUrl') }}: <code>{{ channel.serverUrl }}</code></span>
            <span :data-testid="`peer-denv-synced-count-${channel.id}`">
              {{ t('companionCenter.denvBridge.syncedCount', { synced: channel.syncedCount, total: channel.totalCount }) }}
            </span>
          </div>

          <p
            v-if="channel.status === 'credential_error'"
            class="peer-callout-danger"
            role="alert"
            :data-testid="`peer-denv-credential-error-${channel.id}`"
          >
            <ShieldAlert :size="14" aria-hidden="true" />
            <span>{{ channel.lastError || t('companionCenter.denvBridge.credentialErrorHint') }}</span>
          </p>
          <p v-else-if="channel.lastError" class="peer-callout-danger" role="status">
            <span>{{ channel.lastError }}</span>
          </p>

          <div class="peer-denv-launch-row" :data-testid="`peer-denv-launch-${channel.id}`">
            <button
              type="button"
              class="peer-denv-launch-btn peer-denv-launch-btn--primary"
              :disabled="Boolean(denvLaunchingKey[`${channel.id}:client`])"
              :data-testid="`peer-denv-open-client-${channel.id}`"
              @click="handleLaunchDenvChannel(channel, 'client')"
            >
              <AppWindow :size="13" aria-hidden="true" />
              <span>{{ t('companionCenter.denvBridge.openClient') }}</span>
            </button>
            <button
              type="button"
              class="peer-denv-launch-btn"
              :disabled="Boolean(denvLaunchingKey[`${channel.id}:web`])"
              :data-testid="`peer-denv-open-web-${channel.id}`"
              @click="handleLaunchDenvChannel(channel, 'web')"
            >
              <ExternalLink :size="13" aria-hidden="true" />
              <span>{{ t('companionCenter.denvBridge.openWeb') }}</span>
            </button>
          </div>
        </article>
      </div>

      <p v-else class="peer-empty-card">{{ t('peers.devices.empty') }}</p>
    </section>

    <!-- =======================================================================
         BLOCK 3: Authorized Controllers & Governance Policies (Worker View)
         ======================================================================= -->
    <section class="peer-surface-card" data-testid="peer-block-grants">
      <div class="peer-card-head">
        <ShieldCheck :size="16" aria-hidden="true" />
        <div class="peer-card-head-text">
          <h3>{{ t('peers.grants.title') }}</h3>
        </div>
        <UiBadge variant="outline">{{ activeGrants.length }}</UiBadge>
      </div>

      <div v-if="activeGrants.length > 0" class="peer-entity-list">
        <article
          v-for="grant in activeGrants"
          :key="grant.grant_id"
          class="peer-entity-card"
          :data-testid="`peer-grant-card-${grant.controller_device_id}`"
        >
          <div class="peer-entity-top">
            <div class="peer-entity-identity">
              <strong>{{ grant.display_name }}</strong>
              <UiBadge variant="outline">
                {{ transportLabel(grant.transport) }}
              </UiBadge>
              <UiBadge variant="secondary">
                {{ t('peers.grants.revisionBadge', { revision: grant.policy?.revision ?? '1' }) }}
              </UiBadge>
            </div>
            <div class="peer-entity-meta-row">
              <span>{{ t('peers.grants.grantedAtLabel', { time: formatTimestamp(grant.granted_at) }) }}</span>
              <span>{{ t('peers.grants.lastControlledLabel', { time: formatTimestamp(grant.last_controlled_at) }) }}</span>
            </div>
          </div>

          <div class="peer-entity-fp-line">
            <span class="peer-meta-label">{{ t('peers.devices.fingerprintLabel') }}:</span>
            <code>{{ formatPeerFingerprint(grant.certificate_fingerprint) }}</code>
          </div>

          <div class="peer-form-grid">
            <div class="peer-field">
              <UiLabel>{{ t('peers.grants.roleLabel') }}</UiLabel>
              <UiSelectField
                :model-value="ensureGrantDraft(grant).role"
                :options="roleOptions"
                :aria-label="t('peers.grants.roleLabel')"
                :disabled="grantBusyId === grant.controller_device_id"
                @update:model-value="ensureGrantDraft(grant).role = $event as PeerRole"
              />
            </div>

            <div class="peer-field">
              <UiLabel>{{ t('peers.grants.workspaceModeLabel') }}</UiLabel>
              <UiSelectField
                :model-value="ensureGrantDraft(grant).workspace_mode"
                :options="workspaceModeOptions"
                :aria-label="t('peers.grants.workspaceModeLabel')"
                :disabled="grantBusyId === grant.controller_device_id"
                @update:model-value="ensureGrantDraft(grant).workspace_mode = $event as PeerWorkspaceMode"
              />
            </div>
          </div>

          <!-- Selected Workspace Whitelist Multi-Select -->
          <div v-if="ensureGrantDraft(grant).workspace_mode === 'selected'" class="peer-whitelist-box">
            <span class="peer-meta-label">
              {{ t('peers.grants.workspaceWhitelistLabel', { count: ensureGrantDraft(grant).workspace_ids.length }) }}
            </span>
            <div v-if="localProjects.length > 0" class="peer-whitelist-grid">
              <div
                v-for="proj in localProjects"
                :key="proj.id"
                class="peer-whitelist-item"
                @click="toggleGrantWorkspace(grant, proj.id)"
              >
                <UiCheckbox
                  :model-value="ensureGrantDraft(grant).workspace_ids.includes(proj.id)"
                  :aria-label="proj.name"
                  :disabled="grantBusyId === grant.controller_device_id"
                  @update:model-value="toggleGrantWorkspace(grant, proj.id, $event)"
                />
                <div class="peer-whitelist-text">
                  <strong>{{ proj.name }}</strong>
                  <code v-if="proj.path">{{ proj.path }}</code>
                </div>
              </div>
            </div>
            <p v-else class="peer-empty-inline">{{ t('peers.grants.workspaceWhitelistEmpty') }}</p>
          </div>

          <!-- Unified Companion Sync Scope -->
          <div class="peer-field">
            <UiLabel>{{ t('peers.grants.companionModeLabel') }}</UiLabel>
            <UiSelectField
              :model-value="ensureGrantDraft(grant).companion_mode"
              :options="companionModeOptions"
              :aria-label="t('peers.grants.companionModeLabel')"
              :disabled="grantBusyId === grant.controller_device_id"
              :data-testid="`peer-grant-companion-mode-${grant.controller_device_id}`"
              @update:model-value="ensureGrantDraft(grant).companion_mode = $event as PeerCompanionMode"
            />
          </div>

          <div
            v-if="ensureGrantDraft(grant).companion_mode === 'selected'"
            class="peer-whitelist-box"
            :data-testid="`peer-grant-companion-whitelist-${grant.controller_device_id}`"
          >
            <span class="peer-meta-label">
              {{ t('peers.grants.companionWhitelistLabel', { count: ensureGrantDraft(grant).companion_ids.length }) }}
            </span>
            <div v-if="localCompanions.length > 0" class="peer-whitelist-grid">
              <div
                v-for="bot in localCompanions"
                :key="bot.id"
                class="peer-whitelist-item"
                @click="toggleGrantCompanion(grant, bot.id)"
              >
                <UiCheckbox
                  :model-value="ensureGrantDraft(grant).companion_ids.includes(bot.id)"
                  :aria-label="bot.name"
                  :disabled="grantBusyId === grant.controller_device_id"
                  :data-testid="`peer-grant-companion-check-${grant.controller_device_id}-${bot.id}`"
                  @update:model-value="toggleGrantCompanion(grant, bot.id, $event)"
                />
                <div class="peer-whitelist-text">
                  <strong>{{ bot.name }}</strong>
                  <code v-if="bot.tagline">{{ bot.tagline }}</code>
                </div>
              </div>
            </div>
            <p v-else class="peer-empty-inline">{{ t('peers.grants.companionWhitelistEmpty') }}</p>
          </div>

          <!-- Governance Policy Toggles -->
          <div class="peer-policy-switches">
            <div class="peer-setting-row">
              <div>
                <strong>{{ t('peers.grants.syncAllSessions') }}</strong>
              </div>
              <UiSwitch
                :model-value="ensureGrantDraft(grant).sync_all_sessions"
                :disabled="grantBusyId === grant.controller_device_id"
                :aria-label="t('peers.grants.syncAllSessions')"
                @update:model-value="ensureGrantDraft(grant).sync_all_sessions = $event"
              />
            </div>

            <div class="peer-setting-row">
              <div>
                <strong class="inline-flex items-center gap-1.5">
                  {{ t('peers.grants.allowAgentDelegation') }}
                  <InfoTip :text="t('peers.grants.allowAgentDelegationHint')" />
                </strong>
              </div>
              <UiSwitch
                :model-value="ensureGrantDraft(grant).allow_agent_delegation"
                :disabled="grantBusyId === grant.controller_device_id"
                :aria-label="t('peers.grants.allowAgentDelegation')"
                @update:model-value="ensureGrantDraft(grant).allow_agent_delegation = $event"
              />
            </div>

            <div class="peer-setting-row">
              <div>
                <strong class="inline-flex items-center gap-1.5">
                  {{ t('peers.grants.allowProviderProxy') }}
                  <InfoTip :text="t('peers.grants.allowProviderProxyHint')" />
                </strong>
              </div>
              <UiSwitch
                :model-value="ensureGrantDraft(grant).allow_provider_proxy"
                :disabled="grantBusyId === grant.controller_device_id"
                :aria-label="t('peers.grants.allowProviderProxy')"
                @update:model-value="ensureGrantDraft(grant).allow_provider_proxy = $event"
              />
            </div>
          </div>

          <footer class="peer-grant-footer">
            <UiButton
              type="button"
              variant="ghost"
              size="icon"
              :disabled="grantBusyId === grant.controller_device_id"
              :title="t('peers.grants.revokeBtn')"
              :aria-label="t('peers.grants.revokeBtn')"
              data-testid="peer-revoke-grant-btn"
              @click="handleRevokeGrant(grant)"
            >
              <Ban :size="13" />
            </UiButton>
            <UiButton
              type="button"
              size="sm"
              :disabled="grantBusyId === grant.controller_device_id"
              data-testid="peer-save-grant-policy-btn"
              @click="handleSaveGrantPolicy(grant)"
            >
              <Save :size="13" />
              <span>{{ t('peers.grants.savePolicy') }}</span>
            </UiButton>
          </footer>
        </article>
      </div>

      <p v-else class="peer-empty-card">{{ t('peers.grants.empty') }}</p>
    </section>

    <PeerPairingModal
      v-model:open="pairingModalOpen"
      @paired="loadEverything"
    />

    <PeerMountWorkspaceModal
      v-model:open="mountModalOpen"
      :device="mountTargetDevice"
      @saved="loadEverything"
    />
  </section>
</template>

<style scoped>
.peer-pair-tabs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--border-muted);
  background: var(--surface-section);
}

.peer-pair-tab {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.peer-pair-tab.active {
  background: var(--surface-selected, var(--surface-raised));
  color: var(--text-primary);
}

.peer-pair-tab :deep(svg) {
  flex-shrink: 0;
}

.peer-pair-lan-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.peer-pair-hint {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.peer-denv-pair-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.peer-denv-text-input {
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

.peer-denv-text-input:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 55%, transparent);
  outline-offset: 1px;
  border-color: var(--accent-primary);
}

.peer-denv-pair-actions {
  display: flex;
  justify-content: flex-end;
}

.peer-denv-status-pill {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  border: 1px solid var(--border-muted);
  background: var(--surface-section);
  color: var(--text-secondary);
}

.peer-denv-status-pill.is-connected {
  color: var(--accent-success, #22c55e);
  border-color: color-mix(in srgb, var(--accent-success, #22c55e) 35%, transparent);
}

.peer-denv-status-pill.is-reconnecting {
  color: var(--accent-warning, #f59e0b);
  border-color: color-mix(in srgb, var(--accent-warning, #f59e0b) 35%, transparent);
}

.peer-denv-status-pill.is-error {
  color: var(--accent-danger, #ef4444);
  border-color: color-mix(in srgb, var(--accent-danger, #ef4444) 35%, transparent);
}

.peer-denv-launch-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid color-mix(in srgb, var(--border-muted) 65%, transparent);
}

.peer-denv-launch-btn {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 11px;
  border: 1px solid var(--border-default, var(--border-muted));
  border-radius: var(--radius-control, 6px);
  background: var(--surface-section);
  color: var(--text-primary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 120ms ease, opacity 120ms ease;
}

.peer-denv-launch-btn:hover:not(:disabled) {
  background: var(--surface-hover);
}

.peer-denv-launch-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.peer-denv-launch-btn :deep(svg) {
  flex-shrink: 0;
}

.peer-denv-launch-btn--primary {
  border-color: transparent;
  background: var(--bg-primary-button, var(--accent-primary, #18181b));
  color: var(--text-on-primary, #ffffff);
}

.peer-denv-launch-btn--primary:hover:not(:disabled) {
  opacity: 0.92;
  background: var(--bg-primary-button, var(--accent-primary, #18181b));
}

.peer-mobile-pair-card {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 14px;
  margin-top: 12px;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--border-muted);
  background: var(--surface-section);
}

.peer-mobile-qr-frame {
  flex: 0 0 auto;
  width: 128px;
  height: 128px;
  padding: 6px;
  border-radius: 10px;
  background: #ffffff;
  border: 1px solid color-mix(in srgb, var(--border-muted) 80%, transparent);
  box-sizing: border-box;
}

.peer-mobile-qr-svg {
  display: block;
  width: 100%;
  height: 100%;
}

.peer-mobile-pair-body {
  flex: 1 1 240px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.peer-mobile-pair-head {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-primary);
}

.peer-mobile-pair-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-secondary);
}

.peer-mobile-relay-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.peer-mobile-relay-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}
</style>
