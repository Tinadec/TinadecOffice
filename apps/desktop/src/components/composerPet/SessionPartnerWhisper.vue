<script setup lang="ts">
/**
 * Feather-light inline Side-Whisper Bubble anchored right above `ComposerBar` & `ComposerPetRail`.
 *
 * Replaces the heavy right-side companion drawer for quick in-session questions that never
 * interrupt the running main agent. Renders OpenUI Lang / A2UI / SpatialSlice cards seamlessly
 * via `IntelligentUiStream.vue` and forwards `ui-action` + `expand-spatial`.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowUp, ArrowUpRight, Check, Palette, Sparkles, X } from '@lucide/vue'
import CompanionAvatar from '@/components/companion/CompanionAvatar.vue'
import PartnerDisplaySizeControl from '@/components/companion/PartnerDisplaySizeControl.vue'
import IntelligentUiStream from '@/components/intelligentUi/IntelligentUiStream.vue'
import { usePartnerDisplaySize } from '@/composables/usePartnerDisplaySize'
import {
  useSessionPartnerBinding,
  type SessionPartnerBinding,
  type SessionPartnerFormat,
  type SessionPartnerOption,
} from '@/composables/useSessionPartnerBinding'
import type { ExpandSpatialEvent, UiActionEvent } from '@/lib/intelligentUi'
import { planAvatar, type AvatarKind } from '@/pets/avatarKind'
import PixelPetSprite from './PixelPetSprite.vue'
import {
  DEFAULT_WHISPER_SUGGESTIONS,
  resolveComposerPresenceFormat,
  type ComposerPetActivityState,
  type ComposerWhisperMessage,
} from './petState'

const props = withDefaults(defineProps<{
  open: boolean
  name?: string
  subtitle?: string
  avatarKind?: AvatarKind
  avatarSrc?: string | null
  petSlug?: string | null
  activityState?: ComposerPetActivityState
  messages?: ComposerWhisperMessage[]
  suggestions?: readonly string[]
  sending?: boolean
  placeholder?: string
  emptyHint?: string
  closeLabel?: string
  popoutLabel?: string
  showPopout?: boolean
  leapingToCanvas?: boolean
  /** Horizontal alignment above the composer. Auto-follows `live2d` -> `'right'`, else `'left'`. */
  anchorSide?: 'left' | 'right' | 'center' | 'auto'
  /** Optional pet horizontal anchor percent (0..100) to align the bottom pointer tail. */
  anchorPercent?: number | null
  /** Optional explicit bottom clearance above ComposerBar top border in px. */
  bottomOffsetPx?: number | null
  /** Localized labels for mid-session avatar switch & autonomous promotion. */
  switchAvatarLabel?: string
  promoteLabel?: string
  promoteConfirmTitle?: string
  promoteIncludeMemoryLabel?: string
  promoteConfirmActionLabel?: string
  formatPetLabel?: string
  formatLive2dLabel?: string
  formatAvatarLabel?: string
}>(), {
  name: 'Session Partner',
  subtitle: "Quick whisper · won't interrupt run",
  avatarKind: 'pet',
  avatarSrc: null,
  petSlug: null,
  activityState: 'idle',
  messages: () => [],
  suggestions: () => DEFAULT_WHISPER_SUGGESTIONS,
  sending: false,
  placeholder: 'Whisper to partner…',
  emptyHint: 'Ask a quick side question without steering the main run.',
  closeLabel: 'Close (Esc)',
  popoutLabel: 'Open companion window',
  showPopout: true,
  leapingToCanvas: false,
  anchorSide: 'auto',
  anchorPercent: null,
  bottomOffsetPx: null,
  switchAvatarLabel: 'Switch session avatar',
  promoteLabel: 'Promote to Autonomous',
  promoteConfirmTitle: 'Promote this session partner into an Autonomous Companion',
  promoteIncludeMemoryLabel: 'Carry session memory summary',
  promoteConfirmActionLabel: 'Promote',
  formatPetLabel: 'Pixel Pet',
  formatLive2dLabel: 'Live2D',
  formatAvatarLabel: 'Avatar',
})

