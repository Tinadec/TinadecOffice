<script setup lang="ts">
import { ref, watch } from 'vue'
import { Check } from '@lucide/vue'
import {
  createUiActionEvent,
  type SelectorOption,
  type SelectorProps,
  type UiActionEvent,
} from '@/lib/intelligentUi'

const props = withDefaults(
  defineProps<{
    specId: string
    componentId: string
    propsData: SelectorProps
    interactive?: boolean
  }>(),
  {
    interactive: true,
  },
)

const emit = defineEmits<{
  'ui-action': [event: UiActionEvent]
}>()

function normalizeSelection(sel: SelectorProps['selected'], multiple?: boolean): string[] {
  if (Array.isArray(sel)) return [...sel]
  if (typeof sel === 'string' && sel) return [sel]
  return multiple ? [] : []
}

const selectedValues = ref<string[]>(
  normalizeSelection(props.propsData.selected, props.propsData.multiple),
)

watch(
  () => [props.propsData.selected, props.propsData.multiple] as const,
  ([sel, mult]) => {
    selectedValues.value = normalizeSelection(sel, mult)
  },
)

function isSelected(value: string): boolean {
  return selectedValues.value.includes(value)
}

function toggleOption(option: SelectorOption) {
  if (!props.interactive || option.disabled) return
  if (props.propsData.multiple) {
    if (selectedValues.value.includes(option.value)) {
      selectedValues.value = selectedValues.value.filter((v) => v !== option.value)
    } else {
      selectedValues.value = [...selectedValues.value, option.value]
    }
  } else {
    selectedValues.value = [option.value]
  }

  emit(
    'ui-action',
    createUiActionEvent({
      specId: props.specId,
      componentId: props.componentId,
      actionId: props.propsData.actionId ?? 'selector.change',
      payload: {
        name: props.propsData.name ?? 'selection',
        multiple: Boolean(props.propsData.multiple),
        selected: props.propsData.multiple ? [...selectedValues.value] : (selectedValues.value[0] ?? null),
      },
    }),
  )
}
</script>

<template>
  <div class="iui-selector" :class="`layout-${propsData.layout ?? 'pills'}`">
    <div v-if="propsData.label" class="iui-selector-label">
      <span>{{ propsData.label }}</span>
      <span v-if="propsData.multiple" class="iui-selector-hint">Multi-select</span>
    </div>

    <div class="iui-selector-options" role="group" :aria-label="propsData.label ?? 'Options'">
      <button
        v-for="option in propsData.options"
        :key="option.value"
        type="button"
        class="iui-selector-option"
        :class="{ 'is-selected': isSelected(option.value) }"
        :disabled="!interactive || option.disabled"
        :aria-pressed="isSelected(option.value)"
        :data-option-value="option.value"
        @click="toggleOption(option)"
      >
        <span class="iui-opt-main">
          <Check v-if="isSelected(option.value)" :size="12" class="iui-opt-check" aria-hidden="true" />
          <span class="iui-opt-label">{{ option.label }}</span>
          <span v-if="option.badge" class="iui-opt-badge">{{ option.badge }}</span>
        </span>
        <span v-if="option.description" class="iui-opt-desc">{{ option.description }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.iui-selector {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.iui-selector-label {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

.iui-selector-hint {
  font-size: 10.5px;
  color: var(--text-muted);
}

.iui-selector.layout-pills .iui-selector-options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.iui-selector.layout-list .iui-selector-options {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.iui-selector-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 6px 11px;
  border-radius: var(--radius-control-md, 8px);
  border: 1px solid var(--border-default);
  background: var(--surface-raised, var(--bg-primary));
  color: var(--text-primary);
  font-size: 12.5px;
  cursor: pointer;
  text-align: left;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.iui-selector-option:hover:not(:disabled) {
  background: var(--surface-hover, var(--bg-hover));
  border-color: var(--border-input-focus, var(--text-secondary));
}

.iui-selector-option.is-selected {
  border-color: var(--bg-primary-button, var(--accent-primary));
  background: var(--bg-primary-button, var(--accent-primary));
  color: var(--text-on-primary, #ffffff);
}

.iui-selector-option:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.iui-opt-main {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.iui-opt-check {
  flex-shrink: 0;
}

.iui-opt-label {
  font-weight: 500;
}

.iui-opt-badge {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 999px;
  border: 1px solid currentColor;
  opacity: 0.78;
}

.iui-opt-desc {
  font-size: 11px;
  opacity: 0.78;
}
</style>
