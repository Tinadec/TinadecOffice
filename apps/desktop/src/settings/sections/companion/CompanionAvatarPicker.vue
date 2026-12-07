<script setup lang="ts">
/**
 * Companion Bot avatar selector shared by `CompanionEditor.vue` and `CompanionProfileStudio.vue`.
 *
 * Supports:
 * - Built-in DS-Bot-inspired vector SVG characters + curated theme ink palette (`vector:<shape>:<color>`)
 * - Deterministic auto-default (`""`, hashed from Bot ID or name)
 * - Custom local image upload (`img:<id>`, persisted via Core's CompanionAvatarStore) with instant
 *   local preview and one-click switch back to a built-in vector preset
 * - Backwards-compatible legacy pixel pets & imported Live2D models
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ImagePlus, RotateCcw, Sparkles } from '@lucide/vue'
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
import { avatarKindOf, hasCubismCoreGlobal } from '@/pets/avatarKind'
import { live2dSdkState } from '@/pets/live2dRuntimeLoader'

const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

const props = withDefaults(defineProps<{
  modelValue: string
  companionId?: string | null
  companionName?: string | null
  live2dAvatars?: readonly Live2dCompanionAvatar[]
  /** Prefix for radio group names / data-testids so Editor and Drawer don't collide if both mount. */
  scope?: string
}>(), {
  companionId: null,
  companionName: null,
  live2dAvatars: () => [],
  scope: 'companion',
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const { t } = useI18n()
const { pool: avatarPool } = useAgentAvatars()
const sdkReady = computed(() => hasCubismCoreGlobal() || live2dSdkState.value.ready)

const fileInputRef = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
const uploadError = ref('')
const localPreviewUrl = ref<string | null>(null)
const sessionUploadedImageIds = ref<Set<string>>(new Set())

const live2dIds = computed(() => props.live2dAvatars.map((item) => item.id))
const hasLegacyOptions = computed(() => avatarPool.value.length > 0 || props.live2dAvatars.length > 0)

const isLegacySelection = computed(() => {
  const val = props.modelValue.trim()
  if (!val) return false
  if (parseVectorAvatar(val) || resolveDirectOrStoredImageUrl(val)) return false
  return live2dIds.value.includes(val) || avatarPool.value.some((pet) => pet.slug === val)
})

const pickerTab = ref<'vector' | 'legacy'>(isLegacySelection.value ? 'legacy' : 'vector')

watch(isLegacySelection, (legacy) => {
  if (legacy && hasLegacyOptions.value) pickerTab.value = 'legacy'
})

const seed = computed(() => props.companionId?.trim() || props.companionName?.trim() || '')
const defaultLook = computed(() => defaultVectorLook(seed.value))
const parsedVector = computed(() => parseVectorAvatar(props.modelValue))
const customImageId = computed(() => parseCustomImageAvatarId(props.modelValue))
const hasCustomImage = computed(() => Boolean(resolveDirectOrStoredImageUrl(props.modelValue)))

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
  localPreviewUrl.value = null
  emit('update:modelValue', encodeVectorAvatar(shape, activeInk.value))
}

function selectInk(ink: CompanionInkId): void {
  uploadError.value = ''
  localPreviewUrl.value = null
  emit('update:modelValue', encodeVectorAvatar(activeShape.value, ink))
}

function resetToDefault(): void {
  uploadError.value = ''
  localPreviewUrl.value = null
  emit('update:modelValue', '')
}

async function switchBackToVector(): Promise<void> {
  const currentId = customImageId.value
  uploadError.value = ''
  localPreviewUrl.value = null
  emit('update:modelValue', encodeVectorAvatar(defaultLook.value.shape, defaultLook.value.color))
  // Clean up unsaved images uploaded during this editing session; keep already-saved images until saved.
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
    emit('update:modelValue', uploaded.avatar_value)
  } catch (error) {
    uploadError.value = toErrorState(error, t('settings.companions.avatarUploadFailed')).message
  } finally {
    uploading.value = false
  }
}

function selectLegacy(value: string): void {
  uploadError.value = ''
  localPreviewUrl.value = null
  emit('update:modelValue', value)
}

const isLive2dSelected = computed(
  () => avatarKindOf(props.modelValue, live2dIds.value) === 'live2d',
)
</script>

