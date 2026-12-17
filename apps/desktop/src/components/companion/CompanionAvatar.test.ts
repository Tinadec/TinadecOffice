// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import CompanionAvatar from './CompanionAvatar.vue'
import {
  COMPANION_CHARACTER_LIST,
  COMPANION_INK_LIST,
  DEFAULT_CHARACTER_IDS,
  DEFAULT_INK_IDS,
  defaultCharacterForSeed,
  defaultInkForSeed,
  encodeCustomImageAvatar,
  encodeVectorAvatar,
  parseCustomImageAvatarId,
  parseVectorAvatar,
  resolveCompanionAvatar,
} from './avatarCatalog'
import { resetAgentAvatars } from '@/composables/useAgentAvatars'
import {
  clearLive2dThumbnailConfig,
  resetLive2dThumbnailStoreForTests,
  upsertLive2dThumbnailConfig,
} from '@/composables/useLive2dThumbnailStore'

afterEach(() => {
  resetAgentAvatars()
  resetLive2dThumbnailStoreForTests()
  delete (window as unknown as { tinadec?: unknown }).tinadec
})

describe('avatarCatalog', () => {
  it('provides 20 curated vector characters and 13 curated theme inks', () => {
    expect(COMPANION_CHARACTER_LIST).toHaveLength(20)
    expect(COMPANION_INK_LIST).toHaveLength(13)
    expect(DEFAULT_CHARACTER_IDS.length).toBeGreaterThanOrEqual(12)
    expect(DEFAULT_INK_IDS).not.toContain('ink')
    expect(DEFAULT_INK_IDS).not.toContain('slate')
    expect(DEFAULT_INK_IDS).not.toContain('aurora')
  })

  it('deterministically maps a Bot ID to the same character and vivid ink across calls', () => {
    const firstShape = defaultCharacterForSeed('bot-alpha-01')
    const secondShape = defaultCharacterForSeed('bot-alpha-01')
    const firstInk = defaultInkForSeed('bot-alpha-01')
    const secondInk = defaultInkForSeed('bot-alpha-01')

    expect(firstShape).toBe(secondShape)
    expect(firstInk).toBe(secondInk)
    expect(DEFAULT_CHARACTER_IDS).toContain(firstShape)
    expect(DEFAULT_INK_IDS).toContain(firstInk)

    const looks = new Set(
      Array.from({ length: 24 }, (_, idx) => `${defaultCharacterForSeed(`bot-${idx}`)}:${defaultInkForSeed(`bot-${idx}`)}`),
    )
    expect(looks.size).toBeGreaterThan(10)
  })

  it('encodes and parses compact vector presets and custom image IDs within 64 chars', () => {
    const encoded = encodeVectorAvatar('whale', 'aurora')
    expect(encoded).toBe('vector:whale:aurora')
    expect(encoded.length).toBeLessThanOrEqual(64)
    expect(parseVectorAvatar(encoded)).toEqual({ shape: 'whale', color: 'aurora' })

    // Supports DS-Bot aliases and hex colors.
    expect(parseVectorAvatar('vector:dolphin:deepseek')).toEqual({ shape: 'whale', color: 'indigo' })
    expect(parseVectorAvatar('vector:star:#4D6BFE')).toEqual({ shape: 'star', color: '#4d6bfe' })

    const imgId = '550e8400-e29b-41d4-a716-446655440000'
    const encodedImg = encodeCustomImageAvatar(imgId)
    expect(encodedImg).toBe(`img:${imgId}`)
    expect(encodedImg.length).toBeLessThanOrEqual(64)
    expect(parseCustomImageAvatarId(encodedImg)).toBe(imgId)
    expect(parseCustomImageAvatarId('img:not-a-uuid')).toBeNull()
  })

  it('resolves unconfigured, vector, custom image, Live2D, and legacy sprite values cleanly', () => {
    const unconfigured = resolveCompanionAvatar({ companionId: 'c-1', avatar: null })
    expect(unconfigured.kind).toBe('vector')
    if (unconfigured.kind === 'vector') expect(unconfigured.isDefault).toBe(true)

    const preset = resolveCompanionAvatar({ companionId: 'c-1', avatar: 'vector:kitty:rose' })
    expect(preset).toEqual({ kind: 'vector', shape: 'kitty', color: 'rose', isDefault: false })

    const image = resolveCompanionAvatar({
      companionId: 'c-1',
      avatar: 'img:550e8400-e29b-41d4-a716-446655440000',
    })
    expect(image.kind).toBe('image')
    if (image.kind === 'image') {
      expect(image.src).toContain('/api/v1/companion-avatars/images/550e8400-e29b-41d4-a716-446655440000')
    }

    const live2d = resolveCompanionAvatar({
      companionId: 'c-1',
      avatar: 'model-haru',
      live2dIds: ['model-haru'],
    })
    expect(live2d.kind).toBe('live2d')

    const sprite = resolveCompanionAvatar({ companionId: 'c-1', avatar: 'panda' })
    expect(sprite.kind).toBe('sprite')
  })
})

