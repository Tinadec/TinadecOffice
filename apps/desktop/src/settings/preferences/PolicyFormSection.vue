<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Braces, RefreshCw, Save } from '@lucide/vue'
import { UiButton, UiInput, UiSelectField, UiSwitch, UiTextarea } from '@/components/ui'
import SettingsSection from '@/settings/ui/SettingsSection.vue'
import SettingRow from '@/settings/ui/SettingRow.vue'
import SettingsAdvanced from '@/settings/ui/SettingsAdvanced.vue'
import { useNotifications } from '@/composables/useNotifications'
import { useHostAccess } from '@/lib/hostAccess'
import {
  buildMinimalTomlDocument,
  hasTomlSection,
  readConfigDocument,
  readTomlValue,
  saveConfigDocument,
  type TomlScalar,
} from '@/settings/tomlDocumentForm'
import {
  initialPolicyValue,
  validateRuntimeCrossFields,
  type RuntimePolicyField,
  type RuntimePolicyGroup,
} from './runtimePolicyFields'

const props = defineProps<{
  documentId: 'runtime' | 'logging'
  groups: readonly RuntimePolicyGroup[]
  storageId?: string
  effectNoteKey: string
  advancedId: string
  canOpenAdvancedToml?: boolean
}>()

const emit = defineEmits<{
  openToml: []
}>()

const { t } = useI18n()
const { confirm } = useNotifications()
const { canAccessBackend } = useHostAccess()
const scopeId = computed(() => props.storageId || 'user')
const loading = ref(false)
const saving = ref(false)
const errorMessage = ref<string | null>(null)
const saveSuccess = ref(false)
const conflict = ref(false)

const baselineText = ref('')
const draftValues = ref<Record<string, TomlScalar | undefined>>({})
const originalValues = ref<Record<string, TomlScalar | undefined>>({})
const docHash = ref('')
const docVersion = ref(0)
const numberDrafts = ref<Record<string, string>>({})
const fieldErrors = ref<Record<string, string>>({})

const allFields = computed(() => props.groups.flatMap(g => g.fields))
const advancedFields = computed(() => allFields.value.filter(f => f.advanced))
const mainGroups = computed(() => props.groups
  .map(g => ({ ...g, fields: g.fields.filter(f => !f.advanced) }))
  .filter(g => g.fields.length > 0))

const dirty = computed(() => {
  if (Object.keys(numberDrafts.value).length > 0) return true
  return allFields.value.some(field => {
    const a = draftValues.value[field.anchor]
    const b = originalValues.value[field.anchor]
    return JSON.stringify(a) !== JSON.stringify(b)
  })
})

async function load() {
  loading.value = true
  errorMessage.value = null
  saveSuccess.value = false
  conflict.value = false
  try {
    const doc = await readConfigDocument(props.documentId, scopeId.value)
    baselineText.value = doc.text || ''
    docHash.value = doc.content_hash
    docVersion.value = doc.version
    const nextValues: Record<string, TomlScalar> = {}
    for (const field of allFields.value) {
      nextValues[field.anchor] = initialPolicyValue(
        field,
        (sec, key) => readTomlValue(baselineText.value, sec, key),
        hasTomlSection(baselineText.value, field.section),
      )
    }
    draftValues.value = { ...nextValues }
    originalValues.value = { ...nextValues }
    numberDrafts.value = {}
    fieldErrors.value = {}
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    loading.value = false
  }
}

function valueOf(field: RuntimePolicyField): TomlScalar {
  const current = draftValues.value[field.anchor]
  if (current !== undefined && current !== null) return current
  return field.type === 'strings' ? [] : field.default
}

/** A field is "custom" when it differs from its shipped factory default (not from Core's sparse loader fallback). */
function isOverridden(field: RuntimePolicyField): boolean {
  return JSON.stringify(valueOf(field)) !== JSON.stringify(field.default)
}

function resetField(field: RuntimePolicyField) {
  if (field.type === 'strings') setDraft(field, [...(field.default as string[])])
  else setDraft(field, field.default)
  const nextDrafts = { ...numberDrafts.value }
  delete nextDrafts[field.anchor]
  numberDrafts.value = nextDrafts
}

function selectOptions(field: RuntimePolicyField) {
  return (field.options ?? []).map(o => ({ value: o.value, label: t(o.labelKey) }))
}

