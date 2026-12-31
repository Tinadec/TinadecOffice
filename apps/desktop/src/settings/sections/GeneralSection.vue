<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Radar, RotateCcw, Save, ShieldCheck } from '@lucide/vue'
import { UiButton, UiInput, UiSelectField, UiSwitch } from '@/components/ui'
import { api as baseApi } from '@/api'
import { scopedApi } from '@/lib/storageScope'
const api = scopedApi(baseApi, () => 'user')
import { useNotifications } from '@/composables/useNotifications'
import { useConnection } from '@/composables/useConnection'
import { useHostAccess } from '@/lib/hostAccess'
import { getDispatchPref, setDispatchPref, type DispatchPref } from '@/lib/dispatchPref'
import {
  CONVERSATION_FLOW_PRESETS,
  conversationFlowPreset,
  setConversationFlowPreset,
  type ConversationFlowPreset,
} from '@/lib/conversationFlowStyle'
import { SUPPORTED_LOCALES, setInterfaceLocale, type SupportedLocale } from '@/i18n'
import SettingsSection from '@/settings/ui/SettingsSection.vue'
import SettingRow from '@/settings/ui/SettingRow.vue'

const DEFAULT_ENTER_PREF: DispatchPref = 'queued'
const DEFAULT_FLOW_PRESET: ConversationFlowPreset = 'rich'

const { t, locale } = useI18n()
const { items: notificationItems, notify, banner, status, confirm, dismiss: dismissNotification, dismissByKey } =
  useNotifications()
const { businessReady, hostStatus, retryConnection, syncConnectionNotifications } = useConnection()
const { isElectron } = useHostAccess()

async function setLocale(lang: SupportedLocale): Promise<void> {
  if (!(await setInterfaceLocale(lang))) return
  localStorage.setItem('tinadec-locale', lang)
}

const languageOptions = SUPPORTED_LOCALES.map((code) => ({ code, label: t('common.languageName', {}, { locale: code }) }))

interface DesktopAppConfig {
  path?: string
  gateway_url: string
  source: string
  managed: boolean
  close_to_tray?: boolean
  launch_at_login?: boolean
  companion_mode_enabled?: boolean
  companion_capsule_style?: 'peek' | 'grip'
  companion_capsule_reveal?: number
  companion_speak_replies?: boolean
}

const appConfig = ref<DesktopAppConfig>({ gateway_url: api.gatewayUrl, source: 'default', managed: false })
const gatewayUrlDraft = ref(api.gatewayUrl)
const gatewayConfigBusy = ref(false)
const gatewayConnectionState = ref<'idle' | 'testing' | 'ready' | 'failed'>('idle')
const enterPrefDraft = ref<DispatchPref>(getDispatchPref())

const closeToTray = ref(false)
const closeToTrayBusy = ref(false)
const launchAtLogin = ref(false)
const launchAtLoginBusy = ref(false)
const companionMode = ref(false)
const companionModeBusy = ref(false)
const capsuleStyle = ref<'peek' | 'grip'>('peek')
const capsuleStyleBusy = ref(false)
const capsuleReveal = ref(50)
const capsuleRevealBusy = ref(false)
const speakReplies = ref(false)
const speakRepliesBusy = ref(false)

const savedGatewayUrl = computed(() => appConfig.value.gateway_url)
const isGatewayDirty = computed(() =>
  !appConfig.value.managed && !isSameGatewayUrl(gatewayUrlDraft.value, savedGatewayUrl.value),
)

const gatewaySourceLabel = computed(() => `${t('settings.gatewayConfigSource')}: ${t(`settings.gatewaySource_${appConfig.value.source}`)}`)
const gatewayStatusLabel = computed(() => {
  if (gatewayConnectionState.value === 'testing') return t('settings.gatewayTesting')
  if (gatewayConnectionState.value === 'ready') return t('settings.gatewayConnected')
  if (gatewayConnectionState.value === 'failed') return t('settings.gatewayUnreachable')
  return undefined
})