describe('CompanionAvatar.vue', () => {
  it('renders a crisp SVG vector character with unique mask IDs for unconfigured Bots (no PawPrint)', () => {
    const a = mount(CompanionAvatar, {
      props: { companion: { id: 'bot-1', name: 'Nova', avatar: null }, size: 32 },
    })
    const b = mount(CompanionAvatar, {
      props: { companion: { id: 'bot-2', name: 'Atlas', avatar: '' }, size: 32 },
    })

    expect(a.attributes('data-avatar-mode')).toBe('vector')
    expect(a.find('svg.companion-avatar-svg').exists()).toBe(true)
    expect(a.find('img').exists()).toBe(false)

    const maskA = a.find('mask').attributes('id')
    const maskB = b.find('mask').attributes('id')
    expect(maskA).toBeTruthy()
    expect(maskB).toBeTruthy()
    expect(maskA).not.toBe(maskB)
  })

  it('renders gradient stops and accent paints for vector:whale:aurora', () => {
    const wrapper = mount(CompanionAvatar, {
      props: { avatar: 'vector:whale:aurora', size: 40, alt: 'Whale Bot' },
    })

    expect(wrapper.attributes('role')).toBe('img')
    expect(wrapper.attributes('aria-label')).toBe('Whale Bot')
    expect(wrapper.attributes('data-avatar-shape')).toBe('whale')
    expect(wrapper.attributes('data-avatar-ink')).toBe('aurora')
    expect(wrapper.find('linearGradient').exists()).toBe(true)
    expect(wrapper.findAll('path').length).toBe(2)
  })

  it('renders custom uploaded image and falls back to deterministic vector on load error', async () => {
    const imgId = '550e8400-e29b-41d4-a716-446655440000'
    const wrapper = mount(CompanionAvatar, {
      props: {
        companion: { id: 'bot-photo', name: 'Photo Bot', avatar: `img:${imgId}` },
        size: 36,
      },
    })

    const img = wrapper.find('img.companion-avatar-photo')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toContain(`/api/v1/companion-avatars/images/${imgId}`)

    await img.trigger('error')
    expect(wrapper.attributes('data-avatar-mode')).toBe('vector')
    expect(wrapper.find('svg.companion-avatar-svg').exists()).toBe(true)
  })

  it('renders deterministic vector instead of generic Layers fallback for Live2D bindings', () => {
    const wrapper = mount(CompanionAvatar, {
      props: {
        companion: { id: 'bot-live2d', name: 'Haru', avatar: 'live2d-haru' },
        live2dIds: ['live2d-haru'],
        size: 32,
      },
    })

    expect(wrapper.attributes('data-avatar-kind')).toBe('live2d')
    expect(wrapper.attributes('data-avatar-mode')).toBe('vector')
    expect(wrapper.find('svg.companion-avatar-svg').exists()).toBe(true)
  })

  it('renders installed legacy pixel pet sprite and falls back to vector when sprite is absent', async () => {
    const missing = mount(CompanionAvatar, {
      props: { companion: { id: 'bot-pet', name: 'Panda', avatar: 'panda' }, size: 32 },
    })
    expect(missing.attributes('data-avatar-kind')).toBe('sprite')
    expect(missing.attributes('data-avatar-mode')).toBe('vector')

    resetAgentAvatars()
    ;(window as unknown as { tinadec?: unknown }).tinadec = {
      pets: {
        listAvatars: async () => [
          { slug: 'panda', displayName: 'Panda', builtin: true, url: 'file:///pets/panda.png' },
        ],
        loadAvatarState: async () => ({ preferences: {}, instances: {} }),
      },
    }

    const installed = mount(CompanionAvatar, {
      props: { companion: { id: 'bot-pet', name: 'Panda', avatar: 'panda' }, size: 32 },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(installed.attributes('data-avatar-mode')).toBe('sprite')
    const spriteImg = installed.find('img.companion-avatar-sprite')
    expect(spriteImg.exists()).toBe(true)
    expect(spriteImg.classes()).toContain('is-animated')
    expect(spriteImg.attributes('src')).toBe('file:///pets/panda.png')
  })

  it('renders customizable Live2D thumbnail with focal point and zoom when configured', async () => {
    upsertLive2dThumbnailConfig('model-haru', {
      imageValue: 'data:image/png;base64,iVBORw0KGgo=',
      focusX: 42,
      focusY: 22,
      zoom: 1.4,
      subtleMotion: true,
    })

    const wrapper = mount(CompanionAvatar, {
      props: {
        companion: { id: 'bot-haru', name: 'Haru', avatar: 'model-haru' },
        live2dIds: ['model-haru'],
        size: 34,
      },
    })

    expect(wrapper.attributes('data-avatar-kind')).toBe('live2d')
    expect(wrapper.attributes('data-avatar-mode')).toBe('live2d-thumb')
    const img = wrapper.find('img.companion-avatar-live2d-photo')
    expect(img.exists()).toBe(true)
    expect(img.attributes('style')).toContain('42% 22%')
    expect(img.attributes('style')).toContain('scale(1.4)')

    clearLive2dThumbnailConfig('model-haru')
    await wrapper.vm.$nextTick()
    expect(wrapper.attributes('data-avatar-mode')).toBe('vector')
  })
})
