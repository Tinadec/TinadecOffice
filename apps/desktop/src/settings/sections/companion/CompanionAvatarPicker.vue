<script setup lang="ts">
/**
 * Equal-citizen 4-mode Companion Avatar Picker shared by Partner Desk, PartnerAcquireModal,
 * CompanionEditor, and CompanionProfileStudio.
 *
 * Four first-class tabs (no "Legacy" second-class grouping):
 * - `pets`: Real locally downloaded animated pixel pets + in-place Petdex library shortcut
 * - `live2d`: Real imported Live2D models + in-place folder import + Cubism Core SDK status/import
 * - `photo`: Custom uploaded portrait image (`img:<id>`) with instant local preview
 * - `vector`: 20 built-in vector silhouettes × 13 inks + DS-Bot-style Shuffle button
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  CheckCircle2,
  FolderOpen,
  ImagePlus,
  Library,
  RotateCcw,
  Shuffle,
  Sparkles,
  Upload,
} from '@lucide/vue'
import { UiButton } from '@/components/ui'
import CompanionAvatar from '@/components/companion/CompanionAvatar.vue'
import {
  COMPANION_CHARACTER_LIST,
  COMPANION_INK_LIST,
  defaultVectorLook,
  encodeVectorAvatar,
  inkSwatchBackground,
  parseCustomImageAvatarId,
  parseVectorAvatar,
  resolveDirectOrStoredImageUrl,
  type CompanionCharacterId,
  type CompanionInkId,
} from '@/components/companion/avatarCatalog'
import AgentPetAvatar from '@/components/pets/AgentPetAvatar.vue'
import { useAgentAvatars } from '@/composables/useAgentAvatars'
import { toErrorState } from '@/composables/useErrorState'
import { companionApi, type CompanionAvatar as Live2dCompanionAvatar } from '@/lib/companionApi'
import { hasServerDirectoryPicker, pickCompanionAvatarDirectory } from '@/lib/hostConnection'
import { avatarKindOf, hasCubismCoreGlobal } from '@/pets/avatarKind'
import { importLive2dSdkFiles, live2dSdkState } from '@/pets/live2dRuntimeLoader'

const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

export type AvatarPickerTab = 'pets' | 'live2d' | 'photo' | 'vector'

const props = withDefaults(defineProps<{
  modelValue: string
  companionId?: string | null
  companionName?: string | null
  live2dAvatars?: readonly Live2dCompanionAvatar[]
  /** Prefix for radio group names / data-testids so Editor and Drawer don't collide if both mount. */
  scope?: string
  /** Optional initial tab override (defaults to matching current modelValue or 'vector'). */
  initialTab?: AvatarPickerTab | null
  /** Compact mode trims outer chrome for tight sidebars or modals. */
  compact?: boolean
}>(), {
  companionId: null,
  companionName: null,
  live2dAvatars: () => [],
  scope: 'companion',
  initialTab: null,
  compact: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'live2d-imported': [avatar: Live2dCompanionAvatar]
  'open-library': [filter: 'all' | 'sprite' | 'live2d']
}>()

const { t } = useI18n()
const { pool: avatarPool } = useAgentAvatars()
const sdkReady = computed(() => hasCubismCoreGlobal() || live2dSdkState.value.ready)

const fileInputRef = ref<HTMLInputElement | null>(null)
const sdkFileInputRef = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
const uploadError = ref('')
const importNotice = ref('')
const importingLive2d = ref(false)
const importingSdk = ref(false)
const localPreviewUrl = ref<string | null>(null)
const sessionUploadedImageIds = ref<Set<string>>(new Set())

const live2dIds = computed(() => props.live2dAvatars.map((item) => item.id))

const selectedKind = computed<AvatarPickerTab>(() => {
  const val = props.modelValue.trim()
  if (!val) return 'vector'
  if (parseVectorAvatar(val)) return 'vector'
  if (resolveDirectOrStoredImageUrl(val)) return 'photo'
  if (live2dIds.value.includes(val)) return 'live2d'
  if (avatarPool.value.some((pet) => pet.slug === val)) return 'pets'
  return 'vector'
})

