<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { FolderOpen, RotateCcw } from '@lucide/vue'
import { UiButton, UiSelectField } from '@/components/ui'
import { useNotifications } from '@/composables/useNotifications'
import {
  useUiPreferences,
  type UiReducedMotionPreference,
  type UiSpatialPromoteMode,
  type UiWorkspaceDropAction,
} from '@/composables/useUiPreferences'
import SettingsSection from '@/settings/ui/SettingsSection.vue'
import SettingRow from '@/settings/ui/SettingRow.vue'

const { t } = useI18n()
const { notify } = useNotifications()
const {
  interaction,
  filePath,
  saving,
  lastWriteError,
  updateInteraction,
  resetPreferences,
} = useUiPreferences()

const resolvedTomlPath = computed(() => filePath.value || '~/.tinadec/preferences.toml')

const dropOptions = computed<Array<{ value: UiWorkspaceDropAction; label: string; desc: string }>>(() => [
  { value: 'link', label: t('uiPreferences.dropAction.linkLabel'), desc: t('uiPreferences.dropAction.linkDesc') },
  { value: 'copy', label: t('uiPreferences.dropAction.copyLabel'), desc: t('uiPreferences.dropAction.copyDesc') },
  { value: 'ask', label: t('uiPreferences.dropAction.askLabel'), desc: t('uiPreferences.dropAction.askDesc') },
])

const promoteOptions = computed<Array<{ value: UiSpatialPromoteMode; label: string; desc: string }>>(() => [
  { value: 'merge', label: t('uiPreferences.spatialPromote.mergeLabel'), desc: t('uiPreferences.spatialPromote.mergeDesc') },
  { value: 'split', label: t('uiPreferences.spatialPromote.splitLabel'), desc: t('uiPreferences.spatialPromote.splitDesc') },
  { value: 'parent_children', label: t('uiPreferences.spatialPromote.parentChildrenLabel'), desc: t('uiPreferences.spatialPromote.parentChildrenDesc') },
])

const activeDrop = computed(() => dropOptions.value.find(o => o.value === interaction.workspace_drop_action))
const activePromote = computed(() => promoteOptions.value.find(o => o.value === interaction.spatial_promote_mode))
const motionOptions = computed<Array<{ value: UiReducedMotionPreference; label: string; desc: string }>>(() => [
  { value: 'system', label: t('uiPreferences.reducedMotion.systemLabel'), desc: t('uiPreferences.reducedMotion.systemDesc') },
  { value: 'on', label: t('uiPreferences.reducedMotion.onLabel'), desc: t('uiPreferences.reducedMotion.onDesc') },
  { value: 'off', label: t('uiPreferences.reducedMotion.offLabel'), desc: t('uiPreferences.reducedMotion.offDesc') },
])
const activeMotion = computed(() => motionOptions.value.find(o => o.value === interaction.reduced_motion))

async function copyPathFallback(pathText: string): Promise<void> {
  let copied = false
  try {
    if (window.tinadec?.clipboardWriteText) {
      copied = Boolean(await window.tinadec.clipboardWriteText(pathText))
    } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(pathText)
      copied = true
    }
  } catch {
    copied = false
  }
  if (copied) {
    notify.info({ message: t('uiPreferences.pathCopiedFallback'), source: 'settings' })
  }
}

async function handleRevealInFolder(): Promise<void> {
  const target = resolvedTomlPath.value
  let revealed = false
  if (filePath.value && window.tinadec?.revealInFolder) {
    try {
      revealed = Boolean(await window.tinadec.revealInFolder(filePath.value))
    } catch {
      revealed = false
    }
  }
  if (!revealed) {
    await copyPathFallback(target)
  }
}

async function handleResetDefaults(): Promise<void> {
  await resetPreferences()
  if (lastWriteError.value) {
    notify.error(lastWriteError.value, { title: t('settingsHub.preferenceSyncFailed'), key: 'settings-pref-sync' })
    return
  }
  notify.success({ message: t('uiPreferences.resetSuccess'), source: 'settings' })
}

