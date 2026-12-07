<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowLeft,
  Bot,
  Brain,
  CalendarClock,
  Globe,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
} from '@lucide/vue'
import { UiBadge, UiButton, UiSwitch } from '@/components/ui'
import CompanionAvatar from './CompanionAvatar.vue'
import { parseCustomImageAvatarId } from './avatarCatalog'
import CompanionAvatarPicker from '@/settings/sections/companion/CompanionAvatarPicker.vue'
import CompanionMemoryPanel from '@/settings/sections/companion/CompanionMemoryPanel.vue'
import CompanionSkillPanel from '@/settings/sections/companion/CompanionSkillPanel.vue'
import CompanionConnectionPanel from '@/settings/sections/companion/CompanionConnectionPanel.vue'
import CompanionAutonomyPanel from '@/settings/sections/companion/CompanionAutonomyPanel.vue'
import { useNotifications } from '@/composables/useNotifications'
import { toErrorState, type ErrorState } from '@/composables/useErrorState'
import { api } from '@/api'
import {
  companionApi,
  type CompanionAvatar as Live2dCompanionAvatar,
  type CompanionDetail,
  type CompanionRecruitmentMode,
} from '@/lib/companionApi'
import { isCompanionRevisionConflict } from '@/lib/companionConflict'
import {
  companionDenvBridgeApi,
  type CompanionDenvSyncItemDto,
} from '@/lib/companionDenvBridgeApi'

export type CompanionStudioTab = 'persona' | 'memorySkills' | 'denvSync' | 'autonomy'

const props = withDefaults(defineProps<{
  /** `null` = Create Companion mode; non-empty string = Edit/Profile Studio mode. */
  companionId?: string | null
  initialTab?: CompanionStudioTab
  live2dAvatars?: readonly Live2dCompanionAvatar[]
}>(), {
  companionId: null,
  initialTab: 'persona',
  live2dAvatars: () => [],
})

const emit = defineEmits<{
  back: []
  saved: [companion: CompanionDetail]
  created: [companion: CompanionDetail]
  'open-denv-bridge': []
}>()

const { t } = useI18n()
const { notify } = useNotifications()

const PERSONA_LIMIT_BYTES = 64 * 1024

interface ModelOption { value: string; label: string }
const modelOptions = ref<ModelOption[]>([])
const modelOptionsFailed = ref(false)

const isCreateMode = computed(() => !props.companionId)
const activeTab = ref<CompanionStudioTab>(props.initialTab)

const detail = ref<CompanionDetail | null>(null)
const loading = ref(false)
const failure = ref<ErrorState | null>(null)
const conflict = ref(false)
const saving = ref(false)
const formError = ref('')
let readGeneration = 0

const form = reactive({
  name: '',
  tagline: '',
  avatar: '',
  model: '',
  persona_document: '',
  recruitment_mode: 'auto_notify' as CompanionRecruitmentMode,
  tool_scope_text: '',
})

const savingRecruitmentMode = ref(false)

// Denv per-companion per-space sync state
const denvSyncItems = ref<CompanionDenvSyncItemDto[]>([])
const denvSyncLoading = ref(false)
const denvSyncError = ref('')
const denvSyncBusyIds = ref<Record<string, boolean>>({})

const live2dList = computed(() => [...props.live2dAvatars])
const live2dIds = computed(() => live2dList.value.map((item) => item.id))

const personaBytes = computed(() => new TextEncoder().encode(form.persona_document).length)
const personaTooLong = computed(() => personaBytes.value > PERSONA_LIMIT_BYTES)
const canSubmitForm = computed(() =>
  !saving.value && !personaTooLong.value && form.name.trim().length > 0,
)

const statusLabel = computed(() => {
  const status = detail.value?.status
  if (status === 'archived') return t('settings.companions.archivedBadge')
  if (status === 'paused') return t('settings.companions.pausedBadge')
  return t('settings.companions.activeBadge')
})

const recruitmentModeOptions: Array<{
  value: CompanionRecruitmentMode
  titleKey: string
  descKey: string
}> = [
  {
    value: 'auto_notify',
    titleKey: 'companionCenter.profile.recruitmentModeAutoNotify',
    descKey: 'companionCenter.profile.recruitmentModeAutoNotifyDesc',
  },
  {
    value: 'require_approval',
    titleKey: 'companionCenter.profile.recruitmentModeRequireApproval',
    descKey: 'companionCenter.profile.recruitmentModeRequireApprovalDesc',
  },
  {
    value: 'disabled',
    titleKey: 'companionCenter.profile.recruitmentModeDisabled',
    descKey: 'companionCenter.profile.recruitmentModeDisabledDesc',
  },
]

