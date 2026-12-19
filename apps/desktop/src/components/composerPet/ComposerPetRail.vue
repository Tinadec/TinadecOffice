<script setup lang="ts">
/**
 * Living Session Partner Rail mounted flush on the TOP border ridge of `ComposerBar`.
 *
 * - Zero layout shift (`position: absolute; bottom: 100%; height: 0; overflow: visible`).
 * - Pointer-events live ONLY on interactive pet/control pills so the rail never blocks stream
 *   scrolling, text selection, or composer clicks.
 * - First-class support for all 3 presence formats:
 *   1. `'pet'` (including legacy `'sprite'`): crisp Codex/Tamagotchi pixel creature gently
 *      patrolling the composer top ridge, flipping left/right, blinking on pause, putting on tiny
 *      glasses with a translucent micro-bubble while working, and hopping/waving on approval.
 *   2. `'live2d'`: sleek mini peek-portrait anchored cleanly at the top-right corner with BYO
 *      Cubism WebGL rendering and honest `sdk_not_loaded` fallback.
 *   3. `'avatar'`: calm circular photo/vector/monogram badge with gentle breathing status ring
 *      and compact label anchored at the top-left edge (never pacing awkwardly).
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowUpRight, EyeOff, Sparkles } from '@lucide/vue'
import CompanionAvatar from '@/components/companion/CompanionAvatar.vue'
import { useAgentAvatars } from '@/composables/useAgentAvatars'
import { usePartnerDisplaySize } from '@/composables/usePartnerDisplaySize'
import {
  hasCubismCoreGlobal,
  planAvatar,
  type AvatarKind,
} from '@/pets/avatarKind'
import {
  checkLive2dSdkStatus,
  live2dSdkState,
  mountLive2dStage,
  type Live2dStageController,
} from '@/pets/live2dRuntimeLoader'
import PixelPetSprite from './PixelPetSprite.vue'
import {
  clampPatrolPercent,
  isActiveWorkState,
  readComposerPetHidden,
  resolveComposerPresenceFormat,
  writeComposerPetHidden,
  type ComposerPetActivityState,
  type ComposerPetFacing,
} from './petState'

const props = withDefaults(defineProps<{
  avatarKind?: AvatarKind
  avatarSrc?: string | null
  petSlug?: string | null
  name?: string
  activityState?: ComposerPetActivityState
  statusHint?: string | null
  leapingToCanvas?: boolean
  whisperOpen?: boolean
  /**
   * Optional controlled hidden override. When omitted (`undefined`), persists cleanly to
   * `localStorage['tinadec.composerPet.hidden.v1']`.
   */
  hidden?: boolean | undefined
  /** Optional Live2D model3.json entry path when `avatarKind === 'live2d'`. */
  live2dEntryModelJson?: string | null
  /** Localized/customizable short labels (clean English defaults). */
  onCanvasLabel?: string
  hideLabel?: string
  showLabel?: string
  openWindowLabel?: string
  live2dFallbackLabel?: string
  /** Bind `Alt+Space` global shortcut to toggle the inline whisper bubble. */
  enableHotkey?: boolean
}>(), {
  avatarKind: 'pet',
  avatarSrc: null,
  petSlug: null,
  name: 'Session Partner',
  activityState: 'idle',
  statusHint: null,
  leapingToCanvas: false,
  whisperOpen: false,
  hidden: undefined,
  live2dEntryModelJson: null,
  onCanvasLabel: 'On canvas…',
  hideLabel: 'Hide partner',
  showLabel: 'Show partner',
  openWindowLabel: 'Open companion window',
  live2dFallbackLabel: 'Live2D · SDK needed',
  enableHotkey: true,
})

const emit = defineEmits<{
  'toggle-whisper': []
  'toggle-hidden': [hidden: boolean]
  'open-companion-window': []
}>()

// ── Hide persistence (`tinadec.composerPet.hidden.v1`) ───────────────
const storedHidden = ref<boolean>(readComposerPetHidden())
const isHidden = computed<boolean>(() => (
  typeof props.hidden === 'boolean' ? props.hidden : storedHidden.value
))

watch(
  () => props.hidden,
  (next) => {
    if (typeof next === 'boolean') {
      storedHidden.value = next
      writeComposerPetHidden(next)
    }
  },
)

function setHidden(next: boolean): void {
  storedHidden.value = next
  writeComposerPetHidden(next)
  emit('toggle-hidden', next)
}