const pickerTab = ref<AvatarPickerTab>(props.initialTab ?? selectedKind.value)

watch(
  () => props.initialTab,
  (tab) => {
    if (tab) pickerTab.value = tab
  },
)

watch(selectedKind, (nextKind) => {
  if (nextKind === 'live2d' || nextKind === 'pets' || nextKind === 'photo') {
    pickerTab.value = nextKind
  }
})

const seed = computed(() => props.companionId?.trim() || props.companionName?.trim() || '')
const defaultLook = computed(() => defaultVectorLook(seed.value))
const parsedVector = computed(() => parseVectorAvatar(props.modelValue))
const customImageId = computed(() => parseCustomImageAvatarId(props.modelValue))
const hasCustomImage = computed(() => Boolean(resolveDirectOrStoredImageUrl(props.modelValue)))
const isPetOrLive2dSelected = computed(() => selectedKind.value === 'pets' || selectedKind.value === 'live2d')

const activeShape = computed<CompanionCharacterId>(() => parsedVector.value?.shape ?? defaultLook.value.shape)
const activeInk = computed<string>(() => parsedVector.value?.color ?? defaultLook.value.color)

watch(
  () => props.modelValue,
  (next) => {
    if (!resolveDirectOrStoredImageUrl(next)) {
      localPreviewUrl.value = null
    }
  },
)

function selectShape(shape: CompanionCharacterId): void {
  uploadError.value = ''
  importNotice.value = ''
  localPreviewUrl.value = null
  emit('update:modelValue', encodeVectorAvatar(shape, activeInk.value))
}

function selectInk(ink: CompanionInkId): void {
  uploadError.value = ''
  importNotice.value = ''
  localPreviewUrl.value = null
  emit('update:modelValue', encodeVectorAvatar(activeShape.value, ink))
}

function shuffleVector(): void {
  uploadError.value = ''
  importNotice.value = ''
  localPreviewUrl.value = null
  const shapes = COMPANION_CHARACTER_LIST
  const inks = COMPANION_INK_LIST
  let nextShape = shapes[Math.floor(Math.random() * shapes.length)]?.id ?? activeShape.value
  let nextInk = inks[Math.floor(Math.random() * inks.length)]?.id ?? (activeInk.value as CompanionInkId)
  if (shapes.length > 1 && nextShape === activeShape.value) {
    const idx = shapes.findIndex((s) => s.id === activeShape.value)
    nextShape = shapes[(idx + 1) % shapes.length]!.id
  }
  if (inks.length > 1 && nextInk === activeInk.value) {
    const idx = inks.findIndex((i) => i.id === activeInk.value)
    nextInk = inks[(idx + 1) % inks.length]!.id
  }
  pickerTab.value = 'vector'
  emit('update:modelValue', encodeVectorAvatar(nextShape, nextInk))
}

function resetToDefault(): void {
  uploadError.value = ''
  importNotice.value = ''
  localPreviewUrl.value = null
  emit('update:modelValue', '')
}

async function switchBackToVector(): Promise<void> {
  const currentId = customImageId.value
  uploadError.value = ''
  importNotice.value = ''
  localPreviewUrl.value = null
  pickerTab.value = 'vector'
  emit('update:modelValue', encodeVectorAvatar(defaultLook.value.shape, defaultLook.value.color))
  if (currentId && sessionUploadedImageIds.value.has(currentId)) {
    sessionUploadedImageIds.value.delete(currentId)
    try {
      await companionApi.deleteCompanionAvatarImage(currentId)
    } catch {
      // Best-effort cleanup; selection already switched back cleanly.
    }
  }
}

function triggerFilePick(): void {
  uploadError.value = ''
  importNotice.value = ''
  fileInputRef.value?.click()
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('Failed to read image file.'))
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image file.'))
    reader.readAsDataURL(file)
  })
}