const studioTabs: Array<{ id: CompanionStudioTab; labelKey: string }> = [
  { id: 'persona', labelKey: 'companionCenter.profile.tabPersona' },
  { id: 'memorySkills', labelKey: 'companionCenter.profile.tabMemorySkills' },
  { id: 'denvSync', labelKey: 'companionCenter.profile.tabDenvSync' },
  { id: 'autonomy', labelKey: 'companionCenter.profile.tabAutonomy' },
]

function parseToolScope(text: string): string[] | null {
  const items = text
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
  return items.length > 0 ? items : null
}

function seedFromDetail(next: CompanionDetail) {
  form.name = next.name
  form.tagline = next.tagline ?? ''
  form.avatar = next.avatar ?? ''
  form.model = next.model_provider_id ? `${next.model_provider_id}|${next.model ?? ''}` : ''
  form.persona_document = next.persona_document ?? ''
  form.recruitment_mode = next.recruitment_mode ?? 'auto_notify'
  form.tool_scope_text = Array.isArray(next.tool_scope) ? next.tool_scope.join(', ') : ''
}

function resetCreateForm() {
  detail.value = null
  loading.value = false
  failure.value = null
  conflict.value = false
  formError.value = ''
  form.name = ''
  form.tagline = ''
  form.avatar = ''
  form.model = ''
  form.persona_document = ''
  form.recruitment_mode = 'auto_notify'
  form.tool_scope_text = ''
}

async function loadModelOptions() {
  if (typeof api.listModelProviders !== 'function') {
    modelOptions.value = []
    return
  }
  try {
    const providers = await api.listModelProviders()
    const options: ModelOption[] = []
    for (const provider of providers) {
      if (!provider.enabled) continue
      const models = provider.models?.length ? provider.models : provider.model ? [provider.model] : []
      if (models.length === 0) {
        options.push({ value: `${provider.id}|`, label: provider.display_name })
        continue
      }
      for (const model of models) {
        options.push({ value: `${provider.id}|${model}`, label: `${provider.display_name} · ${model}` })
      }
    }
    modelOptions.value = options
    modelOptionsFailed.value = false
  } catch {
    modelOptions.value = []
    modelOptionsFailed.value = true
  }
}

async function loadDetail() {
  if (!props.companionId) {
    resetCreateForm()
    return
  }
  const read = ++readGeneration
  loading.value = true
  failure.value = null
  conflict.value = false
  formError.value = ''
  try {
    const next = await companionApi.getCompanion(props.companionId)
    if (read !== readGeneration) return
    detail.value = next
    seedFromDetail(next)
  } catch (error) {
    if (read !== readGeneration) return
    failure.value = toErrorState(error, t('settings.companions.loadFailed'))
  } finally {
    if (read === readGeneration) loading.value = false
  }
}

async function loadDenvSync() {
  if (!props.companionId) {
    denvSyncItems.value = []
    return
  }
  denvSyncLoading.value = true
  denvSyncError.value = ''
  try {
    denvSyncItems.value = await companionDenvBridgeApi.listCompanionSyncSettings(props.companionId)
  } catch (error) {
    denvSyncError.value = toErrorState(error, t('settings.companions.loadFailed')).message
  } finally {
    denvSyncLoading.value = false
  }
}

async function toggleDenvSync(item: CompanionDenvSyncItemDto, nextValue: boolean) {
  if (!props.companionId || denvSyncBusyIds.value[item.binding_id]) return
  denvSyncBusyIds.value = { ...denvSyncBusyIds.value, [item.binding_id]: true }
  const prev = item.sync_enabled
  denvSyncItems.value = denvSyncItems.value.map((row) =>
    row.binding_id === item.binding_id ? { ...row, sync_enabled: nextValue } : row,
  )
  try {
    const res = await companionDenvBridgeApi.setCompanionSyncEnabled(
      props.companionId,
      item.binding_id,
      nextValue,
    )
    denvSyncItems.value = denvSyncItems.value.map((row) =>
      row.binding_id === item.binding_id ? { ...row, sync_enabled: res.sync_enabled } : row,
    )
    notify.success({ title: t('companionCenter.profile.denvSyncUpdated'), message: item.space_name })
  } catch (error) {
    denvSyncItems.value = denvSyncItems.value.map((row) =>
      row.binding_id === item.binding_id ? { ...row, sync_enabled: prev } : row,
    )
    notify.error(error)
  } finally {
    denvSyncBusyIds.value = { ...denvSyncBusyIds.value, [item.binding_id]: false }
  }
}