function handleHideClick(event: MouseEvent): void {
  event.stopPropagation()
  setHidden(true)
}

function handleRestoreClick(): void {
  setHidden(false)
}

function handleOpenWindowClick(event: MouseEvent): void {
  event.stopPropagation()
  emit('open-companion-window')
}

// ── 3-Format Unified Presence Plan ───────────────────────────────────
const presenceFormat = computed(() => resolveComposerPresenceFormat(props.avatarKind))
const { urlForSlug } = useAgentAvatars()
const displaySize = usePartnerDisplaySize()

const live2dPeekFrameStyle = computed(() => ({
  width: `${Math.max(44, displaySize.composerLive2dWidthPx.value - 4)}px`,
  height: `${Math.max(40, displaySize.composerLive2dHeightPx.value - 12)}px`,
}))
const live2dPeekCanvasStyle = computed(() => ({
  width: `${displaySize.composerLive2dWidthPx.value}px`,
  height: `${displaySize.composerLive2dHeightPx.value}px`,
}))
const avatarRingStyle = computed(() => ({
  width: `${displaySize.composerAvatarPx.value + 4}px`,
  height: `${displaySize.composerAvatarPx.value + 4}px`,
}))

const resolvedSpriteUrl = computed<string | null>(() => {
  if (presenceFormat.value !== 'pet') return null
  if (props.avatarSrc?.trim()) return props.avatarSrc.trim()
  if (props.petSlug?.trim()) {
    const installedUrl = urlForSlug(props.petSlug.trim())
    return installedUrl || null
  }
  return null
})

const sdkReady = computed(() => hasCubismCoreGlobal() || live2dSdkState.value.ready)

const presencePlan = computed(() => {
  if (presenceFormat.value === 'live2d') {
    return planAvatar('live2d', props.petSlug || props.avatarSrc || 'live2d-partner', props.name, {
      live2dSdkReady: sdkReady.value,
    })
  }
  if (presenceFormat.value === 'avatar') {
    return planAvatar('avatar', props.avatarSrc || props.petSlug || null, props.name)
  }
  return planAvatar('pet', props.petSlug || 'mochi', props.name, {
    hasSpriteAtlas: Boolean(resolvedSpriteUrl.value),
    allowBuiltinPetFallback: true,
  })
})

const avatarImageBroken = ref(false)
watch(
  () => [props.avatarSrc, props.petSlug] as const,
  () => {
    avatarImageBroken.value = false
  },
)

const avatarImageSrc = computed<string | null>(() => {
  if (avatarImageBroken.value) return null
  if (presencePlan.value.kind === 'avatar' && presencePlan.value.source === 'image') {
    return presencePlan.value.src
  }
  return null
})

const avatarPresetValue = computed<string | null>(() => {
  if (presencePlan.value.kind === 'avatar' && presencePlan.value.source === 'preset') {
    return presencePlan.value.preset
  }
  return null
})

const avatarInitialsText = computed<string>(() => {
  if (presencePlan.value.kind === 'avatar') return presencePlan.value.initials
  const clean = props.name.trim()
  return clean ? clean.slice(0, 2).toUpperCase() : 'AI'
})

// ── Live2D Mini Peek-Portrait Stage ──────────────────────────────────
const live2dCanvasRef = ref<HTMLCanvasElement | null>(null)
const live2dLoadFailed = ref(false)
let live2dController: Live2dStageController | null = null

const live2dCanRenderWebGl = computed(() => (
  presencePlan.value.kind === 'live2d'
  && presencePlan.value.ready
  && !live2dLoadFailed.value
  && !isHidden.value
  && !props.leapingToCanvas
))

function disposeLive2d(): void {
  live2dController?.dispose()
  live2dController = null
}

function mapActivityToLive2dState(state: ComposerPetActivityState): string {
  if (state === 'working' || state === 'thinking') return 'working'
  if (state === 'approval') return 'waving'
  if (state === 'completed') return 'celebrate'
  if (state === 'sleeping') return 'sleep'
  return 'idle'
}

watch(
  () => [presenceFormat.value, props.petSlug, sdkReady.value] as const,
  ([format]) => {
    live2dLoadFailed.value = false
    if (format === 'live2d' && !sdkReady.value && !live2dSdkState.value.checked) {
      void checkLive2dSdkStatus()
    }
  },
  { immediate: true },
)

