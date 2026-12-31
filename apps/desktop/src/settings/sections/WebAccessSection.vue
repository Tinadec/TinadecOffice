<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { LogOut, RefreshCw, Save } from '@lucide/vue'
import { UiButton, UiInput, UiSwitch, UiTextarea } from '@/components/ui'
import { ApiError } from '@/lib/apiError'
import { useHostAccess } from '@/lib/hostAccess'
import { resolveWebGatewayBase } from '@/lib/hostConnection'
import { useNotifications } from '@/composables/useNotifications'
import SettingsSection from '@/settings/ui/SettingsSection.vue'
import SettingRow from '@/settings/ui/SettingRow.vue'
import SettingsAdvanced from '@/settings/ui/SettingsAdvanced.vue'
import {
  DEFAULT_WEB_SESSION_TTL_SECONDS,
  buildWebAuthSettingsBody,
  isWebAuthFormDirty,
  webAuthFormFromDto,
  type WebAuthFormState,
  type WebAuthSnapshot,
} from '@/settings/webAccessForm'

const WEB_ACCESS_KEY = 'web-access'

const { t } = useI18n()
const { status: hostStatus, canAccessBackend } = useHostAccess()
const { notify, confirm, dismissByKey } = useNotifications()

const loading = ref(false)
const saving = ref(false)
const passwordValidationHint = ref<string | null>(null)
const ttlValidationHint = ref<string | null>(null)

const emptyForm: WebAuthFormState = {
  allowLoopbackAutoLogin: true,
  oidcEnabled: false,
  allowedSubjectsText: '',
  allowedEmailsText: '',
  cloudflareAccessEnabled: false,
  cloudflareTeamDomain: '',
  cloudflareAud: '',
  sessionTtlText: String(DEFAULT_WEB_SESSION_TTL_SECONDS),
  newPassword: '',
  confirmPassword: '',
}

const form = reactive<WebAuthFormState>({ ...emptyForm })
const savedForm = ref<WebAuthFormState | null>(null)
const defaultTtl = ref(DEFAULT_WEB_SESSION_TTL_SECONDS)
const trustProxyMode = ref<'false' | 'true' | 'cloudflare'>('false')
const passwordConfigured = ref(false)

const dirty = computed(() => isWebAuthFormDirty(form, savedForm.value))
const currentTier = computed(() => hostStatus.value?.webAuth?.tier ?? 'electron')
const currentAuthMethod = computed(() => hostStatus.value?.webAuth?.principal?.auth_method ?? 'electron_host')

const trustProxyLabel = computed(() => {
  if (trustProxyMode.value === 'cloudflare') return t('settingsHub.trustProxyCloudflare')
  if (trustProxyMode.value === 'true') return t('settingsHub.trustProxyTrue')
  return t('settingsHub.trustProxyFalse')
})

function applyFormSnapshot(next: WebAuthFormState): void {
  Object.assign(form, next)
  savedForm.value = { ...next }
}

async function loadSettings(force = false): Promise<void> {
  if (!canAccessBackend.value) return
  if (!force && dirty.value && savedForm.value) return
  loading.value = true
  try {
    const origin = resolveWebGatewayBase()
    const response = await fetch(`${origin}/api/v1/web-auth/settings`, {
      credentials: 'include',
      headers: { accept: 'application/json' },
    })
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { detail?: string; message?: string; code?: string }
      throw new ApiError(payload.detail || payload.message || t('webAccess.loadFailed'), response.status, {
        code: payload.code,
        detail: payload.detail,
      })
    }
    const data = (await response.json()) as WebAuthSnapshot
    applyFormSnapshot(webAuthFormFromDto(data))
    trustProxyMode.value = data.trust_proxy || 'false'
    defaultTtl.value = data.session_ttl_seconds || DEFAULT_WEB_SESSION_TTL_SECONDS
    passwordConfigured.value = data.password_configured
    passwordValidationHint.value = null
    ttlValidationHint.value = null
    dismissByKey(WEB_ACCESS_KEY)
  } catch (err) {
    notify.error(err, {
      key: WEB_ACCESS_KEY,
      title: t('webAccess.loadFailed'),
      action: { label: t('common.retry'), run: () => loadSettings(true) },
    })
  } finally {
    loading.value = false
  }
}

