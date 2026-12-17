<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { UiButton } from '@/components/ui'
import { createUiActionEvent, type FormProps, type UiActionEvent } from '@/lib/intelligentUi'

const props = withDefaults(
  defineProps<{
    specId: string
    componentId: string
    propsData: FormProps
    compact?: boolean
    interactive?: boolean
  }>(),
  {
    compact: false,
    interactive: true,
  },
)

const emit = defineEmits<{
  'ui-action': [event: UiActionEvent]
}>()

const values = reactive<Record<string, string | number | boolean>>({})
const submitted = ref(false)

function initValues() {
  for (const field of props.propsData.fields) {
    if (field.name in values) continue
    if (field.defaultValue !== undefined) {
      values[field.name] = field.defaultValue
    } else if (field.kind === 'checkbox') {
      values[field.name] = false
    } else if (field.kind === 'select' && field.options && field.options.length > 0) {
      values[field.name] = field.options[0]!.value
    } else {
      values[field.name] = ''
    }
  }
}

watch(() => props.propsData.fields, initValues, { immediate: true, deep: true })

function handleSubmit() {
  if (!props.interactive) return
  submitted.value = true
  emit(
    'ui-action',
    createUiActionEvent({
      specId: props.specId,
      componentId: props.componentId,
      actionId: props.propsData.actionId ?? 'form.submit',
      payload: { values: { ...values } },
    }),
  )
}

function handleCancel() {
  if (!props.interactive) return
  emit(
    'ui-action',
    createUiActionEvent({
      specId: props.specId,
      componentId: props.componentId,
      actionId: 'form.cancel',
      payload: {},
    }),
  )
}
</script>

<template>
  <form class="iui-form-card" :class="{ 'is-compact': compact }" @submit.prevent="handleSubmit">
    <header v-if="propsData.title || propsData.description" class="iui-form-header">
      <div v-if="propsData.title" class="iui-form-title">{{ propsData.title }}</div>
      <p v-if="propsData.description" class="iui-form-desc">{{ propsData.description }}</p>
    </header>

    <div class="iui-form-fields">
      <div v-for="field in propsData.fields" :key="field.name" class="iui-field">
        <label v-if="field.kind !== 'checkbox'" class="iui-field-label" :for="`${componentId}-${field.name}`">
          <span>{{ field.label }}</span>
          <span v-if="field.required" class="iui-required">*</span>
        </label>

        <textarea
          v-if="field.kind === 'textarea'"
          :id="`${componentId}-${field.name}`"
          :value="String(values[field.name] ?? '')"
          :placeholder="field.placeholder"
          :required="field.required"
          :disabled="!interactive"
          rows="3"
          class="iui-control iui-textarea"
          @input="values[field.name] = ($event.target as HTMLTextAreaElement).value"
        />

        <select
          v-else-if="field.kind === 'select'"
          :id="`${componentId}-${field.name}`"
          :value="String(values[field.name] ?? '')"
          :disabled="!interactive"
          class="iui-control"
          @change="values[field.name] = ($event.target as HTMLSelectElement).value"
        >
          <option v-for="opt in field.options ?? []" :key="opt.value" :value="opt.value">
            {{ opt.label }}
          </option>
        </select>

        <label v-else-if="field.kind === 'checkbox'" class="iui-checkbox-row">
          <input
            type="checkbox"
            :checked="Boolean(values[field.name])"
            :disabled="!interactive"
            @change="values[field.name] = ($event.target as HTMLInputElement).checked"
          />
          <span>{{ field.label }}</span>
        </label>

        <input
          v-else
          :id="`${componentId}-${field.name}`"
          :type="field.kind === 'number' ? 'number' : 'text'"
          :value="String(values[field.name] ?? '')"
          :placeholder="field.placeholder"
          :required="field.required"
          :disabled="!interactive"
          class="iui-control"
          @input="
            values[field.name] =
              field.kind === 'number'
                ? Number(($event.target as HTMLInputElement).value)
                : ($event.target as HTMLInputElement).value
          "
        />
      </div>
    </div>

    <footer class="iui-form-actions">
      <UiButton type="submit" variant="default" size="sm" :disabled="!interactive">
        {{ propsData.submitLabel ?? 'Submit' }}
      </UiButton>
      <UiButton
        v-if="propsData.cancelLabel"
        type="button"
        variant="ghost"
        size="sm"
        :disabled="!interactive"
        @click="handleCancel"
      >
        {{ propsData.cancelLabel }}
      </UiButton>
      <span v-if="submitted" class="iui-form-submitted">Submitted</span>
    </footer>
  </form>
</template>

<style scoped>
.iui-form-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 13px 14px;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-default));
  background: var(--surface-section, var(--bg-secondary));
  min-width: 0;
}

.iui-form-card.is-compact {
  padding: 10px 12px;
  gap: 10px;
}

.iui-form-header {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.iui-form-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.iui-form-desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.iui-form-fields {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.iui-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.iui-field-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  gap: 3px;
}

.iui-required {
  color: var(--accent-danger, #cf222e);
}

.iui-control {
  width: 100%;
  min-width: 0;
  padding: 6px 10px;
  border-radius: var(--radius-control, 6px);
  border: 1px solid var(--border-input, var(--border-default));
  background: var(--bg-input, var(--bg-primary));
  color: var(--text-primary);
  font-size: 12.5px;
  outline: none;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}

.iui-control:focus {
  border-color: var(--border-input-focus, var(--text-primary));
  box-shadow: var(--focus-ring, 0 0 0 2px color-mix(in srgb, var(--accent-primary) 20%, transparent));
}

.iui-textarea {
  resize: vertical;
  min-height: 64px;
}

.iui-checkbox-row {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: var(--text-primary);
  cursor: pointer;
}

.iui-form-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.iui-form-submitted {
  font-size: 11.5px;
  color: var(--accent-success, #1a7f37);
}
</style>
