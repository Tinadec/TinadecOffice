<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Code2, ListChecks } from '@lucide/vue'
import { UiButton } from '@/components/ui'
import { api } from '@/api'
import type { ToolCapabilities, ToolSettingsDocument, ToolSettingsEffective, ToolSettingsSchema } from '@/settings/toolSettings'
import { formatSettings, settingsDiff, validateSettings } from '@/settings/toolSettings'
import { useNotifications } from '@/composables/useNotifications'
import { useHostAccess } from '@/lib/hostAccess'
import ToolBehaviorPanel from '@/settings/toolCenter/ToolBehaviorPanel.vue'

const ToolJsonEditor = defineAsyncComponent(() => import('@/settings/sections/ToolJsonEditor.vue'))

const { t } = useI18n()
const { notify, confirm } = useNotifications()
const { canAccessBackend } = useHostAccess()

const loading = ref(false)
const saving = ref(false)
const error = ref('')
const stale = ref(false)
const document = ref<ToolSettingsDocument | null>(null)
const schema = ref<ToolSettingsSchema | null>(null)
const effective = ref<ToolSettingsEffective | null>(null)
const capabilities = ref<ToolCapabilities | null>(null)
const draft = ref('')
const baseline = ref('')
const jsonMode = ref(false)

const dirty = computed(() => draft.value !== baseline.value)
const parsed = computed(() => validateSettings(draft.value, schema.value?.schema ?? null, t))
const diff = computed(() => parsed.value.value && document.value ? settingsDiff(document.value.settings, parsed.value.value) : [])

async function load() {
  loading.value = true
  error.value = ''
  try {
    const [schemaRes, docRes, effRes, capRes] = await Promise.all([
      api.getToolSettingsSchema().catch(() => null),
      api.getToolSettingsDefaults(),
      api.getEffectiveToolSettings().catch(() => null),
      api.getToolCapabilities().catch(() => null),
    ])
    schema.value = schemaRes
    document.value = docRes
    effective.value = effRes
    capabilities.value = capRes
    baseline.value = draft.value = formatSettings(docRes.settings ?? {})
    stale.value = false
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

async function save(): Promise<boolean> {
  if (!parsed.value.value || parsed.value.issues.length || !document.value) return false
  saving.value = true
  error.value = ''
  try {
    const saved = await api.saveToolSettingsDefaults(parsed.value.value, document.value.revision)
    document.value = saved
    baseline.value = draft.value = formatSettings(saved.settings ?? {})
    stale.value = false
    notify.success(t('toolsSettings.saved'))
    return true
  } catch (err) {
    const status = (err as { status?: number } | null)?.status
    if (status === 409 || status === 412 || status === 428) stale.value = true
    else error.value = err instanceof Error ? err.message : String(err)
    return false
  } finally {
    saving.value = false
  }
}

async function canLeave(): Promise<boolean> {
  if (!dirty.value) return true
  const leave = await confirm({
    title: t('toolsSettings.unsavedTitle'),
    message: t('toolsSettings.unsavedMessage'),
    confirmLabel: t('toolsSettings.discard'),
    cancelLabel: t('toolsSettings.keepEditing'),
    destructive: true,
  })
  if (!leave) return false
  draft.value = baseline.value
  return true
}

function onPanelChange(next: Record<string, unknown>) {
  draft.value = formatSettings(next)
}

onMounted(() => { void load() })

defineExpose({ canLeave })
</script>

<template>
  <div class="tools-behavior-standalone">
    <p v-if="!canAccessBackend" class="policy-empty-hint" role="status">{{ t('settingsHub.backendUnavailableHint') }}</p>
    <p v-else-if="error" class="policy-empty-hint" role="alert">
      {{ error }}
      <UiButton variant="ghost" size="sm" @click="load">{{ t('common.retry') }}</UiButton>
    </p>
    <p v-if="stale" class="policy-empty-hint" role="status">{{ t('toolsSettings.stale') }}</p>

    <div v-if="jsonMode && document" class="tools-behavior-inline-json">
      <div class="tools-behavior-json-bar">
        <UiButton variant="outline" size="sm" @click="jsonMode = false">
          <ListChecks :size="14" />
          {{ t('settingsHub.backToForm') }}
        </UiButton>
      </div>
      <ToolJsonEditor
        v-model="draft"
        :schema="schema?.schema ?? null"
        :label="t('settingsHub.sectionTitles.toolBehavior')"
        @save="save"
      />
      <p v-if="parsed.issues.length" class="policy-empty-hint" role="alert">
        {{ parsed.issues.map(i => i.message).join('; ') }}
      </p>
    </div>

    <ToolBehaviorPanel
      v-else-if="document || loading"
      :document-settings="(parsed.value && !parsed.issues.length ? parsed.value : (document?.settings ?? {})) as Record<string, unknown>"
      :effective-settings="effective?.settings"
      :defaults="schema?.defaults"
      :saving="saving"
      :loading="loading"
      :stale="stale"
      :dirty="dirty"
      :diff-count="diff.length"
      hide-json-button
      @change="onPanelChange"
      @save="save"
      @discard="draft = baseline"
    />

    <div class="tools-behavior-mode-toggle">
      <UiButton variant="ghost" size="sm" :disabled="!document || loading" @click="jsonMode = !jsonMode">
        <Code2 :size="14" />
        {{ jsonMode ? t('settingsHub.backToForm') : t('settingsHub.editAsJson') }}
      </UiButton>
    </div>
  </div>
</template>

<style scoped>
.tools-behavior-standalone {
  display: flex;
  flex-direction: column;
  width: 100%;
}
.policy-empty-hint {
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--text-secondary);
}
.tools-behavior-json-bar,
.tools-behavior-mode-toggle {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
}
.tools-behavior-json-bar {
  margin-top: 0;
  margin-bottom: 10px;
}
.tools-behavior-inline-json :deep(.tools-json-editor) {
  height: 460px;
}
</style>
