/**
 * Unified, cross-window-synced Partner Appearance Size preferences.
 *
 * Controls partner character / avatar display scale across every surface:
 *   - `composerPx`: Chat composer walking Pixel Pet, Live2D peek-portrait, and avatar badge (22..68 px, default 30)
 *   - `stagePx`: Partner Desk Right Card live stage height for Live2D, Sprite, and Portrait (110..320 px, default 176)
 *   - `sidebarPx`: Partner Desk sidebar list & rail avatar size (24..56 px, default 34)
 *   - `floatingPx`: Floating Companion Capsule pet/Live2D size (32..88 px, default 42)
 *
 * Persists in `localStorage['tinadec.partnerDisplaySize.v1']` and broadcasts live across
 * Electron/Browser windows via `storage` + `BroadcastChannel`.
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'

export type PartnerDisplaySurface = 'composer' | 'stage' | 'sidebar' | 'floating'
export type PartnerDisplayPreset = 'compact' | 'standard' | 'large'

export interface PartnerDisplaySizes {
  composerPx: number
  stagePx: number
  sidebarPx: number
  floatingPx: number
}

export const PARTNER_DISPLAY_SIZE_STORAGE_KEY = 'tinadec.partnerDisplaySize.v1'
const BROADCAST_CHANNEL_NAME = 'tinadec.partnerDisplaySize.v1'

export const PARTNER_SIZE_LIMITS = {
  composerPx: { min: 22, max: 68, step: 2, default: 30 },
  stagePx: { min: 110, max: 320, step: 8, default: 176 },
  sidebarPx: { min: 24, max: 56, step: 2, default: 34 },
  floatingPx: { min: 32, max: 88, step: 4, default: 42 },
} as const

export const PARTNER_DISPLAY_PRESETS: Record<PartnerDisplayPreset, PartnerDisplaySizes> = {
  compact: { composerPx: 24, stagePx: 136, sidebarPx: 28, floatingPx: 36 },
  standard: { composerPx: 30, stagePx: 176, sidebarPx: 34, floatingPx: 42 },
  large: { composerPx: 46, stagePx: 248, sidebarPx: 44, floatingPx: 64 },
}

export const DEFAULT_PARTNER_DISPLAY_SIZES: PartnerDisplaySizes = {
  ...PARTNER_DISPLAY_PRESETS.standard,
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, Math.round(num)))
}

export function normalizePartnerDisplaySizes(raw: Partial<PartnerDisplaySizes> | null | undefined): PartnerDisplaySizes {
  return {
    composerPx: clamp(
      raw?.composerPx,
      PARTNER_SIZE_LIMITS.composerPx.min,
      PARTNER_SIZE_LIMITS.composerPx.max,
      PARTNER_SIZE_LIMITS.composerPx.default,
    ),
    stagePx: clamp(
      raw?.stagePx,
      PARTNER_SIZE_LIMITS.stagePx.min,
      PARTNER_SIZE_LIMITS.stagePx.max,
      PARTNER_SIZE_LIMITS.stagePx.default,
    ),
    sidebarPx: clamp(
      raw?.sidebarPx,
      PARTNER_SIZE_LIMITS.sidebarPx.min,
      PARTNER_SIZE_LIMITS.sidebarPx.max,
      PARTNER_SIZE_LIMITS.sidebarPx.default,
    ),
    floatingPx: clamp(
      raw?.floatingPx,
      PARTNER_SIZE_LIMITS.floatingPx.min,
      PARTNER_SIZE_LIMITS.floatingPx.max,
      PARTNER_SIZE_LIMITS.floatingPx.default,
    ),
  }
}

function readStoredSizes(): PartnerDisplaySizes {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_PARTNER_DISPLAY_SIZES }
  }
  try {
    const raw = window.localStorage.getItem(PARTNER_DISPLAY_SIZE_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_PARTNER_DISPLAY_SIZES }
    return normalizePartnerDisplaySizes(JSON.parse(raw) as Partial<PartnerDisplaySizes>)
  } catch {
    return { ...DEFAULT_PARTNER_DISPLAY_SIZES }
  }
}

const sizesRef: Ref<PartnerDisplaySizes> = ref(readStoredSizes())
let syncInitialized = false
let broadcastChannel: BroadcastChannel | null = null

function ensureCrossWindowSync(): void {
  if (syncInitialized || typeof window === 'undefined') return
  syncInitialized = true

  window.addEventListener('storage', (event) => {
    if (event.key !== PARTNER_DISPLAY_SIZE_STORAGE_KEY) return
    sizesRef.value = readStoredSizes()
  })

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME)
      broadcastChannel.addEventListener('message', (event) => {
        if (event.data && typeof event.data === 'object') {
          sizesRef.value = normalizePartnerDisplaySizes(event.data as Partial<PartnerDisplaySizes>)
        }
      })
    } catch {
      broadcastChannel = null
    }
  }
}

function persistAndBroadcast(next: PartnerDisplaySizes): void {
  sizesRef.value = next
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(PARTNER_DISPLAY_SIZE_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // Ignore storage quota errors
    }
  }
  try {
    broadcastChannel?.postMessage(next)
  } catch {
    // Ignore detached channel
  }
}

export function setPartnerDisplaySize(
  patch: Partial<PartnerDisplaySizes>,
): PartnerDisplaySizes {
  ensureCrossWindowSync()
  const next = normalizePartnerDisplaySizes({ ...sizesRef.value, ...patch })
  persistAndBroadcast(next)
  return next
}

export function applyPartnerDisplayPreset(preset: PartnerDisplayPreset): PartnerDisplaySizes {
  return setPartnerDisplaySize(PARTNER_DISPLAY_PRESETS[preset])
}

export function resetPartnerDisplaySizes(): PartnerDisplaySizes {
  return setPartnerDisplaySize(DEFAULT_PARTNER_DISPLAY_SIZES)
}

export function resetPartnerDisplaySizesForTests(): void {
  sizesRef.value = { ...DEFAULT_PARTNER_DISPLAY_SIZES }
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(PARTNER_DISPLAY_SIZE_STORAGE_KEY)
    } catch { /* ignore */ }
  }
}