const emit = defineEmits<{
  'send': [text: string]
  'ui-action': [event: UiActionEvent]
  'expand-spatial': [event: ExpandSpatialEvent]
  'close': []
  'open-companion-window': []
  'switch-partner': [binding: SessionPartnerBinding]
  'promote-partner': [payload: { name: string; includeMemory: boolean }]
}>()

const sessionPartnerCatalog = useSessionPartnerBinding()
const displaySize = usePartnerDisplaySize()
const activeToolDrawer = ref<'none' | 'avatar' | 'promote'>('none')
const pickerTab = ref<SessionPartnerFormat>('pet')
const promoteName = ref(props.name)
const promoteIncludeMemory = ref(true)

watch(
  () => [props.name, props.avatarKind] as const,
  ([nextName, nextKind]) => {
    promoteName.value = nextName
    pickerTab.value = resolveComposerPresenceFormat(nextKind)
  },
)

function toggleToolDrawer(mode: 'avatar' | 'promote'): void {
  if (activeToolDrawer.value === mode) {
    activeToolDrawer.value = 'none'
    return
  }
  if (mode === 'avatar') {
    pickerTab.value = resolveComposerPresenceFormat(props.avatarKind)
    void sessionPartnerCatalog.refreshCatalog()
  } else {
    promoteName.value = props.name
  }
  activeToolDrawer.value = mode
}

function handlePickSessionOption(option: SessionPartnerOption): void {
  emit('switch-partner', {
    avatarKind: option.avatarKind,
    slug: option.slug,
    name: option.name,
    avatarSrc: option.avatarSrc ?? null,
    entryModelJson: option.entryModelJson ?? null,
  })

}

function handleConfirmPromote(): void {
  const cleanName = promoteName.value.trim() || props.name
  emit('promote-partner', {
    name: cleanName,
    includeMemory: promoteIncludeMemory.value,
  })
  activeToolDrawer.value = 'none'
}

const draft = ref('')
const bubbleRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLElement | null>(null)
const avatarImgBroken = ref(false)
const parentWidth = ref(0)
const bubbleWidth = ref(0)
let resizeObserver: ResizeObserver | null = null

const presenceFormat = computed(() => resolveComposerPresenceFormat(props.avatarKind))

const avatarPlan = computed(() => {
  if (presenceFormat.value === 'avatar') {
    return planAvatar('avatar', props.avatarSrc || props.petSlug || null, props.name)
  }
  return null
})

watch(
  () => [props.avatarSrc, props.petSlug] as const,
  () => {
    avatarImgBroken.value = false
  },
)

const resolvedAnchorSide = computed<'left' | 'right' | 'center'>(() => {
  if (props.anchorSide !== 'auto') return props.anchorSide
  return presenceFormat.value === 'live2d' ? 'right' : 'left'
})

const resolvedBottomOffsetPx = computed(() => {
  if (typeof props.bottomOffsetPx === 'number' && Number.isFinite(props.bottomOffsetPx)) {
    return props.bottomOffsetPx
  }
  if (props.leapingToCanvas) return 34
  if (presenceFormat.value === 'live2d') return Math.max(60, displaySize.composerLive2dHeightPx.value + 2)
  if (presenceFormat.value === 'avatar') return Math.max(38, displaySize.composerAvatarPx.value + 16)
  return Math.max(36, displaySize.composerPetPx.value + 6)
})

const petAnchorGeometry = computed(() => {
  if (resolvedAnchorSide.value !== 'left') return null
  if (props.leapingToCanvas) {
    return { bubbleLeftPx: 12, tailLeftPx: 54 }
  }
  if (presenceFormat.value === 'avatar') {
    return { bubbleLeftPx: 12, tailLeftPx: 20 }
  }
  if (parentWidth.value <= 0 || bubbleWidth.value <= 0) return null

  // ComposerPetRail uses `left: 14px; right: 14px` and PixelPetSprite center sits ~20px inside walker
  const railInset = 14
  const petCenterOffset = 20
  const railWidth = Math.max(0, parentWidth.value - railInset * 2)
  const pct = typeof props.anchorPercent === 'number' && Number.isFinite(props.anchorPercent)
    ? props.anchorPercent
    : 18
  const petCenterX = railInset + (pct / 100) * railWidth + petCenterOffset

  const maxBubbleLeft = Math.max(12, parentWidth.value - bubbleWidth.value - 12)
  const desiredBubbleLeft = petCenterX > bubbleWidth.value - 28
    ? Math.round(petCenterX - bubbleWidth.value / 2)
    : 12
  const bubbleLeftPx = Math.max(12, Math.min(maxBubbleLeft, desiredBubbleLeft))

  // 10px rotated diamond tail has its bottom point at `left + 5px`
  const tailHalf = 5
  const maxTailLeft = Math.max(22, bubbleWidth.value - 32)
  const tailLeftPx = Math.max(22, Math.min(maxTailLeft, Math.round(petCenterX - bubbleLeftPx - tailHalf)))

  return { bubbleLeftPx, tailLeftPx }
})