async function onFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return

  uploadError.value = ''
  importNotice.value = ''
  if (file.type && !ALLOWED_MIME_TYPES.has(file.type.toLowerCase())) {
    uploadError.value = t('settings.companions.avatarUploadInvalidType')
    return
  }
  if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
    uploadError.value = t('settings.companions.avatarUploadTooLarge')
    return
  }

  uploading.value = true
  try {
    const dataUrl = await readFileAsDataUrl(file)
    const uploaded = await companionApi.uploadCompanionAvatarImage({
      file_name: file.name,
      content_type: file.type || undefined,
      content_base64: dataUrl,
    })
    sessionUploadedImageIds.value.add(uploaded.id)
    localPreviewUrl.value = dataUrl
    pickerTab.value = 'photo'
    emit('update:modelValue', uploaded.avatar_value)
  } catch (error) {
    uploadError.value = toErrorState(error, t('settings.companions.avatarUploadFailed')).message
  } finally {
    uploading.value = false
  }
}

function selectAsset(value: string): void {
  uploadError.value = ''
  importNotice.value = ''
  localPreviewUrl.value = null
  emit('update:modelValue', value)
}

function canPickLive2dDirectoryNow(): boolean {
  if (hasServerDirectoryPicker()) return true
  if (typeof window === 'undefined') return false
  const bridge = window.tinadec as (typeof window.tinadec & { isPreviewShim?: boolean }) | undefined
  return Boolean(bridge && !bridge.isPreviewShim && typeof bridge.selectCompanionAvatarDirectory === 'function')
}

async function handleImportLive2dFolder(): Promise<void> {
  if (importingLive2d.value) return
  uploadError.value = ''
  importNotice.value = ''
  if (!canPickLive2dDirectoryNow()) {
    uploadError.value = t('settings.companions.live2d.hostUnavailable')
    return
  }
  importingLive2d.value = true
  try {
    const path = await pickCompanionAvatarDirectory(t('settings.companions.live2d.importPickTitle'))
    if (!path) return
    const imported = await companionApi.importCompanionAvatar({ path })
    importNotice.value = imported.name
    emit('live2d-imported', imported)
    emit('update:modelValue', imported.id)
  } catch (error) {
    uploadError.value = toErrorState(error, t('settings.companions.live2d.importFailed')).message
  } finally {
    importingLive2d.value = false
  }
}

function openSdkFilePicker(): void {
  uploadError.value = ''
  importNotice.value = ''
  sdkFileInputRef.value?.click()
}

async function onSdkFilesSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length === 0) return

  const jsFile = files.find((file) => /\.m?js$/i.test(file.name)) ?? null
  const wasmFile = files.find((file) => /\.wasm$/i.test(file.name)) ?? null
  if (!jsFile) {
    uploadError.value = t('settings.companions.live2d.sdkImportFailed')
    return
  }

  importingSdk.value = true
  uploadError.value = ''
  try {
    await importLive2dSdkFiles({ jsFile, wasmFile })
    importNotice.value = t('settings.companions.live2d.sdkImportSuccess')
  } catch (error) {
    uploadError.value = toErrorState(error, t('settings.companions.live2d.sdkImportFailed')).message
  } finally {
    importingSdk.value = false
  }
}

const isLive2dSelected = computed(
  () => avatarKindOf(props.modelValue, live2dIds.value) === 'live2d',
)
</script>