export interface PartnerDisplaySizeApi {
  sizes: Ref<PartnerDisplaySizes>
  activePreset: ComputedRef<PartnerDisplayPreset | 'custom'>
  isDefault: ComputedRef<boolean>
  /** Derived responsive dimensions for every partner format. */
  composerPetPx: ComputedRef<number>
  composerLive2dWidthPx: ComputedRef<number>
  composerLive2dHeightPx: ComputedRef<number>
  composerAvatarPx: ComputedRef<number>
  stageLive2dHeightPx: ComputedRef<number>
  stageSpriteHeightPx: ComputedRef<number>
  stagePortraitPx: ComputedRef<number>
  sidebarAvatarPx: ComputedRef<number>
  sidebarCollapsedAvatarPx: ComputedRef<number>
  floatingStageHeightPx: ComputedRef<number>
  setSize: (patch: Partial<PartnerDisplaySizes>) => PartnerDisplaySizes
  applyPreset: (preset: PartnerDisplayPreset) => PartnerDisplaySizes
  reset: () => PartnerDisplaySizes
}

export function usePartnerDisplaySize(): PartnerDisplaySizeApi {
  ensureCrossWindowSync()

  const activePreset = computed<PartnerDisplayPreset | 'custom'>(() => {
    const s = sizesRef.value
    for (const key of ['compact', 'standard', 'large'] as const) {
      const p = PARTNER_DISPLAY_PRESETS[key]
      if (
        s.composerPx === p.composerPx
        && s.stagePx === p.stagePx
        && s.sidebarPx === p.sidebarPx
        && s.floatingPx === p.floatingPx
      ) {
        return key
      }
    }
    return 'custom'
  })

  const isDefault = computed(() => activePreset.value === 'standard')

  const composerPetPx = computed(() => sizesRef.value.composerPx)
  const composerLive2dHeightPx = computed(() => Math.round(sizesRef.value.composerPx * 1.93))
  const composerLive2dWidthPx = computed(() => Math.round(sizesRef.value.composerPx * 1.87))
  const composerAvatarPx = computed(() => Math.max(18, Math.min(44, Math.round(sizesRef.value.composerPx * 0.74))))

  const stageLive2dHeightPx = computed(() => sizesRef.value.stagePx)
  const stageSpriteHeightPx = computed(() => Math.round(sizesRef.value.stagePx * 0.88))
  const stagePortraitPx = computed(() => Math.max(52, Math.min(132, Math.round(sizesRef.value.stagePx * 0.43))))

  const sidebarAvatarPx = computed(() => sizesRef.value.sidebarPx)
  const sidebarCollapsedAvatarPx = computed(() => Math.max(24, Math.min(42, sizesRef.value.sidebarPx - 2)))

  const floatingStageHeightPx = computed(() => sizesRef.value.floatingPx)

  return {
    sizes: sizesRef,
    activePreset,
    isDefault,
    composerPetPx,
    composerLive2dWidthPx,
    composerLive2dHeightPx,
    composerAvatarPx,
    stageLive2dHeightPx,
    stageSpriteHeightPx,
    stagePortraitPx,
    sidebarAvatarPx,
    sidebarCollapsedAvatarPx,
    floatingStageHeightPx,
    setSize: setPartnerDisplaySize,
    applyPreset: applyPartnerDisplayPreset,
    reset: resetPartnerDisplaySizes,
  }
}