async function putBody(body: Record<string, unknown>): Promise<WebAuthSnapshot> {
  const origin = resolveWebGatewayBase()
  const response = await fetch(`${origin}/api/v1/web-auth/settings`, {
    method: 'PUT',
    credentials: 'include',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(body),
  })
  const payload = (await response.json().catch(() => ({}))) as WebAuthSnapshot & { detail?: string; message?: string; code?: string }
  if (!response.ok) {
    throw new ApiError(payload.detail || payload.message || t('webAccess.saveFailed'), response.status, {
      code: payload.code,
      detail: payload.detail,
    })
  }
  return payload
}

async function saveSettings(): Promise<boolean> {
  if (saving.value) return false
  const built = buildWebAuthSettingsBody(form, defaultTtl.value, { mode: 'save' })
  if (built.error === 'passwordMismatch') {
    passwordValidationHint.value = t('webAccess.passwordMismatch')
    return false
  }
  if (built.error === 'invalidTtl') {
    ttlValidationHint.value = t('settingsHub.sessionTtlInvalid')
    return false
  }
  passwordValidationHint.value = null
  ttlValidationHint.value = null
  saving.value = true
  try {
    const payload = await putBody(built.body!)
    applyFormSnapshot(webAuthFormFromDto(payload))
    trustProxyMode.value = payload.trust_proxy || 'false'
    passwordConfigured.value = payload.password_configured
    dismissByKey(WEB_ACCESS_KEY)
    notify.success(t('webAccess.saved'))
    return true
  } catch (err) {
    notify.error(err, { key: WEB_ACCESS_KEY, title: t('webAccess.saveFailed') })
    return false
  } finally {
    saving.value = false
  }
}

/**
 * Revoke active Web sessions ONLY. Does not submit or overwrite unsaved form edits
 * (the previous implementation piggy-backed the entire form onto revokeSessions).
 */
async function revokeWebSessions(): Promise<void> {
  if (saving.value) return
  const ok = await confirm({
    title: t('webAccess.revokeSessions'),
    message: t('settingsHub.revokeConfirmMessage'),
    confirmLabel: t('webAccess.revokeSessions'),
    destructive: true,
  })
  if (!ok) return
  saving.value = true
  try {
    await putBody({ revoke_existing_sessions: true })
    notify.success(t('webAccess.sessionsRevoked'))
  } catch (err) {
    notify.error(err, { key: WEB_ACCESS_KEY, title: t('webAccess.saveFailed') })
  } finally {
    saving.value = false
  }
}

async function clearOwnerPassword(): Promise<void> {
  if (saving.value || !passwordConfigured.value) return
  const ok = await confirm({
    title: t('webAccess.clearPassword'),
    message: t('settingsHub.clearPasswordConfirmMessage'),
    confirmLabel: t('webAccess.clearPassword'),
    destructive: true,
  })
  if (!ok) return
  saving.value = true
  try {
    const payload = await putBody({ clear_password: true })
    passwordConfigured.value = payload.password_configured
    dismissByKey(WEB_ACCESS_KEY)
    notify.success(t('webAccess.saved'))
  } catch (err) {
    notify.error(err, { key: WEB_ACCESS_KEY, title: t('webAccess.saveFailed') })
  } finally {
    saving.value = false
  }
}

async function canLeave(): Promise<boolean> {
  if (!dirty.value) return true
  return confirm({
    title: t('settingsHub.unsavedWebAuthTitle'),
    message: t('settingsHub.unsavedWebAuthMessage'),
    confirmLabel: t('toolsSettings.discard'),
    destructive: true,
  })
}

watch(canAccessBackend, (ready, wasReady) => {
  if (ready && !wasReady) {
    dismissByKey(WEB_ACCESS_KEY)
    void loadSettings()
  }
})

onMounted(() => {
  if (canAccessBackend.value) void loadSettings()
})

onBeforeUnmount(() => {
  dismissByKey(WEB_ACCESS_KEY)
})

defineExpose({ canLeave })
</script>

