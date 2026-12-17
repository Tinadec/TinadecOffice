/**
 * The seam between "which presence format does this companion have" and "how this runtime draws it".
 *
 * Supports three first-class presence formats:
 * - `'pet'` (with legacy `'sprite'` accepted and normalized to `'pet'`): 8-column pixel sprite
 *   atlas when installed, or built-in crisp pixel-SVG companion creature.
 * - `'live2d'`: imported Live2D model rendered via WebGL when the user's BYO
 *   `live2dcubismcore.min.js` runtime is loaded, resolving to an honest `sdk_not_loaded` state
 *   otherwise (never masquerading as a pet sprite).
 * - `'avatar'`: calm circular photo/image URL, vector preset (`vector:<shape>:<color>`), or
 *   typographic monogram badge.
 */

export type CanonicalAvatarKind = 'pet' | 'live2d' | 'avatar'

/** Accepts all 3 first-class formats plus legacy `'sprite'` (normalized to `'pet'`). */
export type AvatarKind = CanonicalAvatarKind | 'sprite'

export type PetRendererKind = 'sprite' | 'builtin-svg'
export type AvatarSourceKind = 'image' | 'preset' | 'monogram'

/** One imported Live2D model, reduced to what the kind decision needs. */
export interface Live2dAvatarRef {
  id: string
  name?: string | null
}

export interface PlanAvatarOptions {
  /** Whether BYO `Live2DCubismCore` is currently available in this runtime. */
  live2dSdkReady?: boolean
  /**
   * Whether an installed pixel sprite atlas URL exists for this pet slug.
   * When omitted: `'sprite'` assumes sprite rendering for legacy compatibility, while `'pet'`
   * defaults to `'builtin-svg'` unless an atlas is explicitly indicated.
   */
  hasSpriteAtlas?: boolean
  /**
   * When true and `kind` is `'pet'` with no explicit slug, resolves to the built-in crisp
   * pixel-SVG pet instead of `{ kind: 'none' }`.
   */
  allowBuiltinPetFallback?: boolean
}

export type AvatarPlan =
  | {
      kind: 'pet'
      normalizedKind: 'pet'
      slug: string
      renderer: PetRendererKind
      ready: true
    }
  | {
      kind: 'sprite'
      normalizedKind: 'pet'
      slug: string
      renderer: PetRendererKind
      ready: true
    }
  | {
      kind: 'live2d'
      normalizedKind: 'live2d'
      modelId: string
      modelName: string
      ready: true
    }
  | {
      kind: 'live2d'
      normalizedKind: 'live2d'
      modelId: string
      modelName: string
      ready: false
      reason: 'sdk_not_loaded'
    }
  | {
      kind: 'avatar'
      normalizedKind: 'avatar'
      source: AvatarSourceKind
      src: string | null
      preset: string | null
      label: string
      initials: string
      ready: true
    }
  | {
      kind: 'none'
      normalizedKind: null
      ready: false
      reason: 'no_avatar'
    }