async function loadAppConfig(): Promise<void> {
  if (!window.tinadec?.getAppConfig) return
  try {
    appConfig.value = await window.tinadec.getAppConfig()
    gatewayUrlDraft.value = appConfig.value.gateway_url
    closeToTray.value = appConfig.value.close_to_tray === true
    launchAtLogin.value = appConfig.value.launch_at_login === true
    companionMode.value = appConfig.value.companion_mode_enabled === true
    capsuleStyle.value = appConfig.value.companion_capsule_style === 'grip' ? 'grip' : 'peek'
    capsuleReveal.value = [10, 50, 100].includes(Number(appConfig.value.companion_capsule_reveal))
      ? Number(appConfig.value.companion_capsule_reveal)
      : 50
    speakReplies.value = appConfig.value.companion_speak_replies === true
  } catch {
    // Keep local defaults when the host bridge is unavailable (e.g. bare Vite preview).
  }
}

async function setCloseToTray(enabled: boolean): Promise<void> {
  if (closeToTrayBusy.value) return
  const previous = closeToTray.value
  closeToTray.value = enabled
  closeToTrayBusy.value = true
  try {
    closeToTray.value = (await window.tinadec.saveCloseToTray(enabled)).close_to_tray === true
  } catch (error) {
    closeToTray.value = previous
    notify.error(error, { title: t('settings.closeToTraySaveFailed') })
  } finally {
    closeToTrayBusy.value = false
  }
}

async function setLaunchAtLogin(enabled: boolean): Promise<void> {
  if (launchAtLoginBusy.value) return
  const previous = launchAtLogin.value
  launchAtLogin.value = enabled
  launchAtLoginBusy.value = true
  try {
    launchAtLogin.value = (await window.tinadec.saveLaunchAtLogin(enabled)).launch_at_login === true
  } catch (error) {
    launchAtLogin.value = previous
    notify.error(error, { title: t('settings.launchAtLoginSaveFailed') })
  } finally {
    launchAtLoginBusy.value = false
  }
}

async function setSpeakReplies(enabled: boolean): Promise<void> {
  if (speakRepliesBusy.value) return
  const previous = speakReplies.value
  speakReplies.value = enabled
  speakRepliesBusy.value = true
  try {
    speakReplies.value = (await window.tinadec.saveCompanionSpeakReplies(enabled)).companion_speak_replies === true
  } catch (error) {
    speakReplies.value = previous
    notify.error(error, { title: t('settings.speakRepliesSaveFailed') })
  } finally {
    speakRepliesBusy.value = false
  }
}

async function setCompanionMode(enabled: boolean): Promise<void> {
  if (companionModeBusy.value) return
  const previous = companionMode.value
  companionMode.value = enabled
  companionModeBusy.value = true
  try {
    companionMode.value = (await window.tinadec.saveCompanionMode(enabled)).companion_mode_enabled === true
  } catch (error) {
    companionMode.value = previous
    notify.error(error, { title: t('settings.companionModeSaveFailed') })
  } finally {
    companionModeBusy.value = false
  }
}

async function setCapsuleStyle(style: 'peek' | 'grip'): Promise<void> {
  if (capsuleStyleBusy.value || style === capsuleStyle.value) return
  const previous = capsuleStyle.value
  capsuleStyle.value = style
  capsuleStyleBusy.value = true
  try {
    const result = await window.tinadec.saveCompanionCapsuleStyle(style)
    if (result.companion_capsule_style === 'grip' || result.companion_capsule_style === 'peek') {
      capsuleStyle.value = result.companion_capsule_style
    }
  } catch (error) {
    capsuleStyle.value = previous
    notify.error(error, { title: t('settingsHub.capsuleSaveFailed') })
  } finally {
    capsuleStyleBusy.value = false
  }
}