<template>
  <div
    class="companion-avatar-picker"
    :class="{ 'is-compact': compact }"
    :data-testid="`${scope}-avatar-picker`"
  >
    <div class="avatar-picker-preview-row">
      <div class="avatar-picker-preview-stage">
        <CompanionAvatar
          :companion-id="companionId"
          :name="companionName"
          :avatar="modelValue"
          :image-src="localPreviewUrl"
          :live2d-ids="live2dIds"
          :size="compact ? 42 : 48"
          :animated="true"
          :alt="companionName || t('settings.companions.avatar')"
        />
      </div>

      <div class="avatar-picker-actions">
        <input
          ref="fileInputRef"
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          class="avatar-picker-file-input"
          :data-testid="`${scope}-avatar-file-input`"
          @change="onFileSelected"
        />
        <input
          ref="sdkFileInputRef"
          type="file"
          accept=".js,.mjs,.wasm"
          multiple
          class="avatar-picker-file-input"
          :data-testid="`${scope}-avatar-sdk-input`"
          @change="onSdkFilesSelected"
        />

        <UiButton
          type="button"
          variant="outline"
          size="sm"
          :disabled="uploading"
          :data-testid="`${scope}-avatar-shuffle-btn`"
          @click="shuffleVector"
        >
          <Shuffle :size="13" aria-hidden="true" />
          <span>{{ t('partnerAcquire.shuffleAvatar') }}</span>
        </UiButton>

        <UiButton
          type="button"
          variant="outline"
          size="sm"
          :disabled="uploading"
          :data-testid="`${scope}-avatar-upload-btn`"
          @click="triggerFilePick"
        >
          <ImagePlus :size="13" aria-hidden="true" />
          <span>{{ uploading ? t('settings.companions.avatarUploading') : t('settings.companions.avatarUpload') }}</span>
        </UiButton>

        <UiButton
          v-if="hasCustomImage"
          type="button"
          variant="ghost"
          size="sm"
          :disabled="uploading"
          :data-testid="`${scope}-avatar-use-vector-btn`"
          @click="switchBackToVector"
        >
          <Sparkles :size="13" aria-hidden="true" />
          <span>{{ t('settings.companions.avatarRemoveImage') }}</span>
        </UiButton>

        <UiButton
          v-if="modelValue.trim() !== ''"
          type="button"
          variant="ghost"
          size="sm"
          :disabled="uploading"
          :data-testid="`${scope}-avatar-reset-btn`"
          @click="resetToDefault"
        >
          <RotateCcw :size="13" aria-hidden="true" />
          <span>{{ t('settings.companions.avatarResetDefault') }}</span>
        </UiButton>
      </div>
    </div>

    <p v-if="uploadError" role="alert" class="avatar-picker-error" :data-testid="`${scope}-avatar-upload-error`">
      {{ uploadError }}
    </p>
    <p v-else-if="importNotice" class="avatar-picker-success">
      {{ importNotice }}
    </p>

    <!-- Equal 4-mode first-class tab bar (Pets | Live2D | Photo | Vector) -->
    <div class="avatar-picker-tabs" role="tablist">
      <button
        type="button"
        role="tab"
        class="avatar-picker-tab"
        :class="{ active: pickerTab === 'pets' }"
        :aria-selected="pickerTab === 'pets'"
        :data-testid="`${scope}-avatar-tab-pets`"
        @click="pickerTab = 'pets'"
      >
        <span>{{ t('partnerAcquire.avatarTabPets') }}</span>
        <span v-if="avatarPool.length > 0" class="avatar-tab-count">{{ avatarPool.length }}</span>
      </button>

      <button
        type="button"
        role="tab"
        class="avatar-picker-tab"
        :class="{ active: pickerTab === 'live2d' }"
        :aria-selected="pickerTab === 'live2d'"
        :data-testid="`${scope}-avatar-tab-live2d`"
        @click="pickerTab = 'live2d'"
      >
        <span>{{ t('partnerAcquire.avatarTabLive2d') }}</span>
        <span v-if="live2dAvatars.length > 0" class="avatar-tab-count">{{ live2dAvatars.length }}</span>
      </button>

      <button
        type="button"
        role="tab"
        class="avatar-picker-tab"
        :class="{ active: pickerTab === 'photo' }"
        :aria-selected="pickerTab === 'photo'"
        :data-testid="`${scope}-avatar-tab-photo`"
        @click="pickerTab = 'photo'"
      >
        <span>{{ t('partnerAcquire.avatarTabPhoto') }}</span>
      </button>

      <button
        type="button"
        role="tab"
        class="avatar-picker-tab"
        :class="{ active: pickerTab === 'vector' }"
        :aria-selected="pickerTab === 'vector'"
        :data-testid="`${scope}-avatar-tab-vector`"
        @click="pickerTab = 'vector'"
      >
        <span>{{ t('partnerAcquire.avatarTabVector') }}</span>
      </button>
    </div>

    <!-- TAB 1: Downloaded Pixel Pets -->
    <div v-if="pickerTab === 'pets'" class="avatar-picker-asset-panel" data-testid="avatar-panel-pets">
      <div v-if="avatarPool.length > 0" class="companion-avatar-choices" role="radiogroup" :aria-label="t('partnerAcquire.avatarTabPets')">
        <label
          v-for="pet in avatarPool"
          :key="pet.slug"
          class="companion-avatar-choice"
          :class="{ active: modelValue === pet.slug }"
          :data-testid="`${scope}-avatar-pet-${pet.slug}`"
        >
          <input
            type="radio"
            :value="pet.slug"
            :name="`${scope}-companion-avatar-pet`"
            :checked="modelValue === pet.slug"
            @change="selectAsset(pet.slug)"
          />
          <span class="companion-avatar-choice-face">
            <AgentPetAvatar :pet-slug="pet.slug" :size="30" :alt="pet.displayName" />
          </span>
          <span class="companion-avatar-choice-name">{{ pet.displayName }}</span>
        </label>
      </div>
      <div v-else class="avatar-picker-empty-box">
        <p class="avatar-picker-empty-text">{{ t('partnerAcquire.petsEmptyHint') }}</p>
      </div>
      <div class="avatar-picker-inline-bar">
        <button
          type="button"
          class="avatar-inline-action"
          :data-testid="`${scope}-open-pet-library`"
          @click="emit('open-library', 'sprite')"
        >
          <Library :size="12" aria-hidden="true" />
          <span>{{ t('partnerAcquire.openPetLibrary') }}</span>
        </button>
      </div>
    </div>

    <!-- TAB 2: Imported Live2D Models + In-Place Import & Cubism SDK -->
    <div v-else-if="pickerTab === 'live2d'" class="avatar-picker-asset-panel" data-testid="avatar-panel-live2d">
      <div v-if="live2dAvatars.length > 0" class="companion-avatar-choices" role="radiogroup" :aria-label="t('partnerAcquire.avatarTabLive2d')">
        <label
          v-for="model in live2dAvatars"
          :key="model.id"
          class="companion-avatar-choice"
          :class="{ active: modelValue === model.id }"
          :data-testid="`${scope}-avatar-live2d-${model.id}`"
        >
          <input
            type="radio"
            :value="model.id"
            :name="`${scope}-companion-avatar-live2d`"
            :checked="modelValue === model.id"
            @change="selectAsset(model.id)"
          />
          <span class="companion-avatar-choice-face">
            <CompanionAvatar
              :avatar="model.id"
              :name="model.name"
              :live2d-ids="live2dIds"
              :size="30"
              rounded="rounded"
            />
          </span>
          <span class="companion-avatar-choice-name">{{ model.name }}</span>
        </label>
      </div>
      <div v-else class="avatar-picker-empty-box">
        <p class="avatar-picker-empty-text">{{ t('partnerAcquire.live2dEmptyHint') }}</p>
      </div>

      <div class="avatar-picker-inline-bar">
        <button
          type="button"
          class="avatar-inline-action"
          :disabled="importingLive2d"
          :data-testid="`${scope}-import-live2d-btn`"
          @click="handleImportLive2dFolder"
        >
          <FolderOpen :size="12" aria-hidden="true" />
          <span>{{ importingLive2d ? t('common.loading') : t('partnerAcquire.importLive2dFolder') }}</span>
        </button>

        <button
          v-if="!sdkReady"
          type="button"
          class="avatar-inline-action"
          :disabled="importingSdk"
          :data-testid="`${scope}-import-sdk-btn`"
          @click="openSdkFilePicker"
        >
          <Upload :size="12" aria-hidden="true" />
          <span>{{ importingSdk ? t('common.loading') : t('partnerAcquire.importLive2dSdk') }}</span>
        </button>

        <span v-else class="avatar-sdk-ready-pill">
          <CheckCircle2 :size="11" aria-hidden="true" />
          <span>{{ t('partnerAcquire.live2dSdkReadyShort') }}</span>
        </span>
      </div>
    </div>

    <!-- TAB 3: Custom Uploaded Portrait Photo -->
    <div v-else-if="pickerTab === 'photo'" class="avatar-picker-photo-panel" data-testid="avatar-panel-photo">
      <button
        type="button"
        class="avatar-photo-dropzone"
        :disabled="uploading"
        @click="triggerFilePick"
      >
        <ImagePlus :size="18" aria-hidden="true" />
        <span class="avatar-photo-drop-title">
          {{ hasCustomImage ? t('partnerAcquire.replacePhotoTitle') : t('partnerAcquire.uploadPhotoTitle') }}
        </span>
        <span class="avatar-photo-drop-sub">{{ t('partnerAcquire.uploadPhotoSub') }}</span>
      </button>
    </div>

    <!-- TAB 4: Built-in Vector Silhouettes & Theme Inks -->
    <div v-else class="avatar-picker-vector-panel" data-testid="avatar-panel-vector">
      <div class="avatar-picker-inks" role="radiogroup" :aria-label="t('settings.companions.avatarColorLabel')">
        <button
          v-for="ink in COMPANION_INK_LIST"
          :key="ink.id"
          type="button"
          role="radio"
          class="avatar-ink-swatch"
          :class="{ active: !hasCustomImage && !isPetOrLive2dSelected && activeInk === ink.id }"
          :aria-checked="!hasCustomImage && !isPetOrLive2dSelected && activeInk === ink.id"
          :aria-label="ink.label"
          :title="ink.label"
          :data-testid="`${scope}-avatar-ink-${ink.id}`"
          :style="{ background: inkSwatchBackground(ink.id) }"
          @click="selectInk(ink.id)"
        />
      </div>

      <div class="avatar-picker-shapes" role="radiogroup" :aria-label="t('settings.companions.avatarTabVector')">
        <button
          v-for="char in COMPANION_CHARACTER_LIST"
          :key="char.id"
          type="button"
          role="radio"
          class="avatar-shape-tile"
          :class="{ active: !hasCustomImage && !isPetOrLive2dSelected && activeShape === char.id }"
          :aria-checked="!hasCustomImage && !isPetOrLive2dSelected && activeShape === char.id"
          :title="char.label"
          :data-testid="`${scope}-avatar-shape-${char.id}`"
          @click="selectShape(char.id)"
        >
          <CompanionAvatar :shape="char.id" :color="activeInk" :size="26" />
          <span class="avatar-shape-name">{{ char.label }}</span>
        </button>
      </div>
    </div>

    <p
      v-if="isLive2dSelected"
      class="avatar-picker-hint"
      data-testid="companion-avatar-live2d-note"
    >
      {{ sdkReady ? t('settings.companions.live2d.sdkReady') : t('settings.companions.avatarLive2dNote') }}
    </p>
  </div>
