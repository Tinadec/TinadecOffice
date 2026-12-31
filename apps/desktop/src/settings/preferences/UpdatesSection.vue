<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Download, FolderOpen, RefreshCw, RotateCw } from '@lucide/vue'
import { UiButton } from '@/components/ui'
import { useHostAccess } from '@/lib/hostAccess'
import { version as desktopVersion } from '../../../package.json'
import SettingsSection from '@/settings/ui/SettingsSection.vue'
import SettingRow from '@/settings/ui/SettingRow.vue'

type UpdaterStateDto = NonNullable<Awaited<ReturnType<NonNullable<Window['tinadec']['updater']>['check']>>>

const { t } = useI18n()
const { isElectron } = useHostAccess()

const checking = ref(false)
const downloading = ref(false)
const updateState = ref<UpdaterStateDto | null>(null)
const updateErrorText = ref('')
const appConfigPath = ref('')
const storageRoot = ref('')

const canDownload = computed(() => updateState.value?.state === 'available')
const canInstall = computed(() => updateState.value?.state === 'downloaded')

const statusText = computed(() => {
  const s = updateState.value
  if (s) {
    if (s.state === 'idle') return t('settingsHub.updateUpToDate')
    if (s.state === 'available') return t('settingsHub.updateAvailableVersion', { version: s.version || '' })
    if (s.state === 'checking') return t('settingsHub.updateCheckingNow')
    if (s.state === 'downloading') return `${s.percent ?? 0}%`
    if (s.state === 'downloaded') return t('settingsHub.updateDownloadedVersion', { version: s.version || '' })
    if (s.state === 'disabled') return t('settingsHub.updaterDesktopOnly')
    if (s.state === 'error') return s.error || t('settingsHub.updateCheckFailed')
  }
  return t('settingsHub.currentVersionLabel', { version: desktopVersion })
})

async function loadPaths() {
  try {
    const cfg = await window.tinadec?.getAppConfig?.()
    if (cfg?.path) appConfigPath.value = cfg.path
    if (cfg?.storage?.root) storageRoot.value = cfg.storage.root
  } catch { /* ignore */ }
}

async function checkUpdateNow() {
  if (checking.value) return
  const updater = window.tinadec?.updater
  if (!updater) {
    updateErrorText.value = t('settingsHub.updaterDesktopOnly')
    return
  }
  checking.value = true
  updateErrorText.value = ''
  try {
    updateState.value = await updater.check()
  } catch (error) {
    updateErrorText.value = error instanceof Error ? error.message : String(error)
  } finally {
    checking.value = false
  }
}

async function downloadNow() {
  const updater = window.tinadec?.updater
  if (!updater || downloading.value) return
  downloading.value = true
  try {
    updateState.value = await updater.download()
  } catch (error) {
    updateErrorText.value = error instanceof Error ? error.message : String(error)
  } finally {
    downloading.value = false
  }
}

async function installNow() {
  await window.tinadec?.updater?.install()
}

function restartNow() {
  window.tinadec?.restartApp?.()
}

async function openFolder(target: string) {
  if (!target || !window.tinadec?.revealInFolder) return
  await window.tinadec.revealInFolder(target)
}

onMounted(async () => {
  void loadPaths()
  try {
    updateState.value = await window.tinadec?.updater?.state() ?? null
  } catch { /* ignore */ }
})
</script>

<template>
  <div class="updates-section">
    <SettingsSection :title="t('settingsHub.updatesGroup')">
      <SettingRow
        anchor="update-check"
        :label="t('settingsHub.versionAndUpdates')"
      >
        <div class="updates-actions">
          <span class="updates-status-text" data-testid="updates-status-text">{{ updateErrorText || statusText }}</span>
          <UiButton v-if="canDownload" size="sm" :disabled="downloading" @click="downloadNow">
            <Download :size="14" />
            {{ t('settingsHub.downloadUpdateNow') }}
          </UiButton>
          <UiButton v-else-if="canInstall" size="sm" @click="installNow">
            <RotateCw :size="14" />
            {{ t('settingsHub.installUpdateNow') }}
          </UiButton>
          <UiButton v-else variant="outline" size="sm" :disabled="checking || !isElectron" @click="checkUpdateNow">
            <RefreshCw :size="14" :class="{ spinning: checking }" />
            {{ t('settingsHub.checkUpdatesNow') }}
          </UiButton>
        </div>
      </SettingRow>

      <SettingRow
        anchor="restart-app"
        :label="t('settingsHub.restartAppLabel')"
        :tip="t('settingsHub.restartAppTip')"
      >
        <UiButton variant="outline" size="sm" :disabled="!isElectron" @click="restartNow">
          <RotateCw :size="14" />
          {{ t('settingsHub.restartNow') }}
        </UiButton>
      </SettingRow>
    </SettingsSection>

    <SettingsSection v-if="appConfigPath || storageRoot" :title="t('settingsHub.pathsGroup')">
      <SettingRow
        v-if="appConfigPath"
        anchor="config-file-path"
        :label="t('settingsHub.desktopTomlPath')"
        stacked
      >
        <div class="updates-path-actions">
          <code class="updates-path-code">{{ appConfigPath }}</code>
          <UiButton variant="outline" size="sm" :disabled="!isElectron" @click="openFolder(appConfigPath)">
            <FolderOpen :size="14" />
            {{ t('uiPreferences.revealInFolder') }}
          </UiButton>
        </div>
      </SettingRow>

      <SettingRow
        v-if="storageRoot"
        anchor="storage-root-folder"
        :label="t('settingsHub.storageRootFolder')"
        stacked
      >
        <div class="updates-path-actions">
          <code class="updates-path-code">{{ storageRoot }}</code>
          <UiButton variant="outline" size="sm" :disabled="!isElectron" @click="openFolder(storageRoot)">
            <FolderOpen :size="14" />
            {{ t('uiPreferences.revealInFolder') }}
          </UiButton>
        </div>
      </SettingRow>
    </SettingsSection>
  </div>
</template>

<style scoped>
.updates-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.updates-status-text {
  font-size: 12px;
  color: var(--text-secondary);
  max-width: 320px;
  overflow-wrap: anywhere;
  text-align: right;
}
.updates-path-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  width: 100%;
}
.updates-path-code {
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
</style>