watch(
  [
    live2dCanvasRef,
    () => (live2dCanRenderWebGl.value && presencePlan.value.kind === 'live2d' ? presencePlan.value.modelId : ''),
    () => props.live2dEntryModelJson,
  ] as const,
  ([canvasEl, modelId, entryJson]) => {
    disposeLive2d()
    if (!canvasEl || !modelId) return
    live2dController = mountLive2dStage(canvasEl, {
      modelId,
      entryModelJson: entryJson,
      getDynamicState: () => ({
        state: mapActivityToLive2dState(props.activityState),
        speaking: props.activityState === 'working',
        emotion: props.activityState === 'thinking' ? 'thinking' : props.activityState === 'completed' ? 'happy' : null,
      }),
      onError: () => {
        live2dLoadFailed.value = true
      },
    })
  },
  { immediate: true },
)

watch(
  () => props.activityState,
  () => {
    live2dController?.notifyStateChange()
  },
)

// ── Gentle Ridge Patrol Motion (Pet format only) ─────────────────────
// Start gently right-of-center facing left so the Welcome screen keeps a balanced
// asymmetrical rhythm against the left-aligned 18px title.
const patrolPercent = ref(72)
const facing = ref<ComposerPetFacing>('left')
const isWalking = ref(false)
const patrolDurationMs = ref(2400)
const isHovered = ref(false)

let patrolTimer: ReturnType<typeof setTimeout> | null = null
let reducedMotion = false

function clearPatrolTimer(): void {
  if (patrolTimer) clearTimeout(patrolTimer)
  patrolTimer = null
}

function canPatrol(): boolean {
  return (
    presenceFormat.value === 'pet'
    && props.activityState === 'idle'
    && !props.whisperOpen
    && !props.leapingToCanvas
    && !isHidden.value
    && !isHovered.value
    && !reducedMotion
  )
}

function scheduleNextPatrol(initial = false): void {
  clearPatrolTimer()
  if (!canPatrol()) {
    isWalking.value = false
    return
  }

  const pauseMs = initial ? 2200 : 3200 + Math.round(Math.random() * 1800)
  isWalking.value = false
  patrolTimer = setTimeout(() => {
    if (!canPatrol()) {
      isWalking.value = false
      return
    }
    const current = patrolPercent.value
    // Pick a gentle nearby target along the safe middle 12%..72% ridge
    const delta = (Math.random() > 0.5 ? 1 : -1) * (14 + Math.round(Math.random() * 18))
    let target = clampPatrolPercent(current + delta, 12, 72)
    if (Math.abs(target - current) < 8) {
      target = current > 42 ? 18 : 62
    }
    facing.value = target >= current ? 'right' : 'left'
    const distance = Math.abs(target - current)
    const duration = Math.max(1400, Math.min(3400, Math.round(distance * 95)))
    patrolDurationMs.value = duration
    isWalking.value = true
    patrolPercent.value = target

    patrolTimer = setTimeout(() => {
      isWalking.value = false
      scheduleNextPatrol(false)
    }, duration)
  }, pauseMs)
}

watch(
  () => [
    presenceFormat.value,
    props.activityState,
    props.whisperOpen,
    props.leapingToCanvas,
    isHidden.value,
    isHovered.value,
  ] as const,
  () => {
    if (canPatrol()) {
      scheduleNextPatrol(false)
    } else {
      clearPatrolTimer()
      isWalking.value = false
    }
  },
)

// ── Micro-bubble & Status Presentation ───────────────────────────────
const cleanStatusHint = computed(() => props.statusHint?.trim() || '')

const showMicroBubble = computed(() => {
  if (props.leapingToCanvas || props.whisperOpen || isHidden.value) return false
  if (isActiveWorkState(props.activityState) && cleanStatusHint.value) return true
  if (props.activityState === 'approval' && cleanStatusHint.value) return true
  return false
})

const statusTone = computed<'neutral' | 'working' | 'approval' | 'completed' | 'sleeping'>(() => {
  if (props.activityState === 'working' || props.activityState === 'thinking') return 'working'
  if (props.activityState === 'approval') return 'approval'
  if (props.activityState === 'completed') return 'completed'
  if (props.activityState === 'sleeping') return 'sleeping'
  return 'neutral'
})

const petWrapperStyle = computed(() => ({
  left: `${patrolPercent.value}%`,
  transitionDuration: isWalking.value ? `${patrolDurationMs.value}ms` : '220ms',
}))