</template>

<style scoped>
.companion-avatar-picker {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.avatar-picker-preview-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.avatar-picker-preview-stage {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  border-radius: 13px;
  border: 1px solid var(--border-muted, var(--border-primary));
  background: var(--bg-tertiary, var(--surface-chrome));
  flex-shrink: 0;
}

.companion-avatar-picker.is-compact .avatar-picker-preview-stage {
  width: 48px;
  height: 48px;
  border-radius: 11px;
}

.avatar-picker-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.avatar-picker-file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.avatar-picker-error {
  margin: 0;
  font-size: 11.5px;
  color: var(--accent-danger, #dc2626);
}

.avatar-picker-success {
  margin: 0;
  font-size: 11.5px;
  color: var(--accent-success, #16a34a);
}

.avatar-picker-tabs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: 9px;
  border: 1px solid var(--border-primary, var(--border-muted));
  background: var(--bg-tertiary, transparent);
}

.avatar-picker-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 5px 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease;
}

.avatar-picker-tab:hover {
  color: var(--text-primary);
}

.avatar-picker-tab.active {
  background: rgba(255, 255, 255, 0.11);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
}

:global(:root[data-theme="light"]) .avatar-picker-tab.active {
  background: var(--bg-primary, var(--surface-selected));
  box-shadow: 0 1px 2px rgb(0 0 0 / 8%);
}

.companion-avatar-picker.is-compact .avatar-picker-tab {
  padding: 4px 3px;
  font-size: 10.5px;
  gap: 3px;
}

.avatar-tab-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--bg-hover, rgba(128, 128, 128, 0.14));
  color: var(--text-muted);
  font-size: 10px;
  font-weight: 600;
}

