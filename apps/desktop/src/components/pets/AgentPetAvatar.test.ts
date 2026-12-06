// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import AgentPetAvatar from './AgentPetAvatar.vue'
import { resetAgentAvatars } from '@/composables/useAgentAvatars'
import en from '@/locales/en'

const i18n = createI18n({
  legacy: false,
  locale: 'en',
  messages: { en },
})

afterEach(() => {
  resetAgentAvatars()
  delete (window as unknown as { tinadec?: unknown }).tinadec
})

describe('AgentPetAvatar.vue', () => {
  it('preserves 8-frame pixel pet sprite rendering when a pet slug is installed', async () => {
    ;(window as unknown as { tinadec?: unknown }).tinadec = {
      pets: {
        listAvatars: async () => [
          { slug: 'cat', displayName: 'Cat', builtin: true, url: 'file:///pets/cat.png' },
        ],
        loadAvatarState: async () => ({ preferences: {}, instances: {} }),
      },
    }

    const wrapper = mount(AgentPetAvatar, {
      global: { plugins: [i18n] },
      props: { petSlug: 'cat', size: 28, alt: 'Cat Agent' },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const img = wrapper.find('.agent-pet-avatar > img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('file:///pets/cat.png')
    expect(wrapper.attributes('data-pet-slug')).toBe('cat')
  })

  it('renders deterministic vector avatar instead of gray PawPrint when unconfigured', () => {
    const wrapper = mount(AgentPetAvatar, {
      global: { plugins: [i18n] },
      props: { agentId: 'agent-42', size: 28, alt: 'Helper' },
    })

    expect(wrapper.find('.agent-pet-avatar-fallback').exists()).toBe(false)
    expect(wrapper.find('svg.companion-avatar-svg').exists()).toBe(true)
  })

  it('delegates vector presets and custom images directly to CompanionAvatar', () => {
    const vectorWrapper = mount(AgentPetAvatar, {
      global: { plugins: [i18n] },
      props: { petSlug: 'vector:star:emerald', size: 32, alt: 'Star Bot' },
    })
    expect(vectorWrapper.find('.companion-avatar').attributes('data-avatar-shape')).toBe('star')
    expect(vectorWrapper.find('.companion-avatar').attributes('data-avatar-ink')).toBe('emerald')

    const imgId = '550e8400-e29b-41d4-a716-446655440000'
    const imageWrapper = mount(AgentPetAvatar, {
      global: { plugins: [i18n] },
      props: { petSlug: `img:${imgId}`, size: 32, alt: 'Photo Bot' },
    })
    expect(imageWrapper.find('img.companion-avatar-photo').attributes('src')).toContain(imgId)
  })

  it('preserves Live2D kind metadata while rendering a clean vector silhouette instead of Layers', () => {
    const wrapper = mount(AgentPetAvatar, {
      global: { plugins: [i18n] },
      props: { petSlug: 'live2d-1', avatarKind: 'live2d', agentId: 'bot-l2d', size: 30, alt: 'Haru' },
    })

    expect(wrapper.attributes('data-avatar-kind')).toBe('live2d')
    expect(wrapper.find('.agent-pet-avatar-live2d').exists()).toBe(false)
    expect(wrapper.find('svg.companion-avatar-svg').exists()).toBe(true)
  })
})
