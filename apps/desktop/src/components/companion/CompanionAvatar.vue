<script lang="ts">
export interface CompanionAvatarIdentity {
  id?: string | null
  name?: string | null
  avatar?: string | null
}
</script>

<script setup lang="ts">
/**
 * Clean, crisp avatar component for Companion Bots.
 *
 * Rendering order (never produces gray <PawPrint /> or generic <Layers /> fallbacks):
 * 1. Custom uploaded image (`img:<id>` or direct URL/data-URL) -> square cropped `<img>` with
 *    automatic fallback to the Bot's deterministic vector character on load error.
 * 2. Built-in vector preset (`vector:<shape>:<color>`) or explicit `shape` override -> SVG
 *    silhouette with eye cutouts and theme-aware ink palette.
 * 3. Legacy 8-frame pixel pet slug -> cropped first frame when the sprite is installed, else
 *    graceful fallback to the deterministic vector character.
 * 4. Imported Live2D model binding or unconfigured/empty avatar -> deterministic vector character
 *    + vivid ink hashed from the Bot's ID or display name.
 */
import { computed, ref, watch } from 'vue'
import { useAgentAvatars } from '@/composables/useAgentAvatars'
import {
  COMPANION_CHARACTERS,
  COMPANION_INKS,
  inkCssVar,
  nextAvatarMaskId,
  resolveCompanionAvatar,
  resolveInkId,
  type CompanionCharacterId,
  type CompanionInkId,
} from './avatarCatalog'

const props = withDefaults(defineProps<{
  /** Shorthand: pass a CompanionSummary / CompanionDetail / minimal identity object. */
  companion?: CompanionAvatarIdentity | null
  /** Explicit Bot ID (used for deterministic fallback hash when `companion` is omitted). */
  companionId?: string | null
  /** Explicit Bot display name (used for fallback hash when ID is absent). */
  name?: string | null
  /** Stored avatar value (`vector:<shape>:<color>`, `img:<id>`, sprite slug, Live2D id, or empty). */
  avatar?: string | null
  /** Direct image URL/data-URL override (e.g. instant local preview while editing). */
  imageSrc?: string | null
  /** Explicit built-in vector character override (e.g. character picker swatches). */
  shape?: CompanionCharacterId | string | null
  /** Explicit ink palette id (`indigo`, `aurora`, ...) or `#RRGGBB` hex override. */
  color?: CompanionInkId | string | null
  /** Optional imported Live2D model IDs so Live2D bindings are recognized cleanly. */
  live2dIds?: readonly string[]
  /** Square pixel dimension (width = height). */
  size?: number
  /** Accessible label. When empty, the avatar is decorative (`aria-hidden="true"`). */
  alt?: string
  /** Frame corner radius for custom photos: `'rounded'` (soft squircle) or `'circle'`. */
  rounded?: 'rounded' | 'circle'
}>(), {
  companion: null,
  companionId: null,
  name: null,
  avatar: null,
  imageSrc: null,
  shape: null,
  color: null,
  live2dIds: () => [],
  size: 32,
  alt: '',
  rounded: 'rounded',
})

const { pool, urlForSlug } = useAgentAvatars()
const maskId = nextAvatarMaskId()
const gradId = `${maskId}-g`

const brokenImageSrc = ref('')
const brokenSpriteSlug = ref('')

const resolved = computed(() => resolveCompanionAvatar({
  avatar: props.avatar ?? props.companion?.avatar ?? null,
  companionId: props.companionId ?? props.companion?.id ?? null,
  name: props.name ?? props.companion?.name ?? null,
  imageSrc: props.imageSrc,
  shape: props.shape,
  color: props.color,
  live2dIds: props.live2dIds,
}))

watch(
  () => (resolved.value.kind === 'image' ? resolved.value.src : ''),
  (src) => {
    if (src && src !== brokenImageSrc.value) brokenImageSrc.value = ''
  },
)

watch(
  () => (resolved.value.kind === 'sprite' ? resolved.value.slug : ''),
  (slug) => {
    if (slug && slug !== brokenSpriteSlug.value) brokenSpriteSlug.value = ''
  },
)

const activeImageSrc = computed<string | null>(() => {
  if (resolved.value.kind !== 'image') return null
  return resolved.value.src !== brokenImageSrc.value ? resolved.value.src : null
})

const activeSpriteUrl = computed<string | null>(() => {
  if (resolved.value.kind !== 'sprite') return null
  const slug = resolved.value.slug
  if (!slug || slug === brokenSpriteSlug.value) return null
  // Only render a sprite sheet if that exact pet slug is actually installed in the local pool.
  if (!pool.value.some((pet) => pet.slug === slug)) return null
  const url = urlForSlug(slug)
  return url || null
})

const vectorLook = computed(() => {
  if (resolved.value.kind === 'vector') {
    return { shape: resolved.value.shape, color: resolved.value.color }
  }
  return resolved.value.fallback
})

const characterDef = computed(() => COMPANION_CHARACTERS[vectorLook.value.shape])

const gradientStops = computed(() => {
  const inkId = resolveInkId(vectorLook.value.color)
  if (!inkId) return null
  return COMPANION_INKS[inkId].gradient ?? null
})

const svgFill = computed(() => (
  gradientStops.value ? `url(#${gradId})` : inkCssVar(vectorLook.value.color)
))

