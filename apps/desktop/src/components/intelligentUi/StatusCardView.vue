<script setup lang="ts">
import { computed } from 'vue'
import { UiButton } from '@/components/ui'
import { createUiActionEvent, type StatusCardProps, type UiActionEvent } from '@/lib/intelligentUi'

const props = withDefaults(
  defineProps<{
    specId: string
    componentId: string
    propsData: StatusCardProps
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

const statusLabel = computed(() => {
  switch (props.propsData.status) {
    case 'running':
      return 'Running'
    case 'success':
      return 'Healthy'
    case 'warning':
      return 'Warning'
    case 'error':
      return 'Failed'
    case 'pending':
      return 'Pending'
    default:
      return 'Idle'
  }
})

function handleAction() {
  if (!props.interactive || !props.propsData.actionId) return
  emit(
    'ui-action',
    createUiActionEvent({
      specId: props.specId,
      componentId: props.componentId,
      actionId: props.propsData.actionId,
      payload: {
        title: props.propsData.title,
        status: props.propsData.status,
      },
    }),
  )
}
</script>

<template>
  <section class="iui-status-card" :class="[`status-${propsData.status}`, { 'is-compact': compact }]">
    <div class="iui-status-top">
      <div class="iui-status-title-group">
        <span class="iui-status-indicator" :class="`status-${propsData.status}`" aria-hidden="true" />
        <span class="iui-status-title">{{ propsData.title }}</span>
      </div>
      <span class="iui-status-pill" :class="`status-${propsData.status}`">
        {{ statusLabel }}
      </span>
    </div>

    <div v-if="propsData.metric || propsData.summary" class="iui-status-main">
      <div v-if="propsData.metric" class="iui-status-metric-row">
        <span class="iui-status-metric">{{ propsData.metric }}</span>
        <span v-if="propsData.metricLabel" class="iui-status-metric-label">
          {{ propsData.metricLabel }}
        </span>
      </div>
      <p v-if="propsData.summary" class="iui-status-summary">{{ propsData.summary }}</p>
    </div>

    <div v-if="propsData.progress !== undefined" class="iui-status-progress">
      <div class="iui-progress-track">
        <div
          class="iui-progress-fill"
          :class="`status-${propsData.status}`"
          :style="{ width: `${propsData.progress}%` }"
        />
      </div>
      <span class="iui-progress-value">{{ Math.round(propsData.progress) }}%</span>
    </div>

    <dl v-if="propsData.details && propsData.details.length > 0" class="iui-status-details">
      <div v-for="(item, idx) in propsData.details" :key="idx" class="iui-detail-row">
        <dt class="iui-detail-label">{{ item.label }}</dt>
        <dd class="iui-detail-value">{{ item.value }}</dd>
      </div>
    </dl>

    <div v-if="propsData.actionId && propsData.actionLabel" class="iui-status-footer">
      <UiButton
        variant="outline"
        size="xs"
        :disabled="!interactive"
        @click="handleAction"
      >
        {{ propsData.actionLabel }}
      </UiButton>
    </div>
  </section>
</template>

<style scoped>
.iui-status-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-default));
  background: var(--surface-section, var(--bg-secondary));
  min-width: 0;
}

.iui-status-card.is-compact {
  padding: 10px 12px;
  gap: 6px;
}

.iui-status-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.iui-status-title-group {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.iui-status-indicator {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--text-muted);
}

.iui-status-indicator.status-success {
  background: var(--accent-success, #3fb950);
}

.iui-status-indicator.status-running {
  background: var(--accent-info, #4a9eff);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-info, #4a9eff) 20%, transparent);
}

.iui-status-indicator.status-warning {
  background: var(--accent-warning, #d29922);
}

.iui-status-indicator.status-error {
  background: var(--accent-danger, #f85149);
}

.iui-status-indicator.status-pending {
  background: var(--accent-recovery, #7a4fd0);
}

.iui-status-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.iui-status-pill {
  font-size: 10.5px;
  font-weight: 500;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--bg-status-neutral, var(--bg-tertiary));
  color: var(--text-secondary);
  flex-shrink: 0;
}

.iui-status-pill.status-success {
  background: var(--bg-status-ok, var(--bg-tertiary));
  color: var(--accent-success, #1a7f37);
}

.iui-status-pill.status-running {
  background: var(--bg-status-running, var(--bg-status-info, var(--bg-tertiary)));
  color: var(--accent-info, #1c6fd0);
}

.iui-status-pill.status-warning {
  background: var(--bg-status-warn, var(--bg-tertiary));
  color: var(--accent-warning, #9a6700);
}

.iui-status-pill.status-error {
  background: var(--bg-status-danger, var(--bg-tertiary));
  color: var(--accent-danger, #cf222e);
}

.iui-status-pill.status-pending {
  background: var(--bg-status-recovery, var(--bg-tertiary));
  color: var(--accent-recovery, #7a4fd0);
}

.iui-status-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.iui-status-metric-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.iui-status-metric {
  font-family: var(--font-mono);
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
}

.iui-status-metric-label {
  font-size: 11.5px;
  color: var(--text-muted);
}

.iui-status-summary {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--text-secondary);
}

.iui-status-progress {
  display: flex;
  align-items: center;
  gap: 8px;
}

.iui-progress-track {
  flex: 1;
  height: 5px;
  border-radius: 999px;
  background: var(--bg-tertiary, var(--border-muted));
  overflow: hidden;
}

.iui-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent-primary, var(--text-primary));
  transition: width 180ms ease;
}

.iui-progress-fill.status-success {
  background: var(--accent-success, #3fb950);
}

.iui-progress-fill.status-running {
  background: var(--accent-info, #4a9eff);
}

.iui-progress-fill.status-warning {
  background: var(--accent-warning, #d29922);
}

.iui-progress-fill.status-error {
  background: var(--accent-danger, #f85149);
}

.iui-progress-value {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.iui-status-details {
  margin: 2px 0 0;
  padding-top: 8px;
  border-top: 1px solid var(--border-muted, var(--border-default));
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.iui-detail-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  font-size: 11.5px;
}

.iui-detail-label {
  color: var(--text-muted);
}

.iui-detail-value {
  margin: 0;
  font-family: var(--font-mono);
  color: var(--text-primary);
  text-align: right;
}

.iui-status-footer {
  padding-top: 2px;
}
</style>
