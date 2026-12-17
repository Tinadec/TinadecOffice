import { describe, expect, it } from 'vitest'
import {
  avatarInitials,
  avatarKindOf,
  normalizeAvatarKind,
  planAvatar,
  planCompanionAvatar,
} from './avatarKind'

describe('avatar kind 3-format presence seam', () => {
  it('normalizes legacy sprite kind to pet while preserving pet, live2d, and avatar', () => {
    expect(normalizeAvatarKind('sprite')).toBe('pet')
    expect(normalizeAvatarKind('pet')).toBe('pet')
    expect(normalizeAvatarKind('live2d')).toBe('live2d')
    expect(normalizeAvatarKind('avatar')).toBe('avatar')
    expect(normalizeAvatarKind(null)).toBeNull()
    expect(normalizeAvatarKind(undefined)).toBeNull()
  })

  it('classifies pet slugs, Live2D models, and static avatar sources accurately', () => {
    expect(avatarKindOf('panda')).toBe('pet')
    expect(avatarKindOf('model-1', ['model-1'])).toBe('live2d')
    expect(avatarKindOf('https://cdn.example.com/maya.png')).toBe('avatar')
    expect(avatarKindOf('img:550e8400-e29b-41d4-a716-446655440000')).toBe('avatar')
    expect(avatarKindOf('vector:star:emerald')).toBe('avatar')
    expect(avatarKindOf('preset:aurora')).toBe('avatar')
    expect(avatarKindOf('avatar:Maya')).toBe('avatar')
    expect(avatarKindOf(null)).toBeNull()
    expect(avatarKindOf('   ')).toBeNull()
  })

  it('plans pet and legacy sprite avatars with sprite-atlas or built-in pixel-SVG renderers', () => {
    expect(planAvatar('pet', 'mochi')).toEqual({
      kind: 'pet',
      normalizedKind: 'pet',
      slug: 'mochi',
      renderer: 'builtin-svg',
      ready: true,
    })
    expect(planAvatar('pet', 'panda', null, { hasSpriteAtlas: true })).toEqual({
      kind: 'pet',
      normalizedKind: 'pet',
      slug: 'panda',
      renderer: 'sprite',
      ready: true,
    })
    expect(planAvatar('pet', '', null, { allowBuiltinPetFallback: true })).toEqual({
      kind: 'pet',
      normalizedKind: 'pet',
      slug: 'default',
      renderer: 'builtin-svg',
      ready: true,
    })
    // Backward-compatible legacy `'sprite'` preserves `kind: 'sprite'` for AgentPetAvatar callers
    expect(planAvatar('sprite', 'panda')).toEqual({
      kind: 'sprite',
      normalizedKind: 'pet',
      slug: 'panda',
      renderer: 'sprite',
      ready: true,
    })
    expect(planCompanionAvatar('panda')).toEqual({
      kind: 'pet',
      normalizedKind: 'pet',
      slug: 'panda',
      renderer: 'builtin-svg',
      ready: true,
    })
  })

  it('recognizes an imported Live2D model and reports sdk_not_loaded until Cubism Core is ready', () => {
    const models = [{ id: 'model-1', name: 'Haru' }]
    expect(planCompanionAvatar('model-1', models, { live2dSdkReady: false })).toEqual({
      kind: 'live2d',
      normalizedKind: 'live2d',
      modelId: 'model-1',
      modelName: 'Haru',
      ready: false,
      reason: 'sdk_not_loaded',
    })
    expect(planCompanionAvatar('model-1', models, { live2dSdkReady: true })).toEqual({
      kind: 'live2d',
      normalizedKind: 'live2d',
      modelId: 'model-1',
      modelName: 'Haru',
      ready: true,
    })
    expect(planAvatar('live2d', 'model-1', '  ', { live2dSdkReady: false })).toMatchObject({
      kind: 'live2d',
      normalizedKind: 'live2d',
      modelName: 'model-1',
      ready: false,
      reason: 'sdk_not_loaded',
    })
  })

  it('plans avatar format for image URLs, vector presets, and monograms', () => {
    expect(planAvatar('avatar', 'https://example.com/photo.png', 'Session Partner')).toEqual({
      kind: 'avatar',
      normalizedKind: 'avatar',
      source: 'image',
      src: 'https://example.com/photo.png',
      preset: null,
      label: 'Session Partner',
      initials: 'SP',
      ready: true,
    })

    expect(planAvatar('avatar', 'vector:kitty:indigo', 'Maya')).toEqual({
      kind: 'avatar',
      normalizedKind: 'avatar',
      source: 'preset',
      src: null,
      preset: 'vector:kitty:indigo',
      label: 'Maya',
      initials: 'MA',
      ready: true,
    })

    expect(planAvatar('avatar', '', '小雅')).toEqual({
      kind: 'avatar',
      normalizedKind: 'avatar',
      source: 'monogram',
      src: null,
      preset: null,
      label: '小雅',
      initials: '小',
      ready: true,
    })

    expect(planCompanionAvatar('vector:star:emerald')).toMatchObject({
      kind: 'avatar',
      normalizedKind: 'avatar',
      source: 'preset',
      preset: 'vector:star:emerald',
      ready: true,
    })

    expect(avatarInitials('Session Partner')).toBe('SP')
    expect(avatarInitials('小雅')).toBe('小')
    expect(avatarInitials(null, null)).toBe('AI')
  })

  it('reports no_avatar for empty values instead of inventing a default unless opted in', () => {
    expect(planCompanionAvatar(undefined)).toEqual({
      kind: 'none',
      normalizedKind: null,
      ready: false,
      reason: 'no_avatar',
    })
    expect(planAvatar('sprite', '')).toEqual({
      kind: 'none',
      normalizedKind: null,
      ready: false,
      reason: 'no_avatar',
    })
    expect(planAvatar('avatar', '', '')).toEqual({
      kind: 'none',
      normalizedKind: null,
      ready: false,
      reason: 'no_avatar',
    })
  })
})
