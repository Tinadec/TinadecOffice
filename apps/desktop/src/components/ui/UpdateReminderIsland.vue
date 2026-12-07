<script setup lang="ts">
import { computed, getCurrentInstance } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowUpCircle, X } from '@lucide/vue'
import {
  dismissOfficeUpdateReminder,
  officeUpdateState,
  showOfficeUpdateIsland,
  triggerOfficeUpdateInstall,
} from '@/lib/updateReminderState'
import { requestSettingsSection } from '@/lib/pageRequests'

const emit = defineEmits<{
  'update-now': []
  'view-details': []
  'remind-later': []
}>()

const { t } = useI18n()
const instance = getCurrentInstance()

const visible = computed(() => showOfficeUpdateIsland.value && officeUpdateState.value !== null)
const highlights = computed(() => (officeUpdateState.value?.highlights ?? []).slice(0, 3))

function handleUpdateNow(): void {
  triggerOfficeUpdateInstall()
  emit('update-now')
}

function handleViewDetails(): void {
  requestSettingsSection('about')
  const router = instance?.appContext.config.globalProperties.$router as
    | { push: (to: string) => Promise<unknown> | void }
    | undefined
  if (router && typeof router.push === 'function') {
    void router.push('/settings')
  }
  emit('view-details')
}

function handleRemindLater(): void {
  dismissOfficeUpdateReminder()
  emit('remind-later')
}
</script>

<template>
  <aside
    v-if="visible && officeUpdateState"
    class="update-reminder-island"
    role="status"
    aria-live="polite"
    :aria-label="t('updateReminder.title')"
    data-testid="update-reminder-island"
  >
    <div class="update-island-head">
      <div class="update-island-title-wrap">
        <ArrowUpCircle :size="15" class="update-island-icon" aria-hidden="true" />
        <strong class="update-island-title">{{ t('updateReminder.title') }}</strong>
        <span class="update-island-version" data-testid="update-reminder-version">
          v{{ officeUpdateState.latestVersion }}
        </span>
      </div>
      <button
        type="button"
        class="update-island-close"
        :title="t('updateReminder.remindLater')"
        :aria-label="t('updateReminder.remindLater')"
        data-testid="update-reminder-close"
        @click="handleRemindLater"
      >
        <X :size="14" aria-hidden="true" />
      </button>
    </div>

    <p v-if="officeUpdateState.releaseTitle" class="update-island-subtitle">
      {{ officeUpdateState.releaseTitle }}
    </p>

    <ul v-if="highlights.length > 0" class="update-island-highlights" data-testid="update-reminder-highlights">
      <li v-for="(item, idx) in highlights" :key="idx">{{ item }}</li>
    </ul>

    <div class="update-island-actions">
      <button
        type="button"
        class="update-island-btn update-island-btn--primary"
        data-testid="update-reminder-install"
        @click="handleUpdateNow"
      >
        {{ t('updateReminder.updateNow') }}
      </button>
      <button
        type="button"
        class="update-island-btn"
        data-testid="update-reminder-details"
        @click="handleViewDetails"
      >
        {{ t('updateReminder.viewDetails') }}
      </button>
      <button
        type="button"
        class="update-island-btn update-island-btn--ghost"
        data-testid="update-reminder-later"
        @click="handleRemindLater"
      >
        {{ t('updateReminder.remindLater') }}
      </button>
    </div>
  </aside>
</template>

<style scoped>
.update-reminder-island {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 80;
  width: min(336px, calc(100vw - 32px));
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 14px 12px;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-default, var(--border-muted));
  background: color-mix(in srgb, var(--bg-overlay, #ffffff) 96%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  color: var(--text-primary);
  box-shadow: var(--shadow-panel, 0 12px 32px rgba(0, 0, 0, 0.14));
}

.update-island-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.update-island-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.update-island-icon {
  color: var(--text-primary);
  flex-shrink: 0;
}

.update-island-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
}

.update-island-version {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border-muted);
  background: var(--surface-section);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.update-island-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 120ms ease, color 120ms ease;
}

.update-island-close:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.update-island-subtitle {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.45;
}

.update-island-highlights {
  margin: 0;
  padding: 0 0 0 16px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.45;
}

.update-island-actions {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  padding-top: 2px;
}

.update-island-btn {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border-default, var(--border-muted));
  background: var(--surface-section);
  color: var(--text-primary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.update-island-btn:hover {
  background: var(--surface-hover);
}

.update-island-btn--primary {
  border-color: transparent;
  background: var(--bg-primary-button, var(--accent-primary, #18181b));
  color: var(--text-on-primary, #ffffff);
}

.update-island-btn--primary:hover {
  opacity: 0.92;
  background: var(--bg-primary-button, var(--accent-primary, #18181b));
}

.update-island-btn--ghost {
  border-color: transparent;
  background: transparent;
  color: var(--text-muted);
  margin-left: auto;
}

.update-island-btn--ghost:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
</style>