// ── Optional Alt+Space Hotkey ────────────────────────────────────────
function onGlobalKeydown(event: KeyboardEvent): void {
  if (!props.enableHotkey) return
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.code === 'Space') {
    event.preventDefault()
    emit('toggle-whisper')
  }
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onGlobalKeydown)
  }
  if (canPatrol()) {
    scheduleNextPatrol(true)
  }
})

onBeforeUnmount(() => {
  clearPatrolTimer()
  disposeLive2d()
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onGlobalKeydown)
  }
})

defineExpose({
  patrolPercent,
  facing,
  isWalking,
  isHidden,
  presenceFormat,
  presencePlan,
})
</script>

<template>
  <div
    class="composer-pet-rail"
    :class="[
      `composer-pet-rail--${presenceFormat}`,
      `composer-pet-rail--tone-${statusTone}`,
      {
        'is-hidden': isHidden,
        'is-leaping': leapingToCanvas,
        'is-whisper-open': whisperOpen,
      },
    ]"
    :data-presence-format="presenceFormat"
    :data-activity-state="activityState"
    :data-leaping-to-canvas="leapingToCanvas ? 'true' : 'false'"
    :data-pet-hidden="isHidden ? 'true' : 'false'"
    data-testid="composer-pet-rail"
  >
    <!-- Hidden state: subtle unobtrusive peek tab at top-right to bring the partner back -->
    <button
      v-if="isHidden"
      type="button"
      class="composer-pet-restore"
      :title="showLabel"
      :aria-label="showLabel"
      data-testid="composer-pet-restore"
      @click="handleRestoreClick"
    >
      <span class="composer-pet-restore-paw" aria-hidden="true">
        <svg viewBox="0 0 12 10" width="11" height="9" shape-rendering="crispEdges">
          <rect x="2" y="1" width="2" height="2" fill="currentColor" />
          <rect x="8" y="1" width="2" height="2" fill="currentColor" />
          <rect x="5" y="0" width="2" height="2" fill="currentColor" />
          <rect x="3" y="4" width="6" height="4" fill="currentColor" />
          <rect x="4" y="3" width="4" height="1" fill="currentColor" />
        </svg>
      </span>
    </button>

    <!-- Leaping to 2D Canvas state: subtle paw-trail pill resting cleanly on the ridge -->
    <button
      v-else-if="leapingToCanvas"
      type="button"
      class="composer-pet-canvas-trail"
      :title="`${name} · ${onCanvasLabel}`"
      :aria-label="`${name} · ${onCanvasLabel}`"
      :aria-expanded="whisperOpen ? 'true' : 'false'"
      data-testid="composer-pet-canvas-trail"
      @click="emit('toggle-whisper')"
    >
      <span class="canvas-trail-paws" aria-hidden="true">
        <span class="trail-dot trail-dot--1" />
        <span class="trail-dot trail-dot--2" />
        <svg viewBox="0 0 12 10" width="10" height="8" shape-rendering="crispEdges">
          <rect x="2" y="1" width="2" height="2" fill="currentColor" />
          <rect x="8" y="1" width="2" height="2" fill="currentColor" />
          <rect x="5" y="0" width="2" height="2" fill="currentColor" />
          <rect x="3" y="4" width="6" height="4" fill="currentColor" />
        </svg>
      </span>
      <span class="canvas-trail-label">{{ onCanvasLabel }}</span>
    </button>

    <!-- FORMAT 1: Living Pixel Pet walking along the top ridge -->
    <div
      v-else-if="presenceFormat === 'pet'"
      class="composer-pet-walker"
      :class="{ 'is-walking': isWalking, 'is-whisper-open': whisperOpen }"
      :style="petWrapperStyle"
      data-testid="composer-pet-walker"
      @mouseenter="isHovered = true"
      @mouseleave="isHovered = false"
    >
      <button
        type="button"
        class="composer-pet-trigger"
        :title="`${name} (Alt+Space)`"
        :aria-label="name"
        :aria-expanded="whisperOpen ? 'true' : 'false'"
        data-testid="composer-pet-trigger"
        @click="emit('toggle-whisper')"
      >
        <PixelPetSprite
          :pet-slug="petSlug"
          :sprite-url="resolvedSpriteUrl"
          :activity-state="activityState"
          :walking="isWalking"
          :facing="facing"
          :size="displaySize.composerPetPx.value"
        />
        <span
          v-if="activityState === 'approval'"
          class="composer-pet-alert-dot"
          data-testid="composer-pet-approval-dot"
          aria-hidden="true"
        />
      </button>

      <!-- Translucent 3-5 word working/approval micro-bubble -->
      <button
        v-if="showMicroBubble"
        type="button"
        class="composer-pet-micro-bubble"
        :class="`is-${statusTone}`"
        data-testid="composer-pet-micro-bubble"
        @click="emit('toggle-whisper')"
      >
        <span class="micro-bubble-dot" aria-hidden="true" />
        <span class="micro-bubble-text">{{ cleanStatusHint }}</span>
      </button>

      <!-- Subtle hover-only hide button (zero resting clutter) -->
      <button
        type="button"
        class="composer-pet-hide-btn"
        :title="hideLabel"
        :aria-label="hideLabel"
        data-testid="composer-pet-hide"
        @click="handleHideClick"
      >
        <EyeOff :size="10" />
      </button>
    </div>

    <!-- FORMAT 2: Sleek Live2D Mini Peek-Portrait perched on the top-right corner -->
    <div
      v-else-if="presenceFormat === 'live2d'"
      class="composer-live2d-peek"
      :class="[`is-${statusTone}`, { 'is-whisper-open': whisperOpen }]"
      :data-live2d-status="presencePlan.kind === 'live2d' && presencePlan.ready ? 'ready' : 'sdk_not_loaded'"
      data-testid="composer-pet-live2d"
      @mouseenter="isHovered = true"
      @mouseleave="isHovered = false"
    >
      <button
        v-if="showMicroBubble"
        type="button"
        class="composer-pet-micro-bubble composer-pet-micro-bubble--left"
        :class="`is-${statusTone}`"
        data-testid="composer-pet-micro-bubble"
        @click="emit('toggle-whisper')"
      >
        <span class="micro-bubble-dot" aria-hidden="true" />
        <span class="micro-bubble-text">{{ cleanStatusHint }}</span>
      </button>

      <button
        type="button"
        class="live2d-peek-frame"
        :style="live2dPeekFrameStyle"
        :title="presencePlan.kind === 'live2d' && !presencePlan.ready ? `${name} · ${live2dFallbackLabel}` : `${name} (Alt+Space)`"
        :aria-label="name"
        :aria-expanded="whisperOpen ? 'true' : 'false'"
        data-testid="composer-pet-trigger"
        @click="emit('toggle-whisper')"
      >
        <canvas
          v-if="live2dCanRenderWebGl"
          ref="live2dCanvasRef"
          class="live2d-peek-canvas"
          :style="live2dPeekCanvasStyle"
          :width="Math.max(96, displaySize.composerLive2dWidthPx.value * 2)"
          :height="Math.max(108, displaySize.composerLive2dHeightPx.value * 2)"
          data-testid="composer-live2d-canvas"
        />
        <span
          v-else
          class="live2d-peek-fallback"
          data-testid="composer-live2d-fallback"
        >
          <Sparkles :size="15" class="live2d-peek-icon" />
          <span class="live2d-peek-tag">Live2D</span>
        </span>
        <span class="live2d-mood-dot" :class="`is-${statusTone}`" aria-hidden="true" />
      </button>

      <div class="composer-peek-actions">
        <button
          type="button"
          class="composer-peek-action-btn"
          :title="openWindowLabel"
          :aria-label="openWindowLabel"
          @click="handleOpenWindowClick"
        >
          <ArrowUpRight :size="10" />
        </button>
        <button
          type="button"
          class="composer-peek-action-btn"
          :title="hideLabel"
          :aria-label="hideLabel"
          data-testid="composer-pet-hide"
          @click="handleHideClick"
        >
          <EyeOff :size="10" />
        </button>
      </div>
    </div>

    <!-- FORMAT 3: Calm, refined circular Avatar Badge on the top-left edge -->
    <div
      v-else
      class="composer-avatar-badge"
      :class="[`is-${statusTone}`, { 'is-whisper-open': whisperOpen }]"
      data-testid="composer-pet-avatar"
      @mouseenter="isHovered = true"
      @mouseleave="isHovered = false"
    >
      <button
        type="button"
        class="avatar-badge-pill"
        :title="`${name} (Alt+Space)`"
        :aria-label="name"
        :aria-expanded="whisperOpen ? 'true' : 'false'"
        data-testid="composer-pet-trigger"
        @click="emit('toggle-whisper')"
      >
        <span class="avatar-ring" :class="`is-${statusTone}`" :style="avatarRingStyle">
          <img
            v-if="avatarImageSrc"
            class="avatar-ring-img"
            :src="avatarImageSrc"
            :alt="name"
            draggable="false"
            @error="avatarImageBroken = true"
          />
          <CompanionAvatar
            v-else-if="avatarPresetValue"
            :avatar="avatarPresetValue"
            :name="name"
            :size="displaySize.composerAvatarPx.value"
            rounded="circle"
          />
          <span v-else class="avatar-ring-monogram" data-testid="composer-avatar-monogram">
            {{ avatarInitialsText }}
          </span>
          <span class="avatar-status-dot" :class="`is-${statusTone}`" aria-hidden="true" />
        </span>

        <span class="avatar-badge-meta">
          <span class="avatar-badge-name">{{ name }}</span>
          <span
            v-if="cleanStatusHint"
            class="avatar-badge-status"
            data-testid="composer-pet-micro-bubble"
          >{{ cleanStatusHint }}</span>
        </span>
      </button>

      <button
        type="button"
        class="composer-pet-hide-btn composer-pet-hide-btn--inline"
        :title="hideLabel"
        :aria-label="hideLabel"
        data-testid="composer-pet-hide"
        @click="handleHideClick"
      >
        <EyeOff :size="10" />
      </button>
    </div>
  </div>