function setDraft(field: RuntimePolicyField, value: TomlScalar) {
  draftValues.value = { ...draftValues.value, [field.anchor]: value }
  saveSuccess.value = false
  if (fieldErrors.value[field.anchor]) {
    const next = { ...fieldErrors.value }
    delete next[field.anchor]
    fieldErrors.value = next
  }
}

const numberDraft = (field: RuntimePolicyField) =>
  field.anchor in numberDrafts.value ? numberDrafts.value[field.anchor]! : String(valueOf(field))

function onNumberInput(field: RuntimePolicyField, raw: string) {
  numberDrafts.value = { ...numberDrafts.value, [field.anchor]: raw }
  saveSuccess.value = false
  const nextErrors = { ...fieldErrors.value }
  delete nextErrors[field.anchor]
  fieldErrors.value = nextErrors
}

function commitNumber(field: RuntimePolicyField): boolean {
  if (!(field.anchor in numberDrafts.value)) return true
  const raw = numberDrafts.value[field.anchor]!
  const n = Number(raw)
  const isInt = field.integer !== false
  if (!raw.trim() || !Number.isFinite(n) || (isInt && !Number.isInteger(n))) {
    fieldErrors.value = { ...fieldErrors.value, [field.anchor]: t(isInt ? 'settingsHub.numberInvalidInteger' : 'settingsHub.numberInvalidDecimal') }
    return false
  }
  if ((field.min !== undefined && n < field.min) || (field.max !== undefined && n > field.max)) {
    fieldErrors.value = { ...fieldErrors.value, [field.anchor]: t('settingsHub.numberOutOfRangeDecimal', { min: field.min ?? 0, max: field.max ?? 0 }) }
    return false
  }
  setDraft(field, isInt ? Math.round(n) : n)
  const nextDrafts = { ...numberDrafts.value }
  delete nextDrafts[field.anchor]
  numberDrafts.value = nextDrafts
  return true
}

function stringsToLines(value: TomlScalar): string {
  return Array.isArray(value) ? value.join(', ') : ''
}

function onStringsInput(field: RuntimePolicyField, raw: string) {
  // Accept comma, Chinese comma, or newline separated tool ids.
  const items = raw.split(/[,，\n]/).map(s => s.trim()).filter(Boolean)
  const deduped = [...new Set(items)].slice(0, 100)
  setDraft(field, deduped)
}

function buildNextText(): string | null {
  let valid = true
  for (const field of allFields.value) {
    if (field.type === 'number' && field.anchor in numberDrafts.value) {
      if (!commitNumber(field)) valid = false
    }
    // Validate explicit tool id lists: Core rejects '*', empty strings and >128 chars.
    if (field.type === 'strings') {
      const list = valueOf(field)
      const bad = Array.isArray(list) && list.some(x => !x || x === '*' || x.length > 128)
      if (bad) {
        fieldErrors.value = { ...fieldErrors.value, [field.anchor]: t('settingsHub.toolListInvalid') }
        valid = false
      }
    }
  }
  if (!valid) return null

  const nextText = buildMinimalTomlDocument(baselineText.value, allFields.value, draftValues.value, originalValues.value)

  // Cross-field invariants must compare against the effective document (including fields owned by sibling pages).
  const effectiveNumber = (anchor: string, section: string, key: string, fallback: number): number => {
    const draft = draftValues.value[anchor]
    if (typeof draft === 'number') return draft
    const fromDoc = readTomlValue(nextText, section, key)
    return fromDoc !== undefined ? Number(fromDoc) : fallback
  }
  const cross = validateRuntimeCrossFields({
    defaultTokenBudget: effectiveNumber('context.default_token_budget', 'context', 'default_token_budget', 131072),
    triggerThreshold: effectiveNumber('triggers.context_token_threshold', 'triggers', 'context_token_threshold', 48000),
    ...(props.documentId === 'logging'
      ? {
          rotationBytes: effectiveNumber('logging.rotation_bytes', 'logging', 'rotation_bytes', 10485760),
          totalBytes: effectiveNumber('logging.total_bytes', 'logging', 'total_bytes', 209715200),
        }
      : {}),
  })
  if (cross) {
    fieldErrors.value = { ...fieldErrors.value, [cross.key]: t(cross.messageKey) }
    return null
  }
  return nextText
}