.avatar-picker-asset-panel,
.avatar-picker-vector-panel,
.avatar-picker-photo-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.avatar-picker-inks {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.avatar-ink-swatch {
  width: 20px;
  height: 20px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 9999px;
  cursor: pointer;
  box-shadow: inset 0 0 0 1px rgb(0 0 0 / 12%);
  transition: transform 120ms ease, box-shadow 120ms ease;
}

.avatar-ink-swatch:hover {
  transform: scale(1.08);
}

.avatar-ink-swatch.active {
  box-shadow: 0 0 0 2px var(--bg-primary, #fff), 0 0 0 4px var(--text-primary, #111);
}

.avatar-picker-shapes {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 5px;
  max-height: 184px;
  overflow-y: auto;
  padding-right: 2px;
}

.avatar-shape-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 6px 3px;
  border: 1px solid var(--border-primary, var(--border-muted));
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.avatar-shape-tile:hover {
  background: var(--bg-hover);
}

.avatar-shape-tile.active {
  border-color: var(--text-primary, var(--accent-primary));
  background: var(--bg-active, var(--surface-selected));
}

.avatar-shape-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  color: var(--text-secondary);
}

.companion-avatar-choices {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(70px, 1fr));
  gap: 6px;
  max-height: 184px;
  overflow-y: auto;
  padding-right: 2px;
}