<template>
  <div class="web-access-section" data-testid="web-access-section">
    <SettingsSection :title="t('webAccess.title')">
      <template #actions>
        <span class="web-access-inline-badge">{{ t('webAccess.tierLabel', { tier: currentTier }) }}</span>
        <span class="web-access-inline-badge" data-tone="muted">{{ currentAuthMethod }}</span>
        <UiButton
          variant="ghost"
          size="icon"
          :disabled="loading || !canAccessBackend"
          :title="t('common.refresh')"
          :aria-label="t('common.refresh')"
          @click="loadSettings(true)"
        >
          <RefreshCw :size="14" />
        </UiButton>
      </template>

      <SettingRow
        anchor="loopback-auto-login"
        :label="t('webAccess.loopbackAutoLogin')"
        :tip="t('webAccess.loopbackAutoLoginHint')"
        for-id="web-access-loopback"
      >
        <UiSwitch
          id="web-access-loopback"
          v-model="form.allowLoopbackAutoLogin"
          :aria-label="t('webAccess.loopbackAutoLogin')"
        />
      </SettingRow>

      <SettingRow
        anchor="session-ttl"
        :label="t('settingsHub.sessionTtl')"
        :tip="t('settingsHub.sessionTtlTip')"
        for-id="web-access-session-ttl"
        :error="ttlValidationHint || undefined"
      >
        <div class="web-access-number-wrap">
          <UiInput
            id="web-access-session-ttl"
            v-model="form.sessionTtlText"
            type="number"
            min="300"
            max="2592000"
            step="60"
            class="sr-number-input"
            @update:model-value="ttlValidationHint = null"
          />
          <span class="sr-unit">{{ t('settingsHub.units.seconds') }}</span>
        </div>
      </SettingRow>
    </SettingsSection>

    <SettingsSection :title="t('webAccess.passwordSection')">
      <template #actions>
        <span class="web-access-inline-badge" :data-tone="passwordConfigured ? 'ok' : 'muted'">
          {{ passwordConfigured ? t('webAccess.passwordSet') : t('webAccess.passwordUnset') }}
        </span>
      </template>

      <SettingRow
        anchor="password-auth"
        :label="passwordConfigured ? t('webAccess.newPassword') : t('webAccess.passwordSection')"
        :tip="t('webAccess.newPasswordPlaceholder')"
        :error="passwordValidationHint || undefined"
        stacked
      >
        <div class="web-access-password-grid">
          <label class="sr-row-label" for="web-access-new-password">
            <span class="web-access-sublabel">{{ t('webAccess.newPassword') }}</span>
          </label>
          <UiInput
            id="web-access-new-password"
            v-model="form.newPassword"
            type="password"
            autocomplete="new-password"
            :placeholder="t('webAccess.newPasswordPlaceholder')"
            @update:model-value="passwordValidationHint = null"
          />
          <label class="sr-row-label" for="web-access-confirm-password">
            <span class="web-access-sublabel">{{ t('webAccess.confirmPassword') }}</span>
          </label>
          <UiInput
            id="web-access-confirm-password"
            v-model="form.confirmPassword"
            type="password"
            autocomplete="new-password"
            :placeholder="t('webAccess.confirmPasswordPlaceholder')"
            @update:model-value="passwordValidationHint = null"
          />
        </div>
        <template v-if="passwordConfigured" #below>
          <div class="web-access-inline-footer">
            <UiButton variant="ghost" size="sm" :disabled="saving" @click="clearOwnerPassword">
              {{ t('webAccess.clearPassword') }}
            </UiButton>
          </div>
        </template>
      </SettingRow>
    </SettingsSection>

    <SettingsSection :title="t('webAccess.oidcSection')">
      <SettingRow
        anchor="oidc"
        :label="t('webAccess.oidcSection')"
        :tip="t('settingsHub.oidcTip')"
        for-id="web-access-oidc-enabled"
      >
        <UiSwitch
          id="web-access-oidc-enabled"
          v-model="form.oidcEnabled"
          :aria-label="t('webAccess.oidcSection')"
        />
      </SettingRow>

      <!-- Progressive disclosure: allowlists are only relevant while OIDC is enabled. -->
      <template v-if="form.oidcEnabled">
        <SettingRow
          anchor="oidc-subjects"
          :label="t('webAccess.allowedSubjects')"
          for-id="web-access-subjects"
          stacked
        >
          <UiTextarea
            id="web-access-subjects"
            v-model="form.allowedSubjectsText"
            :rows="3"
            :placeholder="t('webAccess.allowedSubjectsPlaceholder')"
          />
        </SettingRow>
        <SettingRow
          anchor="oidc-emails"
          :label="t('webAccess.allowedEmails')"
          for-id="web-access-emails"
          stacked
        >
          <UiTextarea
            id="web-access-emails"
            v-model="form.allowedEmailsText"
            :rows="3"
            :placeholder="t('webAccess.allowedEmailsPlaceholder')"
          />
        </SettingRow>
      </template>
    </SettingsSection>

    <SettingsSection :title="t('webAccess.cloudflareSection')">
      <SettingRow
        anchor="cloudflare"
        :label="t('webAccess.cloudflareSection')"
        :tip="t('webAccess.cloudflareHint', { trustProxy: trustProxyMode })"
        for-id="web-access-cf-enabled"
      >
        <UiSwitch
          id="web-access-cf-enabled"
          v-model="form.cloudflareAccessEnabled"
          :aria-label="t('webAccess.cloudflareSection')"
        />
      </SettingRow>

      <template v-if="form.cloudflareAccessEnabled">
        <SettingRow
          anchor="cf-domain"
          :label="t('webAccess.cfTeamDomain')"
          for-id="web-access-cf-domain"
        >
          <UiInput
            id="web-access-cf-domain"
            v-model="form.cloudflareTeamDomain"
            placeholder="myteam.cloudflareaccess.com"
            class="web-access-wide-input"
          />
        </SettingRow>
        <SettingRow
          anchor="cf-aud"
          :label="t('webAccess.cfAudience')"
          for-id="web-access-cf-aud"
        >
          <UiInput
            id="web-access-cf-aud"
            v-model="form.cloudflareAud"
            placeholder="AUD"
            class="web-access-wide-input"
          />
        </SettingRow>
      </template>
    </SettingsSection>

    <SettingsAdvanced id="web-access-advanced" :title="t('settingsHub.advanced')">
      <SettingRow
        anchor="trust-proxy"
        :label="t('settingsHub.trustProxy')"
        :source="trustProxyLabel"
        :tip="t('settingsHub.trustProxyReadonlyTip')"
      />
    </SettingsAdvanced>

    <div class="sr-action-footer">
      <span v-if="dirty" class="sr-inline-note" data-testid="web-access-dirty-note">
        {{ t('settingsHub.unsavedChangesLabel') }}
      </span>
      <UiButton variant="outline" size="sm" :disabled="saving || !canAccessBackend" @click="revokeWebSessions">
        <LogOut :size="14" />
        <span>{{ t('webAccess.revokeSessions') }}</span>
      </UiButton>
      <UiButton size="sm" :disabled="saving || !dirty || !canAccessBackend" @click="saveSettings">
        <Save :size="14" />
        <span>{{ t('webAccess.save') }}</span>
      </UiButton>
    </div>
  </div>
</template>

<style scoped>
.web-access-inline-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 5px;
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 17px;
  white-space: nowrap;
}
.web-access-inline-badge[data-tone='ok'] {
  border-color: color-mix(in srgb, var(--accent-success, #22c55e) 38%, transparent);
  color: var(--text-primary);
}
.web-access-number-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.web-access-password-grid {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr);
  align-items: center;
  gap: 10px 14px;
  width: 100%;
}
.web-access-sublabel {
  font-size: 12px;
  font-weight: 400;
  color: var(--text-secondary);
}
.web-access-inline-footer {
  display: flex;
  justify-content: flex-end;
  margin-top: 6px;
}
:deep(.web-access-wide-input) {
  width: 260px !important;
}
@media (max-width: 680px) {
  .web-access-password-grid {
    grid-template-columns: 1fr;
    gap: 6px;
  }
}
</style>