async function save(): Promise<boolean> {
  if (saving.value || loading.value) return false
  const nextText = buildNextText()
  if (nextText === null || nextText === baselineText.value) return false
  saving.value = true
  errorMessage.value = null
  saveSuccess.value = false
  conflict.value = false
  try {
    const result = await saveConfigDocument(props.documentId, nextText, docHash.value, scopeId.value)
    if (!result.ok) {
      if (result.error === 'conflict') conflict.value = true
      else errorMessage.value = result.issues?.join('\n') || result.error || t('settingsHub.configSaveFailed')
      return false
    }
    baselineText.value = result.document!.text
    docHash.value = result.document!.content_hash
    docVersion.value = result.document!.version
    const reloaded: Record<string, TomlScalar> = {}
    for (const field of allFields.value) {
      reloaded[field.anchor] = initialPolicyValue(
        field,
        (sec, key) => readTomlValue(baselineText.value, sec, key),
        hasTomlSection(baselineText.value, field.section),
      )
    }
    draftValues.value = { ...reloaded }
    originalValues.value = { ...reloaded }
    numberDrafts.value = {}
    fieldErrors.value = {}
    saveSuccess.value = true
    return true
  } finally {
    saving.value = false
  }
}

function discard() {
  draftValues.value = { ...originalValues.value }
  numberDrafts.value = {}
  fieldErrors.value = {}
  errorMessage.value = null
}

async function canLeave(): Promise<boolean> {
  if (!dirty.value) return true
  const leave = await confirm({
    title: t('settings.unsavedTitle'),
    message: t('settings.unsavedMessage'),
    confirmLabel: t('settings.discardChanges'),
    cancelLabel: t('settings.keepEditing'),
    destructive: true,
  })
  if (!leave) return false
  discard()
  return true
}

function handleTomlButton() {
  emit('openToml')
}

onMounted(() => { void load() })

watch(scopeId, () => { void load() })

defineExpose({ save, discardUnsaved: discard, canLeave, isDirty: () => dirty.value })
</script>

