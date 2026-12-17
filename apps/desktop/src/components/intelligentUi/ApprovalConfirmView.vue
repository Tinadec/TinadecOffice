<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, ShieldAlert, X } from '@lucide/vue'
import { UiButton } from '@/components/ui'
import {
  createUiActionEvent,
  type ApprovalConfirmProps,
  type UiActionEvent,
} from '@/lib/intelligentUi'

const props = withDefaults(
  defineProps<{
    specId: string
    componentId: string
    propsData: ApprovalConfirmProps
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

const localStatus = ref<'pending' | 'approved' | 'rejected'>(props.propsData.status ?? 'pending')

watch(
  () => props.propsData.status,
  (next) => {
    if (next) localStatus.value = next
  },
)

const riskLabel = computed(() => {
  if (props.propsData.risk === 'high') return 'High impact'
  if (props.propsData.risk === 'low') return 'Low impact'
  return 'Review required'
})

function decide(decision: 'approved' | 'rejected') {
  if (!props.interactive || localStatus.value !== 'pending') return
  localStatus.value = decision
  const actionId =
    decision === 'approved'
      ? (props.propsData.approveActionId ?? 'approval.approve')
      : (props.propsData.rejectActionId ?? 'approval.reject')
  emit(
    'ui-action',
    createUiActionEvent({
      specId: props.specId,
      componentId: props.componentId,
      actionId,
      payload: {
        decision,
        title: props.propsData.title,
        risk: props.propsData.risk ?? 'medium',
      },
    }),
  )
}
</script>

<template>
  <section class="iui-approval-card" :class="[`risk-${propsData.risk ?? 'medium'}`, { 'is-compact': compact }]">
    <header class="iui-approval-header">
      <div class="iui-approval-title-row">
        <ShieldAlert :size="15" class="iui-approval-icon" aria-hidden="true" />
        <span class="iui-approval-title">{{ propsData.title }}</span>
      </div>
      <span class="iui-risk-pill" :class="`risk-${propsData.risk ?? 'medium'}`">
        {{ riskLabel }}
      </span>
    </header>

    <p v-if="propsData.description" class="iui-approval-desc">
      {{ propsData.description }}
    </p>

    <dl v-if="propsData.details && propsData.details.length > 0" class="iui-approval-details">
      <div v-for="(item, idx) in propsData.details" :key="idx" class="iui-approval-detail-row">
        <dt>{{ item.label }}</dt>
        <dd>{{ item.value }}</dd>
      </div>
    </dl>

    <footer class="iui-approval-footer">
      <template v-if="localStatus === 'pending'">
        <UiButton
          variant="default"
          size="sm"
          :disabled="!interactive"
          data-testid="approval-approve-btn"
          @click="decide('approved')"
        >
          <Check :size="13" aria-hidden="true" />
          <span>{{ propsData.approveLabel ?? 'Approve' }}</span>
        </UiButton>
        <UiButton
          variant="outline"
          size="sm"
          :disabled="!interactive"
          data-testid="approval-reject-btn"
          @click="decide('rejected')"
        >
          <X :size="13" aria-hidden="true" />
          <span>{{ propsData.rejectLabel ?? 'Decline' }}</span>
        </UiButton>
      </template>
      <span v-else class="iui-approval-resolved" :class="`is-${localStatus}`">
        <Check v-if="localStatus === 'approved'" :size="13" aria-hidden="true" />
        <X v-else :size="13" aria-hidden="true" />
        <span>{{ localStatus === 'approved' ? 'Approved' : 'Declined' }}</span>
      </span>
    </footer>
  </section>
</template>

<style scoped>
.iui-approval-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px 14px;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-default));
  background: var(--surface-section, var(--bg-secondary));
  min-width: 0;
}

.iui-approval-card.is-compact {
  padding: 10px 12px;
  gap: 8px;
}

.iui-approval-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.iui-approval-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.iui-approval-icon {
  color: var(--text-secondary);
  flex-shrink: 0;
}

.iui-approval-card.risk-high .iui-approval-icon {
  color: var(--accent-danger, #f85149);
}

.iui-approval-card.risk-medium .iui-approval-icon {
  color: var(--accent-warning, #d29922);
}

.iui-approval-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.iui-risk-pill {
  font-size: 10.5px;
  font-weight: 500;
  padding: 2px 7px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--bg-status-neutral, var(--bg-tertiary));
  color: var(--text-secondary);
}

.iui-risk-pill.risk-medium {
  background: var(--bg-status-warn, var(--bg-tertiary));
  color: var(--accent-warning, #9a6700);
}

.iui-risk-pill.risk-high {
  background: var(--bg-status-danger, var(--bg-tertiary));
  color: var(--accent-danger, #cf222e);
}

.iui-approval-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.iui-approval-details {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-muted, var(--border-default));
  background: var(--surface-raised, var(--bg-primary));
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.iui-approval-detail-row {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  font-size: 11.5px;
}

.iui-approval-detail-row dt {
  color: var(--text-muted);
}

.iui-approval-detail-row dd {
  margin: 0;
  font-family: var(--font-mono);
  color: var(--text-primary);
  text-align: right;
}

.iui-approval-footer {
  display: flex;
  align-items: center;
  gap: 8px;
}

.iui-approval-resolved {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
}

.iui-approval-resolved.is-approved {
  color: var(--accent-success, #1a7f37);
}

.iui-approval-resolved.is-rejected {
  color: var(--text-muted);
}
</style>
