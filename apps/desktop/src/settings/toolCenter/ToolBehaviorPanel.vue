<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RotateCcw } from '@lucide/vue'
import { UiButton, UiInput, UiSelectField, UiSwitch } from '@/components/ui'
import SettingsSection from '@/settings/ui/SettingsSection.vue'
import SettingRow from '@/settings/ui/SettingRow.vue'
import SettingsAdvanced from '@/settings/ui/SettingsAdvanced.vue'
import {
  TOOL_BEHAVIOR_FIELDS,
  TOOL_BEHAVIOR_GROUPS,
  countAdvancedOverrides,
  getByPath,
  isToolFieldOverridden,
  parseToolNumberDraft,
  setToolFieldOverride,
  toolFieldValue,
  type ToolBehaviorField,
} from '@/settings/toolBehaviorFields'

const props = withDefaults(defineProps<{
  documentSettings: { [key: string]: unknown }
  effectiveSettings?: Record<string, unknown>
  defaults?: Record<string, unknown>
  saving?: boolean
  loading?: boolean
  stale?: boolean
  dirty?: boolean
  diffCount?: number
  /** When true, this tool tab is mounted with a project context selected. */
  scopedToProject?: boolean
  /** Hide the panel's own "Edit JSON" button when the host provides an inline JSON editor toggle. */
  hideJsonButton?: boolean
}>(), {
  effectiveSettings: undefined,
  defaults: undefined,
  saving: false,
  loading: false,
  stale: false,
  dirty: false,
  diffCount: 0,
  scopedToProject: false,
  hideJsonButton: false,
})

const emit = defineEmits<{
  change: [nextSettings: Record<string, unknown>]
  save: []
  discard: []
  openJson: []
}>()

const { t } = useI18n()

const draftSettings = computed(() => props.documentSettings)

const advancedCount = computed(() => countAdvancedOverrides(draftSettings.value, TOOL_BEHAVIOR_FIELDS))

const groups = computed(() => TOOL_BEHAVIOR_GROUPS.map(group => ({
  ...group,
  fields: TOOL_BEHAVIOR_FIELDS.filter(field => field.group === group.id && !field.advanced),
})).filter(group => group.fields.length > 0))

const advancedFields = computed(() => TOOL_BEHAVIOR_FIELDS.filter(field => field.advanced))

function valueOf(field: ToolBehaviorField): unknown {
  return toolFieldValue(draftSettings.value, props.defaults, field.path)
}

function selectValueOf(field: ToolBehaviorField): string {
  const val = valueOf(field)
  return val === undefined || val === null ? '' : String(val)
}

function selectOptions(field: ToolBehaviorField) {
  return (field.options ?? []).map(option => ({
    value: option.value,
    label: t(option.labelKey),
  }))
}

function numberText(field: ToolBehaviorField): string {
  const value = valueOf(field)
  return typeof value === 'number' ? String(value) : ''
}

const fieldErrors = ref<Record<string, string>>({})

function updateSwitch(field: ToolBehaviorField, next: boolean) {
  emit('change', setToolFieldOverride(draftSettings.value, field.path, next))
}

function updateSelect(field: ToolBehaviorField, next: string) {
  emit('change', setToolFieldOverride(draftSettings.value, field.path, next))
}

const numberDrafts = ref<Record<string, string>>({})

function getNumberDraft(field: ToolBehaviorField): string {
  const key = field.path
  return key in numberDrafts.value ? numberDrafts.value[key]! : numberText(field)
}

function onNumberInput(field: ToolBehaviorField, raw: string) {
  numberDrafts.value = { ...numberDrafts.value, [field.path]: raw }
  delete fieldErrors.value[field.path]
}

