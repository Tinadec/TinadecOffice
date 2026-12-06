<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useId, useSlots, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowUp, AtSign, Paperclip, Square, Volume2, VolumeX } from '@lucide/vue'
import { UiButton } from '@/components/ui'
import { computeDropdownPlacement, type DropdownPlacement } from '@/lib/dropdownPlacement'
import CompanionMentionMenu from './CompanionMentionMenu.vue'
import {
  completeBotMention,
  extractAddressedCompanionIds,
  filterMentionCandidates,
  insertBotMentionAtCaret,
  parseBotMentionToken,
  type BotMentionToken,
  type CompanionMentionCandidate,
} from './companionMentions'

export interface CompanionComposerSubmitPayload {
  body: string
  addressedTo: string[]
}

const props = withDefaults(defineProps<{
  modelValue: string
  placeholder?: string
  disabled?: boolean
  busy?: boolean
  /** True while one or more companion replies are streaming in this thread. */
  canStop?: boolean
  /** Companions eligible for `@Bot` mention completion (e.g. group chat members). */
  mentionCandidates?: readonly CompanionMentionCandidate[]
  /** Imported Live2D avatar IDs forwarded to CompanionAvatar inside the mention menu. */
  live2dIds?: readonly string[]
  /** Show voice playback toggle button in the left toolbar. */
  showVoiceToggle?: boolean
  voiceEnabled?: boolean
  voiceSupported?: boolean
  /** Enable attachment/image picker + drag-and-drop / clipboard paste hooks. */
  attachmentsEnabled?: boolean
  attachmentAccept?: string
  /** Allow submitting even when text is empty (e.g. parent holds staged attachments). */
  hasAttachments?: boolean
  /** Max auto-grow textarea height in pixels (matches ComposerBar's 200px default). */
  maxRowsHeight?: number
  autofocus?: boolean
  submitLabel?: string
  stopLabel?: string
  panelStyle?: Record<string, string>
  panelDataAttrs?: Record<string, string>
}>(), {
  placeholder: '',
  disabled: false,
  busy: false,
  canStop: false,
  mentionCandidates: () => [],
  live2dIds: () => [],
  showVoiceToggle: false,
  voiceEnabled: false,
  voiceSupported: true,
  attachmentsEnabled: false,
  attachmentAccept: 'image/*,*/*',
  hasAttachments: false,
  maxRowsHeight: 200,
  autofocus: false,
  submitLabel: '',
  stopLabel: '',
  panelStyle: undefined,
  panelDataAttrs: undefined,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'submit': [payload: CompanionComposerSubmitPayload]
  'stop': []
  'toggle-voice': []
  'attach': [files: File[]]
  'mention-select': [candidate: CompanionMentionCandidate]
}>()

const { t } = useI18n()
const slots = useSlots()

const textareaRef = ref<HTMLTextAreaElement | null>(null)
const composerBoxRef = ref<HTMLElement | null>(null)
const mentionTriggerRef = ref<HTMLButtonElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)

const mentionMenuId = `companion-mentions-${useId()}`
const isComposing = ref(false)
const caretPos = ref(0)
const mentionToken = ref<BotMentionToken | null>(null)
const manualMentionOpen = ref(false)
const mentionsDismissed = ref(false)
const mentionIndex = ref(0)
const mentionPlacement = ref<DropdownPlacement>({ position: 'fixed', left: '0px' })
const dragDepth = ref(0)

const isDraggingFiles = computed(() => props.attachmentsEnabled && dragDepth.value > 0)
const hasMentionCandidates = computed(() => props.mentionCandidates.length > 0)
const canSend = computed(() =>
  !props.disabled && !props.busy && (Boolean(props.modelValue.trim()) || props.hasAttachments),
)

const filteredMentions = computed(() => {
  if (!hasMentionCandidates.value) return []
  if (mentionToken.value) {
    return filterMentionCandidates(props.mentionCandidates, mentionToken.value.query)
  }
  if (manualMentionOpen.value) {
    return filterMentionCandidates(props.mentionCandidates, '')
  }
  return []
})

const mentionMenuOpen = computed(() =>
  !props.disabled && filteredMentions.value.length > 0 && (mentionToken.value !== null || manualMentionOpen.value),
)

