<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Camera, CloudUpload, ImagePlus, RotateCcw } from '@lucide/vue'
import CompanionAvatar from './CompanionAvatar.vue'
import { useLive2dThumbnailStore } from '@/composables/useLive2dThumbnailStore'
import { companionApi } from '@/lib/companionApi'

const props = withDefaults(defineProps<{
  modelId: string
  companionId?: string | null
  companionName?: string | null
  stageContainerEl?: HTMLElement | null
}>(), {
  companionId: null,
  companionName: null,
  stageContainerEl: null,
})

const emit = defineEmits<{
  'sync-bundle-toggle': [enabled: boolean]
}>()

const { t } = useI18n()
const store = useLive2dThumbnailStore()

const fileInputRef = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
const uploadError = ref('')

const config = computed(() => store.getConfig(props.modelId) ?? {
  imageValue: null,
  focusX: 50,
  focusY: 28,
  zoom: 1.15,
  subtleMotion: true,
  syncModelToDenv: false,
  updatedAt: 0,
})

function updateField<K extends 'focusX' | 'focusY' | 'zoom' | 'subtleMotion' | 'syncModelToDenv'>(
  key: K,
  value: K extends 'subtleMotion' | 'syncModelToDenv' ? boolean : number,
) {
  store.upsertConfig(props.modelId, { [key]: value })
  if (key === 'syncModelToDenv') {
    emit('sync-bundle-toggle', Boolean(value))
  }
}

function triggerUpload() {
  uploadError.value = ''
  fileInputRef.value?.click()
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Invalid file')))
    reader.onerror = () => reject(reader.error ?? new Error('Read failed'))
    reader.readAsDataURL(file)
  })
}

async function onFileSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  uploadError.value = ''
  uploading.value = true
  try {
    const dataUrl = await readAsDataUrl(file)
    try {
      const uploaded = await companionApi.uploadCompanionAvatarImage({
        file_name: file.name,
        content_type: file.type || undefined,
        content_base64: dataUrl,
      })
      store.upsertConfig(props.modelId, { imageValue: uploaded?.avatar_value || dataUrl })
    } catch {
      // Fallback to local data URL if offline/mocked so user still gets immediate customization
      store.upsertConfig(props.modelId, { imageValue: dataUrl })
    }
  } catch {
    uploadError.value = t('companionDesk.live2dThumbUploadError')
  } finally {
    uploading.value = false
  }
}

async function captureFromStage() {
  uploadError.value = ''
  const canvas = props.stageContainerEl?.querySelector('canvas')
  if (!canvas) {
    uploadError.value = t('companionDesk.live2dSnapshotUnavailable')
    return
  }
  try {
    const dataUrl = canvas.toDataURL('image/png')
    if (!dataUrl || dataUrl === 'data:,') {
      uploadError.value = t('companionDesk.live2dSnapshotUnavailable')
      return
    }
    try {
      const uploaded = await companionApi.uploadCompanionAvatarImage({
        file_name: `${props.modelId}-thumb.png`,
        content_type: 'image/png',
        content_base64: dataUrl,
      })
      store.upsertConfig(props.modelId, { imageValue: uploaded?.avatar_value || dataUrl })
    } catch {
      store.upsertConfig(props.modelId, { imageValue: dataUrl })
    }
  } catch {
    uploadError.value = t('companionDesk.live2dSnapshotUnavailable')
  }
}

function resetThumb() {
  uploadError.value = ''
  store.clearConfig(props.modelId)
}
</script>