function commitNumber(field: ToolBehaviorField) {
  if (!(field.path in numberDrafts.value)) return
  const raw = numberDrafts.value[field.path]!
  if (raw.trim() === '') {
    // Empty input reverts to effective default (removes override).
    resetField(field)
    const next = { ...numberDrafts.value }
    delete next[field.path]
    numberDrafts.value = next
    return
  }
  const parsed = parseToolNumberDraft(raw, field)
  if (parsed.issue) {
    fieldErrors.value = {
      ...fieldErrors.value,
      [field.path]: parsed.issue.kind === 'integer'
        ? t('settingsHub.numberInvalidInteger')
        : t('settingsHub.numberOutOfRange', { min: field.min ?? 0, max: field.max ?? 0 }),
    }
    return
  }
  if (parsed.value !== valueOf(field)) {
    emit('change', setToolFieldOverride(draftSettings.value, field.path, parsed.value))
  }
  const next = { ...numberDrafts.value }
  delete next[field.path]
  numberDrafts.value = next
}

function fieldSource(field: ToolBehaviorField): string | undefined {
  if (props.scopedToProject) return undefined
  if (isToolFieldOverridden(draftSettings.value, field.path)) return t('settingsHub.overriddenLabel')
  return undefined
}

function resetField(field: ToolBehaviorField) {
  emit('change', setToolFieldOverride(draftSettings.value, field.path, undefined))
}

watch(() => props.documentSettings, () => {
  numberDrafts.value = {}
  fieldErrors.value = {}
})

function onSaveClick() {
  const ok = flushPendingNumbers()
  if (ok) emit('save')
}

function flushPendingNumbers(): boolean {
  for (const field of TOOL_BEHAVIOR_FIELDS) {
    if (field.control === 'number' && field.path in numberDrafts.value) commitNumber(field)
  }
  return Object.keys(fieldErrors.value).length === 0
}

defineExpose({ flushPendingNumbers })
</script>