const renderMode = computed<'image' | 'sprite' | 'vector'>(() => {
  if (activeImageSrc.value) return 'image'
  if (activeSpriteUrl.value) return 'sprite'
  return 'vector'
})

const boxStyle = computed(() => ({
  width: `${props.size}px`,
  height: `${props.size}px`,
  '--ca-size': `${props.size}px`,
}))

function onImageError() {
  if (resolved.value.kind === 'image') {
    brokenImageSrc.value = resolved.value.src
  }
}

function onSpriteError() {
  if (resolved.value.kind === 'sprite') {
    brokenSpriteSlug.value = resolved.value.slug
  }
}
</script>

<template>
  <span
    class="companion-avatar"
    :class="[
      `companion-avatar--${renderMode}`,
      `companion-avatar--${rounded}`,
    ]"
    :style="boxStyle"
    :data-avatar-kind="resolved.kind"
    :data-avatar-mode="renderMode"
    :data-avatar-shape="renderMode === 'vector' ? vectorLook.shape : undefined"
    :data-avatar-ink="renderMode === 'vector' ? vectorLook.color : undefined"
    :role="alt ? 'img' : undefined"
    :aria-label="alt || undefined"
    :aria-hidden="alt ? undefined : 'true'"
  >
    <img
      v-if="renderMode === 'image' && activeImageSrc"
      class="companion-avatar-photo"
      :src="activeImageSrc"
      :alt="alt"
      draggable="false"
      @error="onImageError"
    />

    <span v-else-if="renderMode === 'sprite' && activeSpriteUrl" class="companion-avatar-sprite-box">
      <img
        class="companion-avatar-sprite"
        :src="activeSpriteUrl"
        :alt="alt"
        draggable="false"
        @error="onSpriteError"
      />
    </span>

    <svg
      v-else
      class="companion-avatar-svg"
      viewBox="0 0 100 100"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          v-if="gradientStops"
          :id="gradId"
          gradientUnits="userSpaceOnUse"
          x1="18"
          y1="10"
          x2="78"
          y2="92"
        >
          <stop
            v-for="([offset, stopColor], index) in gradientStops"
            :key="index"
            :offset="offset"
            :stop-color="stopColor"
          />
        </linearGradient>
        <mask :id="maskId" maskUnits="userSpaceOnUse" x="-100" y="-100" width="300" height="300">
          <rect x="-100" y="-100" width="300" height="300" fill="#ffffff" />
          <g fill="#000000">
            <g
              v-for="([cx, cy, w, h, tilt], index) in characterDef.eyes"
              :key="index"
              :transform="`translate(${cx} ${cy}) rotate(${tilt})`"
            >
              <rect
                :x="-w / 2"
                :y="-h / 2"
                :width="w"
                :height="h"
                :rx="w / 2"
              />
            </g>
          </g>
        </mask>
      </defs>
      <g :mask="`url(#${maskId})`" fill-rule="evenodd">
        <path :d="characterDef.body" :fill="svgFill" />
        <path
          v-for="(paint, index) in characterDef.paints ?? []"
          :key="index"
          :d="paint.d"
          :fill="paint.fill"
          :fill-opacity="paint.opacity"
        />
      </g>
    </svg>
  </span>
</template>

<style scoped>
.companion-avatar {
  /* Light-theme curated ink tokens */
  --ca-ink-indigo: #4d6bfe;
  --ca-ink-cobalt: #2563eb;
  --ca-ink-cyan: #06b6d4;
  --ca-ink-emerald: #10b981;
  --ca-ink-amber: #ffb020;
  --ca-ink-tangerine: #ff6b1a;
  --ca-ink-coral: #ff3e51;
  --ca-ink-rose: #f43f85;
  --ca-ink-violet: #8b5cf6;
  --ca-ink-brown: #9a6b44;
  --ca-ink-slate: #64748b;
  --ca-ink-ink: #141416;
  --ca-ink-aurora: #00b8d4;

  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  vertical-align: middle;
  user-select: none;
}

:global(:root[data-theme="dark"]) .companion-avatar,
:global(.dark) .companion-avatar {
  --ca-ink-indigo: #6a84ff;
  --ca-ink-cobalt: #3b82f6;
  --ca-ink-cyan: #22d3ee;
  --ca-ink-emerald: #34d399;
  --ca-ink-amber: #f59e0b;
  --ca-ink-tangerine: #ff8a2e;
  --ca-ink-coral: #ff5a7a;
  --ca-ink-rose: #fb7185;
  --ca-ink-violet: #a78bfa;
  --ca-ink-brown: #b6885e;
  --ca-ink-slate: #94a3b8;
  --ca-ink-ink: #f1f2f4;
  --ca-ink-aurora: #2ee6e0;
}

.companion-avatar--image {
  overflow: hidden;
  border-radius: 26%;
  background: var(--surface-raised, transparent);
}

.companion-avatar--image.companion-avatar--circle {
  border-radius: 9999px;
}

.companion-avatar-photo {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
}

.companion-avatar-sprite-box {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

/* 8-frame pixel sprite sheet: crop frame (0, 0) cleanly at origin. */
.companion-avatar-sprite {
  position: absolute;
  top: 0;
  left: 0;
  display: block;
  width: 800%;
  max-width: none;
  height: auto;
  image-rendering: pixelated;
  pointer-events: none;
}

.companion-avatar-svg {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}
</style>