const showToolbar = computed(() =>
  hasMentionCandidates.value
  || props.attachmentsEnabled
  || props.showVoiceToggle
  || Boolean(slots['attachments-action'])
  || Boolean(slots['toolbar-left'])
  || Boolean(slots['toolbar-right']),
)

const resolvedPlaceholder = computed(() => props.placeholder || t('companion.chat.placeholder'))
const resolvedSubmitLabel = computed(() =>
  props.submitLabel || (canSend.value ? t('chat.send') : t('chat.nothingToSend')),
)
const resolvedStopLabel = computed(() => props.stopLabel || t('chat.stopRun'))
const voiceTitle = computed(() => {
  if (!props.voiceSupported) return t('companionCenter.chat.voiceUnsupported')
  return t(props.voiceEnabled ? 'companionCenter.chat.voiceOn' : 'companionCenter.chat.voiceOff')
})

function autoResize() {
  const el = textareaRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, props.maxRowsHeight)}px`
}

function resetHeight() {
  const el = textareaRef.value
  if (!el) return
  el.style.height = 'auto'
}

function updateMentionPlacement(anchor: HTMLElement | null) {
  if (!anchor) return
  const rect = anchor.getBoundingClientRect()
  mentionPlacement.value = computeDropdownPlacement(rect, window.innerWidth, window.innerHeight, {
    minWidth: 220,
    estimatedHeight: Math.min(240, Math.max(84, filteredMentions.value.length * 42 + 12)),
  })
}

function refreshMentionToken(text = props.modelValue, caret = caretPos.value) {
  if (!hasMentionCandidates.value || props.disabled) {
    mentionToken.value = null
    manualMentionOpen.value = false
    mentionsDismissed.value = false
    return
  }
  const token = parseBotMentionToken(text, caret)
  if (!token) {
    mentionToken.value = null
    mentionsDismissed.value = false
    return
  }
  if (mentionsDismissed.value) {
    mentionToken.value = null
    return
  }
  mentionToken.value = token
  manualMentionOpen.value = false
  mentionIndex.value = 0
}

watch(
  () => [mentionMenuOpen.value, filteredMentions.value.length] as const,
  async ([open]) => {
    if (!open) return
    if (mentionIndex.value >= filteredMentions.value.length) mentionIndex.value = 0
    await nextTick()
    const anchor = manualMentionOpen.value ? (mentionTriggerRef.value ?? composerBoxRef.value) : (textareaRef.value ?? composerBoxRef.value)
    updateMentionPlacement(anchor)
  },
)

watch(
  () => props.modelValue,
  (next) => {
    if (!next) {
      caretPos.value = 0
      mentionToken.value = null
      manualMentionOpen.value = false
      mentionsDismissed.value = false
      void nextTick(resetHeight)
      return
    }
    void nextTick(autoResize)
  },
)

watch(
  () => props.mentionCandidates,
  () => {
    refreshMentionToken(props.modelValue, caretPos.value || props.modelValue.length)
  },
)

function closeMentionMenu() {
  manualMentionOpen.value = false
  if (mentionToken.value) {
    mentionsDismissed.value = true
    mentionToken.value = null
  }
}

function openMentionMenu() {
  if (!hasMentionCandidates.value || props.disabled) return
  if (mentionMenuOpen.value && manualMentionOpen.value) {
    manualMentionOpen.value = false
    return
  }
  mentionsDismissed.value = false
  mentionToken.value = null
  manualMentionOpen.value = true
  mentionIndex.value = 0
  void nextTick(() => {
    updateMentionPlacement(mentionTriggerRef.value ?? composerBoxRef.value)
  })
}

function acceptMention(candidate: CompanionMentionCandidate) {
  const el = textareaRef.value
  const currentCaret = el?.selectionStart ?? caretPos.value ?? props.modelValue.length
  const completed = mentionToken.value
    ? completeBotMention(props.modelValue, currentCaret, mentionToken.value, candidate)
    : insertBotMentionAtCaret(props.modelValue, currentCaret, candidate)

  mentionToken.value = null
  manualMentionOpen.value = false
  mentionsDismissed.value = false
  caretPos.value = completed.caret
  emit('update:modelValue', completed.text)
  emit('mention-select', candidate)

  void nextTick(() => {
    const input = textareaRef.value
    if (!input) return
    input.focus()
    input.setSelectionRange(completed.caret, completed.caret)
    autoResize()
  })
}

function onInput(event: Event) {
  const el = event.target as HTMLTextAreaElement
  caretPos.value = el.selectionStart ?? el.value.length
  mentionsDismissed.value = false
  emit('update:modelValue', el.value)
  refreshMentionToken(el.value, caretPos.value)
  autoResize()
}

function onCaretMove(event: Event) {
  const el = event.target as HTMLTextAreaElement
  caretPos.value = el.selectionStart ?? caretPos.value
  refreshMentionToken(el.value, caretPos.value)
}

function onCompositionStart() {
  isComposing.value = true
}

function onCompositionEnd(event: CompositionEvent) {
  isComposing.value = false
  const el = event.target as HTMLTextAreaElement | null
  if (!el) return
  caretPos.value = el.selectionStart ?? el.value.length
  refreshMentionToken(el.value, caretPos.value)
}

function submit() {
  if (!canSend.value) return
  const body = props.modelValue.trim()
  if (!body && !props.hasAttachments) return
  closeMentionMenu()
  const addressedTo = extractAddressedCompanionIds(body, props.mentionCandidates)
  resetHeight()
  emit('submit', { body, addressedTo })
}

function onKeydown(event: KeyboardEvent) {
  if (isComposing.value || event.isComposing || event.keyCode === 229) return

  if (mentionMenuOpen.value) {
    const list = filteredMentions.value
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      mentionIndex.value = (mentionIndex.value + delta + list.length) % list.length
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      closeMentionMenu()
      return
    }
    if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
      event.preventDefault()
      const chosen = list[mentionIndex.value] ?? list[0]
      if (chosen) acceptMention(chosen)
      return
    }
  }

  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    submit()
  }
}

function openFilePicker() {
  if (!props.attachmentsEnabled || props.disabled) return
  const input = fileInputRef.value
  if (!input) return
  input.value = ''
  input.click()
}

function onFilesPicked(event: Event) {
  if (!props.attachmentsEnabled || props.disabled) return
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  if (files.length) emit('attach', files)
}

function onPaste(event: ClipboardEvent) {
  if (!props.attachmentsEnabled || props.disabled) return
  const dt = event.clipboardData
  if (!dt) return
  const images: File[] = []
  if (dt.items?.length) {
    for (const item of Array.from(dt.items)) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
      const file = item.getAsFile()
      if (file) images.push(file)
    }
  } else if (dt.files?.length) {
    for (const file of Array.from(dt.files)) {
      if (file.type.startsWith('image/')) images.push(file)
    }
  }
  if (!images.length) return
  event.preventDefault()
  emit('attach', images)
}

function hasDraggedFiles(event: DragEvent): boolean {
  const dt = event.dataTransfer
  if (!dt) return false
  if (dt.files?.length) return true
  if (dt.items?.length && Array.from(dt.items).some((item) => item.kind === 'file')) return true
  return Array.from(dt.types ?? []).includes('Files')
}

function onDragEnter(event: DragEvent) {
  if (!props.attachmentsEnabled || props.disabled || !hasDraggedFiles(event)) return
  event.preventDefault()
  dragDepth.value += 1
}

function onDragOver(event: DragEvent) {
  if (!props.attachmentsEnabled || props.disabled || !hasDraggedFiles(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function onDragLeave(event: DragEvent) {
  if (dragDepth.value === 0) return
  event.preventDefault()
  dragDepth.value = Math.max(0, dragDepth.value - 1)
}

function onDrop(event: DragEvent) {
  dragDepth.value = 0
  if (!props.attachmentsEnabled || props.disabled || !hasDraggedFiles(event)) return
  event.preventDefault()
  const dt = event.dataTransfer
  if (!dt) return
  const files: File[] = []
  if (dt.files?.length) {
    files.push(...Array.from(dt.files))
  } else if (dt.items?.length) {
    for (const item of Array.from(dt.items)) {
      if (item.kind !== 'file') continue
      const file = item.getAsFile()
      if (file) files.push(file)
    }
  }
  if (files.length) emit('attach', files)
}

function handleDocumentClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  if (!target) return
  if (target.closest('.companion-mention-portal') || target.closest('[data-testid="companion-mention-trigger"]')) {
    return
  }
  if (manualMentionOpen.value) manualMentionOpen.value = false
}

function focus() {
  textareaRef.value?.focus()
}

function insertText(snippet: string) {
  const el = textareaRef.value
  const start = el?.selectionStart ?? caretPos.value ?? props.modelValue.length
  const end = el?.selectionEnd ?? start
  const next = props.modelValue.slice(0, start) + snippet + props.modelValue.slice(end)
  const nextCaret = start + snippet.length
  caretPos.value = nextCaret
  emit('update:modelValue', next)
  void nextTick(() => {
    const input = textareaRef.value
    if (!input) return
    input.focus()
    input.setSelectionRange(nextCaret, nextCaret)
    autoResize()
  })
}

onMounted(() => {
  document.addEventListener('click', handleDocumentClick)
  if (props.modelValue) autoResize()
  if (props.autofocus) focus()
})

onUnmounted(() => {
  document.removeEventListener('click', handleDocumentClick)
})

defineExpose({
  focus,
  insertText,
  resetHeight,
  openMentionMenu,
})
</script>

<template>
  <div class="companion-composer" data-testid="companion-composer">
    <div v-if="$slots.above" class="companion-composer-above">
      <slot name="above" />
    </div>

    <div
      ref="composerBoxRef"
      class="companion-composer-box welcome-dialog"
      :class="{ 'has-toolbar': showToolbar }"
      :data-composer-active="modelValue.trim() ? 'true' : 'false'"
      :data-dragging="isDraggingFiles ? 'true' : 'false'"
      :style="panelStyle"
      v-bind="panelDataAttrs"
      @dragenter="onDragEnter"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop"
    >
      <div v-if="isDraggingFiles" class="companion-drop-hint" data-testid="companion-drop-hint">
        {{ t('composer.dropFilesHint') }}
      </div>

      <div v-if="$slots.header" class="companion-composer-header">
        <slot name="header" />
      </div>

      <div class="companion-composer-main welcome-dialog-main">
        <textarea
          ref="textareaRef"
          :value="modelValue"
          class="companion-composer-input welcome-dialog-input"
          :disabled="disabled"
          :placeholder="resolvedPlaceholder"
          :aria-controls="mentionMenuOpen ? mentionMenuId : undefined"
          :aria-expanded="hasMentionCandidates ? mentionMenuOpen : undefined"
          rows="1"
          data-testid="companion-composer-input"
          @input="onInput"
          @click="onCaretMove"
          @keyup="onCaretMove"
          @paste="onPaste"
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
          @keydown="onKeydown"
        />

        <div class="companion-composer-actions composer-send-wrapper">
          <UiButton
            v-if="canStop"
            variant="ghost"
            size="icon"
            class="companion-stop-btn composer-stop-button"
            data-testid="companion-composer-stop"
            :aria-label="resolvedStopLabel"
            :title="resolvedStopLabel"
            @click="emit('stop')"
          >
            <Square :size="11" fill="currentColor" aria-hidden="true" />
          </UiButton>
          <UiButton
            variant="ghost"
            size="icon"
            class="companion-send-btn welcome-dialog-send"
            data-testid="companion-composer-send"
            :disabled="!canSend"
            :aria-label="resolvedSubmitLabel"
            :title="resolvedSubmitLabel"
            @click="submit()"
          >
            <span v-if="busy" class="companion-send-spinner" role="status" :aria-label="t('chat.sending')" />
            <ArrowUp v-else :size="15" :stroke-width="2.25" aria-hidden="true" />
          </UiButton>
        </div>
      </div>

      <div v-if="showToolbar" class="companion-composer-toolbar welcome-dialog-toolbar">
        <div class="companion-toolbar-left toolbar-left">
          <button
            v-if="hasMentionCandidates"
            ref="mentionTriggerRef"
            type="button"
            class="companion-toolbar-trigger"
            :class="{ 'is-active': mentionMenuOpen }"
            :disabled="disabled"
            aria-haspopup="listbox"
            :aria-expanded="mentionMenuOpen"
            :aria-controls="mentionMenuOpen ? mentionMenuId : undefined"
            data-testid="companion-mention-trigger"
            @click.stop="openMentionMenu"
          >
            <AtSign :size="14" aria-hidden="true" />
            <span class="companion-toolbar-label">{{ t('companionCenter.filterBots') }}</span>
          </button>

          <slot name="attachments-action">
            <template v-if="attachmentsEnabled">
              <button
                type="button"
                class="companion-toolbar-trigger"
                :disabled="disabled"
                :title="t('chat.addFile')"
                :aria-label="t('chat.addFile')"
                data-testid="companion-attach-btn"
                @click="openFilePicker"
              >
                <Paperclip :size="14" aria-hidden="true" />
                <span class="companion-toolbar-label">{{ t('chat.addFile') }}</span>
              </button>
              <input
                ref="fileInputRef"
                class="companion-file-input"
                type="file"
                multiple
                :accept="attachmentAccept"
                data-testid="companion-file-input"
                :aria-label="t('chat.addFile')"
                @change="onFilesPicked"
              />
            </template>
          </slot>

          <button
            v-if="showVoiceToggle"
            type="button"
            class="companion-toolbar-trigger"
            :class="{ 'is-active': voiceEnabled && voiceSupported }"
            :disabled="disabled || !voiceSupported"
            :title="voiceTitle"
            :aria-label="voiceTitle"
            :aria-pressed="voiceEnabled"
            data-testid="companion-composer-voice-toggle"
            @click="emit('toggle-voice')"
          >
            <Volume2 v-if="voiceEnabled" :size="14" aria-hidden="true" />
            <VolumeX v-else :size="14" aria-hidden="true" />
          </button>

          <slot name="toolbar-left" />
        </div>

        <div v-if="$slots['toolbar-right']" class="companion-toolbar-right toolbar-right">
          <slot name="toolbar-right" />
        </div>
      </div>
    </div>

    <CompanionMentionMenu
      :open="mentionMenuOpen"
      :candidates="filteredMentions"
      :active-index="mentionIndex"
      :placement="mentionPlacement"
      :menu-id="mentionMenuId"
      :live2d-ids="live2dIds"
      @highlight="mentionIndex = $event"
      @select="acceptMention"
    >
      <template v-if="$slots['mention-avatar']" #avatar="{ candidate }">
        <slot name="mention-avatar" :candidate="candidate" />
      </template>
    </CompanionMentionMenu>
  </div>
</template>

<style scoped>
.companion-composer {
  container-type: inline-size;
  container-name: companion-composer;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  overflow: visible;
}

.companion-composer-above {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 6px 6px;
  min-width: 0;
}

/* Unified floating composer capsule aligned with ComposerBar.vue */
.companion-composer-box {
  position: relative;
  width: 100%;
  min-width: 0;
  max-width: none;
  margin: 0;
  box-sizing: border-box;
  border: 1px solid var(--border-default);
  border-radius: 16px;
  background: var(--surface-input, var(--surface-section));
  box-shadow: var(--shadow-card-subtle);
  overflow: hidden;
  transition:
    border-color var(--duration-pop, 180ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    box-shadow var(--duration-pop, 180ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    background-color var(--duration-pop, 180ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}

.companion-composer-box:focus-within {
  border-color: var(--border-input-focus, var(--border-default));
  box-shadow: var(--focus-ring), var(--shadow-card-subtle);
}

.companion-composer-box[data-dragging='true'] {
  outline: 1.5px dashed var(--accent-primary, var(--text-primary));
  outline-offset: -2px;
}

.companion-drop-hint {
  position: absolute;
  inset: 0;
  z-index: 15;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  border-radius: inherit;
  background: color-mix(in srgb, var(--surface-raised, #16181f) 86%, transparent);
  backdrop-filter: blur(4px);
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 500;
  pointer-events: none;
}

.companion-composer-header {
  padding: 10px 14px 2px;
  min-width: 0;
}

.companion-composer-main {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 12px 14px 6px;
}

.companion-composer-box:not(.has-toolbar) .companion-composer-main {
  padding: 10px 12px;
}

.companion-composer-input {
  flex: 1 1 0;
  min-width: 0;
  min-height: 30px;
  max-height: 200px;
  padding: 5px 2px;
  font: inherit;
  font-size: 13px;
  line-height: 1.45;
  color: var(--text-primary);
  background: transparent;
  border: none;
  outline: none;
  resize: none;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.companion-composer-input:focus {
  border-color: transparent;
  box-shadow: none;
}

.companion-composer-input::placeholder {
  color: var(--text-muted);
}

.companion-composer-input:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.companion-composer-actions {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

/* Monochrome circular primary action buttons aligned with ComposerBar.vue */
.companion-send-btn,
.companion-stop-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  min-width: 30px;
  padding: 0;
  margin: 0;
  border-radius: 999px;
  border: 1px solid transparent;
  background: var(--bg-primary-button, var(--accent-primary));
  color: var(--text-on-primary, #ffffff);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
  cursor: pointer;
  flex-shrink: 0;
  transition:
    transform var(--duration-tap, 120ms) var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1)),
    background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    border-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    opacity var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    box-shadow var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}

.companion-send-btn:hover:not(:disabled),
.companion-stop-btn:hover:not(:disabled) {
  background: var(
    --bg-primary-button-hover,
    color-mix(in srgb, var(--bg-primary-button, var(--accent-primary)) 88%, var(--text-on-primary, #ffffff))
  );
  color: var(--text-on-primary, #ffffff);
}

.companion-send-btn:active:not(:disabled),
.companion-stop-btn:active:not(:disabled) {
  transform: scale(0.96);
}

.companion-send-btn:disabled {
  background: var(--surface-raised);
  color: var(--text-muted);
  border-color: var(--border-muted);
  box-shadow: none;
  opacity: 0.55;
  cursor: not-allowed;
}

.companion-send-spinner {
  width: 14px;
  height: 14px;
  border: 1.75px solid color-mix(in srgb, currentColor 28%, transparent);
  border-top-color: currentColor;
  border-radius: 50%;
  animation: companion-composer-spin 0.8s linear infinite;
}

@keyframes companion-composer-spin {
  to { transform: rotate(360deg); }
}

/* Continuous capsule toolbar — no horizontal divider line between textarea and controls */
.companion-composer-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  padding: 4px 12px 10px;
  border-top: 0;
}

.companion-toolbar-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  flex: 1 1 auto;
  min-width: 0;
  max-width: 100%;
  gap: 4px 6px;
}

.companion-toolbar-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  margin-left: auto;
  max-width: 100%;
}

.companion-toolbar-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: 100%;
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition:
    transform var(--duration-tap, 120ms) var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1)),
    background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    border-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}

.companion-toolbar-trigger:hover:not(:disabled) {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.companion-toolbar-trigger:active:not(:disabled) {
  transform: scale(0.97);
}

.companion-toolbar-trigger.is-active {
  background: color-mix(in srgb, var(--accent-primary) 12%, transparent);
  border-color: color-mix(in srgb, var(--accent-primary) 26%, transparent);
  color: var(--accent-primary);
}

.companion-toolbar-trigger:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.companion-toolbar-trigger:focus-visible,
.companion-send-btn:focus-visible,
.companion-stop-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 65%, transparent);
  outline-offset: 1px;
}

.companion-toolbar-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.companion-file-input {
  display: none;
}

@container companion-composer (max-width: 400px) {
  .companion-composer-main {
    padding: 9px 10px 5px;
    gap: 6px;
  }

  .companion-composer-toolbar {
    padding: 4px 10px 8px;
    gap: 4px 6px;
  }

  .companion-toolbar-trigger {
    padding: 4px 7px;
  }

  .companion-toolbar-label {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .companion-composer-box,
  .companion-toolbar-trigger,
  .companion-send-btn,
  .companion-stop-btn {
    transition: none;
  }

  .companion-send-spinner {
    animation: none;
  }

  .companion-toolbar-trigger:active:not(:disabled),
  .companion-send-btn:active:not(:disabled),
  .companion-stop-btn:active:not(:disabled) {
    transform: none;
  }
}
</style>
