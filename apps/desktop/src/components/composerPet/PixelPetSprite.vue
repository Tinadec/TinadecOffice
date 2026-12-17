<script setup lang="ts">
/**
 * Crisp Codex / Tamagotchi-inspired pixel companion renderer.
 *
 * - Renders an installed 8-column pixel sprite atlas if `spriteUrl` loads cleanly as a valid
 *   Petdex grid.
 * - Defaults seamlessly to a custom multi-frame 16x16 integer-pixel SVG creature engineered for
 *   high-contrast readability in BOTH Light and Dark themes.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { PET_STATES, parsePetSprite, petFrameAt, type PetState } from '@/pets/petRuntime'
import type { ComposerPetActivityState, ComposerPetFacing } from './petState'

const props = withDefaults(defineProps<{
  petSlug?: string | null
  spriteUrl?: string | null
  activityState?: ComposerPetActivityState
  walking?: boolean
  facing?: ComposerPetFacing
  size?: number
}>(), {
  petSlug: null,
  spriteUrl: null,
  activityState: 'idle',
  walking: false,
  facing: 'right',
  size: 34,
})

interface PixelPalette {
  outline: string
  body: string
  shade: string
  belly: string
  earInner: string
  cheek: string
  eye: string
  glasses: string
  spark: string
}

const PALETTES: Record<string, PixelPalette> = {
  mochi: {
    outline: '#18181b',
    body: '#f4f4f6',
    shade: '#d4d4dc',
    belly: '#ffffff',
    earInner: '#fda4af',
    cheek: '#fda4af',
    eye: '#18181b',
    glasses: '#3b82f6',
    spark: '#38bdf8',
  },
  panda: {
    outline: '#18181b',
    body: '#fafafa',
    shade: '#e4e4e7',
    belly: '#ffffff',
    earInner: '#27272a',
    cheek: '#fda4af',
    eye: '#18181b',
    glasses: '#10b981',
    spark: '#34d399',
  },
  amber: {
    outline: '#271c15',
    body: '#fde68a',
    shade: '#f59e0b',
    belly: '#fffbeb',
    earInner: '#fb923c',
    cheek: '#fb7185',
    eye: '#18181b',
    glasses: '#6366f1',
    spark: '#fbbf24',
  },
  mint: {
    outline: '#162520',
    body: '#d1fae5',
    shade: '#6ee7b7',
    belly: '#ecfdf5',
    earInner: '#fda4af',
    cheek: '#fb7185',
    eye: '#18181b',
    glasses: '#0ea5e9',
    spark: '#34d399',
  },
  indigo: {
    outline: '#181826',
    body: '#e0e7ff',
    shade: '#a5b4fc',
    belly: '#eef2ff',
    earInner: '#f9a8d4',
    cheek: '#f472b6',
    eye: '#18181b',
    glasses: '#4f46e5',
    spark: '#818cf8',
  },
}

const palette = computed<PixelPalette>(() => {
  const slug = (props.petSlug ?? '').trim().toLowerCase()
  if (slug.includes('panda')) return PALETTES.panda
  if (slug.includes('fox') || slug.includes('amber') || slug.includes('tabby') || slug.includes('cat')) {
    return PALETTES.amber
  }
  if (slug.includes('mint') || slug.includes('sprout') || slug.includes('frog')) {
    return PALETTES.mint
  }
  if (slug.includes('indigo') || slug.includes('whale') || slug.includes('star') || slug.includes('cloud')) {
    return PALETTES.indigo
  }
  return PALETTES.mochi
})

// ── Optional Installed Sprite Atlas Support ──────────────────────────
const spriteLayout = ref<{ frameWidth: number; rows: number } | null>(null)
const spriteFrame = ref<{ row: number; column: number }>({ row: 0, column: 0 })
let probeImage: HTMLImageElement | null = null
let spriteRaf = 0
let spriteStart = 0

function resolveAtlasState(): PetState {
  if (props.walking) return props.facing === 'left' ? 'running-left' : 'running-right'
  if (props.activityState === 'working' || props.activityState === 'thinking') return 'running'
  if (props.activityState === 'approval') return 'waving'
  if (props.activityState === 'completed') return 'jumping'
  if (props.activityState === 'sleeping') return 'waiting'
  return 'idle'
}

function stopSpriteLoop(): void {
  if (spriteRaf) cancelAnimationFrame(spriteRaf)
  spriteRaf = 0
}

function tickAtlas(now: number): void {
  const next = petFrameAt(resolveAtlasState(), Math.max(0, now - spriteStart))
  if (next.column !== spriteFrame.value.column || next.row !== spriteFrame.value.row) {
    spriteFrame.value = { row: next.row, column: next.column }
  }
  spriteRaf = requestAnimationFrame(tickAtlas)
}

watch(
  () => props.spriteUrl,
  (url) => {
    spriteLayout.value = null
    if (!url || typeof Image === 'undefined') return
    const img = new Image()
    probeImage = img
    img.onload = () => {
      if (probeImage !== img) return
      try {
        const parsed = parsePetSprite(img.naturalWidth, img.naturalHeight)
        spriteLayout.value = { frameWidth: parsed.frameWidth, rows: parsed.rows }
      } catch {
        spriteLayout.value = null
      }
    }
    img.onerror = () => {
      if (probeImage === img) spriteLayout.value = null
    }
    img.src = url
  },
  { immediate: true },
)

watch(
  () => [props.spriteUrl, spriteLayout.value, props.activityState, props.walking, props.facing] as const,
  ([url, layout]) => {
    stopSpriteLoop()
    if (!url || !layout || typeof requestAnimationFrame === 'undefined') return
    const state = resolveAtlasState()
    spriteFrame.value = { row: PET_STATES[state].row, column: 0 }
    spriteStart = typeof performance !== 'undefined' ? performance.now() : 0
    spriteRaf = requestAnimationFrame(tickAtlas)
  },
  { immediate: true },
)

const atlasStyle = computed(() => {
  if (!props.spriteUrl || !spriteLayout.value) return null
  const { frameWidth, rows } = spriteLayout.value
  const h = props.size
  const w = Math.round(frameWidth * (h / 208))
  return {
    width: `${w}px`,
    height: `${h}px`,
    backgroundImage: `url("${props.spriteUrl}")`,
    backgroundSize: `${w * 8}px ${h * rows}px`,
    backgroundPosition: `${-spriteFrame.value.column * w}px ${-spriteFrame.value.row * h}px`,
  }
})

// ── Built-in Crisp Pixel-SVG Frame Ticker ────────────────────────────
const tick = ref(0)
let intervalId: ReturnType<typeof setInterval> | null = null

const isBlinking = computed(() => {
  if (props.activityState !== 'idle' || props.walking) return false
  return tick.value % 14 === 13
})

const walkStep = computed(() => (props.walking ? tick.value % 4 : 0))
const waveUp = computed(() => props.activityState === 'approval' && tick.value % 2 === 1)
const sparkAlt = computed(() => tick.value % 2 === 1)
const isWorking = computed(() => props.activityState === 'working' || props.activityState === 'thinking')
const isApproval = computed(() => props.activityState === 'approval')
const isCompleted = computed(() => props.activityState === 'completed')
const isSleeping = computed(() => props.activityState === 'sleeping')

onMounted(() => {
  intervalId = setInterval(() => {
    tick.value = (tick.value + 1) % 28
  }, 240)
})

onBeforeUnmount(() => {
  if (intervalId) clearInterval(intervalId)
  intervalId = null
  stopSpriteLoop()
  if (probeImage) {
    probeImage.onload = null
    probeImage.onerror = null
    probeImage = null
  }
})
</script>

<template>
  <span
    class="pixel-pet-sprite"
    :class="[
      `pixel-pet-sprite--${activityState}`,
      {
        'is-walking': walking,
        'is-facing-left': facing === 'left' && !atlasStyle,
      },
    ]"
    :style="{ width: `${size}px`, height: `${size}px` }"
    :data-pet-renderer="atlasStyle ? 'sprite' : 'builtin-svg'"
    :data-pet-state="activityState"
    :data-pet-facing="facing"
    aria-hidden="true"
  >
    <span
      v-if="atlasStyle"
      class="pixel-pet-atlas"
      :style="atlasStyle"
    />

    <!-- Built-in 16x16 integer-pixel SVG creature -->
    <svg
      v-else
      class="pixel-pet-svg"
      viewBox="0 0 16 16"
      :width="size"
      :height="size"
      shape-rendering="crispEdges"
      xmlns="http://www.w3.org/2000/svg"
    >
      <!-- Subtle top mood indicators (spark / amber alert / completed star / zzz) -->
      <g v-if="isWorking" class="pixel-pet-fx">
        <rect :x="sparkAlt ? 13 : 14" y="1" width="1" height="1" :fill="palette.spark" />
        <rect :x="sparkAlt ? 14 : 13" y="0" width="1" height="1" :fill="palette.spark" opacity="0.7" />
        <rect x="14" y="2" width="1" height="1" :fill="palette.spark" opacity="0.55" />
      </g>

      <g v-else-if="isApproval" class="pixel-pet-fx">
        <rect x="13" y="0" width="2" height="2" fill="#f59e0b" />
        <rect x="13" y="0" width="1" height="1" fill="#fef3c7" />
      </g>

      <g v-else-if="isCompleted" class="pixel-pet-fx">
        <rect x="13" y="1" width="1" height="1" fill="#10b981" />
        <rect x="12" y="2" width="1" height="1" fill="#34d399" />
        <rect x="14" y="2" width="1" height="1" fill="#34d399" />
        <rect x="13" y="3" width="1" height="1" fill="#10b981" />
      </g>

      <g v-else-if="isSleeping" class="pixel-pet-fx">
        <rect :x="sparkAlt ? 12 : 13" y="1" width="2" height="1" fill="currentColor" opacity="0.65" />
        <rect :x="sparkAlt ? 13 : 12" y="2" width="1" height="1" fill="currentColor" opacity="0.65" />
        <rect :x="sparkAlt ? 12 : 13" y="3" width="2" height="1" fill="currentColor" opacity="0.65" />
      </g>

      <!-- Creature body group (shifts 1px on walk bounce or sleep tuck) -->
      <g :transform="isSleeping ? 'translate(0, 1)' : (walking && (walkStep === 1 || walkStep === 3) ? 'translate(0, -1)' : undefined)">
        <!-- Tail (left side, gently swishes when walking) -->
        <g :transform="walking && walkStep % 2 === 1 ? 'translate(0, -1)' : undefined">
          <rect x="1" y="10" width="2" height="1" :fill="palette.outline" />
          <rect x="0" y="11" width="1" height="1" :fill="palette.outline" />
          <rect x="1" y="11" width="2" height="1" :fill="palette.shade" />
          <rect x="1" y="12" width="3" height="1" :fill="palette.outline" />
        </g>

        <!-- Ears outline -->
        <rect x="4" y="2" width="2" height="1" :fill="palette.outline" />
        <rect x="10" y="2" width="2" height="1" :fill="palette.outline" />
        <rect x="3" y="3" width="1" height="2" :fill="palette.outline" />
        <rect x="12" y="3" width="1" height="2" :fill="palette.outline" />
        <rect x="6" y="3" width="4" height="1" :fill="palette.outline" />

        <!-- Ear inner tint + head top -->
        <rect x="4" y="3" width="1" height="1" :fill="palette.earInner" />
        <rect x="5" y="3" width="1" height="1" :fill="palette.body" />
        <rect x="10" y="3" width="1" height="1" :fill="palette.body" />
        <rect x="11" y="3" width="1" height="1" :fill="palette.earInner" />

        <!-- Head outline sides -->
        <rect x="2" y="5" width="1" height="4" :fill="palette.outline" />
        <rect x="13" y="5" width="1" height="4" :fill="palette.outline" />
        <rect x="3" y="9" width="1" height="1" :fill="palette.outline" />
        <rect x="12" y="9" width="1" height="1" :fill="palette.outline" />

        <!-- Head fill -->
        <rect x="4" y="4" width="8" height="1" :fill="palette.body" />
        <rect x="3" y="5" width="10" height="4" :fill="palette.body" />
        <rect x="4" y="9" width="8" height="1" :fill="palette.body" />
        <!-- Subtle top shade accent -->
        <rect x="3" y="5" width="1" height="4" :fill="palette.shade" />

        <!-- Eyes & Expression -->
        <template v-if="isSleeping || isBlinking">
          <rect x="6" y="8" width="2" height="1" :fill="palette.eye" />
          <rect x="10" y="8" width="2" height="1" :fill="palette.eye" />
        </template>
        <template v-else-if="isCompleted">
          <rect x="6" y="7" width="1" height="1" :fill="palette.eye" />
          <rect x="7" y="6" width="1" height="1" :fill="palette.eye" />
          <rect x="10" y="7" width="1" height="1" :fill="palette.eye" />
          <rect x="11" y="6" width="1" height="1" :fill="palette.eye" />
        </template>
        <template v-else>
          <!-- Expressive 1x2 eyes with crisp white glint -->
          <rect x="6" y="7" width="1" height="2" :fill="palette.eye" />
          <rect x="10" y="7" width="1" height="2" :fill="palette.eye" />
          <rect x="6" y="7" width="1" height="1" fill="#ffffff" opacity="0.55" />
          <rect x="10" y="7" width="1" height="1" fill="#ffffff" opacity="0.55" />
        </template>

        <!-- Focused tiny pixel glasses when working / thinking -->
        <g v-if="isWorking">
          <rect x="5" y="6" width="3" height="1" :fill="palette.glasses" />
          <rect x="9" y="6" width="3" height="1" :fill="palette.glasses" />
          <rect x="8" y="7" width="1" height="1" :fill="palette.glasses" />
          <rect x="5" y="7" width="1" height="2" :fill="palette.glasses" />
          <rect x="12" y="7" width="1" height="2" :fill="palette.glasses" />
          <rect x="6" y="9" width="2" height="1" :fill="palette.glasses" opacity="0.7" />
          <rect x="10" y="9" width="2" height="1" :fill="palette.glasses" opacity="0.7" />
        </g>

        <!-- Rosy cheeks & tiny nose -->
        <rect x="4" y="8" width="1" height="1" :fill="palette.cheek" opacity="0.85" />
        <rect x="12" y="8" width="1" height="1" :fill="palette.cheek" opacity="0.85" />
        <rect x="8" y="8" width="1" height="1" :fill="palette.eye" opacity="0.75" />

        <!-- Torso outline & fill -->
        <rect x="3" y="10" width="1" height="4" :fill="palette.outline" />
        <rect x="12" y="10" width="1" height="4" :fill="palette.outline" />
        <rect x="4" y="10" width="8" height="4" :fill="palette.body" />
        <rect x="4" y="10" width="1" height="4" :fill="palette.shade" />
        <!-- Cozy cream belly -->
        <rect x="6" y="10" width="4" height="3" :fill="palette.belly" />
        <rect x="4" y="13" width="8" height="1" :fill="palette.shade" />

        <!-- Waving raised paw on approval -->
        <g v-if="isApproval">
          <rect x="13" :y="waveUp ? 9 : 10" width="2" height="2" :fill="palette.outline" />
          <rect x="13" :y="waveUp ? 10 : 11" width="1" height="1" :fill="palette.body" />
        </g>

        <!-- Paws (animate alternating stride when walking, sit flush at y=15 otherwise) -->
        <template v-if="walking && walkStep === 0">
          <rect x="4" y="14" width="2" height="2" :fill="palette.outline" />
          <rect x="5" y="14" width="1" height="1" :fill="palette.body" />
          <rect x="10" y="14" width="2" height="2" :fill="palette.outline" />
          <rect x="10" y="14" width="1" height="1" :fill="palette.body" />
        </template>
        <template v-else-if="walking && walkStep === 2">
          <rect x="5" y="14" width="2" height="2" :fill="palette.outline" />
          <rect x="6" y="14" width="1" height="1" :fill="palette.body" />
          <rect x="9" y="14" width="2" height="2" :fill="palette.outline" />
          <rect x="9" y="14" width="1" height="1" :fill="palette.body" />
        </template>
        <template v-else-if="isSleeping">
          <rect x="4" y="14" width="8" height="1" :fill="palette.outline" />
        </template>
        <template v-else>
          <rect x="4" y="14" width="3" height="1" :fill="palette.outline" />
          <rect x="9" y="14" width="3" height="1" :fill="palette.outline" />
          <rect x="5" y="14" width="1" height="1" :fill="palette.body" />
          <rect x="10" y="14" width="1" height="1" :fill="palette.body" />
          <rect x="5" y="15" width="2" height="1" :fill="palette.outline" />
          <rect x="9" y="15" width="2" height="1" :fill="palette.outline" />
        </template>
      </g>
    </svg>
  </span>
</template>

<style scoped>
.pixel-pet-sprite {
  position: relative;
  display: inline-flex;
  align-items: flex-end;
  justify-content: center;
  flex: none;
  line-height: 0;
  user-select: none;
  transform-origin: bottom center;
  transition: transform 180ms cubic-bezier(0.2, 0, 0, 1);
}

.pixel-pet-sprite.is-facing-left {
  transform: scaleX(-1);
}

.pixel-pet-svg {
  display: block;
  image-rendering: pixelated;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.28));
}

.pixel-pet-atlas {
  display: block;
  background-repeat: no-repeat;
  image-rendering: pixelated;
}

.pixel-pet-sprite--approval {
  animation: pixel-pet-hop 920ms cubic-bezier(0.22, 1, 0.36, 1) infinite;
}

.pixel-pet-sprite--approval.is-facing-left {
  animation: pixel-pet-hop-left 920ms cubic-bezier(0.22, 1, 0.36, 1) infinite;
}

.pixel-pet-sprite--idle:not(.is-walking) {
  animation: pixel-pet-breathe 3.4s ease-in-out infinite;
}

.pixel-pet-sprite--idle:not(.is-walking).is-facing-left {
  animation: pixel-pet-breathe-left 3.4s ease-in-out infinite;
}

@keyframes pixel-pet-breathe {
  0%, 100% { transform: scaleY(1); }
  50% { transform: scaleY(0.97); }
}

@keyframes pixel-pet-breathe-left {
  0%, 100% { transform: scaleX(-1) scaleY(1); }
  50% { transform: scaleX(-1) scaleY(0.97); }
}

@keyframes pixel-pet-hop {
  0%, 100% { transform: translateY(0); }
  35% { transform: translateY(-4px); }
  65% { transform: translateY(0); }
}

@keyframes pixel-pet-hop-left {
  0%, 100% { transform: scaleX(-1) translateY(0); }
  35% { transform: scaleX(-1) translateY(-4px); }
  65% { transform: scaleX(-1) translateY(0); }
}

@media (prefers-reduced-motion: reduce) {
  .pixel-pet-sprite,
  .pixel-pet-sprite--approval,
  .pixel-pet-sprite--idle {
    animation: none !important;
  }
}
</style>