<template>
  <div class="companion-avatar-picker" :data-testid="`${scope}-avatar-picker`">
    <div class="avatar-picker-preview-row">
      <div class="avatar-picker-preview-stage">
        <CompanionAvatar
          :companion-id="companionId"
          :name="companionName"
          :avatar="modelValue"
          :image-src="localPreviewUrl"
          :live2d-ids="live2dIds"
          :size="48"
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
        <UiButton
          type="button"
          variant="outline"
          size="sm"
          :disabled="uploading"
          :data-testid="`${scope}-avatar-upload-btn`"
          @click="triggerFilePick"
        >
          <ImagePlus :size="14" aria-hidden="true" />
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
          <Sparkles :size="14" aria-hidden="true" />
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

    <div v-if="hasLegacyOptions" class="avatar-picker-tabs" role="tablist">
      <button
        type="button"
        role="tab"
        class="avatar-picker-tab"
        :class="{ active: pickerTab === 'vector' }"
        :aria-selected="pickerTab === 'vector'"
        :data-testid="`${scope}-avatar-tab-vector`"
        @click="pickerTab = 'vector'"
      >
        {{ t('settings.companions.avatarTabVector') }}
      </button>
      <button
        type="button"
        role="tab"
        class="avatar-picker-tab"
        :class="{ active: pickerTab === 'legacy' }"
        :aria-selected="pickerTab === 'legacy'"
        :data-testid="`${scope}-avatar-tab-legacy`"
        @click="pickerTab = 'legacy'"
      >
        {{ t('settings.companions.avatarTabLegacy') }}
      </button>
    </div>

    <div v-if="pickerTab === 'vector'" class="avatar-picker-vector-panel">
      <div class="avatar-picker-inks" role="radiogroup" :aria-label="t('settings.companions.avatarColorLabel')">
        <button
          v-for="ink in COMPANION_INK_LIST"
          :key="ink.id"
          type="button"
          role="radio"
          class="avatar-ink-swatch"
          :class="{ active: !hasCustomImage && !isLegacySelection && activeInk === ink.id }"
          :aria-checked="!hasCustomImage && !isLegacySelection && activeInk === ink.id"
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
          :class="{ active: !hasCustomImage && !isLegacySelection && activeShape === char.id }"
          :aria-checked="!hasCustomImage && !isLegacySelection && activeShape === char.id"
          :title="char.label"
          :data-testid="`${scope}-avatar-shape-${char.id}`"
          @click="selectShape(char.id)"
        >
          <CompanionAvatar :shape="char.id" :color="activeInk" :size="28" />
          <span class="avatar-shape-name">{{ char.label }}</span>
        </button>
      </div>
    </div>

    <div v-else class="companion-avatar-choices" role="radiogroup" :aria-label="t('settings.companions.avatar')">
      <label class="companion-avatar-choice" :class="{ active: modelValue === '' }">
        <input
          type="radio"
          value=""
          :name="`${scope}-companion-avatar`"
          :checked="modelValue === ''"
          @change="resetToDefault"
        />
        <span class="companion-avatar-choice-face">
          <CompanionAvatar :companion-id="companionId" :name="companionName" :size="28" />
        </span>
        <span class="companion-avatar-choice-name">{{ t('settings.companions.avatarDefault') }}</span>
      </label>
      <label
        v-for="pet in avatarPool"
        :key="pet.slug"
        class="companion-avatar-choice"
        :class="{ active: modelValue === pet.slug }"
      >
        <input
          type="radio"
          :value="pet.slug"
          :name="`${scope}-companion-avatar`"
          :checked="modelValue === pet.slug"
          @change="selectLegacy(pet.slug)"
        />
        <span class="companion-avatar-choice-face">
          <AgentPetAvatar :pet-slug="pet.slug" :size="28" :alt="pet.displayName" />
        </span>
        <span class="companion-avatar-choice-name">{{ pet.displayName }}</span>
      </label>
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
          :name="`${scope}-companion-avatar`"
          :checked="modelValue === model.id"
          @change="selectLegacy(model.id)"
        />
        <span class="companion-avatar-choice-face companion-avatar-choice-live2d">Live2D</span>
        <span class="companion-avatar-choice-name">{{ model.name }}</span>
      </label>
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
  gap: 12px;
  flex-wrap: wrap;
}

.avatar-picker-preview-stage {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 60px;
  height: 60px;
  border-radius: 14px;
  border: 1px solid var(--border-muted);
  background: var(--surface-chrome, var(--surface-raised));
  flex-shrink: 0;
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
  font-size: 12px;
  color: var(--accent-danger);
}

.avatar-picker-tabs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: fit-content;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--border-muted);
  background: var(--surface-chrome, transparent);
}

.avatar-picker-tab {
  padding: 4px 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.avatar-picker-tab.active {
  background: var(--surface-selected, var(--surface-raised));
  color: var(--text-primary);
  font-weight: 600;
}

.avatar-picker-vector-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.avatar-picker-inks {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
}

.avatar-ink-swatch {
  width: 22px;
  height: 22px;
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
  box-shadow: 0 0 0 2px var(--surface-base, #fff), 0 0 0 4px var(--accent-primary, #4d6bfe);
}

.avatar-picker-shapes {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 6px;
  max-width: 460px;
}

.avatar-shape-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 8px 4px;
  border: 1px solid var(--border-muted);
  border-radius: 9px;
  background: var(--surface-chrome, transparent);
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.avatar-shape-tile:hover {
  background: var(--surface-hover, var(--surface-raised));
}

.avatar-shape-tile.active {
  border-color: var(--accent-primary);
  background: var(--surface-selected);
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
  grid-template-columns: repeat(auto-fill, minmax(74px, 1fr));
  gap: 8px;
  max-width: 520px;
}

.companion-avatar-choice {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 8px 4px;
  border: 1px solid var(--border-muted);
  border-radius: 8px;
  background: var(--surface-chrome, transparent);
  cursor: pointer;
  text-align: center;
}

.companion-avatar-choice input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.companion-avatar-choice.active {
  border-color: var(--accent-primary);
  background: var(--surface-selected);
}

.companion-avatar-choice-face {
  font-size: 11px;
  color: var(--text-secondary);
}

.companion-avatar-choice-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-secondary);
}

.avatar-picker-hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-muted);
}
</style>