const bubbleStyle = computed(() => {
  const style: Record<string, string> = {
    bottom: `calc(100% + ${resolvedBottomOffsetPx.value}px)`,
  }
  if (petAnchorGeometry.value) {
    style.left = `${petAnchorGeometry.value.bubbleLeftPx}px`
  }
  return style
})

const tailStyle = computed(() => {
  if (resolvedAnchorSide.value === 'right') {
    return { right: '29px', left: 'auto' }
  }
  if (resolvedAnchorSide.value === 'center') {
    return { left: '50%', transform: 'translateX(-50%) rotate(45deg)' }
  }
  if (petAnchorGeometry.value) {
    return { left: `${petAnchorGeometry.value.tailLeftPx}px` }
  }
  return { left: '42px' }
})

function syncAnchorGeometry(): void {
  const el = bubbleRef.value
  if (!el) return
  const host = (el.offsetParent as HTMLElement | null) ?? el.parentElement
  parentWidth.value = host ? host.clientWidth : 0
  bubbleWidth.value = el.offsetWidth || el.clientWidth
}

function attachGeometryObserver(): void {
  resizeObserver?.disconnect()
  resizeObserver = null
  const el = bubbleRef.value
  if (!el) return
  syncAnchorGeometry()
  if (typeof ResizeObserver === 'undefined') return
  const host = (el.offsetParent as HTMLElement | null) ?? el.parentElement
  resizeObserver = new ResizeObserver(() => {
    syncAnchorGeometry()
  })
  resizeObserver.observe(el)
  if (host) resizeObserver.observe(host)
}

const hasStreamingAssistant = computed(() => (
  props.messages.some((m) => m.role === 'assistant' && m.streaming)
))

const canSubmit = computed(() => Boolean(draft.value.trim()) && !props.sending)

async function scrollToBottom(): Promise<void> {
  await nextTick()
  if (listRef.value) {
    listRef.value.scrollTop = listRef.value.scrollHeight
  }
}

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) {
      resizeObserver?.disconnect()
      resizeObserver = null
      return
    }
    await nextTick()
    attachGeometryObserver()
    inputRef.value?.focus()
    await scrollToBottom()
  },
  { immediate: true },
)

watch(
  () => [props.anchorPercent, props.avatarKind, props.leapingToCanvas] as const,
  () => {
    if (props.open) {
      void nextTick().then(() => syncAnchorGeometry())
    }
  },
)

watch(
  () => props.messages.length,
  () => {
    if (props.open) void scrollToBottom()
  },
)

function submitText(raw?: string): void {
  const text = (raw ?? draft.value).trim()
  if (!text || props.sending) return
  if (raw === undefined) {
    draft.value = ''
  }
  emit('send', text)
}

function handleInputKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    submitText()
  }
}

function handleGlobalKeydown(event: KeyboardEvent): void {
  if (!props.open) return
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleGlobalKeydown)
  }
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleGlobalKeydown)
  }
})
</script>

