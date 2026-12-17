import { ref } from 'vue'
import { resolveDirectOrStoredImageUrl } from '@/components/companion/avatarCatalog'

export interface Live2dThumbnailConfig {
  /** Stored `img:<uuid>` key or direct/data image URL for the Live2D avatar thumbnail. */
  imageValue: string | null
  /** Horizontal focal point in percent (0–100, default 50). */
  focusX: number
  /** Vertical focal point in percent (0–100, default 28 — frames the head/face). */
  focusY: number
  /** Zoom scale (1.0–2.5, default 1.15). */
  zoom: number
  /** Gentle breathing sway on avatar slots. */
  subtleMotion: boolean
  /** Opt-in: allow syncing this Live2D model bundle to paired Denv Spaces. */
  syncModelToDenv: boolean
  updatedAt: number
}

const STORAGE_KEY = 'tinadec.live2dThumbnails.v1'

const DEFAULT_THUMBNAIL: Omit<Live2dThumbnailConfig, 'updatedAt'> = {
  imageValue: null,
  focusX: 50,
  focusY: 28,
  zoom: 1.15,
  subtleMotion: true,
  syncModelToDenv: false,
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function normalizeEntry(raw: unknown): Live2dThumbnailConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  return {
    imageValue: typeof r.imageValue === 'string' && r.imageValue.trim() ? r.imageValue.trim() : null,
    focusX: clamp(Number(r.focusX), 0, 100, DEFAULT_THUMBNAIL.focusX),
    focusY: clamp(Number(r.focusY), 0, 100, DEFAULT_THUMBNAIL.focusY),
    zoom: clamp(Number(r.zoom), 1, 2.5, DEFAULT_THUMBNAIL.zoom),
    subtleMotion: typeof r.subtleMotion === 'boolean' ? r.subtleMotion : DEFAULT_THUMBNAIL.subtleMotion,
    syncModelToDenv: typeof r.syncModelToDenv === 'boolean' ? r.syncModelToDenv : DEFAULT_THUMBNAIL.syncModelToDenv,
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now(),
  }
}

function loadStore(): Record<string, Live2dThumbnailConfig> {
  if (typeof window === 'undefined' || !window.localStorage) return {}
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const next: Record<string, Live2dThumbnailConfig> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const normalized = normalizeEntry(value)
      if (key.trim() && normalized) next[key.trim()] = normalized
    }
    return next
  } catch {
    return {}
  }
}

const configs = ref<Record<string, Live2dThumbnailConfig>>(loadStore())

function persistStore(): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(configs.value))
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

export function getLive2dThumbnailConfig(modelId: string | null | undefined): Live2dThumbnailConfig | null {
  const key = modelId?.trim()
  if (!key) return null
  return configs.value[key] ?? null
}

export function resolveLive2dThumbnailUrl(modelId: string | null | undefined): string | null {
  const cfg = getLive2dThumbnailConfig(modelId)
  if (!cfg?.imageValue) return null
  return resolveDirectOrStoredImageUrl(cfg.imageValue)
}

export function upsertLive2dThumbnailConfig(
  modelId: string,
  patch: Partial<Omit<Live2dThumbnailConfig, 'updatedAt'>>,
): Live2dThumbnailConfig {
  const key = modelId.trim()
  const existing = configs.value[key]
  const merged: Live2dThumbnailConfig = {
    imageValue: patch.imageValue !== undefined
      ? (patch.imageValue?.trim() || null)
      : (existing?.imageValue ?? DEFAULT_THUMBNAIL.imageValue),
    focusX: clamp(patch.focusX ?? existing?.focusX ?? DEFAULT_THUMBNAIL.focusX, 0, 100, DEFAULT_THUMBNAIL.focusX),
    focusY: clamp(patch.focusY ?? existing?.focusY ?? DEFAULT_THUMBNAIL.focusY, 0, 100, DEFAULT_THUMBNAIL.focusY),
    zoom: clamp(patch.zoom ?? existing?.zoom ?? DEFAULT_THUMBNAIL.zoom, 1, 2.5, DEFAULT_THUMBNAIL.zoom),
    subtleMotion: patch.subtleMotion ?? existing?.subtleMotion ?? DEFAULT_THUMBNAIL.subtleMotion,
    syncModelToDenv: patch.syncModelToDenv ?? existing?.syncModelToDenv ?? DEFAULT_THUMBNAIL.syncModelToDenv,
    updatedAt: Date.now(),
  }
  configs.value = {
    ...configs.value,
    [key]: merged,
  }
  persistStore()
  return merged
}

export function clearLive2dThumbnailConfig(modelId: string): void {
  const key = modelId.trim()
  if (!key || !(key in configs.value)) return
  const copy = { ...configs.value }
  delete copy[key]
  configs.value = copy
  persistStore()
}

export function resetLive2dThumbnailStoreForTests(): void {
  configs.value = {}
}

export function useLive2dThumbnailStore() {
  return {
    configs,
    getConfig: getLive2dThumbnailConfig,
    resolveUrl: resolveLive2dThumbnailUrl,
    upsertConfig: upsertLive2dThumbnailConfig,
    clearConfig: clearLive2dThumbnailConfig,
  }
}