</template>

<style scoped>
/* Zero-height absolute rail anchored flush on the top ridge of ComposerBar */
.composer-pet-rail {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 100%;
  height: 0;
  overflow: visible;
  pointer-events: none;
  z-index: 12;
}

/* ── Format 1: Pixel Pet Walker ───────────────────────────────────── */
.composer-pet-walker {
  position: absolute;
  bottom: -2px;
  display: inline-flex;
  align-items: flex-end;
  pointer-events: auto;
  transition-property: left;
  transition-timing-function: linear;
  will-change: left;
}

.composer-pet-trigger {
  position: relative;
  display: inline-flex;
  align-items: flex-end;
  justify-content: center;
  padding: 2px 3px 0;
  margin: 0;
  border: 0;
  border-radius: 10px 10px 4px 4px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: transform 150ms cubic-bezier(0.16, 1, 0.3, 1);
}

.composer-pet-trigger:hover {
  transform: translateY(-2px);
}

.composer-pet-trigger:active {
  transform: translateY(0) scale(0.96);
}

.composer-pet-trigger:focus-visible,
.composer-pet-micro-bubble:focus-visible,
.composer-pet-hide-btn:focus-visible,
.composer-pet-restore:focus-visible,
.composer-pet-canvas-trail:focus-visible,
.live2d-peek-frame:focus-visible,
.avatar-badge-pill:focus-visible,
.composer-peek-action-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 55%, transparent);
  outline-offset: 2px;
}