<template>
  <section
    v-if="open"
    ref="bubbleRef"
    class="session-whisper"
    :class="`session-whisper--${resolvedAnchorSide}`"
    :style="bubbleStyle"
    role="dialog"
    aria-modal="false"
    :aria-label="`${name} · ${subtitle}`"
    data-testid="session-partner-whisper"
  >
      <!-- Compact Glass Header -->
      <header class="whisper-header">
        <div class="whisper-identity">
          <span class="whisper-mini-avatar" aria-hidden="true">
            <PixelPetSprite
              v-if="presenceFormat === 'pet'"
              :pet-slug="petSlug"
              :activity-state="activityState"
              :size="22"
            />
            <img
              v-else-if="avatarPlan?.kind === 'avatar' && avatarPlan.source === 'image' && avatarPlan.src && !avatarImgBroken"
              class="whisper-mini-img"
              :src="avatarPlan.src"
              :alt="name"
              draggable="false"
              @error="avatarImgBroken = true"
            />
            <CompanionAvatar
              v-else-if="avatarPlan?.kind === 'avatar' && avatarPlan.source === 'preset' && avatarPlan.preset"
              :avatar="avatarPlan.preset"
              :name="name"
              :size="22"
              rounded="circle"
            />
            <span
              v-else-if="avatarPlan?.kind === 'avatar'"
              class="whisper-mini-monogram"
            >{{ avatarPlan.initials }}</span>
            <Sparkles v-else :size="13" class="whisper-mini-sparkle" />
          </span>

          <div class="whisper-title-col">
            <div class="whisper-name-row">
              <span class="whisper-name">{{ name }}</span>
              <span
                class="whisper-live-dot"
                :class="`is-${activityState}`"
                aria-hidden="true"
              />
            </div>
            <p class="whisper-subtitle">{{ subtitle }}</p>
          </div>
        </div>

        <div class="whisper-header-actions">
          <button
            type="button"
            class="whisper-icon-btn"
            :class="{ 'is-active': activeToolDrawer === 'avatar' }"
            :title="switchAvatarLabel"
            :aria-label="switchAvatarLabel"
            data-testid="whisper-switch-avatar-btn"
            @click="toggleToolDrawer('avatar')"
          >
            <Palette :size="13" />
          </button>

          <button
            type="button"
            class="whisper-icon-btn"
            :class="{ 'is-active': activeToolDrawer === 'promote' }"
            :title="promoteLabel"
            :aria-label="promoteLabel"
            data-testid="whisper-promote-btn"
            @click="toggleToolDrawer('promote')"
          >
            <Sparkles :size="13" />
          </button>

          <button
            v-if="showPopout"
            type="button"
            class="whisper-icon-btn"
            :title="popoutLabel"
            :aria-label="popoutLabel"
            data-testid="whisper-popout-btn"
            @click="emit('open-companion-window')"
          >
            <ArrowUpRight :size="13" />
          </button>

          <button
            type="button"
            class="whisper-close-btn"
            :title="closeLabel"
            :aria-label="closeLabel"
            data-testid="whisper-close-btn"
            @click="emit('close')"
          >
            <span class="whisper-esc-tag">Esc</span>
            <X :size="12" />
          </button>
        </div>
      </header>

      <!-- Inline Mid-Session Avatar Switcher Strip -->
      <div
        v-if="activeToolDrawer === 'avatar'"
        class="whisper-inline-drawer"
        data-testid="whisper-avatar-drawer"
      >
        <div class="whisper-format-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            class="whisper-format-tab"
            :class="{ 'is-active': pickerTab === 'pet' }"
            data-testid="whisper-tab-pet"
            @click="pickerTab = 'pet'"
          >{{ formatPetLabel }}</button>
          <button
            type="button"
            role="tab"
            class="whisper-format-tab"
            :class="{ 'is-active': pickerTab === 'live2d' }"
            data-testid="whisper-tab-live2d"
            @click="pickerTab = 'live2d'"
          >{{ formatLive2dLabel }}</button>
          <button
            type="button"
            role="tab"
            class="whisper-format-tab"
            :class="{ 'is-active': pickerTab === 'avatar' }"
            data-testid="whisper-tab-avatar"
            @click="pickerTab = 'avatar'"
          >{{ formatAvatarLabel }}</button>
        </div>
        <div class="whisper-avatar-grid">
          <button
            v-for="option in sessionPartnerCatalog.optionsForFormat(pickerTab)"
            :key="option.id"
            type="button"
            class="whisper-avatar-chip"
            :class="{ 'is-selected': presenceFormat === option.avatarKind && (petSlug === option.slug || avatarSrc === option.avatarSrc) }"
            :data-testid="`whisper-pick-${option.avatarKind}-${option.slug}`"
            @click="handlePickSessionOption(option)"
          >
            <PixelPetSprite v-if="option.avatarKind === 'pet'" :pet-slug="option.slug" :sprite-url="option.avatarSrc ?? null" :size="16" />
            <CompanionAvatar v-else-if="option.avatarKind === 'avatar'" :avatar="option.slug" :name="option.name" :size="16" rounded="circle" />
            <Sparkles v-else :size="12" />
            <span>{{ option.name }}</span>
            <Check
              v-if="presenceFormat === option.avatarKind && (petSlug === option.slug)"
              :size="11"
            />
          </button>
        </div>
        <div class="whisper-size-divider" />
        <PartnerDisplaySizeControl
          mode="compact"
          :surfaces="['composer']"
          :show-presets="false"
        />
      </div>

      <!-- Lightweight Inline Promote-to-Autonomous Confirm Strip -->
      <div
        v-else-if="activeToolDrawer === 'promote'"
        class="whisper-inline-drawer whisper-promote-drawer"
        data-testid="whisper-promote-drawer"
      >
        <p class="whisper-promote-title">{{ promoteConfirmTitle }}</p>
        <div class="whisper-promote-row">
          <input
            v-model="promoteName"
            type="text"
            class="whisper-promote-input"
            data-testid="whisper-promote-name-input"
          />
          <button
            type="button"
            class="whisper-promote-confirm"
            data-testid="whisper-promote-confirm-btn"
            @click="handleConfirmPromote"
          >
            {{ promoteConfirmActionLabel }}
          </button>
        </div>
        <label class="whisper-promote-check">
          <input v-model="promoteIncludeMemory" type="checkbox" />
          <span>{{ promoteIncludeMemoryLabel }}</span>
        </label>
      </div>

      <!-- Compact Scrollable Message Stream -->
      <div
        ref="listRef"
        class="whisper-stream"
        data-testid="whisper-message-list"
      >
        <div
          v-if="!messages.length && !sending"
          class="whisper-empty"
          data-testid="whisper-empty"
        >
          {{ emptyHint }}
        </div>

        <template v-for="msg in messages" :key="msg.id">
          <div
            v-if="msg.role === 'user'"
            class="whisper-msg whisper-msg--user"
            data-testid="whisper-msg-user"
          >
            <div class="whisper-user-pill">{{ msg.content }}</div>
          </div>
          <div
            v-else
            class="whisper-msg whisper-msg--assistant"
            data-testid="whisper-msg-assistant"
          >
            <IntelligentUiStream
              :content="msg.content"
              :streaming="Boolean(msg.streaming)"
              :compact="true"
              :spec-id-prefix="`whisper-${msg.id}`"
              @ui-action="emit('ui-action', $event)"
              @expand-spatial="emit('expand-spatial', $event)"
            />
          </div>
        </template>

        <div
          v-if="sending && !hasStreamingAssistant"
          class="whisper-typing"
          data-testid="whisper-typing"
          aria-live="polite"
        >
          <span /><span /><span />
        </div>
      </div>

      <!-- Quick Suggestion Chips -->
      <div
        v-if="suggestions.length"
        class="whisper-suggestions"
        data-testid="whisper-suggestions"
      >
        <button
          v-for="chip in suggestions"
          :key="chip"
          type="button"
          class="whisper-chip"
          :disabled="sending"
          data-testid="whisper-suggestion-chip"
          @click="submitText(chip)"
        >
          {{ chip }}
        </button>
      </div>

      <!-- Single-Line Sleek Input -->
      <form class="whisper-input-row" @submit.prevent="submitText()">
        <input
          ref="inputRef"
          v-model="draft"
          type="text"
          class="whisper-input"
          :placeholder="placeholder"
          :disabled="sending"
          autocomplete="off"
          data-testid="whisper-input"
          @keydown="handleInputKeydown"
        />
        <button
          type="submit"
          class="whisper-send-btn"
          :disabled="!canSubmit"
          aria-label="Send whisper"
          data-testid="whisper-send-btn"
        >
          <ArrowUp :size="13" />
        </button>
      </form>

      <!-- Subtle Glass Pointer Tail Pointing Down Toward Pet -->
      <span
        class="whisper-tail"
        :style="tailStyle"
        data-testid="whisper-tail"
        aria-hidden="true"
      />
  </section>