function bridgeStatusLabel(status: string): string {
  switch (status) {
    case 'connected': return t('companionCenter.denvBridge.statusConnected')
    case 'connecting': return t('companionCenter.denvBridge.statusConnecting')
    case 'reconnecting': return t('companionCenter.denvBridge.statusReconnecting')
    case 'paused': return t('companionCenter.denvBridge.statusPaused')
    case 'credential_error': return t('companionCenter.denvBridge.statusCredentialError')
    case 'binding_store_corrupt': return t('companionCenter.denvBridge.statusStoreCorrupt')
    case 'error': return t('companionCenter.denvBridge.statusError')
    default: return t('companionCenter.denvBridge.statusOffline')
  }
}

async function savePersona() {
  const current = detail.value
  if (!current || personaTooLong.value || saving.value) return
  if (!form.name.trim()) {
    formError.value = t('settings.companions.createNameRequired')
    return
  }
  saving.value = true
  conflict.value = false
  formError.value = ''
  const previousImageId = parseCustomImageAvatarId(current.avatar)
  const nextAvatarValue = form.avatar.trim() || null
  const nextImageId = parseCustomImageAvatarId(nextAvatarValue)
  try {
    const updated = await companionApi.patchCompanion(current.id, current.revision, {
      name: form.name.trim(),
      tagline: form.tagline.trim() || null,
      avatar: nextAvatarValue,
      model: form.model,
      persona_document: form.persona_document,
      tool_scope: parseToolScope(form.tool_scope_text),
    })
    if (previousImageId && previousImageId !== nextImageId) {
      void companionApi.deleteCompanionAvatarImage(previousImageId).catch(() => {})
    }
    detail.value = updated
    seedFromDetail(updated)
    emit('saved', updated)
    notify.success({ title: t('settings.companions.saved'), message: updated.name })
  } catch (error) {
    if (isCompanionRevisionConflict(error)) {
      conflict.value = true
    } else {
      notify.error(error, { title: t('settings.companions.saveFailed'), key: `studio-save-${current.id}` })
    }
  } finally {
    saving.value = false
  }
}

async function updateRecruitmentMode(mode: CompanionRecruitmentMode) {
  form.recruitment_mode = mode
  const current = detail.value
  if (!current || savingRecruitmentMode.value) return
  savingRecruitmentMode.value = true
  conflict.value = false
  try {
    const updated = await companionApi.patchCompanion(current.id, current.revision, {
      recruitment_mode: mode,
    })
    detail.value = updated
    seedFromDetail(updated)
    emit('saved', updated)
    notify.success({ title: t('settings.companions.saved'), message: updated.name })
  } catch (error) {
    if (isCompanionRevisionConflict(error)) {
      conflict.value = true
    } else {
      form.recruitment_mode = current.recruitment_mode ?? 'auto_notify'
      notify.error(error, { title: t('settings.companions.saveFailed'), key: `studio-recruit-${current.id}` })
    }
  } finally {
    savingRecruitmentMode.value = false
  }
}

async function submitCreate() {
  const name = form.name.trim()
  if (!name) {
    formError.value = t('settings.companions.createNameRequired')
    return
  }
  if (personaTooLong.value || saving.value) return
  saving.value = true
  formError.value = ''
  try {
    const created = await companionApi.createCompanion({
      name,
      tagline: form.tagline.trim() || null,
      avatar: form.avatar.trim() || null,
      model: form.model || null,
      persona_document: form.persona_document || null,
      recruitment_mode: form.recruitment_mode,
      tool_scope: parseToolScope(form.tool_scope_text),
      model_purpose: 'chat',
    })
    emit('created', created)
    emit('saved', created)
  } catch (error) {
    if (isCompanionRevisionConflict(error)) {
      formError.value = t('settings.companions.conflictBody')
    } else {
      formError.value = toErrorState(error, t('settings.companions.createFailed')).message
    }
  } finally {
    saving.value = false
  }
}

function applyUpdatedCompanion(updated: CompanionDetail) {
  detail.value = updated
  seedFromDetail(updated)
  emit('saved', updated)
}

