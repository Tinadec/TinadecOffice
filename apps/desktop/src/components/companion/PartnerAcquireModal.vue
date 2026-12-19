<script setup lang="ts">
/**
 * Unified Partner Acquisition Modal (`获取伙伴`).
 *
 * Inspired by DeepSeekBot's restrained Create / Import modal and Grok App's crisp onboarding cards,
 * adapted to Tinadec's calm monochrome card language:
 *   1. Start Blank (`blank`): Avatar (4-tab equal picker + Shuffle) + Name + optional Bio/Tags + collapsed Advanced Settings
 *   2. Templates & Awaken (`templates`): 4 curated ready-to-adopt templates + live gallery of user's real downloaded Pets & Live2D models
 *   3. Import Bundle (`import`): `.json` / `.md` (`SOUL.md`) / `.zip` (DS Bot `bot-zip`) with preview & third-party trust notice
 *   4. Git Repo (`git`): Import from GitHub / CNB / raw URL with preview & one-click create
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  FileArchive,
  GitBranch,
  Library,
  Loader2,
  Sparkles,
  Upload,
  UserPlus,
  X,
} from '@lucide/vue'
import { api } from '@/api'
import CompanionAvatar from '@/components/companion/CompanionAvatar.vue'
import CompanionAvatarPicker from '@/settings/sections/companion/CompanionAvatarPicker.vue'
import AgentPetAvatar from '@/components/pets/AgentPetAvatar.vue'
import { useAgentAvatars } from '@/composables/useAgentAvatars'
import {
  companionApi,
  type CompanionAvatar as Live2dCompanionAvatar,
  type CompanionCreateInput,
  type CompanionDetail,
} from '@/lib/companionApi'
import { useHostAccess } from '@/lib/hostAccess'
import {
  fetchPartnerFromGitRepo,
  parsePartnerFile,
  type ParsedPartnerDraft,
} from '@/lib/partnerBundle'
import { CURATED_PARTNER_TEMPLATES, type PartnerTemplateSpec } from '@/lib/partnerTemplates'

export type PartnerAcquireTab = 'blank' | 'templates' | 'import' | 'git'

const props = withDefaults(defineProps<{
  initialTab?: PartnerAcquireTab
  live2dAvatars?: readonly Live2dCompanionAvatar[]
}>(), {
  initialTab: 'blank',
  live2dAvatars: () => [],
})

const emit = defineEmits<{
  close: []
  created: [companion: CompanionDetail]
  'live2d-imported': [avatar: Live2dCompanionAvatar]
  'open-library': [filter: 'all' | 'sprite' | 'live2d']
}>()

const { t } = useI18n()
const { canAccessBackend } = useHostAccess()
const { pool: downloadedPets } = useAgentAvatars()

const activeTab = ref<PartnerAcquireTab>(props.initialTab)
watch(() => props.initialTab, (next) => {
  activeTab.value = next
})

const live2dIds = computed(() => props.live2dAvatars.map((item) => item.id))

// ── Blank / Pre-filled Creation Form ──
const form = reactive({
  name: '',
  tagline: '',
  tagsText: '',
  avatar: '',
  model: '',
  persona_document: '',
  autonomy_enabled: true,
})
const advancedOpen = ref(false)
const creating = ref(false)
const submitError = ref('')

// Model options (optional override; empty = host default)
interface ModelOption { value: string; label: string }
const modelOptions = ref<ModelOption[]>([])

async function loadModelOptions(): Promise<void> {
  if (!canAccessBackend.value || typeof api.listModelProviders !== 'function') return
  try {
    const providers = await api.listModelProviders()
    const opts: ModelOption[] = []
    for (const provider of providers) {
      if (!provider.enabled) continue
      const models = provider.models?.length ? provider.models : provider.model ? [provider.model] : []
      if (models.length === 0) {
        opts.push({ value: `${provider.id}|`, label: provider.display_name })
      } else {
        for (const m of models) {
          opts.push({ value: `${provider.id}|${m}`, label: `${provider.display_name} · ${m}` })
        }
      }
    }
    modelOptions.value = opts
  } catch {
    modelOptions.value = []
  }
}

onMounted(() => {
  void loadModelOptions()
})

// ── File / Bundle Import State ──
const bundleInputRef = ref<HTMLInputElement | null>(null)
const dragOver = ref(false)
const parsingFile = ref(false)
const importError = ref('')
const importedDraft = ref<ParsedPartnerDraft | null>(null)

// ── Git Repo Import State ──
const gitUrl = ref('')
const fetchingGit = ref(false)
const gitError = ref('')
const gitDraft = ref<ParsedPartnerDraft | null>(null)

function applyTemplate(tpl: PartnerTemplateSpec): void {
  form.name = t(tpl.nameKey)
  form.tagline = t(tpl.taglineKey)
  form.tagsText = tpl.tags.join(', ')
  form.avatar = tpl.avatar
  form.persona_document = tpl.personaDocument
  form.autonomy_enabled = tpl.autonomyEnabled
  submitError.value = ''
  activeTab.value = 'blank'
}

function awakenFromPet(slug: string, displayName: string): void {
  form.name = displayName
  form.tagline = t('partnerAcquire.awakenPetTagline', { name: displayName })
  form.avatar = slug
  form.persona_document = `# ${displayName}\n\nYou are ${displayName}, a lively autonomous partner in Tinadec Office. Speak warmly, stay concise, and help the user with daily tasks and project coordination.`
  form.autonomy_enabled = true
  submitError.value = ''
  activeTab.value = 'blank'
}

function awakenFromLive2d(model: Live2dCompanionAvatar): void {
  form.name = model.name
  form.tagline = t('partnerAcquire.awakenLive2dTagline', { name: model.name })
  form.avatar = model.id
  form.persona_document = `# ${model.name}\n\nYou are ${model.name}, an expressive Live2D autonomous partner in Tinadec Office. Respond naturally in the user's language, help coordinate work sessions, and keep updates clear.`
  form.autonomy_enabled = true
  submitError.value = ''
  activeTab.value = 'blank'
}

function applyParsedDraftToForm(draft: ParsedPartnerDraft): void {
  form.name = draft.name
  form.tagline = draft.tagline
  form.tagsText = draft.tags.join(', ')
  if (draft.avatar) form.avatar = draft.avatar
  form.persona_document = draft.persona_document
  form.autonomy_enabled = draft.autonomy_enabled
  submitError.value = ''
  activeTab.value = 'blank'
}

async function handleBundleFile(file: File | undefined | null): Promise<void> {
  if (!file) return
  importError.value = ''
  parsingFile.value = true
  try {
    importedDraft.value = await parsePartnerFile(file)
  } catch (error) {
    importedDraft.value = null
    importError.value = error instanceof Error ? error.message : String(error)
  } finally {
    parsingFile.value = false
  }
}

function onBundleInputChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  void handleBundleFile(file)
}

function onBundleDrop(event: DragEvent): void {
  dragOver.value = false
  const file = event.dataTransfer?.files?.[0]
  void handleBundleFile(file)
}

async function handleFetchGit(): Promise<void> {
  if (!gitUrl.value.trim() || fetchingGit.value) return
  gitError.value = ''
  fetchingGit.value = true
  try {
    gitDraft.value = await fetchPartnerFromGitRepo(gitUrl.value)
  } catch (error) {
    gitDraft.value = null
    gitError.value = error instanceof Error ? error.message : String(error)
  } finally {
    fetchingGit.value = false
  }
}

async function createPartnerFromInput(input: CompanionCreateInput): Promise<void> {
  if (creating.value) return
  const trimmedName = (input.name ?? '').trim()
  if (!trimmedName) return
  creating.value = true
  submitError.value = ''
  try {
    let created: CompanionDetail
    if (canAccessBackend.value) {
      created = await companionApi.createCompanion({
        ...input,
        name: trimmedName,
        role: 'autonomous',
      })
    } else {
      const now = new Date().toISOString()
      created = {
        id: `bot-${Date.now()}`,
        name: trimmedName,
        tagline: input.tagline ?? null,
        avatar: input.avatar ?? null,
        persona_document: input.persona_document ?? null,
        role: 'autonomous',
        status: 'active',
        autonomy_paused: !(input.autonomy?.enabled ?? true),
        current_activity: 'idle',
        revision: 1,
        created_at: now,
        updated_at: now,
      } as unknown as CompanionDetail
    }
    emit('created', created)
  } catch (error) {
    submitError.value = error instanceof Error ? error.message : String(error)
  } finally {
    creating.value = false
  }
}

async function handleSubmitBlank(): Promise<void> {
  const tags = form.tagsText
    .split(/[,，]+/)
    .map((item) => item.trim())
    .filter(Boolean)
  const tagline = form.tagline.trim() || (tags.length > 0 ? tags.map((tag) => `#${tag}`).join(' ') : null)
  await createPartnerFromInput({
    name: form.name.trim(),
    tagline,
    avatar: form.avatar.trim() || null,
    model: form.model || null,
    persona_document: form.persona_document.trim() || null,
    autonomy: {
      enabled: form.autonomy_enabled,
      paused: !form.autonomy_enabled,
    },
  })
}

async function handleAdoptDraft(draft: ParsedPartnerDraft): Promise<void> {
  const tagline = draft.tagline.trim()
    || (draft.tags.length > 0 ? draft.tags.map((tag) => `#${tag}`).join(' ') : null)
  await createPartnerFromInput({
    name: draft.name,
    tagline,
    avatar: draft.avatar || null,
    persona_document: draft.persona_document || null,
    autonomy: {
      enabled: draft.autonomy_enabled,
      paused: !draft.autonomy_enabled,
    },
  })
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}
</script>

<template>
  <div
    class="acquire-overlay"
    role="dialog"
    aria-modal="true"
    :aria-label="t('partnerAcquire.modalTitle')"
    data-testid="partner-acquire-modal"
    @click.self="emit('close')"
  >
    <div class="acquire-sheet">
      <!-- Header -->
      <header class="acquire-head">
        <div class="acquire-head-title-wrap">
          <h2 class="acquire-title">{{ t('partnerAcquire.modalTitle') }}</h2>
          <p class="acquire-sub">{{ t('partnerAcquire.modalSubtitle') }}</p>
        </div>
        <button
          type="button"
          class="acquire-close-btn"
          :aria-label="t('common.close')"
          data-testid="partner-acquire-close"
          @click="emit('close')"
        >
          <X :size="15" />
        </button>
      </header>

      <!-- 4 Acquisition Path Tabs -->
      <nav class="acquire-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          class="acquire-tab"
          :class="{ 'is-active': activeTab === 'blank' }"
          :aria-selected="activeTab === 'blank'"
          data-testid="partner-acquire-tab-blank"
          @click="activeTab = 'blank'"
        >
          <UserPlus :size="13" />
          <span>{{ t('partnerAcquire.tabBlank') }}</span>
        </button>

        <button
          type="button"
          role="tab"
          class="acquire-tab"
          :class="{ 'is-active': activeTab === 'templates' }"
          :aria-selected="activeTab === 'templates'"
          data-testid="partner-acquire-tab-templates"
          @click="activeTab = 'templates'"
        >
          <Sparkles :size="13" />
          <span>{{ t('partnerAcquire.tabTemplates') }}</span>
        </button>

        <button
          type="button"
          role="tab"
          class="acquire-tab"
          :class="{ 'is-active': activeTab === 'import' }"
          :aria-selected="activeTab === 'import'"
          data-testid="partner-acquire-tab-import"
          @click="activeTab = 'import'"
        >
          <FileArchive :size="13" />
          <span>{{ t('partnerAcquire.tabImport') }}</span>
        </button>

        <button
          type="button"
          role="tab"
          class="acquire-tab"
          :class="{ 'is-active': activeTab === 'git' }"
          :aria-selected="activeTab === 'git'"
          data-testid="partner-acquire-tab-git"
          @click="activeTab = 'git'"
        >
          <GitBranch :size="13" />
          <span>{{ t('partnerAcquire.tabGit') }}</span>
        </button>
      </nav>

      <!-- Body -->
      <div class="acquire-body">
        <!-- PATH 1: Start Blank (Minimal DS Bot / Grok flow) -->
        <form
          v-if="activeTab === 'blank'"
          class="acquire-form"
          data-testid="partner-acquire-panel-blank"
          @submit.prevent="handleSubmitBlank"
        >
          <div class="acquire-field">
            <span class="acquire-label">{{ t('partnerAcquire.avatarLabel') }}</span>
            <CompanionAvatarPicker
              v-model="form.avatar"
              :companion-name="form.name"
              :live2d-avatars="live2dAvatars"
              scope="acquire"
              :compact="true"
              @live2d-imported="emit('live2d-imported', $event)"
              @open-library="emit('open-library', $event)"
            />
          </div>

          <div class="acquire-grid-2">
            <label class="acquire-field">
              <span class="acquire-label">
                {{ t('partnerAcquire.nameLabel') }}
                <em class="acquire-req">*</em>
              </span>
              <input
                v-model="form.name"
                type="text"
                maxlength="60"
                class="acquire-input"
                :placeholder="t('partnerAcquire.namePlaceholder')"
                data-testid="partner-acquire-name-input"
                required
              />
            </label>

            <label class="acquire-field">
              <span class="acquire-label">
                {{ t('partnerAcquire.tagsLabel') }}
                <span class="acquire-opt">({{ t('partnerAcquire.optional') }})</span>
              </span>
              <input
                v-model="form.tagsText"
                type="text"
                maxlength="80"
                class="acquire-input"
                :placeholder="t('partnerAcquire.tagsPlaceholder')"
              />
            </label>
          </div>

          <label class="acquire-field">
            <span class="acquire-label">
              {{ t('partnerAcquire.taglineLabel') }}
              <span class="acquire-opt">({{ t('partnerAcquire.optional') }})</span>
            </span>
            <input
              v-model="form.tagline"
              type="text"
              maxlength="140"
              class="acquire-input"
              :placeholder="t('partnerAcquire.taglinePlaceholder')"
              data-testid="partner-acquire-tagline-input"
            />
          </label>

          <!-- Collapsed Advanced Settings (Host-Default Model Inheritance) -->
          <div class="acquire-advanced-wrap">
            <button
              type="button"
              class="acquire-advanced-toggle"
              :aria-expanded="advancedOpen"
              data-testid="partner-acquire-advanced-toggle"
              @click="advancedOpen = !advancedOpen"
            >
              <component :is="advancedOpen ? ChevronDown : ChevronRight" :size="13" />
              <span>{{ t('partnerAcquire.advancedSettings') }}</span>
              <span class="acquire-advanced-hint">{{ t('partnerAcquire.advancedHint') }}</span>
            </button>

            <div v-if="advancedOpen" class="acquire-advanced-body" data-testid="partner-acquire-advanced-body">
              <label class="acquire-field">
                <span class="acquire-label">{{ t('partnerAcquire.modelLabel') }}</span>
                <select v-model="form.model" class="acquire-input" data-testid="partner-acquire-model-select">
                  <option value="">{{ t('partnerAcquire.modelHostDefault') }}</option>
                  <option v-for="opt in modelOptions" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </option>
                </select>
              </label>

              <label class="acquire-field">
                <span class="acquire-label">{{ t('partnerAcquire.personaLabel') }}</span>
                <textarea
                  v-model="form.persona_document"
                  rows="4"
                  class="acquire-textarea"
                  :placeholder="t('partnerAcquire.personaPlaceholder')"
                  data-testid="partner-acquire-persona-input"
                />
              </label>

              <button
                type="button"
                role="switch"
                :aria-checked="form.autonomy_enabled"
                class="acquire-switch-row"
                @click="form.autonomy_enabled = !form.autonomy_enabled"
              >
                <span class="acquire-switch-copy">
                  <span class="acquire-switch-title">{{ t('partnerAcquire.autonomyLabel') }}</span>
                  <span class="acquire-switch-sub">{{ t('partnerAcquire.autonomyHint') }}</span>
                </span>
                <span class="acquire-switch" :class="{ 'is-on': form.autonomy_enabled }">
                  <span class="acquire-switch-thumb" />
                </span>
              </button>
            </div>
          </div>

          <p v-if="submitError" class="acquire-error" role="alert">{{ submitError }}</p>

          <footer class="acquire-foot">
            <button type="button" class="acquire-btn" @click="emit('close')">
              {{ t('common.cancel') }}
            </button>
            <button
              type="submit"
              class="acquire-btn is-primary"
              :disabled="!form.name.trim() || creating"
              data-testid="partner-acquire-submit"
            >
              <Loader2 v-if="creating" :size="13" class="animate-spin" />
              <span>{{ t('partnerAcquire.createConfirm') }}</span>
            </button>
          </footer>
        </form>

        <!-- PATH 2: Curated Templates & Awaken from Real Downloaded Pets / Live2D -->
        <div v-else-if="activeTab === 'templates'" class="acquire-templates-panel" data-testid="partner-acquire-panel-templates">
          <section class="acquire-section">
            <div class="acquire-section-head">
              <span class="acquire-section-title">{{ t('partnerAcquire.curatedTemplatesTitle') }}</span>
              <span class="acquire-section-sub">{{ t('partnerAcquire.curatedTemplatesSub') }}</span>
            </div>

            <div class="acquire-template-grid">
              <button
                v-for="tpl in CURATED_PARTNER_TEMPLATES"
                :key="tpl.id"
                type="button"
                class="acquire-template-card"
                :data-testid="`partner-template-${tpl.id}`"
                @click="applyTemplate(tpl)"
              >
                <div class="acquire-template-top">
                  <CompanionAvatar :avatar="tpl.avatar" :name="t(tpl.nameKey)" :size="36" rounded="rounded" />
                  <div class="acquire-template-meta">
                    <span class="acquire-template-name">{{ t(tpl.nameKey) }}</span>
                    <span class="acquire-template-badge">{{ t(tpl.badgeKey) }}</span>
                  </div>
                </div>
                <p class="acquire-template-desc">{{ t(tpl.taglineKey) }}</p>
              </button>
            </div>
          </section>

          <section class="acquire-section">
            <div class="acquire-section-head acquire-section-head--row">
              <div>
                <span class="acquire-section-title">{{ t('partnerAcquire.awakenOwnedTitle') }}</span>
                <span class="acquire-section-sub">{{ t('partnerAcquire.awakenOwnedSub') }}</span>
              </div>
              <button
                type="button"
                class="acquire-inline-link"
                @click="emit('open-library', 'all')"
              >
                <Library :size="12" />
                <span>{{ t('partnerAcquire.openAssetLibrary') }}</span>
              </button>
            </div>

            <div v-if="live2dAvatars.length > 0 || downloadedPets.length > 0" class="acquire-awaken-grid">
              <button
                v-for="model in live2dAvatars"
                :key="`l2d-${model.id}`"
                type="button"
                class="acquire-awaken-tile"
                :data-testid="`partner-awaken-live2d-${model.id}`"
                @click="awakenFromLive2d(model)"
              >
                <CompanionAvatar
                  :avatar="model.id"
                  :name="model.name"
                  :live2d-ids="live2dIds"
                  :size="34"
                  rounded="rounded"
                />
                <span class="acquire-awaken-name">{{ model.name }}</span>
                <span class="acquire-awaken-kind">Live2D</span>
              </button>

              <button
                v-for="pet in downloadedPets.slice(0, 12)"
                :key="`pet-${pet.slug}`"
                type="button"
                class="acquire-awaken-tile"
                :data-testid="`partner-awaken-pet-${pet.slug}`"
                @click="awakenFromPet(pet.slug, pet.displayName || pet.slug)"
              >
                <AgentPetAvatar :pet-slug="pet.slug" :size="34" :alt="pet.displayName" />
                <span class="acquire-awaken-name">{{ pet.displayName }}</span>
                <span class="acquire-awaken-kind">{{ t('partnerAcquire.avatarTabPets') }}</span>
              </button>
            </div>

            <div v-else class="acquire-empty-box">
              <p class="acquire-empty-text">{{ t('partnerAcquire.awakenEmptyHint') }}</p>
            </div>
          </section>
        </div>

        <!-- PATH 3: Import Partner File / Bundle (.json, .md, .zip) -->
        <div v-else-if="activeTab === 'import'" class="acquire-import-panel" data-testid="partner-acquire-panel-import">
          <div class="acquire-trust-notice">
            <AlertTriangle :size="14" class="acquire-trust-icon" />
            <div class="acquire-trust-copy">
              <strong>{{ t('partnerAcquire.trustNoticeTitle') }}</strong>
              <span>{{ t('partnerAcquire.trustNoticeBody') }}</span>
            </div>
          </div>

          <input
            ref="bundleInputRef"
            type="file"
            accept=".json,.md,.txt,.zip,application/json,application/zip,text/markdown"
            class="acquire-hidden-input"
            data-testid="partner-import-file-input"
            @change="onBundleInputChange"
          />

          <button
            type="button"
            class="acquire-dropzone"
            :class="{ 'is-drag': dragOver }"
            data-testid="partner-import-dropzone"
            @click="bundleInputRef?.click()"
            @dragover.prevent="dragOver = true"
            @dragleave.prevent="dragOver = false"
            @drop.prevent="onBundleDrop"
          >
            <Loader2 v-if="parsingFile" :size="20" class="animate-spin" />
            <Upload v-else :size="20" />
            <span class="acquire-drop-title">{{ t('partnerAcquire.importDropTitle') }}</span>
            <span class="acquire-drop-sub">{{ t('partnerAcquire.importDropSub') }}</span>
          </button>

          <p v-if="importError" class="acquire-error" role="alert">{{ importError }}</p>

          <div v-if="importedDraft" class="acquire-preview-card" data-testid="partner-import-preview">
            <div class="acquire-preview-head">
              <CompanionAvatar
                :avatar="importedDraft.avatar || null"
                :name="importedDraft.name"
                :live2d-ids="live2dIds"
                :size="40"
                rounded="rounded"
              />
              <div class="acquire-preview-meta">
                <div class="acquire-preview-name">{{ importedDraft.name }}</div>
                <div class="acquire-preview-sub">
                  {{ importedDraft.tagline || t('partnerAcquire.noTagline') }}
                </div>
              </div>
              <span class="acquire-preview-pill">
                {{ byteLength(importedDraft.persona_document) }} B
              </span>
            </div>
            <div class="acquire-preview-files">
              {{ t('partnerAcquire.detectedFiles') }}: {{ importedDraft.detectedFiles.join(', ') }}
            </div>
            <p v-if="submitError" class="acquire-error" role="alert">{{ submitError }}</p>
            <div class="acquire-preview-actions">
              <button
                type="button"
                class="acquire-btn"
                @click="applyParsedDraftToForm(importedDraft)"
              >
                {{ t('partnerAcquire.customizeBeforeCreate') }}
              </button>
              <button
                type="button"
                class="acquire-btn is-primary"
                :disabled="creating"
                data-testid="partner-import-confirm"
                @click="handleAdoptDraft(importedDraft)"
              >
                <Loader2 v-if="creating" :size="13" class="animate-spin" />
                <span>{{ t('partnerAcquire.importConfirm') }}</span>
              </button>
            </div>
          </div>
        </div>

        <!-- PATH 4: Import from Git Repository -->
        <div v-else class="acquire-import-panel" data-testid="partner-acquire-panel-git">
          <div class="acquire-trust-notice">
            <AlertTriangle :size="14" class="acquire-trust-icon" />
            <div class="acquire-trust-copy">
              <strong>{{ t('partnerAcquire.trustNoticeTitle') }}</strong>
              <span>{{ t('partnerAcquire.trustNoticeBody') }}</span>
            </div>
          </div>

          <form class="acquire-git-row" @submit.prevent="handleFetchGit">
            <input
              v-model="gitUrl"
              type="text"
              class="acquire-input acquire-git-input"
              :placeholder="t('partnerAcquire.gitUrlPlaceholder')"
              data-testid="partner-git-url-input"
            />
            <button
              type="submit"
              class="acquire-btn is-primary"
              :disabled="!gitUrl.trim() || fetchingGit"
              data-testid="partner-git-fetch-btn"
            >
              <Loader2 v-if="fetchingGit" :size="13" class="animate-spin" />
              <span>{{ t('partnerAcquire.gitFetchBtn') }}</span>
            </button>
          </form>
          <p class="acquire-git-hint">{{ t('partnerAcquire.gitUrlHint') }}</p>

          <p v-if="gitError" class="acquire-error" role="alert">{{ gitError }}</p>

          <div v-if="gitDraft" class="acquire-preview-card" data-testid="partner-git-preview">
            <div class="acquire-preview-head">
              <CompanionAvatar
                :avatar="gitDraft.avatar || null"
                :name="gitDraft.name"
                :live2d-ids="live2dIds"
                :size="40"
                rounded="rounded"
              />
              <div class="acquire-preview-meta">
                <div class="acquire-preview-name">{{ gitDraft.name }}</div>
                <div class="acquire-preview-sub">
                  {{ gitDraft.tagline || t('partnerAcquire.noTagline') }}
                </div>
              </div>
              <span class="acquire-preview-pill">
                {{ byteLength(gitDraft.persona_document) }} B
              </span>
            </div>
            <div class="acquire-preview-files">
              {{ gitDraft.sourceLabel }} · {{ gitDraft.detectedFiles.join(', ') }}
            </div>
            <p v-if="submitError" class="acquire-error" role="alert">{{ submitError }}</p>
            <div class="acquire-preview-actions">
              <button
                type="button"
                class="acquire-btn"
                @click="applyParsedDraftToForm(gitDraft)"
              >
                {{ t('partnerAcquire.customizeBeforeCreate') }}
              </button>
              <button
                type="button"
                class="acquire-btn is-primary"
                :disabled="creating"
                data-testid="partner-git-confirm"
                @click="handleAdoptDraft(gitDraft)"
              >
                <Loader2 v-if="creating" :size="13" class="animate-spin" />
                <span>{{ t('partnerAcquire.importConfirm') }}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.acquire-overlay {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(4px);
}

.acquire-sheet {
  display: flex;
  flex-direction: column;
  width: min(620px, 100%);
  max-height: min(86vh, 740px);
  border-radius: 16px;
  border: 1px solid var(--material-floating-border, var(--border-primary));
  background: var(--material-floating-bg, var(--bg-overlay, var(--bg-secondary)));
  backdrop-filter: var(--material-floating-filter, none);
  -webkit-backdrop-filter: var(--material-floating-filter, none);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.28);
  overflow: hidden;
}

.acquire-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 20px 12px;
}

.acquire-head-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.acquire-title {
  margin: 0;
  font-size: 15.5px;
  font-weight: 600;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.acquire-sub {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.acquire-close-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  border: 0;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.acquire-close-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.acquire-tabs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  margin: 0 20px 12px;
  padding: 3px;
  border-radius: 10px;
  border: 1px solid var(--border-primary);
  background: var(--bg-tertiary);
}

.acquire-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 6px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease;
}

.acquire-tab:hover {
  color: var(--text-primary);
}

.acquire-tab.is-active {
  background: rgba(255, 255, 255, 0.11);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
}

:global(:root[data-theme="light"]) .acquire-tab.is-active {
  background: var(--bg-primary);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}

.acquire-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 4px 20px 18px;
}

.acquire-form,
.acquire-templates-panel,
.acquire-import-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.acquire-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.acquire-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.acquire-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
}

.acquire-req {
  font-style: normal;
  color: var(--accent-danger, #dc2626);
  margin-left: 2px;
}

.acquire-opt {
  font-weight: 400;
  color: var(--text-muted);
  margin-left: 3px;
}

.acquire-input,
.acquire-textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid var(--border-primary);
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 12.5px;
  font-family: inherit;
  outline: none;
  transition: border-color 120ms ease;
}

.acquire-input:focus,
.acquire-textarea:focus {
  border-color: var(--text-primary);
}

.acquire-textarea {
  resize: vertical;
  min-height: 76px;
  line-height: 1.5;
}

.acquire-advanced-wrap {
  border-radius: 10px;
  border: 1px solid var(--border-primary);
  background: var(--bg-tertiary);
  overflow: hidden;
}

.acquire-advanced-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 8px 11px;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  text-align: left;
}

.acquire-advanced-toggle:hover {
  color: var(--text-primary);
}

.acquire-advanced-hint {
  margin-left: auto;
  font-size: 11px;
  font-weight: 400;
  color: var(--text-muted);
}

.acquire-advanced-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 2px 11px 12px;
}

.acquire-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 4px 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  text-align: left;
}

.acquire-switch-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.acquire-switch-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
}

.acquire-switch-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.acquire-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 30px;
  height: 17px;
  border-radius: 999px;
  background: var(--border-primary);
  flex-shrink: 0;
  transition: background-color 140ms ease;
}

.acquire-switch.is-on {
  background: var(--text-primary);
}

.acquire-switch-thumb {
  width: 13px;
  height: 13px;
  border-radius: 999px;
  background: var(--bg-primary);
  transform: translateX(2px);
  transition: transform 140ms ease;
}

.acquire-switch.is-on .acquire-switch-thumb {
  transform: translateX(15px);
}

.acquire-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
}

.acquire-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 14px;
  border-radius: 9px;
  border: 1px solid var(--border-primary);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.acquire-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.acquire-btn.is-primary {
  border-color: var(--text-primary);
  background: var(--text-primary);
  color: var(--bg-primary);
}

.acquire-btn.is-primary:hover:not(:disabled) {
  opacity: 0.9;
}

.acquire-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.acquire-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.acquire-section-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.acquire-section-head--row {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
}

.acquire-section-title {
  display: block;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.acquire-section-sub {
  display: block;
  font-size: 11px;
  color: var(--text-muted);
}

.acquire-inline-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: 7px;
  border: 1px solid var(--border-primary);
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.acquire-inline-link:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.acquire-template-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.acquire-template-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid var(--border-default, var(--border-primary));
  background: var(--bg-tertiary, var(--bg-primary));
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.acquire-template-card:hover {
  border-color: var(--text-primary);
  background: var(--bg-hover);
}

.acquire-template-top {
  display: flex;
  align-items: center;
  gap: 10px;
}

.acquire-template-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.acquire-template-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.acquire-template-badge {
  font-size: 10.5px;
  color: var(--text-muted);
}

.acquire-template-desc {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-secondary);
}

.acquire-awaken-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(92px, 1fr));
  gap: 7px;
}

.acquire-awaken-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 9px 6px;
  border-radius: 10px;
  border: 1px solid var(--border-default, var(--border-primary));
  background: var(--bg-tertiary, var(--bg-primary));
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.acquire-awaken-tile:hover {
  border-color: var(--text-primary);
  background: var(--bg-hover);
}

.acquire-awaken-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-primary);
}

.acquire-awaken-kind {
  font-size: 10px;
  color: var(--text-muted);
}

.acquire-empty-box {
  padding: 18px 14px;
  border-radius: 10px;
  border: 1px dashed var(--border-primary);
  text-align: center;
}

.acquire-empty-text {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.acquire-trust-notice {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(217, 119, 6, 0.32);
  background: rgba(217, 119, 6, 0.08);
  color: var(--text-secondary);
  font-size: 11.5px;
  line-height: 1.45;
}

.acquire-trust-icon {
  color: #d97706;
  flex-shrink: 0;
  margin-top: 1px;
}

.acquire-trust-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.acquire-trust-copy strong {
  color: var(--text-primary);
  font-size: 12px;
}

.acquire-hidden-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.acquire-dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 28px 16px;
  border-radius: 12px;
  border: 1.5px dashed var(--border-primary);
  background: var(--bg-primary);
  color: var(--text-secondary);
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.acquire-dropzone:hover,
.acquire-dropzone.is-drag {
  border-color: var(--text-primary);
  background: var(--bg-hover);
  color: var(--text-primary);
}

.acquire-drop-title {
  font-size: 13px;
  font-weight: 500;
}

.acquire-drop-sub {
  font-size: 11.5px;
  color: var(--text-muted);
}

.acquire-git-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.acquire-git-input {
  flex: 1 1 auto;
}

.acquire-git-hint {
  margin: -4px 0 0;
  font-size: 11px;
  color: var(--text-muted);
}

.acquire-preview-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px 14px;
  border-radius: 12px;
  border: 1px solid var(--border-primary);
  background: var(--bg-primary);
}

.acquire-preview-head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.acquire-preview-meta {
  flex: 1 1 auto;
  min-width: 0;
}

.acquire-preview-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.acquire-preview-sub {
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.acquire-preview-pill {
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--border-primary);
  font-size: 10.5px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.acquire-preview-files {
  font-size: 11px;
  color: var(--text-muted);
}

.acquire-preview-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.acquire-error {
  margin: 0;
  font-size: 12px;
  color: var(--accent-danger, #dc2626);
}
</style>