.composer-pet-alert-dot {
  position: absolute;
  top: 1px;
  right: 0;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #f59e0b;
  box-shadow: 0 0 0 2px var(--bg-overlay, var(--bg-primary));
  animation: pet-pulse-amber 1.8s ease-in-out infinite;
}

/* Translucent 3-5 word working/approval micro-bubble */
.composer-pet-micro-bubble {
  position: absolute;
  left: calc(100% + 4px);
  bottom: 9px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 196px;
  padding: 3px 9px 3px 7px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: color-mix(in srgb, var(--bg-overlay, var(--surface-section)) 92%, transparent);
  backdrop-filter: blur(12px) saturate(150%);
  -webkit-backdrop-filter: blur(12px) saturate(150%);
  color: var(--text-primary);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.3;
  letter-spacing: -0.01em;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: var(--shadow-panel);
  animation: pet-bubble-in 170ms cubic-bezier(0.16, 1, 0.3, 1);
  transition:
    background-color 140ms ease,
    border-color 140ms ease,
    transform 140ms ease;
}

.composer-pet-micro-bubble--left {
  left: auto;
  right: calc(100% + 8px);
  bottom: 12px;
}

.composer-pet-micro-bubble:hover {
  transform: translateY(-1px);
}

.micro-bubble-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--text-muted);
}

.composer-pet-micro-bubble.is-working .micro-bubble-dot {
  background: #38bdf8;
  box-shadow: 0 0 6px rgba(56, 189, 248, 0.65);
  animation: pet-dot-breathe 1.4s ease-in-out infinite;
}

.composer-pet-micro-bubble.is-approval .micro-bubble-dot {
  background: #f59e0b;
  box-shadow: 0 0 6px rgba(245, 158, 11, 0.65);
}