watch(() => props.initialTab, (tab) => {
  if (tab) activeTab.value = tab
})

watch(() => props.companionId, () => {
  void loadDetail()
  if (activeTab.value === 'denvSync') {
    void loadDenvSync()
  }
}, { immediate: true })

watch(activeTab, (tab) => {
  if (tab === 'denvSync' && props.companionId) {
    void loadDenvSync()
  }
})

onMounted(() => {
  void loadModelOptions()
})

onBeforeUnmount(() => {
  readGeneration++
})
</script>

<template>
  <section
    class="companion-profile-studio"
    :data-mode="isCreateMode ? 'create' : 'edit'"
    data-testid="companion-profile-studio"
  >
    <!-- Top navigation bar -->
    <header class="studio-topbar">
      <div class="studio-topbar-left">
        <button
          type="button"
          class="studio-back-btn"
          :aria-label="t('companionCenter.profile.back')"
          data-testid="studio-back-btn"
          @click="emit('back')"
        >
          <ArrowLeft :size="15" aria-hidden="true" />
          <span>{{ t('companionCenter.profile.back') }}</span>
        </button>

        <div class="studio-hero-inline">
          <template v-if="isCreateMode">
            <Bot :size="17" aria-hidden="true" />
            <h2 data-testid="studio-title">{{ t('companionCenter.profile.createTitle') }}</h2>
          </template>
          <template v-else-if="detail">
            <CompanionAvatar
              :companion-id="detail.id"
              :name="form.name || detail.name"
              :avatar="form.avatar"
              :live2d-ids="live2dIds"
              :size="32"
              :alt="detail.name"
            />
            <div class="studio-hero-copy">
              <div class="studio-hero-row">
                <h2 data-testid="studio-title">{{ detail.name }}</h2>
                <UiBadge variant="outline">{{ statusLabel }}</UiBadge>
                <span class="studio-rev" data-testid="studio-revision">
                  {{ t('settings.companions.revision', { revision: detail.revision }) }}
                </span>
              </div>
              <p v-if="detail.tagline" class="studio-hero-tagline">{{ detail.tagline }}</p>
            </div>
          </template>
          <template v-else>
            <h2 data-testid="studio-title">{{ t('companionCenter.profile.studioTitle') }}</h2>
          </template>
        </div>
      </div>

      <div v-if="!isCreateMode" class="studio-topbar-actions">
        <UiButton
          variant="ghost"
          size="icon"
          :disabled="loading"
          :title="t('settings.companions.reload')"
          :aria-label="t('settings.companions.reload')"
          data-testid="studio-reload-btn"
          @click="loadDetail"
        >
          <RefreshCw :size="14" :class="{ 'animate-spin': loading }" />
        </UiButton>
      </div>
    </header>

    <!-- Create Mode: Spacious Centered Large Island -->
    <div v-if="isCreateMode" class="studio-scroll">
      <form
        class="studio-create-island"
        data-testid="studio-create-form"
        @submit.prevent="submitCreate"
      >
        <div class="studio-two-col">
          <div class="studio-field">
            <label for="studio-create-name">{{ t('settings.companions.createName') }}</label>
            <input
              id="studio-create-name"
              v-model="form.name"
              type="text"
              class="studio-input"
              data-testid="studio-create-name"
            />
          </div>
          <div class="studio-field">
            <label for="studio-create-tagline">{{ t('settings.companions.createTagline') }}</label>
            <input
              id="studio-create-tagline"
              v-model="form.tagline"
              type="text"
              class="studio-input"
              data-testid="studio-create-tagline"
            />
          </div>
        </div>

        <div class="studio-field">
          <label>{{ t('settings.companions.avatar') }}</label>
          <CompanionAvatarPicker
            v-model="form.avatar"
            :companion-name="form.name"
            :live2d-avatars="live2dList"
            scope="studio-create"
          />
        </div>

        <div class="studio-two-col">
          <div class="studio-field">
            <label for="studio-create-model">{{ t('settings.companions.model') }}</label>
            <select
              id="studio-create-model"
              v-model="form.model"
              class="studio-select"
              data-testid="studio-create-model"
            >
              <option value="">{{ t('settings.companions.modelDefault') }}</option>
              <option v-for="option in modelOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
          </div>
          <div class="studio-field">
            <label for="studio-create-tool-scope">{{ t('companionCenter.profile.toolScopeHeading') }}</label>
            <input
              id="studio-create-tool-scope"
              v-model="form.tool_scope_text"
              type="text"
              class="studio-input"
              data-testid="studio-create-tool-scope"
            />
          </div>
        </div>

        <div class="studio-field">
          <label>{{ t('companionCenter.profile.recruitmentModeLabel') }}</label>
          <div class="recruitment-mode-grid">
            <button
              v-for="opt in recruitmentModeOptions"
              :key="opt.value"
              type="button"
              class="recruitment-mode-card"
              :class="{ active: form.recruitment_mode === opt.value }"
              :aria-pressed="form.recruitment_mode === opt.value"
              :data-testid="`studio-create-recruitment-mode-${opt.value}`"
              @click="form.recruitment_mode = opt.value"
            >
              <strong>{{ t(opt.titleKey) }}</strong>
              <span>{{ t(opt.descKey) }}</span>
            </button>
          </div>
        </div>

        <div class="studio-field">
          <label for="studio-create-persona">{{ t('settings.companions.persona') }}</label>
          <textarea
            id="studio-create-persona"
            v-model="form.persona_document"
            class="studio-textarea"
            rows="6"
            data-testid="studio-create-persona"
          />
          <p class="studio-hint">
            {{ t('settings.companions.personaHint', { limit: PERSONA_LIMIT_BYTES }) }}
            <span>{{ personaBytes }}</span>
          </p>
          <p v-if="personaTooLong" role="alert" class="studio-error-text">
            {{ t('settings.companions.personaTooLong', { limit: PERSONA_LIMIT_BYTES }) }}
          </p>
        </div>

        <p v-if="formError" role="alert" class="studio-error-text" data-testid="studio-create-error">
          {{ formError }}
        </p>

        <div class="studio-footer-actions">
          <UiButton variant="ghost" size="sm" type="button" :disabled="saving" @click="emit('back')">
            {{ t('common.cancel') }}
          </UiButton>
          <UiButton
            size="sm"
            type="submit"
            :disabled="!canSubmitForm"
            data-testid="studio-create-submit"
          >
            {{ t('settings.companions.createConfirm') }}
          </UiButton>
        </div>
      </form>
    </div>

    <!-- Edit / Profile Studio Mode -->
    <template v-else>
      <nav class="studio-tabs" role="tablist">
        <button
          v-for="tab in studioTabs"
          :key="tab.id"
          type="button"
          role="tab"
          class="studio-tab"
          :class="{ active: activeTab === tab.id }"
          :aria-selected="activeTab === tab.id"
          :data-testid="`studio-tab-${tab.id}`"
          @click="activeTab = tab.id"
        >
          <Sparkles v-if="tab.id === 'persona'" :size="14" aria-hidden="true" />
          <Brain v-else-if="tab.id === 'memorySkills'" :size="14" aria-hidden="true" />
          <Globe v-else-if="tab.id === 'denvSync'" :size="14" aria-hidden="true" />
          <CalendarClock v-else :size="14" aria-hidden="true" />
          <span>{{ t(tab.labelKey) }}</span>
        </button>
      </nav>

      <div class="studio-scroll">
        <div v-if="loading && !detail" class="studio-state" role="status">
          {{ t('common.loading') }}
        </div>
        <div v-else-if="failure" class="studio-state studio-state--error" role="alert">
          <p>{{ failure.message }}</p>
          <UiButton variant="outline" size="sm" @click="loadDetail">{{ t('common.retry') }}</UiButton>
        </div>

        <div v-else-if="detail" class="studio-inner">
          <div v-if="conflict" role="alert" class="studio-conflict" data-testid="studio-conflict">
            <p><strong>{{ t('settings.companions.conflictTitle') }}</strong> {{ t('settings.companions.conflictBody') }}</p>
            <UiButton variant="outline" size="sm" :disabled="loading" @click="loadDetail">
              {{ t('settings.companions.reload') }}
            </UiButton>
          </div>

          <!-- Tab 1: Persona & Capabilities -->
          <div
            v-if="activeTab === 'persona'"
            class="studio-section-stack"
            role="tabpanel"
            data-testid="studio-panel-persona"
          >
            <div class="studio-card">
              <div class="studio-two-col">
                <div class="studio-field">
                  <label for="studio-edit-name">{{ t('settings.companions.name') }}</label>
                  <input
                    id="studio-edit-name"
                    v-model="form.name"
                    type="text"
                    class="studio-input"
                    data-testid="studio-edit-name"
                  />
                </div>
                <div class="studio-field">
                  <label for="studio-edit-tagline">{{ t('settings.companions.tagline') }}</label>
                  <input
                    id="studio-edit-tagline"
                    v-model="form.tagline"
                    type="text"
                    class="studio-input"
                    data-testid="studio-edit-tagline"
                  />
                </div>
              </div>

              <div class="studio-field">
                <label>{{ t('settings.companions.avatar') }}</label>
                <CompanionAvatarPicker
                  v-model="form.avatar"
                  :companion-id="detail.id"
                  :companion-name="form.name || detail.name"
                  :live2d-avatars="live2dList"
                  scope="studio"
                />
              </div>

              <div class="studio-two-col">
                <div class="studio-field">
                  <label for="studio-edit-model">{{ t('settings.companions.model') }}</label>
                  <select
                    id="studio-edit-model"
                    v-model="form.model"
                    class="studio-select"
                    data-testid="studio-edit-model"
                  >
                    <option value="">{{ t('settings.companions.modelDefault') }}</option>
                    <option v-for="option in modelOptions" :key="option.value" :value="option.value">
                      {{ option.label }}
                    </option>
                  </select>
                  <p v-if="modelOptionsFailed" class="studio-hint">
                    {{ t('settings.companions.modelListFailed') }}
                  </p>
                </div>

                <div class="studio-field">
                  <label for="studio-edit-tool-scope">{{ t('companionCenter.profile.toolScopeHeading') }}</label>
                  <input
                    id="studio-edit-tool-scope"
                    v-model="form.tool_scope_text"
                    type="text"
                    class="studio-input"
                    data-testid="studio-edit-tool-scope"
                  />
                </div>
              </div>

              <div class="studio-field">
                <label for="studio-edit-persona">{{ t('settings.companions.persona') }}</label>
                <textarea
                  id="studio-edit-persona"
                  v-model="form.persona_document"
                  class="studio-textarea"
                  rows="8"
                  data-testid="studio-edit-persona"
                />
                <p class="studio-hint">
                  {{ t('settings.companions.personaHint', { limit: PERSONA_LIMIT_BYTES }) }}
                  <span data-testid="studio-persona-bytes">{{ personaBytes }}</span>
                </p>
                <p v-if="personaTooLong" role="alert" class="studio-error-text">
                  {{ t('settings.companions.personaTooLong', { limit: PERSONA_LIMIT_BYTES }) }}
                </p>
              </div>

              <div class="studio-footer-actions">
                <UiButton
                  size="sm"
                  :disabled="!canSubmitForm"
                  data-testid="studio-persona-save"
                  @click="savePersona"
                >
                  {{ t('settings.companions.saveIdentity') }}
                </UiButton>
              </div>
            </div>
          </div>

          <!-- Tab 2: Memory & Skills (plus tool connectors) -->
          <div
            v-else-if="activeTab === 'memorySkills'"
            class="studio-section-stack"
            role="tabpanel"
            data-testid="studio-panel-memory-skills"
          >
            <div class="studio-two-col studio-two-col--stretch">
              <div class="studio-card">
                <CompanionMemoryPanel :companion-id="detail.id" @conflict="conflict = true" />
              </div>
              <div class="studio-card">
                <CompanionSkillPanel :companion-id="detail.id" @conflict="conflict = true" />
              </div>
            </div>
            <div class="studio-card">
              <CompanionConnectionPanel :companion-id="detail.id" @conflict="conflict = true" />
            </div>
          </div>

          <!-- Tab 3: Denv Node Sync (per-companion per-space independent toggle) -->
          <div
            v-else-if="activeTab === 'denvSync'"
            class="studio-section-stack"
            role="tabpanel"
            data-testid="studio-panel-denv-sync"
          >
            <div class="studio-card">
              <div class="studio-card-head">
                <div class="studio-card-head-title">
                  <Server :size="15" aria-hidden="true" />
                  <h3>{{ t('companionCenter.profile.denvSyncTitle') }}</h3>
                </div>
                <div class="studio-card-head-actions">
                  <UiButton
                    variant="outline"
                    size="sm"
                    class="studio-inline-btn"
                    data-testid="studio-open-denv-bridge-btn"
                    @click="emit('open-denv-bridge')"
                  >
                    <Globe :size="13" aria-hidden="true" />
                    <span>{{ t('companionCenter.profile.denvSyncManage') }}</span>
                  </UiButton>
                  <UiButton
                    variant="ghost"
                    size="icon"
                    :disabled="denvSyncLoading"
                    :title="t('common.refresh')"
                    :aria-label="t('common.refresh')"
                    @click="loadDenvSync"
                  >
                    <RefreshCw :size="14" :class="{ 'animate-spin': denvSyncLoading }" />
                  </UiButton>
                </div>
              </div>

              <p v-if="denvSyncError" role="alert" class="studio-error-text">{{ denvSyncError }}</p>
              <div v-else-if="denvSyncLoading && denvSyncItems.length === 0" class="studio-empty" role="status">
                {{ t('common.loading') }}
              </div>
              <div v-else-if="denvSyncItems.length === 0" class="studio-empty" data-testid="studio-denv-sync-empty">
                <Server :size="20" aria-hidden="true" />
                <span>{{ t('companionCenter.profile.denvSyncEmpty') }}</span>
                <UiButton
                  size="sm"
                  variant="outline"
                  class="studio-inline-btn"
                  data-testid="studio-denv-sync-bind-cta"
                  @click="emit('open-denv-bridge')"
                >
                  <Globe :size="13" aria-hidden="true" />
                  <span>{{ t('companionCenter.profile.denvSyncManage') }}</span>
                </UiButton>
              </div>
              <div v-else class="denv-sync-list">
                <div
                  v-for="item in denvSyncItems"
                  :key="item.binding_id"
                  class="denv-sync-row"
                  :data-testid="`studio-denv-sync-row-${item.binding_id}`"
                >
                  <div class="denv-sync-info">
                    <div class="denv-sync-title-row">
                      <strong>{{ item.space_name }}</strong>
                      <UiBadge variant="outline">{{ bridgeStatusLabel(item.status) }}</UiBadge>
                      <UiBadge :variant="item.sync_enabled ? 'secondary' : 'outline'">
                        {{ item.sync_enabled ? t('companionCenter.profile.denvSyncOn') : t('companionCenter.profile.denvSyncOff') }}
                      </UiBadge>
                    </div>
                    <span class="denv-sync-url">{{ item.server_url }}</span>
                  </div>

                  <label class="denv-sync-toggle-wrap">
                    <span class="denv-sync-toggle-label">{{ t('companionCenter.profile.denvSyncToggle') }}</span>
                    <UiSwitch
                      :model-value="item.sync_enabled"
                      :disabled="Boolean(denvSyncBusyIds[item.binding_id])"
                      :aria-label="t('companionCenter.profile.denvSyncToggle')"
                      :data-testid="`studio-denv-sync-switch-${item.binding_id}`"
                      @update:model-value="(val: boolean) => toggleDenvSync(item, val)"
                    />
                  </label>
                </div>
              </div>
            </div>
          </div>

          <!-- Tab 4: Autonomy Schedule & Recruitment Permission Mode -->
          <div
            v-else-if="activeTab === 'autonomy'"
            class="studio-section-stack"
            role="tabpanel"
            data-testid="studio-panel-autonomy"
          >
            <div class="studio-card" data-testid="studio-recruitment-policy-card">
              <div class="studio-card-head">
                <div class="studio-card-head-title">
                  <ShieldCheck :size="15" aria-hidden="true" />
                  <h3>{{ t('companionCenter.profile.recruitmentModeLabel') }}</h3>
                </div>
              </div>
              <div class="recruitment-mode-grid">
                <button
                  v-for="opt in recruitmentModeOptions"
                  :key="opt.value"
                  type="button"
                  class="recruitment-mode-card"
                  :class="{ active: form.recruitment_mode === opt.value }"
                  :disabled="savingRecruitmentMode"
                  :aria-pressed="form.recruitment_mode === opt.value"
                  :data-testid="`studio-recruitment-mode-${opt.value}`"
                  @click="updateRecruitmentMode(opt.value)"
                >
                  <strong>{{ t(opt.titleKey) }}</strong>
                  <span>{{ t(opt.descKey) }}</span>
                </button>
              </div>
            </div>

            <div class="studio-card">
              <CompanionAutonomyPanel
                :companion="detail"
                @updated="applyUpdatedCompanion"
                @conflict="conflict = true"
              />
            </div>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.companion-profile-studio {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-muted));
  background: var(--surface-section);
  box-shadow: var(--shadow-card-subtle, var(--shadow-panel));
  overflow: hidden;
}