</template>

<style scoped>
.session-whisper {
  position: absolute;
  left: 12px;
  z-index: 30;
  width: min(420px, calc(100% - 24px));
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid var(--border-default);
  background: color-mix(in srgb, var(--bg-overlay, var(--surface-section)) 95%, transparent);
  backdrop-filter: blur(20px) saturate(160%);
  -webkit-backdrop-filter: blur(20px) saturate(160%);
  box-shadow: var(--material-glass-highlight), var(--shadow-elevated);
  color: var(--text-primary);
  pointer-events: auto;
  transform-origin: bottom left;
  animation: whisper-pop-in 175ms cubic-bezier(0.16, 1, 0.3, 1);
}

.session-whisper--right {
  left: auto;
  right: 12px;
  transform-origin: bottom right;
}

.session-whisper--center {
  left: 50%;
  transform: translateX(-50%);
  transform-origin: bottom center;
  animation: whisper-pop-in-center 175ms cubic-bezier(0.16, 1, 0.3, 1);
}

/* Header */
.whisper-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 10px 8px 12px;
  border-bottom: 1px solid var(--border-muted);
}

.whisper-identity {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.whisper-mini-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
  flex-shrink: 0;
  overflow: hidden;
}

.whisper-mini-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.whisper-mini-monogram {
  font-size: 10px;
  font-weight: 600;
  color: var(--text-primary);
}