async function setCapsuleReveal(reveal: number): Promise<void> {
  if (capsuleRevealBusy.value || reveal === capsuleReveal.value) return
  const previous = capsuleReveal.value
  capsuleReveal.value = reveal
  capsuleRevealBusy.value = true
  try {
    const result = await window.tinadec.saveCompanionCapsuleReveal(reveal)
    const next = Number(result.companion_capsule_reveal)
    if ([10, 50, 100].includes(next)) capsuleReveal.value = next
  } catch (error) {
    capsuleReveal.value = previous
    notify.error(error, { title: t('settingsHub.capsuleSaveFailed') })
  } finally {
    capsuleRevealBusy.value = false
  }
}

function normalizedGatewayDraft(): string {
  let url: URL
  try { url = new URL(gatewayUrlDraft.value.trim()) } catch { throw new Error(t('settings.gatewayUrlInvalid')) }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(t('settings.gatewayUrlInvalid'))
  if (url.username || url.password || url.search || url.hash) throw new Error(t('settings.gatewayUrlNoExtras'))
  return url.toString().replace(/\/$/, '')
}

function isSameGatewayUrl(a: string, b: string): boolean {
  const normalize = (value: string) => value.trim().replace(/\/+$/, '').toLowerCase()
  return normalize(a) === normalize(b)
}

async function syncGlobalHostRecovery(): Promise<boolean> {
  if (businessReady.value) {
    syncConnectionNotifications()
    return true
  }
  const recovered = await retryConnection()
  syncConnectionNotifications()
  return recovered
}