.companion-avatar-choice {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 7px 4px;
  border: 1px solid var(--border-primary, var(--border-muted));
  border-radius: 9px;
  background: transparent;
  cursor: pointer;
  text-align: center;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.companion-avatar-choice:hover {
  background: var(--bg-hover);
}

.companion-avatar-choice input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.companion-avatar-choice.active {
  border-color: var(--text-primary, var(--accent-primary));
  background: var(--bg-active, var(--surface-selected));
}

.companion-avatar-choice-face {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
}

.companion-avatar-choice-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10.5px;
  color: var(--text-secondary);
}

.avatar-picker-empty-box {
  padding: 14px 12px;
  border-radius: 9px;
  border: 1px dashed var(--border-primary, var(--border-muted));
  text-align: center;
}

.avatar-picker-empty-text {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-muted);
}

.avatar-picker-inline-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.avatar-inline-action {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: 7px;
  border: 1px solid var(--border-primary, var(--border-muted));
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.avatar-inline-action:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.avatar-inline-action:disabled {
  opacity: 0.5;
  cursor: default;
}

.avatar-sdk-ready-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(22, 163, 74, 0.12);
  color: #16a34a;
  font-size: 10.5px;
  font-weight: 500;
}

.avatar-photo-dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 18px 12px;
  border-radius: 10px;
  border: 1px dashed var(--border-primary, var(--border-muted));
  background: var(--bg-tertiary, transparent);
  color: var(--text-secondary);
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
}

.avatar-photo-dropzone:hover:not(:disabled) {
  border-color: var(--text-primary);
  background: var(--bg-hover);
  color: var(--text-primary);
}

.avatar-photo-drop-title {
  font-size: 12px;
  font-weight: 500;
}

.avatar-photo-drop-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.avatar-picker-hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-muted);
}
</style>