.whisper-mini-sparkle {
  color: var(--text-secondary);
}

.whisper-title-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.whisper-name-row {
  display: flex;
  align-items: center;
  gap: 5px;
}

.whisper-name {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: -0.01em;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.whisper-live-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--accent-success, #10b981);
  flex-shrink: 0;
}

.whisper-live-dot.is-working,
.whisper-live-dot.is-thinking {
  background: var(--accent-info, #38bdf8);
}

.whisper-live-dot.is-approval {
  background: var(--accent-warning, #f59e0b);
}

.whisper-live-dot.is-sleeping {
  background: var(--text-muted);
}

.whisper-subtitle {
  margin: 1px 0 0;
  font-size: 10.5px;
  line-height: 1.25;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.whisper-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.whisper-icon-btn,
.whisper-close-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  height: 24px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.whisper-icon-btn {
  width: 24px;
  padding: 0;
}

.whisper-close-btn {
  padding: 0 6px;
}

.whisper-esc-tag {
  font-size: 10px;
  font-weight: 500;
  font-family: var(--font-mono, monospace);
  opacity: 0.78;
}

.whisper-icon-btn:hover,
.whisper-close-btn:hover,
.whisper-icon-btn.is-active {
  background: var(--surface-hover);
  color: var(--text-primary);
}

/* Inline mid-session Avatar Switcher & Promote drawers */
.whisper-inline-drawer {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px 12px 9px;
  border-bottom: 1px solid var(--border-muted);
  background: color-mix(in srgb, var(--surface-section) 65%, transparent);
}

.whisper-format-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: var(--surface-muted, var(--surface-section));
  border: 1px solid var(--border-muted);
}

.whisper-format-tab {
  height: 22px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.whisper-format-tab.is-active {
  background: var(--surface-raised);
  color: var(--text-primary);
}

.whisper-avatar-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.whisper-size-divider {
  height: 1px;
  margin: 8px 0 4px;
  background: var(--border-primary, var(--border-muted));
}

.whisper-avatar-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 8px;
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
  color: var(--text-primary);
  font-size: 11.5px;
  cursor: pointer;
  transition: background-color 110ms ease, border-color 110ms ease;
}

.whisper-avatar-chip:hover {
  background: var(--surface-hover);
}

.whisper-avatar-chip.is-selected {
  border-color: color-mix(in srgb, var(--text-primary) 45%, var(--border-default));
  background: var(--surface-selected);
  font-weight: 500;
}

.whisper-promote-title {
  margin: 0;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-primary);
}

.whisper-promote-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.whisper-promote-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--border-default);
  background: var(--surface-input, var(--bg-input));
  color: var(--text-primary);
  font-size: 12px;
  outline: none;
}