.composer-pet-micro-bubble.is-completed .micro-bubble-dot {
  background: #10b981;
}

.micro-bubble-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Hover-only micro hide button */
.composer-pet-hide-btn {
  position: absolute;
  top: -4px;
  left: -8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-overlay, var(--surface-section));
  color: var(--text-muted);
  cursor: pointer;
  opacity: 0;
  transform: scale(0.86);
  transition:
    opacity 150ms ease,
    transform 150ms ease,
    color 120ms ease,
    background-color 120ms ease;
}

.composer-pet-walker:hover .composer-pet-hide-btn,
.composer-pet-walker:focus-within .composer-pet-hide-btn,
.composer-avatar-badge:hover .composer-pet-hide-btn,
.composer-avatar-badge:focus-within .composer-pet-hide-btn {
  opacity: 1;
  transform: scale(1);
}

.composer-pet-hide-btn:hover {
  color: var(--text-primary);
  background: var(--surface-hover);
}

.composer-pet-hide-btn--inline {
  position: static;
  margin-left: 4px;
}

/* ── Hidden State Restore Tab ─────────────────────────────────────── */
.composer-pet-restore {
  position: absolute;
  right: 8px;
  bottom: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 15px;
  padding: 0;
  border: 1px solid var(--border-muted);
  border-bottom: 0;
  border-radius: 7px 7px 0 0;
  background: var(--surface-section);
  color: var(--text-muted);
  pointer-events: auto;
  cursor: pointer;
  opacity: 0.72;
  transition: opacity 140ms ease, color 140ms ease, height 140ms ease;
}

.composer-pet-restore:hover {
  opacity: 1;
  height: 18px;
  color: var(--text-primary);
}

.composer-pet-restore-paw {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

/* ── Leaping to 2D Canvas Paw-Trail Indicator ─────────────────────── */
.composer-pet-canvas-trail {
  position: absolute;
  left: 16px;
  bottom: 5px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px 3px 8px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: color-mix(in srgb, var(--bg-overlay, var(--surface-section)) 92%, transparent);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.25;
  pointer-events: auto;
  cursor: pointer;
  box-shadow: var(--shadow-card-subtle);
  animation: pet-trail-in 240ms cubic-bezier(0.16, 1, 0.3, 1);
  transition: color 140ms ease, border-color 140ms ease, transform 140ms ease;
}

.composer-pet-canvas-trail:hover {
  color: var(--text-primary);
  transform: translateY(-1px);
}

.canvas-trail-paws {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--text-muted);
}

.trail-dot {
  width: 2.5px;
  height: 2.5px;
  border-radius: 999px;
  background: currentColor;
}

.trail-dot--1 { opacity: 0.35; }
.trail-dot--2 { opacity: 0.65; }

/* ── Format 2: Frameless Live2D Mini Peek-Portrait (Top-Right Corner) ───────── */
.composer-live2d-peek {
  position: absolute;
  right: 44px;
  bottom: -2px;
  display: inline-flex;
  align-items: flex-end;
  pointer-events: auto;
}

.live2d-peek-frame {
  position: relative;
  display: inline-flex;
  align-items: flex-end;
  justify-content: center;
  width: 52px;
  height: 46px;
  padding: 0;
  border-radius: 14px 14px 2px 2px;
  border: 0;
  background: transparent;
  overflow: visible;
  cursor: pointer;
  box-shadow: none;
  animation: live2d-breathe 3.6s ease-in-out infinite;
  transition: transform 160ms cubic-bezier(0.16, 1, 0.3, 1);
}

.live2d-peek-frame:hover {
  transform: translateY(-2px);
}

.live2d-peek-canvas {
  display: block;
  width: 56px;
  height: 58px;
  pointer-events: none;
}

.live2d-peek-fallback {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  width: 48px;
  height: 46px;
  padding: 4px 4px 3px;
  border-radius: 16px 16px 4px 4px;
  background: color-mix(in srgb, var(--surface-raised, var(--surface-section)) 72%, transparent);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  color: var(--text-secondary);
}

@keyframes live2d-breathe {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-1.5px); }
}

.live2d-peek-icon {
  opacity: 0.78;
}

.live2d-peek-tag {
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-muted);
}

.live2d-mood-dot {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--text-muted);
  opacity: 0.5;
}

.live2d-mood-dot.is-working {
  background: #38bdf8;
  opacity: 1;
  animation: pet-dot-breathe 1.4s ease-in-out infinite;
}