<template>
  <div class="tool-behavior-panel" data-testid="tools-behavior-panel">
    <div class="tools-behavior-command-bar">
      <div class="tools-behavior-command-left">
        <span class="tools-behavior-scope-label">{{ t('toolsSettings.sharedDefaults') }}</span>
        <span class="tools-behavior-effect-note">{{ t('settingsHub.toolBehaviorEffectNote') }}</span>
      </div>
      <div class="tools-behavior-command-actions">
        <UiButton v-if="!hideJsonButton" variant="ghost" size="sm" @click="emit('openJson')">
          {{ t('settingsHub.editAsJson') }}
        </UiButton>
      </div>
    </div>

    <div v-if="scopedToProject" class="tools-behavior-banner" role="status">
      <span>{{ t('settingsHub.toolBehaviorProjectBanner') }}</span>
    </div>

    <SettingsSection
      v-for="group in groups"
      :key="group.id"
      :title="t(group.labelKey)"
    >
      <SettingRow
        v-for="field in group.fields"
        :key="field.path"
        :anchor="field.path"
        :label="t(field.labelKey)"
        :tip="t(field.tipKey)"
        :source="fieldSource(field)"
        :modified="isToolFieldOverridden(draftSettings, field.path)"
        :disabled="saving || loading"
        :reset-label="t('settingsHub.resetToDefault')"
        :for-id="`tool-field-${field.path.replace('.', '-')}`"
        :error="fieldErrors[field.path]"
        @reset="resetField(field)"
      >
        <UiSwitch
          v-if="field.control === 'switch'"
          :id="`tool-field-${field.path.replace('.', '-')}`"
          :model-value="Boolean(valueOf(field))"
          :disabled="saving || loading"
          :aria-label="t(field.labelKey)"
          :data-testid="`tool-switch-${field.path}`"
          @update:model-value="updateSwitch(field, $event)"
        />
        <UiSelectField
          v-else-if="field.control === 'select'"
          :id="`tool-field-${field.path.replace('.', '-')}`"
          :value="selectValueOf(field)"
          :options="selectOptions(field)"
          :disabled="saving || loading"
          :data-testid="`tool-select-${field.path}`"
          @change="updateSelect(field, $event)"
        />
        <div v-else class="tool-behavior-number">
          <UiInput
            :id="`tool-field-${field.path.replace('.', '-')}`"
            type="number"
            :model-value="getNumberDraft(field)"
            :min="field.min"
            :max="field.max"
            class="sr-number-input"
            :disabled="saving || loading"
            :data-testid="`tool-number-${field.path}`"
            @update:model-value="onNumberInput(field, $event)"
            @blur="commitNumber(field)"
            @keydown="($event: KeyboardEvent) => { if ($event.key === 'Enter' && !$event.isComposing) { $event.preventDefault(); commitNumber(field) } }"
          />
          <span v-if="field.unitKey" class="sr-unit">{{ t(field.unitKey) }}</span>
        </div>
      </SettingRow>
    </SettingsSection>

    <SettingsAdvanced id="tools-behavior-advanced" :count="advancedCount">
      <SettingRow
        v-for="field in advancedFields"
        :key="field.path"
        :anchor="field.path"
        :label="t(field.labelKey)"
        :tip="t(field.tipKey)"
        :source="fieldSource(field)"
        :modified="isToolFieldOverridden(draftSettings, field.path)"
        :disabled="saving || loading"
        :reset-label="t('settingsHub.resetToDefault')"
        :for-id="`tool-field-${field.path.replace('.', '-')}`"
        :error="fieldErrors[field.path]"
        @reset="resetField(field)"
      >
        <UiSwitch
          v-if="field.control === 'switch'"
          :id="`tool-field-${field.path.replace('.', '-')}`"
          :model-value="Boolean(valueOf(field))"
          :disabled="saving || loading"
          :aria-label="t(field.labelKey)"
          :data-testid="`tool-switch-${field.path}`"
          @update:model-value="updateSwitch(field, $event)"
        />
        <UiSelectField
          v-else-if="field.control === 'select'"
          :id="`tool-field-${field.path.replace('.', '-')}`"
          :value="selectValueOf(field)"
          :options="selectOptions(field)"
          :disabled="saving || loading"
          @change="updateSelect(field, $event)"
        />
        <div v-else class="tool-behavior-number">
          <UiInput
            :id="`tool-field-${field.path.replace('.', '-')}`"
            type="number"
            :model-value="getNumberDraft(field)"
            :min="field.min"
            :max="field.max"
            class="sr-number-input"
            :disabled="saving || loading"
            @update:model-value="onNumberInput(field, $event)"
            @blur="commitNumber(field)"
            @keydown="($event: KeyboardEvent) => { if ($event.key === 'Enter' && !$event.isComposing) { $event.preventDefault(); commitNumber(field) } }"
          />
          <span v-if="field.unitKey" class="sr-unit">{{ t(field.unitKey) }}</span>
        </div>
      </SettingRow>
    </SettingsAdvanced>

    <div class="sr-action-footer">
      <span class="sr-inline-note">
        {{ dirty ? t('toolsSettings.diff', { count: diffCount }) : t('settingsHub.toolSparseHint') }}
      </span>
      <UiButton
        v-if="dirty"
        variant="outline"
        size="sm"
        :disabled="saving"
        @click="emit('discard')"
      >
        <RotateCcw :size="13" />
        {{ t('toolsSettings.discard') }}
      </UiButton>
      <UiButton size="sm" :disabled="saving || loading || !dirty || Object.keys(fieldErrors).length > 0" @click="onSaveClick">
        {{ saving ? t('toolsSettings.saving') : t('settings.save') }}
      </UiButton>
    </div>
  </div>
</template>

<style scoped>
.tools-behavior-command-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 4px;
  padding: 0 2px;
}
.tools-behavior-command-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.tools-behavior-scope-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}
.tools-behavior-effect-note {
  font-size: 12px;
  color: var(--text-muted);
}
.tools-behavior-banner {
  margin-top: 10px;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--surface-raised);
  border: 1px solid var(--border-muted);
  font-size: 12px;
  color: var(--text-secondary);
}
.tool-behavior-number {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
</style>