.studio-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--border-muted);
  flex-shrink: 0;
}

.studio-topbar-left {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
  flex: 1;
}

.studio-back-btn {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  flex-shrink: 0;
  border: 1px solid var(--border-muted);
  border-radius: var(--radius-control, 6px);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}

.studio-back-btn:hover {
  background: var(--surface-raised);
  color: var(--text-primary);
}

.studio-back-btn :deep(svg) {
  flex-shrink: 0;
}

.studio-hero-inline {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.studio-hero-inline h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.studio-hero-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.studio-hero-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.studio-rev {
  font-size: 11px;
  color: var(--text-muted);
}

.studio-hero-tagline {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.studio-topbar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.studio-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 18px 0;
  border-bottom: 1px solid var(--border-muted);
  overflow-x: auto;
  flex-shrink: 0;
}

.studio-tab {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--text-muted);
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: color 120ms ease, border-color 120ms ease;
}

.studio-tab:hover {
  color: var(--text-primary);
}

.studio-tab.active {
  color: var(--text-primary);
  border-bottom-color: var(--accent-primary);
  font-weight: 600;
}

.studio-tab :deep(svg) {
  flex-shrink: 0;
}

.studio-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px;
}

.studio-inner,
.studio-create-island {
  max-width: 860px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.studio-create-island {
  padding: 20px 22px;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-muted));
  background: color-mix(in srgb, var(--bg-overlay, #ffffff) 96%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  box-shadow: var(--shadow-card-subtle, var(--shadow-panel));
}

.studio-section-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.studio-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 18px;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-muted));
  background: var(--surface-raised);
}