<template>
  <section class="live2d-thumb-editor" data-testid="live2d-thumbnail-editor">
    <div class="live2d-thumb-head">
      <span class="live2d-thumb-title">{{ t('companionDesk.live2dThumbTitle') }}</span>
      <button
        v-if="config.imageValue"
        type="button"
        class="live2d-mini-btn"
        @click="resetThumb"
      >
        <RotateCcw :size="11" />
        <span>{{ t('companionDesk.live2dThumbReset') }}</span>
      </button>
    </div>

    <div class="live2d-thumb-preview-row">
      <div class="live2d-thumb-preview-box">
        <CompanionAvatar
          :companion-id="companionId"
          :name="companionName"
          :avatar="modelId"
          :live2d-ids="[modelId]"
          :size="42"
          rounded="rounded"
          :animated="true"
        />
      </div>

      <div class="live2d-thumb-actions">
        <input
          ref="fileInputRef"
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          class="sr-only"
          @change="onFileSelected"
        />
        <button type="button" class="live2d-mini-btn" :disabled="uploading" @click="triggerUpload">
          <ImagePlus :size="12" />
          <span>{{ t('companionDesk.live2dThumbUpload') }}</span>
        </button>
        <button type="button" class="live2d-mini-btn" @click="captureFromStage">
          <Camera :size="12" />
          <span>{{ t('companionDesk.live2dThumbSnapshot') }}</span>
        </button>
      </div>
    </div>

    <p v-if="uploadError" class="live2d-thumb-error">{{ uploadError }}</p>

    <div v-if="config.imageValue" class="live2d-thumb-sliders">
      <label class="live2d-slider-row">
        <span>{{ t('companionDesk.live2dFocusX') }}</span>
        <input
          type="range"
          min="0"
          max="100"
          :value="config.focusX"
          @input="updateField('focusX', Number(($event.target as HTMLInputElement).value))"
        />
        <span class="live2d-slider-val">{{ Math.round(config.focusX) }}%</span>
      </label>
      <label class="live2d-slider-row">
        <span>{{ t('companionDesk.live2dFocusY') }}</span>
        <input
          type="range"
          min="0"
          max="100"
          :value="config.focusY"
          @input="updateField('focusY', Number(($event.target as HTMLInputElement).value))"
        />
        <span class="live2d-slider-val">{{ Math.round(config.focusY) }}%</span>
      </label>
      <label class="live2d-slider-row">
        <span>{{ t('companionDesk.live2dZoom') }}</span>
        <input
          type="range"
          min="1"
          max="2.4"
          step="0.05"
          :value="config.zoom"
          @input="updateField('zoom', Number(($event.target as HTMLInputElement).value))"
        />
        <span class="live2d-slider-val">{{ config.zoom.toFixed(2) }}×</span>
      </label>
    </div>

    <div class="live2d-toggle-list">
      <button
        type="button"
        role="switch"
        :aria-checked="config.subtleMotion"
        class="live2d-toggle-row"
        @click="updateField('subtleMotion', !config.subtleMotion)"
      >
        <span>{{ t('companionDesk.live2dSubtleMotion') }}</span>
        <span class="live2d-switch" :class="{ 'is-on': config.subtleMotion }">
          <span class="live2d-switch-thumb" />
        </span>
      </button>

      <button
        type="button"
        role="switch"
        :aria-checked="config.syncModelToDenv"
        class="live2d-toggle-row"
        data-testid="live2d-sync-denv-toggle"
        @click="updateField('syncModelToDenv', !config.syncModelToDenv)"
      >
        <span class="live2d-toggle-label-icon">
          <CloudUpload :size="12" />
          <span>{{ t('companionDesk.live2dSyncModelToDenv') }}</span>
        </span>
        <span class="live2d-switch" :class="{ 'is-on': config.syncModelToDenv }">
          <span class="live2d-switch-thumb" />
        </span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.live2d-thumb-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 10px;
  border: 1px solid var(--border-default);
  background: var(--bg-tertiary);
}

.live2d-thumb-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.live2d-thumb-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.live2d-thumb-preview-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.live2d-thumb-preview-box {
  width: 48px;
  height: 48px;
  border-radius: 10px;
  border: 1px solid var(--border-default);
  background: var(--bg-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.live2d-thumb-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.live2d-mini-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--border-default);
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.live2d-mini-btn:hover {
  background: var(--bg-hover);
}

.live2d-thumb-error {
  margin: 0;
  font-size: 11px;
  color: var(--text-error);
}

.live2d-thumb-sliders {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.live2d-slider-row {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr) 36px;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-secondary);
}

.live2d-slider-row input[type="range"] {
  width: 100%;
  accent-color: var(--text-primary);
}

.live2d-slider-val {
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}

.live2d-toggle-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--border-muted);
}

.live2d-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 4px 2px;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.live2d-toggle-label-icon {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.live2d-switch {
  display: inline-flex;
  align-items: center;
  width: 26px;
  height: 15px;
  padding: 2px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text-muted) 34%, transparent);
  transition: background-color 140ms ease;
  flex-shrink: 0;
}

.live2d-switch.is-on {
  background: var(--text-primary);
}

.live2d-switch-thumb {
  width: 11px;
  height: 11px;
  border-radius: 999px;
  background: var(--bg-primary);
  transition: transform 140ms ease;
}

.live2d-switch.is-on .live2d-switch-thumb {
  transform: translateX(11px);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
}
</style>