<template>
  <div class="policy-form-section">
    <div class="policy-form-toolbar">
      <div class="policy-form-toolbar-meta">
        <span class="policy-effect-badge">{{ t(effectNoteKey) }}</span>
      </div>
      <div class="policy-form-toolbar-actions">
        <UiButton v-if="canOpenAdvancedToml" variant="ghost" size="sm" :title="t('settingsHub.openInToml')" :aria-label="t('settingsHub.openInToml')" @click="handleTomlButton">
          <Braces :size="14" />
          TOML
        </UiButton>
        <UiButton variant="ghost" size="icon" :disabled="loading || saving" :title="t('common.refresh')" :aria-label="t('common.refresh')" @click="load">
          <RefreshCw :size="14" />
        </UiButton>
      </div>
    </div>

    <p v-if="!canAccessBackend" class="policy-loading-line" role="status">{{ t('settingsHub.backendUnavailableHint') }}</p>
    <p v-if="errorMessage" class="policy-error-banner" role="alert">{{ errorMessage }}</p>
    <p v-else-if="conflict" class="policy-error-banner" role="alert">{{ t('settingsHub.configConflictMessage') }}</p>
    <p v-else-if="saveSuccess && !dirty" class="policy-saved-line" role="status">{{ t('settingsHub.savedNextRunShort') }}</p>
    <p v-if="loading" class="policy-loading-line">{{ t('common.loading') }}</p>

    <template v-for="group in mainGroups" :key="group.id">
      <SettingsSection :title="t(group.labelKey)">
        <SettingRow
          v-for="field in group.fields"
          :key="field.anchor"
          :anchor="field.anchor"
          :label="t(field.labelKey)"
          :tip="field.tipKey ? t(field.tipKey) : undefined"
          :modified="isOverridden(field)"
          :resettable="true"
          :reset-label="t('settingsHub.resetToDefault')"
          :disabled="saving || loading"
          :error="fieldErrors[field.anchor]"
          :stacked="field.type === 'strings'"
          :for-id="`pf-${field.anchor.replace(/\./g, '-')}`"
          @reset="resetField(field)"
        >
          <UiSwitch
            v-if="field.type === 'boolean'"
            :id="`pf-${field.anchor.replace(/\./g, '-')}`"
            :model-value="Boolean(valueOf(field))"
            :aria-label="t(field.labelKey)"
            :data-testid="`pf-switch-${field.anchor}`"
            @update:model-value="setDraft(field, $event)"
          />
          <UiSelectField
            v-else-if="field.type === 'select'"
            :id="`pf-${field.anchor.replace(/\./g, '-')}`"
            :value="String(valueOf(field))"
            :options="selectOptions(field)"
            :disabled="saving || loading"
            :aria-label="t(field.labelKey)"
            @change="setDraft(field, $event)"
          />
          <div v-else-if="field.type === 'number'" class="pf-number-wrap">
            <UiInput
              :id="`pf-${field.anchor.replace(/\./g, '-')}`"
              type="number"
              :model-value="numberDraft(field)"
              :min="field.min"
              :max="field.max"
              :step="field.step ?? 1"
              class="sr-number-input"
              @update:model-value="onNumberInput(field, $event)"
              @blur="commitNumber(field)"
              @keydown="($e: KeyboardEvent) => { if ($e.key === 'Enter' && !$e.isComposing) { $e.preventDefault(); commitNumber(field) } }"
            />
          </div>
          <div v-else class="pf-strings-editor">
            <UiTextarea
              :model-value="stringsToLines(valueOf(field))"
              :rows="2"
              placeholder="shell, git_push"
              spellcheck="false"
              @update:model-value="onStringsInput(field, $event)"
            />
          </div>
        </SettingRow>
      </SettingsSection>
    </template>

    <SettingsAdvanced
      v-if="advancedFields.length"
      :id="advancedId"
      :title="t('settingsHub.advanced')"
    >
      <SettingRow
        v-for="field in advancedFields"
        :key="field.anchor"
        :anchor="field.anchor"
        :label="t(field.labelKey)"
        :tip="field.tipKey ? t(field.tipKey) : undefined"
        :modified="isOverridden(field)"
        :resettable="true"
        :reset-label="t('settingsHub.resetToDefault')"
        :stacked="field.type === 'strings'"
        :error="fieldErrors[field.anchor]"
        @reset="resetField(field)"
      >
        <UiTextarea
          v-if="field.type === 'strings'"
          :model-value="stringsToLines(valueOf(field))"
          :rows="2"
          placeholder="shell, git_push"
          spellcheck="false"
          @update:model-value="onStringsInput(field, $event)"
        />
        <UiSwitch
          v-else-if="field.type === 'boolean'"
          :model-value="Boolean(valueOf(field))"
          :aria-label="t(field.labelKey)"
          @update:model-value="setDraft(field, $event)"
        />
        <UiInput
          v-else-if="field.type === 'number'"
          type="number"
          :model-value="numberDraft(field)"
          :min="field.min"
          :max="field.max"
          :step="field.step ?? 1"
          class="sr-number-input"
          @update:model-value="onNumberInput(field, $event)"
          @blur="commitNumber(field)"
        />
      </SettingRow>
    </SettingsAdvanced>

    <div class="sr-action-footer">
      <span v-if="dirty" class="sr-inline-note">{{ t('settingsHub.unsavedChangesLabel') }}</span>
      <UiButton v-if="dirty" variant="outline" size="sm" :disabled="saving" @click="discard">
        {{ t('common.cancel') }}
      </UiButton>
      <UiButton size="sm" :disabled="saving || loading || !dirty" @click="save">
        <Save :size="14" />
        {{ saving ? t('toolsSettings.saving') : t('settings.save') }}
      </UiButton>
    </div>
  </div>
</template>

<style scoped>
.policy-form-section {
  display: flex;
  flex-direction: column;
  width: 100%;
}
.policy-form-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}
.policy-form-toolbar-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.policy-effect-badge {
  font-size: 12px;
  color: var(--text-muted);
}
.policy-form-toolbar-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.policy-error-banner {
  margin: 0 0 12px;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;
  color: var(--accent-danger, #ef4444);
  background: color-mix(in srgb, var(--accent-danger, #ef4444) 9%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent-danger, #ef4444) 28%, transparent);
  white-space: pre-wrap;
}
.policy-saved-line {
  margin: 0 0 10px;
  font-size: 12px;
  color: var(--accent-success, var(--text-secondary));
}
.policy-loading-line {
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--text-muted);
}
.pf-number-wrap {
  display: inline-flex;
  align-items: center;
}
.pf-strings-editor {
  width: 100%;
}
.pf-strings-editor :deep(textarea) {
  font-family: var(--font-mono, monospace);
  font-size: 12px;
}
</style>