function onDropSelect(value: string): void {
  void updateInteraction({ workspace_drop_action: value as UiWorkspaceDropAction }).then(() => {
    if (lastWriteError.value) notify.error(lastWriteError.value, { key: 'settings-pref-sync', title: t('settingsHub.preferenceSyncFailed') })
  })
}

function onPromoteSelect(value: string): void {
  void updateInteraction({ spatial_promote_mode: value as UiSpatialPromoteMode }).then(() => {
    if (lastWriteError.value) notify.error(lastWriteError.value, { key: 'settings-pref-sync', title: t('settingsHub.preferenceSyncFailed') })
  })
}
</script>

<template>
  <div class="interaction-section" data-testid="interaction-section">
    <SettingsSection :title="t('settings.interaction')">
      <SettingRow
        anchor="workspace-drop-action"
        :label="t('uiPreferences.dropActionTitle')"
        :tip="activeDrop?.desc || t('uiPreferences.dropActionTitle')"
        :modified="interaction.workspace_drop_action !== 'link'"
        :reset-label="t('settingsHub.resetToDefault')"
        for-id="interaction-drop-select"
        @reset="onDropSelect('link')"
      >
        <UiSelectField
          id="interaction-drop-select"
          :value="interaction.workspace_drop_action"
          :options="dropOptions.map(opt => ({ value: opt.value, label: opt.label }))"
          :aria-label="t('uiPreferences.dropActionTitle')"
          data-testid="workspace-drop-select"
          @change="onDropSelect"
        />
      </SettingRow>

      <SettingRow
        anchor="spatial-promote-mode"
        :label="t('uiPreferences.spatialPromoteTitle')"
        :tip="activePromote?.desc || t('uiPreferences.spatialPromoteTitle')"
        :modified="interaction.spatial_promote_mode !== 'merge'"
        :reset-label="t('settingsHub.resetToDefault')"
        @reset="onPromoteSelect('merge')"
      >
        <div class="sr-segment" role="radiogroup" :aria-label="t('uiPreferences.spatialPromoteTitle')">
          <button
            v-for="opt in promoteOptions"
            :key="opt.value"
            type="button"
            role="radio"
            class="sr-segment-btn"
            :aria-checked="interaction.spatial_promote_mode === opt.value"
            :data-testid="`spatial-promote-mode-${opt.value}`"
            @click="onPromoteSelect(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>
      </SettingRow>
    </SettingsSection>

    <SettingsSection :title="t('uiPreferences.reducedMotionTitle')">
      <SettingRow
        anchor="reduced-motion"
        :label="t('uiPreferences.reducedMotionTitle')"
        :tip="activeMotion?.desc || t('uiPreferences.reducedMotionTitle')"
        :modified="interaction.reduced_motion !== 'system'"
        :reset-label="t('settingsHub.resetToDefault')"
        @reset="updateInteraction({ reduced_motion: 'system' })"
      >
        <div class="sr-segment" role="radiogroup" :aria-label="t('uiPreferences.reducedMotionTitle')">
          <button
            v-for="opt in motionOptions"
            :key="opt.value"
            type="button"
            role="radio"
            class="sr-segment-btn"
            :aria-checked="interaction.reduced_motion === opt.value"
            :data-testid="`reduced-motion-${opt.value}`"
            @click="updateInteraction({ reduced_motion: opt.value })"
          >
            {{ opt.label }}
          </button>
        </div>
      </SettingRow>
    </SettingsSection>

    <SettingsSection :title="t('uiPreferences.configCardTitle')">
      <SettingRow
        anchor="preferences-config-card"
        :label="t('uiPreferences.configCardTitle')"
        :source="resolvedTomlPath"
        stacked
      >
        <div class="interaction-toml-actions">
          <UiButton variant="outline" size="sm" :title="resolvedTomlPath" @click="handleRevealInFolder">
            <FolderOpen :size="14" />
            {{ t('uiPreferences.revealInFolder') }}
          </UiButton>
          <UiButton variant="ghost" size="sm" :disabled="saving" @click="handleResetDefaults">
            <RotateCcw :size="14" />
            {{ t('uiPreferences.resetDefaults') }}
          </UiButton>
        </div>
      </SettingRow>
    </SettingsSection>
  </div>
</template>

<style scoped>
.interaction-toml-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