.studio-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.studio-card-head-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--text-primary);
}

.studio-card-head-title h3 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
}

.studio-card-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.studio-two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.studio-two-col--stretch {
  align-items: start;
}

.studio-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.studio-field label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

.studio-input,
.studio-select {
  width: 100%;
  height: 34px;
  padding: 0 10px;
  box-sizing: border-box;
  border-radius: var(--radius-control, 6px);
  border: 1px solid var(--border-muted);
  background: var(--surface-input, var(--surface-section));
  color: var(--text-primary);
  font-size: 12.5px;
}

.studio-textarea {
  width: 100%;
  padding: 8px 10px;
  box-sizing: border-box;
  border-radius: var(--radius-control, 6px);
  border: 1px solid var(--border-muted);
  background: var(--surface-input, var(--surface-section));
  color: var(--text-primary);
  font-size: 12.5px;
  line-height: 1.5;
  resize: vertical;
}

.studio-input:focus-visible,
.studio-select:focus-visible,
.studio-textarea:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 55%, transparent);
  outline-offset: 1px;
  border-color: var(--accent-primary);
}

.studio-hint {
  margin: 0;
  font-size: 11px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 6px;
}

.studio-error-text {
  margin: 0;
  font-size: 12px;
  color: var(--accent-danger, #ef4444);
}

.studio-conflict {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent-warning) 8%, var(--surface-raised));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent-warning) 32%, transparent);
  font-size: 12px;
  color: var(--text-secondary);
}

