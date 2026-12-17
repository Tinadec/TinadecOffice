<script setup lang="ts">
import { ref, watch } from 'vue'
import { createUiActionEvent, type SliderProps, type UiActionEvent } from '@/lib/intelligentUi'

const props = withDefaults(
  defineProps<{
    specId: string
    componentId: string
    propsData: SliderProps
    interactive?: boolean
  }>(),
  {
    interactive: true,
  },
)

const emit = defineEmits<{
  'ui-action': [event: UiActionEvent]
}>()

const current = ref(props.propsData.value ?? props.propsData.min ?? 0)

watch(
  () => props.propsData.value,
  (next) => {
    if (typeof next === 'number') current.value = next
  },
)

function onInput(event: Event) {
  const val = Number((event.target as HTMLInputElement).value)
  current.value = val
}

function onCommit(event: Event) {
  if (!props.interactive) return
  const val = Number((event.target as HTMLInputElement).value)
  current.value = val
  emit(
    'ui-action',
    createUiActionEvent({
      specId: props.specId,
      componentId: props.componentId,
      actionId: props.propsData.actionId ?? 'slider.change',
      payload: {
        name: props.propsData.name ?? 'value',
        value: val,
      },
    }),
  )
}
</script>

<template>
  <div class="iui-slider">
    <div class="iui-slider-top">
      <label class="iui-slider-label" :for="`${componentId}-slider`">
        {{ propsData.label }}
      </label>
      <span class="iui-slider-value">
        {{ current }}<span v-if="propsData.unit">{{ propsData.unit }}</span>
      </span>
    </div>

    <input
      :id="`${componentId}-slider`"
      type="range"
      class="iui-slider-input"
      :min="propsData.min ?? 0"
      :max="propsData.max ?? 100"
      :step="propsData.step ?? 1"
      :value="current"
      :disabled="!interactive"
      @input="onInput"
      @change="onCommit"
    />

    <p v-if="propsData.description" class="iui-slider-desc">
      {{ propsData.description }}
    </p>
  </div>
</template>

<style scoped>
.iui-slider {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--radius-card, 10px);
  border: 1px solid var(--border-card, var(--border-default));
  background: var(--surface-section, var(--bg-secondary));
}

.iui-slider-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.iui-slider-label {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
}

.iui-slider-value {
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
}

.iui-slider-input {
  width: 100%;
  accent-color: var(--accent-primary, var(--text-primary));
  cursor: pointer;
}

.iui-slider-desc {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-muted);
}
</style>