.whisper-promote-confirm {
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 7px;
  background: var(--bg-primary-button);
  color: var(--text-on-primary);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  flex-shrink: 0;
}

.whisper-promote-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-secondary);
  cursor: pointer;
}

/* Scrollable Stream */
.whisper-stream {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: min(230px, 34vh);
  overflow-y: auto;
  padding: 10px 12px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-primary);
}

.whisper-empty {
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-muted);
  padding: 2px 0;
}

.whisper-msg {
  display: flex;
  min-width: 0;
}

.whisper-msg--user {
  justify-content: flex-end;
}

.whisper-user-pill {
  max-width: 86%;
  padding: 6px 10px;
  border-radius: 11px 11px 3px 11px;
  border: 1px solid var(--border-muted);
  background: var(--surface-raised);
  color: var(--text-primary);
  font-size: 12.5px;
  line-height: 1.4;
  word-break: break-word;
}

.whisper-msg--assistant {
  justify-content: flex-start;
  width: 100%;
  color: var(--text-primary);
}

.whisper-typing {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 2px;
}

.whisper-typing span {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--text-muted);
  animation: whisper-dot 1.2s ease-in-out infinite;
}

.whisper-typing span:nth-child(2) {
  animation-delay: 160ms;
}

.whisper-typing span:nth-child(3) {
  animation-delay: 320ms;
}

/* Quick Suggestion Chips */
.whisper-suggestions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding: 0 12px 8px;
}

.whisper-chip {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--surface-section);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.3;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.whisper-chip:hover:not(:disabled) {
  border-color: var(--border-input-focus, var(--border-default));
  background: var(--surface-hover);
  color: var(--text-primary);
}

.whisper-chip:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* Footer Single-Line Input */
.whisper-input-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 8px 8px 10px;
  border-top: 1px solid var(--border-muted);
}

.whisper-input {
  flex: 1 1 0;
  min-width: 0;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--border-input, var(--border-default));
  border-radius: 9px;
  background: var(--surface-input, var(--bg-input));
  color: var(--text-primary);
  font-size: 12.5px;
  outline: none;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.whisper-input::placeholder {
  color: var(--text-muted);
}

.whisper-input:focus {
  border-color: color-mix(in srgb, var(--text-primary) 34%, var(--border-default));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--text-primary) 7%, transparent);
}

.whisper-send-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: var(--bg-primary-button);
  color: var(--text-on-primary);
  cursor: pointer;
  flex-shrink: 0;
  transition: transform 120ms ease, opacity 120ms ease, background-color 120ms ease;
}

.whisper-send-btn:hover:not(:disabled) {
  background: var(--bg-primary-button-hover);
}

.whisper-send-btn:active:not(:disabled) {
  transform: scale(0.93);
}

.whisper-send-btn:disabled {
  opacity: 0.32;
  cursor: not-allowed;
}

/* Pointer Tail */
.whisper-tail {
  position: absolute;
  bottom: -5px;
  width: 10px;
  height: 10px;
  border-right: 1px solid var(--border-default);
  border-bottom: 1px solid var(--border-default);
  background: color-mix(in srgb, var(--bg-overlay, var(--surface-section)) 96%, transparent);
  transform: rotate(45deg);
  pointer-events: none;
}

/* Pop Entrance Animation */
@keyframes whisper-pop-in {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.97);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes whisper-pop-in-center {
  from {
    opacity: 0;
    transform: translateX(-50%) translateY(6px) scale(0.97);
  }
  to {
    opacity: 1;
    transform: translateX(-50%) translateY(0) scale(1);
  }
}

@keyframes whisper-dot {
  0%, 80%, 100% { opacity: 0.32; transform: translateY(0); }
  40% { opacity: 1; transform: translateY(-2px); }
}

@media (prefers-reduced-motion: reduce) {
  .session-whisper,
  .whisper-typing span {
    animation: none !important;
  }
}
</style>