async function testGatewayConnection(): Promise<void> {
  dismissByKey('gateway-config')
  gatewayConnectionState.value = 'testing'
  let gatewayUrl: string
  try {
    gatewayUrl = normalizedGatewayDraft()
  } catch (error) {
    gatewayConnectionState.value = 'failed'
    status.error({ key: 'gateway-config', source: 'gateway', message: error instanceof Error ? error.message : t('settings.gatewayUrlInvalid') })
    return
  }
  try {
    const response = await fetch(`${gatewayUrl}/api/v1/health`, {
      headers: { accept: 'application/json', 'x-tinadec-storage-id': 'user' },
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) throw new Error(t('settings.gatewayConnectionHttp', { status: response.status }))
    dismissByKey('gateway-config')
    if (isSameGatewayUrl(gatewayUrl, api.gatewayUrl) && !businessReady.value) {
      await syncGlobalHostRecovery()
      if (hostStatus.value.state === 'rejected') {
        gatewayConnectionState.value = 'failed'
        status.error({
          key: 'gateway-config',
          source: 'gateway',
          title: t('hostBanner.rejectedTitle'),
          message: hostStatus.value.error?.message ?? t('hostBanner.rejectedText'),
        })
        return
      }
    }
    gatewayConnectionState.value = 'ready'
    notify.success({ message: t('settings.gatewayConnectionReady'), source: 'gateway' })
  } catch (error) {
    gatewayConnectionState.value = 'failed'
    status.error(error, { key: 'gateway-config', source: 'gateway', title: t('settings.gatewayConnectionFailed') })
  }
}

async function saveGatewayConfiguration(): Promise<void> {
  dismissByKey('gateway-config')
  try {
    normalizedGatewayDraft()
  } catch (error) {
    status.error({ key: 'gateway-config', source: 'gateway', message: error instanceof Error ? error.message : t('settings.gatewayUrlInvalid') })
    return
  }
  gatewayConfigBusy.value = true
  try {
    appConfig.value = await window.tinadec.saveGatewayUrl(gatewayUrlDraft.value)
    gatewayUrlDraft.value = appConfig.value.gateway_url
    if (appConfig.value.gateway_url !== api.gatewayUrl) {
      banner.warning({
        key: 'gateway-restart',
        message: t('settings.gatewaySavedRestart'),
        action: { label: t('settings.restartNow'), run: restartDesktop },
      })
    } else {
      clearGatewayRestartBanner()
      notify.success(t('settings.gatewaySaved'))
    }
  } catch (error) {
    notify.error(error, { title: t('settings.gatewaySaveFailed') })
  } finally {
    gatewayConfigBusy.value = false
  }
}

async function resetGatewayConfiguration(): Promise<void> {
  gatewayConfigBusy.value = true
  dismissByKey('gateway-config')
  try {
    appConfig.value = await window.tinadec.resetGatewayUrl()
    gatewayUrlDraft.value = appConfig.value.gateway_url
    gatewayConnectionState.value = 'idle'
    if (appConfig.value.gateway_url !== api.gatewayUrl) {
      banner.warning({
        key: 'gateway-restart',
        message: t('settings.gatewayResetRestart'),
        action: { label: t('settings.restartNow'), run: restartDesktop },
      })
    } else {
      clearGatewayRestartBanner()
      notify.success(t('settings.gatewayReset'))
    }
  } catch (error) {
    notify.error(error, { title: t('settings.gatewaySaveFailed') })
  } finally {
    gatewayConfigBusy.value = false
  }
}

function restartDesktop(): void {
  void window.tinadec.restartApp()
}

function clearGatewayRestartBanner(): void {
  const existing = notificationItems.value.find((item) => item.key === 'gateway-restart')
  if (existing) dismissNotification(existing.id)
}

const discoveredServices = ref<DiscoveredService[]>([])
const scanState = ref<'idle' | 'scanning' | 'scanned' | 'failed'>('idle')

async function scanServices(): Promise<void> {
  dismissByKey('gateway-config')
  scanState.value = 'scanning'
  try {
    discoveredServices.value = await window.tinadec.discoverServices()
    scanState.value = 'scanned'
    if (discoveredServices.value.length === 0) {
      notify.info({ message: t('settings.serviceDiscoveryEmpty'), source: 'gateway' })
      return
    }
    const activeGatewayFound = discoveredServices.value.some(
      (service) => service.service === 'gateway' && isSameGatewayUrl(service.url, api.gatewayUrl),
    )
    if (activeGatewayFound && !businessReady.value) {
      void syncGlobalHostRecovery()
    }
  } catch (error) {
    scanState.value = 'failed'
    discoveredServices.value = []
    status.error(error, {
      key: 'gateway-config',
      source: 'gateway',
      title: t('settings.serviceDiscoveryFailed'),
    })
  }
}

function selectDiscoveredService(service: DiscoveredService): void {
  if (service.service !== 'gateway' || appConfig.value.managed) return
  gatewayUrlDraft.value = service.url
  notify.success({ message: t('settings.serviceDiscoverySelected'), source: 'gateway' })
  if (isSameGatewayUrl(service.url, api.gatewayUrl) && !businessReady.value) {
    void syncGlobalHostRecovery()
  }
}

function onEnterPrefChange(value: string): void {
  enterPrefDraft.value = value as DispatchPref
  setDispatchPref(value as DispatchPref)
}

const flowStyleOptions = CONVERSATION_FLOW_PRESETS.map((entry) => entry.preset)

function chooseFlowStyle(next: ConversationFlowPreset): void {
  setConversationFlowPreset(next)
}

function onFlowStyleKeydown(event: KeyboardEvent, index: number): void {
  const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1
    : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1
      : 0
  if (!step) return
  event.preventDefault()
  const next = (index + step + flowStyleOptions.length) % flowStyleOptions.length
  chooseFlowStyle(flowStyleOptions[next]!)
  const radios = (event.currentTarget as HTMLElement | null)?.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]')
  radios?.[next]?.focus()
}

async function canLeave(): Promise<boolean> {
  if (!isGatewayDirty.value) return true
  const discard = await confirm({
    title: t('settingsHub.unsavedGatewayTitle'),
    message: t('settingsHub.unsavedGatewayMessage'),
    confirmLabel: t('toolsSettings.discard'),
    destructive: true,
  })
  if (discard) gatewayUrlDraft.value = savedGatewayUrl.value
  return discard
}