const IMAGE_EXTENSION_RE = /\.(?:png|jpe?g|webp|gif|avif|svg)(?:[?#].*)?$/i
const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/

export function hasCubismCoreGlobal(): boolean {
  if (typeof window === 'undefined') return false
  const win = window as unknown as { Live2DCubismCore?: { Model?: unknown; Moc?: unknown } }
  return Boolean(win.Live2DCubismCore && win.Live2DCubismCore.Moc && win.Live2DCubismCore.Model)
}

/** Normalize legacy `'sprite'` into first-class `'pet'`, preserving `'live2d'` and `'avatar'`. */
export function normalizeAvatarKind(kind: AvatarKind | null | undefined): CanonicalAvatarKind | null {
  if (!kind) return null
  if (kind === 'sprite' || kind === 'pet') return 'pet'
  if (kind === 'live2d') return 'live2d'
  if (kind === 'avatar') return 'avatar'
  return null
}

/** Detect whether a stored avatar value points to an image URL / stored custom image. */
export function isAvatarImageValue(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  const lower = trimmed.toLowerCase()
  if (
    lower.startsWith('data:image/')
    || lower.startsWith('blob:')
    || lower.startsWith('http://')
    || lower.startsWith('https://')
    || lower.startsWith('img:')
    || lower.startsWith('/api/v1/companion-avatars/images/')
  ) {
    return true
  }
  return (trimmed.startsWith('/') || trimmed.startsWith('./')) && IMAGE_EXTENSION_RE.test(trimmed)
}

/** Detect whether a stored avatar value is a built-in vector/preset identifier. */
export function isAvatarPresetValue(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false
  const lower = value.trim().toLowerCase()
  return lower.startsWith('vector:') || lower.startsWith('preset:')
}

/** Compute clean 1–2 character initials for monogram avatars. */
export function avatarInitials(name?: string | null, fallback?: string | null): string {
  const raw = (name?.trim() || fallback?.trim() || '').replace(/^avatar:/i, '').trim()
  if (!raw) return 'AI'
  const firstChar = Array.from(raw)[0] ?? ''
  if (CJK_CHAR_RE.test(firstChar)) {
    return firstChar
  }
  const words = raw
    .split(/[\s._-]+/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (words.length >= 2) {
    const a = Array.from(words[0] ?? '')[0] ?? ''
    const b = Array.from(words[1] ?? '')[0] ?? ''
    return `${a}${b}`.toUpperCase() || 'AI'
  }
  const letters = Array.from(raw)
  return (letters.slice(0, 2).join('') || 'AI').toUpperCase()
}

function isExplicitAvatarValue(value: string): boolean {
  return (
    isAvatarImageValue(value)
    || isAvatarPresetValue(value)
    || value.toLowerCase().startsWith('avatar:')
  )
}

/**
 * Which canonical format a persisted avatar value names.
 *
 * - Values matching an imported Live2D model resolve to `'live2d'`.
 * - Image URLs, `img:<id>`, `vector:<shape>:<color>`, `preset:<id>`, and `avatar:<...>` resolve
 *   to `'avatar'`.
 * - Everything else (e.g. pixel pet slugs like `'panda'` or `'cat'`) resolves to `'pet'`.
 * - `null` or blank means no avatar at all.
 */
export function avatarKindOf(
  avatar: string | null | undefined,
  live2dIds: readonly string[] = [],
): CanonicalAvatarKind | null {
  const id = avatar?.trim()
  if (!id) return null
  if (live2dIds.includes(id)) return 'live2d'
  if (isExplicitAvatarValue(id)) return 'avatar'
  return 'pet'
}

function planStaticAvatar(
  rawId: string | null | undefined,
  name?: string | null,
): AvatarPlan {
  const value = rawId?.trim() ?? ''
  const cleanName = name?.trim() ?? ''
  const unwrapped = value.toLowerCase().startsWith('avatar:') ? value.slice('avatar:'.length).trim() : value

  if (unwrapped && isAvatarImageValue(unwrapped)) {
    const label = cleanName || 'Companion'
    return {
      kind: 'avatar',
      normalizedKind: 'avatar',
      source: 'image',
      src: unwrapped,
      preset: null,
      label,
      initials: avatarInitials(cleanName, label),
      ready: true,
    }
  }

  if (unwrapped && isAvatarPresetValue(unwrapped)) {
    const label = cleanName || unwrapped
    return {
      kind: 'avatar',
      normalizedKind: 'avatar',
      source: 'preset',
      src: null,
      preset: unwrapped,
      label,
      initials: avatarInitials(cleanName, unwrapped.split(':')[1] || unwrapped),
      ready: true,
    }
  }

  const monogramLabel = cleanName || unwrapped
  if (!monogramLabel) {
    return { kind: 'none', normalizedKind: null, ready: false, reason: 'no_avatar' }
  }

  return {
    kind: 'avatar',
    normalizedKind: 'avatar',
    source: 'monogram',
    src: null,
    preset: null,
    label: monogramLabel,
    initials: avatarInitials(cleanName, unwrapped),
    ready: true,
  }
}

/** Resolve a kind and id into what a surface should draw, including why it cannot draw it. */
export function planAvatar(
  kind: AvatarKind | null | undefined,
  id: string | null | undefined,
  name?: string | null,
  options?: PlanAvatarOptions,
): AvatarPlan {
  const value = id?.trim() ?? ''

  if (kind === 'live2d') {
    if (!value) return { kind: 'none', normalizedKind: null, ready: false, reason: 'no_avatar' }
    const modelName = name?.trim() || value
    const sdkReady = options?.live2dSdkReady ?? hasCubismCoreGlobal()
    if (sdkReady) {
      return {
        kind: 'live2d',
        normalizedKind: 'live2d',
        modelId: value,
        modelName,
        ready: true,
      }
    }
    return {
      kind: 'live2d',
      normalizedKind: 'live2d',
      modelId: value,
      modelName,
      ready: false,
      reason: 'sdk_not_loaded',
    }
  }

  if (kind === 'avatar') {
    return planStaticAvatar(value, name)
  }

  if (kind === 'sprite') {
    if (!value) return { kind: 'none', normalizedKind: null, ready: false, reason: 'no_avatar' }
    return {
      kind: 'sprite',
      normalizedKind: 'pet',
      slug: value,
      renderer: options?.hasSpriteAtlas === false ? 'builtin-svg' : 'sprite',
      ready: true,
    }
  }

  if (kind === 'pet') {
    if (!value) {
      if (options?.allowBuiltinPetFallback) {
        return {
          kind: 'pet',
          normalizedKind: 'pet',
          slug: 'default',
          renderer: 'builtin-svg',
          ready: true,
        }
      }
      return { kind: 'none', normalizedKind: null, ready: false, reason: 'no_avatar' }
    }
    return {
      kind: 'pet',
      normalizedKind: 'pet',
      slug: value,
      renderer: options?.hasSpriteAtlas ? 'sprite' : 'builtin-svg',
      ready: true,
    }
  }

  // Unspecified kind: infer from value cleanly
  if (!value) {
    if (options?.allowBuiltinPetFallback) {
      return {
        kind: 'pet',
        normalizedKind: 'pet',
        slug: 'default',
        renderer: 'builtin-svg',
        ready: true,
      }
    }
    return { kind: 'none', normalizedKind: null, ready: false, reason: 'no_avatar' }
  }

  if (isExplicitAvatarValue(value)) {
    return planStaticAvatar(value, name)
  }

  return {
    kind: 'pet',
    normalizedKind: 'pet',
    slug: value,
    renderer: options?.hasSpriteAtlas ? 'sprite' : 'builtin-svg',
    ready: true,
  }
}

/** Decide what to draw for a companion's stored avatar value. */
export function planCompanionAvatar(
  avatar: string | null | undefined,
  live2dModels: readonly Live2dAvatarRef[] = [],
  options?: PlanAvatarOptions,
): AvatarPlan {
  const id = avatar?.trim()
  if (!id) return { kind: 'none', normalizedKind: null, ready: false, reason: 'no_avatar' }
  const model = live2dModels.find((item) => item.id === id)
  if (model) {
    return planAvatar('live2d', id, model.name, options)
  }
  const detected = avatarKindOf(id)
  return planAvatar(detected, id, undefined, options)
}