.live2d-mood-dot.is-approval {
  background: #f59e0b;
  opacity: 1;
  animation: pet-pulse-amber 1.8s ease-in-out infinite;
}

.live2d-mood-dot.is-completed {
  background: #10b981;
  opacity: 1;
}

.composer-peek-actions {
  position: absolute;
  top: -7px;
  right: -6px;
  display: inline-flex;
  gap: 3px;
  opacity: 0;
  transform: translateY(2px);
  transition: opacity 150ms ease, transform 150ms ease;
}

.composer-live2d-peek:hover .composer-peek-actions,
.composer-live2d-peek:focus-within .composer-peek-actions {
  opacity: 1;
  transform: translateY(0);
}

.composer-peek-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-overlay, var(--surface-section));
  color: var(--text-muted);
  cursor: pointer;
}

.composer-peek-action-btn:hover {
  color: var(--text-primary);
  background: var(--surface-hover);
}

/* ── Format 3: Calm Circular Avatar Badge (Top-Left Edge) ─────────── */
.composer-avatar-badge {
  position: absolute;
  left: 6px;
  bottom: 6px;
  display: inline-flex;
  align-items: center;
  pointer-events: auto;
}

.avatar-badge-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 260px;
  padding: 3px 10px 3px 4px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: color-mix(in srgb, var(--bg-overlay, var(--surface-section)) 92%, transparent);
  backdrop-filter: blur(12px) saturate(150%);
  -webkit-backdrop-filter: blur(12px) saturate(150%);
  color: var(--text-primary);
  cursor: pointer;
  box-shadow: var(--shadow-card-subtle);
  transition: transform 140ms ease, border-color 140ms ease, background-color 140ms ease;
}

.avatar-badge-pill:hover {
  transform: translateY(-1px);
}

.avatar-ring {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 1.5px solid var(--border-default);
  background: var(--surface-raised);
  flex-shrink: 0;
  transition: border-color 200ms ease, box-shadow 200ms ease;
}

.avatar-ring.is-working {
  border-color: #38bdf8;
  box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.22);
  animation: avatar-ring-breathe 2.2s ease-in-out infinite;
}

.avatar-ring.is-approval {
  border-color: #f59e0b;
  box-shadow: 0 0 0 2px rgba(245, 158, 11, 0.26);
}

.avatar-ring.is-completed {
  border-color: #10b981;
}

.avatar-ring-img {
  width: 100%;
  height: 100%;
  border-radius: 999px;
  object-fit: cover;
  display: block;
}

.avatar-ring-monogram {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--text-primary);
  line-height: 1;
}

.avatar-status-dot {
  position: absolute;
  right: -1px;
  bottom: -1px;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  border: 1.5px solid var(--bg-overlay, var(--bg-primary));
  background: #10b981;
}

.avatar-status-dot.is-working {
  background: #38bdf8;
}

.avatar-status-dot.is-approval {
  background: #f59e0b;
}

.avatar-status-dot.is-sleeping {
  background: var(--text-muted);
}

.avatar-badge-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 11px;
  line-height: 1.25;
}

.avatar-badge-name {
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
}

.avatar-badge-status {
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.avatar-badge-status::before {
  content: '·';
  margin-right: 5px;
  opacity: 0.5;
}

/* ── Transitions & Keyframes ──────────────────────────────────────── */
@keyframes pet-bubble-in {
  from {
    opacity: 0;
    transform: translateY(3px) scale(0.97);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes pet-trail-in {
  from {
    opacity: 0;
    transform: translateY(4px) scale(0.96);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes pet-dot-breathe {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.85); }
}

@keyframes pet-pulse-amber {
  0%, 100% { box-shadow: 0 0 0 2px var(--bg-overlay, var(--bg-primary)), 0 0 0 3px rgba(245, 158, 11, 0.35); }
  50% { box-shadow: 0 0 0 2px var(--bg-overlay, var(--bg-primary)), 0 0 0 6px rgba(245, 158, 11, 0); }
}

@keyframes avatar-ring-breathe {
  0%, 100% { box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.22); }
  50% { box-shadow: 0 0 0 4px rgba(56, 189, 248, 0.08); }
}

@media (prefers-reduced-motion: reduce) {
  .composer-pet-walker,
  .composer-pet-alert-dot,
  .micro-bubble-dot,
  .avatar-ring,
  .live2d-mood-dot {
    animation: none !important;
    transition: none !important;
  }
}
</style>