.studio-conflict p {
  margin: 0;
  flex: 1;
}

.studio-footer-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.studio-inline-btn {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.studio-inline-btn :deep(svg) {
  flex-shrink: 0;
}

.recruitment-mode-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.recruitment-mode-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 10px 12px;
  border-radius: var(--radius-card, 10px);
  border: 1px solid var(--border-muted);
  background: var(--surface-section);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.recruitment-mode-card:hover:not(:disabled) {
  background: var(--surface-hover, var(--surface-raised));
}

.recruitment-mode-card.active {
  border-color: var(--accent-primary);
  background: var(--surface-selected, var(--surface-raised));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent-primary) 26%, transparent);
}

.recruitment-mode-card strong {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.recruitment-mode-card span {
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-muted);
}

.denv-sync-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.denv-sync-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-radius: var(--radius-card, 10px);
  border: 1px solid var(--border-muted);
  background: var(--surface-section);
}

.denv-sync-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 180px;
  flex: 1;
}

.denv-sync-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.denv-sync-title-row strong {
  font-size: 13px;
  color: var(--text-primary);
}

.denv-sync-url {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.denv-sync-toggle-wrap {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
}

.denv-sync-toggle-label {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.studio-state,
.studio-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 36px 16px;
  color: var(--text-muted);
  font-size: 12.5px;
}

@media (max-width: 780px) {
  .studio-two-col,
  .recruitment-mode-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
