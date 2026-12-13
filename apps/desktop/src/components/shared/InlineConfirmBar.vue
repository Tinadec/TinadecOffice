<script setup lang="ts">
import { Check, ShieldAlert, X } from '@lucide/vue'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'

const props = withDefaults(defineProps<{
  title: string
  detail?: string | null
  confirmLabel?: string
  cancelLabel?: string
  showSkipOption?: boolean
  skipLabel?: string
  busy?: boolean
}>(), {
  detail: null,
  confirmLabel: undefined,
  cancelLabel: undefined,
  showSkipOption: true,
  skipLabel: undefined,
  busy: false,
})

const emit = defineEmits<{
  confirm: [skipNext: boolean]
  cancel: []
}>()

const { t, te } = useI18n()
const skipChecked = ref(false)

function tr(key: string, fallback: string): string {
  return te(key) ? String(t(key)) : fallback
}
</script>

<template>
  <div class="inline-confirm-bar" role="alertdialog" :aria-label="title" data-testid="inline-confirm-bar">
    <div class="inline-confirm-bar__copy">
      <div class="inline-confirm-bar__head">
        <ShieldAlert :size="13" class="inline-confirm-bar__icon" aria-hidden="true" />
        <span class="inline-confirm-bar__title">{{ title }}</span>
      </div>
      <p v-if="detail" class="inline-confirm-bar__detail">{{ detail }}</p>
    </div>

    <div class="inline-confirm-bar__foot">
      <label v-if="showSkipOption" class="inline-confirm-bar__skip">
        <input v-model="skipChecked" type="checkbox" data-testid="inline-confirm-skip" />
        <span>{{ skipLabel ?? tr('directConfirm.skipForSession', '本次会话不再确认') }}</span>
      </label>
      <div class="inline-confirm-bar__actions">
        <button
          type="button"
          class="inline-confirm-bar__btn is-cancel"
          :disabled="busy"
          data-testid="inline-confirm-cancel"
          @click="emit('cancel')"
        >
          <X :size="12" aria-hidden="true" />
          <span>{{ cancelLabel ?? tr('common.cancel', '取消') }}</span>
        </button>
        <button
          type="button"
          class="inline-confirm-bar__btn is-confirm"
          :disabled="busy"
          data-testid="inline-confirm-submit"
          @click="emit('confirm', skipChecked)"
        >
          <Check :size="12" aria-hidden="true" />
          <span>{{ confirmLabel ?? tr('directConfirm.confirmSend', '确认发送') }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.inline-confirm-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--accent-warning) 40%, var(--border-muted));
  background: color-mix(in srgb, var(--accent-warning) 8%, var(--surface-raised));
  font-size: 11.5px;
}
.inline-confirm-bar__copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.inline-confirm-bar__head {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-primary);
  font-weight: 600;
}
.inline-confirm-bar__icon {
  color: var(--accent-warning);
  flex-shrink: 0;
}
.inline-confirm-bar__title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inline-confirm-bar__detail {
  margin: 0;
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.inline-confirm-bar__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.inline-confirm-bar__skip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-muted);
  font-size: 11px;
  cursor: pointer;
  user-select: none;
}
.inline-confirm-bar__actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.inline-confirm-bar__btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--border-muted);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  background: transparent;
  color: var(--text-secondary);
}
.inline-confirm-bar__btn:hover:not(:disabled) {
  background: var(--surface-hover);
  color: var(--text-primary);
}
.inline-confirm-bar__btn.is-confirm {
  border-color: transparent;
  background: var(--accent-primary);
  color: var(--text-on-accent, #fff);
}
.inline-confirm-bar__btn.is-confirm:hover:not(:disabled) {
  filter: brightness(1.06);
}
.inline-confirm-bar__btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