let disposeCloseToTray: (() => void) | undefined
let disposeLaunchAtLogin: (() => void) | undefined
let disposeSpeakReplies: (() => void) | undefined
onMounted(() => {
  void loadAppConfig()
  disposeCloseToTray = window.tinadec?.onCloseToTrayChanged?.(({ close_to_tray }) => {
    closeToTray.value = close_to_tray === true
  })
  disposeLaunchAtLogin = window.tinadec?.onLaunchAtLoginChanged?.(({ launch_at_login }) => {
    launchAtLogin.value = launch_at_login === true
  })
  disposeSpeakReplies = window.tinadec?.onCompanionSpeakRepliesChanged?.(({ speak_replies }) => {
    speakReplies.value = speak_replies === true
  })
})
onUnmounted(() => {
  dismissByKey('gateway-config')
  disposeCloseToTray?.()
  disposeCloseToTray = undefined
  disposeLaunchAtLogin?.()
  disposeLaunchAtLogin = undefined
  disposeSpeakReplies?.()
  disposeSpeakReplies = undefined
})

defineExpose({ canLeave })
</script>

<template>
  <div class="general-section" data-testid="general-section">
    <SettingsSection :title="t('settings.language')">
      <SettingRow
        anchor="language"
        :label="t('settingsHub.interfaceLanguage')"
        :tip="t('settingsHub.languageTip')"
        :modified="locale !== 'zh-CN'"
        :reset-label="t('settingsHub.resetToDefault')"
        stacked
        @reset="setLocale('zh-CN')"
      >
        <div class="sr-segment" role="radiogroup" :aria-label="t('settings.language')" data-testid="language-options">
          <button
            v-for="option in languageOptions"
            :key="option.code"
            type="button"
            role="radio"
            class="sr-segment-btn"
            :aria-checked="locale === option.code"
            :aria-pressed="locale === option.code"
            :lang="option.code"
            :data-testid="`lang-${option.code}`"
            @click="setLocale(option.code)"
          >
            {{ option.label }}
          </button>
        </div>
      </SettingRow>
    </SettingsSection>

    <SettingsSection :title="t('settingsHub.behaviorGroup')">
      <SettingRow
        anchor="enter-pref"
        :label="t('settings.enterKeyBehavior')"
        :tip="t('settingsHub.enterPrefTip')"
        :modified="enterPrefDraft !== DEFAULT_ENTER_PREF"
        :reset-label="t('settingsHub.resetToDefault')"
        for-id="enter-pref"
        @reset="onEnterPrefChange(DEFAULT_ENTER_PREF)"
      >
        <UiSelectField
          id="enter-pref"
          :value="enterPrefDraft"
          :options="[
            { value: 'queued', label: t('settings.enterQueued') },
            { value: 'parallel', label: t('settings.enterParallel') },
            { value: 'ask', label: t('settings.enterAsk') },
          ]"
          @change="onEnterPrefChange"
        />
      </SettingRow>

      <SettingRow
        anchor="conversation-flow"
        :label="t('settings.conversationFlow')"
        :tip="t('settingsHub.conversationFlowTip')"
        :modified="conversationFlowPreset !== DEFAULT_FLOW_PRESET"
        :reset-label="t('settingsHub.resetToDefault')"
        stacked
        @reset="chooseFlowStyle(DEFAULT_FLOW_PRESET)"
      >
        <div
          class="sr-segment"
          role="radiogroup"
          aria-orientation="horizontal"
          :aria-label="t('settings.conversationFlow')"
          data-testid="conversation-flow-options"
        >
          <button
            v-for="(preset, index) in flowStyleOptions"
            :key="preset"
            type="button"
            role="radio"
            class="sr-segment-btn"
            :aria-checked="conversationFlowPreset === preset"
            :tabindex="conversationFlowPreset === preset ? 0 : -1"
            :data-testid="`flow-style-${preset}`"
            @click="chooseFlowStyle(preset)"
            @keydown="onFlowStyleKeydown($event, index)"
          >
            {{ t(`settings.conversationFlowPresets.${preset}.label`) }}
          </button>
        </div>
      </SettingRow>
    </SettingsSection>

    <SettingsSection :title="t('settings.windowAndTray')">
      <SettingRow
        anchor="close-to-tray"
        :label="t('settings.closeToTray')"
        :tip="t('settingsHub.closeToTrayTip')"
        :modified="closeToTray"
        :disabled="closeToTrayBusy"
        :reset-label="t('settingsHub.resetToDefault')"
        for-id="close-to-tray"
        @reset="setCloseToTray(false)"
      >
        <UiSwitch
          id="close-to-tray"
          :model-value="closeToTray"
          :disabled="closeToTrayBusy"
          :aria-label="t('settings.closeToTray')"
          data-testid="close-to-tray-switch"
          @update:model-value="setCloseToTray"
        />
      </SettingRow>

      <SettingRow
        anchor="launch-at-login"
        :label="t('settings.launchAtLogin')"
        :tip="t('settingsHub.launchAtLoginTip')"
        :modified="launchAtLogin"
        :disabled="launchAtLoginBusy"
        :reset-label="t('settingsHub.resetToDefault')"
        for-id="launch-at-login"
        @reset="setLaunchAtLogin(false)"
      >
        <UiSwitch
          id="launch-at-login"
          :model-value="launchAtLogin"
          :disabled="launchAtLoginBusy"
          :aria-label="t('settings.launchAtLogin')"
          data-testid="launch-at-login-switch"
          @update:model-value="setLaunchAtLogin"
        />
      </SettingRow>
    </SettingsSection>

    <SettingsSection v-if="isElectron" :title="t('settings.companionMode')">
      <SettingRow
        anchor="companion-mode"
        :label="t('settings.companionModeEnable')"
        :tip="t('settingsHub.companionModeTip')"
        :modified="companionMode"
        :disabled="companionModeBusy"
        :reset-label="t('settingsHub.resetToDefault')"
        for-id="companion-mode"
        @reset="setCompanionMode(false)"
      >
        <UiSwitch
          id="companion-mode"
          :model-value="companionMode"
          :disabled="companionModeBusy"
          :aria-label="t('settings.companionModeEnable')"
          data-testid="companion-mode-switch"
          @update:model-value="setCompanionMode"
        />
      </SettingRow>

      <SettingRow
        anchor="capsule-style"
        :label="t('settingsHub.capsuleStyle')"
        :tip="t('settingsHub.capsuleStyleTip')"
        :modified="capsuleStyle !== 'peek'"
        :disabled="capsuleStyleBusy"
        :reset-label="t('settingsHub.resetToDefault')"
        @reset="setCapsuleStyle('peek')"
      >
        <div class="sr-segment" role="radiogroup" :aria-label="t('settingsHub.capsuleStyle')">
          <button
            type="button"
            role="radio"
            class="sr-segment-btn"
            :aria-checked="capsuleStyle === 'peek'"
            data-testid="capsule-style-peek"
            @click="setCapsuleStyle('peek')"
          >
            {{ t('settingsHub.capsuleStylePeek') }}
          </button>
          <button
            type="button"
            role="radio"
            class="sr-segment-btn"
            :aria-checked="capsuleStyle === 'grip'"
            data-testid="capsule-style-grip"
            @click="setCapsuleStyle('grip')"
          >
            {{ t('settingsHub.capsuleStyleGrip') }}
          </button>
        </div>
      </SettingRow>

      <SettingRow
        v-if="capsuleStyle === 'peek'"
        anchor="capsule-reveal"
        :label="t('settingsHub.capsuleReveal')"
        :tip="t('settingsHub.capsuleRevealTip')"
        :modified="capsuleReveal !== 50"
        :disabled="capsuleRevealBusy"
        :reset-label="t('settingsHub.resetToDefault')"
        data-testid="capsule-reveal-row"
        @reset="setCapsuleReveal(50)"
      >
        <div class="sr-segment" role="radiogroup" :aria-label="t('settingsHub.capsuleReveal')">
          <button
            v-for="step in [10, 50, 100]"
            :key="step"
            type="button"
            role="radio"
            class="sr-segment-btn"
            :aria-checked="capsuleReveal === step"
            :data-testid="`capsule-reveal-${step}`"
            @click="setCapsuleReveal(step)"
          >
            {{ step }}%
          </button>
        </div>
      </SettingRow>

      <SettingRow
        anchor="speak-replies"
        :label="t('settings.speakReplies')"
        :tip="t('settingsHub.speakRepliesTip')"
        :modified="speakReplies"
        :disabled="speakRepliesBusy"
        :reset-label="t('settingsHub.resetToDefault')"
        for-id="companion-speak-replies"
        @reset="setSpeakReplies(false)"
      >
        <UiSwitch
          id="companion-speak-replies"
          :model-value="speakReplies"
          :disabled="speakRepliesBusy"
          :aria-label="t('settings.speakReplies')"
          data-testid="companion-speak-replies-switch"
          @update:model-value="setSpeakReplies"
        />
      </SettingRow>
    </SettingsSection>

    <SettingsSection :title="t('settings.gatewayConnection')">
      <template #actions>
        <span class="settings-hub-status-pill" :data-state="gatewayConnectionState">
          <ShieldCheck v-if="appConfig.managed" :size="12" aria-hidden="true" />
          {{ appConfig.managed ? t('settings.gatewayManaged') : (gatewayStatusLabel || t('settings.gatewayNotTested')) }}
        </span>
      </template>

      <SettingRow
        v-if="!appConfig.managed"
        anchor="service-discovery"
        :label="t('settings.serviceDiscovery')"
        :tip="t('settingsHub.discoveryTip')"
        stacked
      >
        <div class="settings-hub-discovery-controls">
          <UiButton
            variant="outline"
            size="sm"
            :disabled="scanState === 'scanning' || appConfig.managed"
            @click="scanServices"
          >
            <Radar :size="14" :class="{ spinning: scanState === 'scanning' }" />
            {{ scanState === 'scanning' ? t('settings.scanningServices') : t('settings.scanServices') }}
          </UiButton>
        </div>

        <ul v-if="discoveredServices.length > 0" class="service-discovery-list settings-hub-discovery-list">
          <li v-for="service in discoveredServices" :key="service.url">
            <button
              v-if="service.service === 'gateway'"
              type="button"
              class="service-discovery-row"
              :class="{ selected: gatewayUrlDraft.trim().replace(/\/$/, '') === service.url }"
              @click="selectDiscoveredService(service)"
            >
              <span class="settings-hub-inline-badge">{{ t('settings.serviceBadgeGateway') }}</span>
              <span class="service-discovery-url">{{ service.url }}</span>
              <span class="settings-hub-inline-badge" :data-tone="service.core_status === 'ready' ? 'ok' : 'warn'">
                {{ service.core_status === 'ready' ? t('settings.serviceCoreReady') : t('settings.serviceCoreUnreachable') }}
              </span>
              <span v-if="service.current" class="settings-hub-inline-badge" data-tone="current">{{ t('settings.serviceCurrent') }}</span>
              <span v-if="service.mode" class="service-discovery-meta">{{ t(`settings.serviceMode.${service.mode}`, service.mode) }}</span>
            </button>
            <div v-else class="service-discovery-row service-discovery-row-core">
              <span class="settings-hub-inline-badge" data-tone="muted">{{ t('settings.serviceBadgeCore') }}</span>
              <span class="service-discovery-url">{{ service.url }}</span>
              <span class="service-discovery-meta">{{ t('settings.serviceCoreDirectHint') }}</span>
            </div>
          </li>
        </ul>
      </SettingRow>

      <SettingRow
        anchor="gateway-url"
        :label="t('settings.gatewayUrl')"
        :tip="t('settings.gatewayHttpsHint')"
        :source="isGatewayDirty ? t('settingsHub.unsavedChangesLabel') : gatewaySourceLabel"
        :modified="isGatewayDirty"
        :disabled="appConfig.managed || gatewayConfigBusy"
        :reset-label="t('settings.restoreDefault')"
        for-id="gateway-url"
        stacked
        @reset="resetGatewayConfiguration"
      >
        <div class="settings-hub-gateway-form">
          <UiInput
            id="gateway-url"
            v-model="gatewayUrlDraft"
            type="url"
            :disabled="appConfig.managed || gatewayConfigBusy"
            placeholder="https://tinadec.example.com"
            @keydown.enter="testGatewayConnection"
          />
          <div class="settings-hub-gateway-actions">
            <UiButton
              v-if="appConfig.source !== 'default'"
              variant="ghost"
              size="icon"
              :disabled="appConfig.managed || gatewayConfigBusy"
              :title="t('settings.restoreDefault')"
              :aria-label="t('settings.restoreDefault')"
              @click="resetGatewayConfiguration"
            >
              <RotateCcw :size="14" />
            </UiButton>
            <UiButton
              variant="outline"
              size="sm"
              :disabled="gatewayConnectionState === 'testing'"
              @click="testGatewayConnection"
            >
              {{ t('settings.testConnection') }}
            </UiButton>
            <UiButton
              size="sm"
              :disabled="!isGatewayDirty || appConfig.managed || gatewayConfigBusy"
              @click="saveGatewayConfiguration"
            >
              <Save :size="14" />
              {{ t('settings.save') }}
            </UiButton>
          </div>
        </div>
        <template #below>
          <p v-if="appConfig.path" class="settings-hub-path-line">
            <code :title="appConfig.path">{{ appConfig.path }}</code>
          </p>
        </template>
      </SettingRow>
    </SettingsSection>
  </div>
