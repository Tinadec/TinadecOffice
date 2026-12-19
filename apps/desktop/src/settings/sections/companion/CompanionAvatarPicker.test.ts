// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import CompanionAvatarPicker from './CompanionAvatarPicker.vue'
import { companionApi } from '@/lib/companionApi'
import { resetAgentAvatars } from '@/composables/useAgentAvatars'
import en from '@/locales/en'

const i18n = createI18n({
  legacy: false,
  locale: 'en',
  messages: { en },
})

afterEach(() => {
  vi.restoreAllMocks()
  resetAgentAvatars()
})

describe('CompanionAvatarPicker.vue', () => {
  it('emits encoded vector:<shape>:<ink> values when choosing character and palette and supports shuffle', async () => {
    const wrapper = mount(CompanionAvatarPicker, {
      global: { plugins: [i18n] },
      props: {
        modelValue: '',
        companionId: 'bot-editor-1',
        companionName: 'Nova',
        scope: 'companion',
      },
    })

    await wrapper.get('[data-testid="companion-avatar-ink-violet"]').trigger('click')
    const afterInk = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as string
    expect(afterInk).toMatch(/^vector:[a-z]+:violet$/)

    await wrapper.setProps({ modelValue: afterInk })
    await wrapper.get('[data-testid="companion-avatar-shape-whale"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe('vector:whale:violet')

    await wrapper.setProps({ modelValue: 'vector:whale:violet' })
    await wrapper.get('[data-testid="companion-avatar-shuffle-btn"]').trigger('click')
    const shuffled = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as string
    expect(shuffled).toMatch(/^vector:[a-z]+:[a-z]+$/)
    expect(shuffled).not.toBe('vector:whale:violet')
  })

  it('uploads a custom local image, previews it, and supports switching back to a vector preset', async () => {
    const imageId = '550e8400-e29b-41d4-a716-446655440000'
    const uploadSpy = vi.spyOn(companionApi, 'uploadCompanionAvatarImage').mockResolvedValue({
      id: imageId,
      file_name: 'avatar.png',
      content_type: 'image/png',
      size_bytes: 16,
      url: `/api/v1/companion-avatars/images/${imageId}`,
      avatar_value: `img:${imageId}`,
      created_at: '2026-01-01T00:00:00Z',
    })
    const deleteSpy = vi.spyOn(companionApi, 'deleteCompanionAvatarImage').mockResolvedValue(undefined)

    const wrapper = mount(CompanionAvatarPicker, {
      global: { plugins: [i18n] },
      props: {
        modelValue: '',
        companionId: 'bot-editor-2',
        companionName: 'Kora',
        scope: 'companion',
      },
    })

    const fileInput = wrapper.get('[data-testid="companion-avatar-file-input"]')
    const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'avatar.png', {
      type: 'image/png',
    })
    Object.defineProperty(fileInput.element, 'files', { value: [pngFile], configurable: true })
    await fileInput.trigger('change')

    await vi.waitFor(() => {
      expect(uploadSpy).toHaveBeenCalledTimes(1)
      expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe(`img:${imageId}`)
    })

    await wrapper.setProps({ modelValue: `img:${imageId}` })
    expect(wrapper.find('img.companion-avatar-photo').exists()).toBe(true)

    const switchBackBtn = wrapper.get('[data-testid="companion-avatar-use-vector-btn"]')
    await switchBackBtn.trigger('click')

    await vi.waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith(imageId)
      expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toMatch(/^vector:[a-z]+:[a-z]+$/)
    })
  })

  it('rejects unsupported file types without calling the backend upload endpoint', async () => {
    const uploadSpy = vi.spyOn(companionApi, 'uploadCompanionAvatarImage')
    const wrapper = mount(CompanionAvatarPicker, {
      global: { plugins: [i18n] },
      props: { modelValue: '', companionId: 'bot-3', scope: 'companion' },
    })

    const fileInput = wrapper.get('[data-testid="companion-avatar-file-input"]')
    const svgFile = new File(['<svg></svg>'], 'malicious.svg', { type: 'image/svg+xml' })
    Object.defineProperty(fileInput.element, 'files', { value: [svgFile], configurable: true })
    await fileInput.trigger('change')

    expect(uploadSpy).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="companion-avatar-upload-error"]').text()).toContain('PNG')
  })

  it('surfaces equal first-class Pets, Live2D, Photo, and Vector tabs without a legacy tab', async () => {
    const wrapper = mount(CompanionAvatarPicker, {
      global: { plugins: [i18n] },
      props: {
        modelValue: '',
        companionId: 'bot-4',
        scope: 'companion',
        live2dAvatars: [
          {
            id: 'live2d-haru',
            name: 'Haru',
            kind: 'live2d',
            source_path: 'companion-avatars/haru',
            capabilities: { motions: {}, expressions: [], parameters: {}, hit_areas: [], groups: {} },
            created_at: '2026-01-01T00:00:00Z',
          },
        ],
      },
    })

    expect(wrapper.find('[data-testid="companion-avatar-tab-pets"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="companion-avatar-tab-live2d"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="companion-avatar-tab-photo"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="companion-avatar-tab-vector"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="companion-avatar-tab-legacy"]').exists()).toBe(false)

    await wrapper.get('[data-testid="companion-avatar-tab-live2d"]').trigger('click')
    const radio = wrapper.get('[data-testid="companion-avatar-live2d-live2d-haru"] input')
    await radio.trigger('change')

    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe('live2d-haru')
    await wrapper.setProps({ modelValue: 'live2d-haru' })
    expect(wrapper.find('[data-testid="companion-avatar-live2d-note"]').exists()).toBe(true)
  })
})