</template>

<style>
.general-section .settings-hub-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
}
.general-section .settings-hub-status-pill[data-state='ready'] {
  color: var(--accent-success, var(--text-secondary));
}
.general-section .settings-hub-status-pill[data-state='failed'] {
  color: var(--accent-danger);
}
.general-section .lang-options {
  max-width: 100%;
  flex-wrap: wrap;
}
.general-section .settings-hub-discovery-controls {
  width: 100%;
}
.general-section .settings-hub-discovery-list {
  width: 100%;
  margin-top: 10px;
}
.general-section .settings-hub-inline-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  line-height: 16px;
  border: 1px solid var(--border-muted);
  color: var(--text-secondary);
  white-space: nowrap;
}
.general-section .settings-hub-inline-badge[data-tone='ok'] {
  border-color: color-mix(in srgb, var(--accent-success, #22c55e) 40%, transparent);
  color: var(--accent-success, var(--text-primary));
}
.general-section .settings-hub-inline-badge[data-tone='warn'] {
  border-color: color-mix(in srgb, var(--accent-warning, #f59e0b) 40%, transparent);
  color: var(--accent-warning, var(--text-primary));
}
.general-section .settings-hub-inline-badge[data-tone='current'] {
  border-color: var(--accent-primary);
  color: var(--text-primary);
}
.general-section .settings-hub-gateway-form {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
}
.general-section .settings-hub-gateway-form .ui-input {
  flex: 1 1 auto;
  height: var(--control-height-sm, 30px);
}
.general-section .settings-hub-gateway-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.general-section .settings-hub-path-line {
  margin: 8px 0 0;
  font-size: 11px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
.general-section .settings-hub-path-line code {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
}
@media (max-width: 680px) {
  .general-section .settings-hub-gateway-form {
    flex-direction: column;
    align-items: stretch;
  }
  .general-section .settings-hub-gateway-actions {
    justify-content: flex-end;
  }
}
</style>
