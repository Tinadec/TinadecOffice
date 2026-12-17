// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { live2dSdkState } from '@/pets/live2dRuntimeLoader'
import ComposerPetRail from './ComposerPetRail.vue'
import SessionPartnerWhisper from './SessionPartnerWhisper.vue'
import {
  COMPOSER_PET_HIDDEN_STORAGE_KEY,
  type ComposerWhisperMessage,
} from './petState'

const IntelligentUiStreamStub = defineComponent({
  name: 'IntelligentUiStream',
  props: {
    content: { type: String, required: true },
    streaming: { type: Boolean, default: false },
    compact: { type: Boolean, default: false },
    specIdPrefix: { type: String, default: '' },
  },
  emits: ['ui-action', 'expand-spatial'],
  setup(props, { emit }) {
    return () => h('div', { 'data-testid': 'stub-iui-stream', 'data-compact': String(props.compact) }, [
      h('span', { class: 'stub-content' }, props.content),
      h(
        'button',
        {
          type: 'button',
          'data-testid': 'stub-ui-action',
          onClick: () => emit('ui-action', {
            actionId: 'save-note',
            specId: props.specIdPrefix || 'spec-1',
            kind: 'button',
            label: 'Save Note',
          }),
        },
        'Action',
      ),
      h(
        'button',
        {
          type: 'button',
          'data-testid': 'stub-expand-spatial',
          onClick: () => emit('expand-spatial', {
            specId: props.specIdPrefix || 'spec-1',
            title: 'Architecture Map',
            boardId: 'board-1',
          }),
        },
        'Expand',
      ),
    ])
  },
})

beforeEach(() => {
  window.localStorage.clear()
  delete (window as unknown as { Live2DCubismCore?: unknown }).Live2DCubismCore
  live2dSdkState.value = {
    ...live2dSdkState.value,
    checked: true,
    ready: false,
    loadedInDom: false,
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
  delete (window as unknown as { Live2DCubismCore?: unknown }).Live2DCubismCore
})

describe('ComposerPetRail.vue', () => {
  it('renders the pixel pet walker for both pet and backward-compatible sprite kinds', () => {
    const petWrapper = mount(ComposerPetRail, {
      props: {
        avatarKind: 'pet',
        petSlug: 'mochi',
        name: 'Mochi',
        activityState: 'idle',
      },
    })

    expect(petWrapper.find('[data-testid="composer-pet-rail"]').attributes('data-presence-format')).toBe('pet')
    expect(petWrapper.find('[data-testid="composer-pet-walker"]').exists()).toBe(true)
    expect(petWrapper.find('svg.pixel-pet-svg').exists()).toBe(true)
    expect(petWrapper.find('[data-testid="composer-pet-micro-bubble"]').exists()).toBe(false)

    const spriteWrapper = mount(ComposerPetRail, {
      props: {
        avatarKind: 'sprite',
        petSlug: 'panda',
        name: 'Panda',
      },
    })
    expect(spriteWrapper.find('[data-testid="composer-pet-rail"]').attributes('data-presence-format')).toBe('pet')
    expect(spriteWrapper.find('[data-testid="composer-pet-walker"]').exists()).toBe(true)

    petWrapper.unmount()
    spriteWrapper.unmount()
  })

  it('renders Live2D top-right peek portrait with honest sdk_not_loaded fallback', () => {
    const wrapper = mount(ComposerPetRail, {
      props: {
        avatarKind: 'live2d',
        petSlug: 'haru-model',
        name: 'Haru',
        activityState: 'working',
        statusHint: 'Checking types…',
      },
    })

    const live2dEl = wrapper.find('[data-testid="composer-pet-live2d"]')
    expect(live2dEl.exists()).toBe(true)
    expect(live2dEl.attributes('data-live2d-status')).toBe('sdk_not_loaded')
    expect(wrapper.find('[data-testid="composer-live2d-fallback"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-pet-micro-bubble"]').text()).toContain('Checking types…')

    wrapper.unmount()
  })

  it('renders calm circular avatar badge for photo, vector preset, and monogram without pacing', () => {
    const photoWrapper = mount(ComposerPetRail, {
      props: {
        avatarKind: 'avatar',
        avatarSrc: 'https://example.com/partner.png',
        name: 'Session Partner',
        activityState: 'working',
        statusHint: 'Reading 4 files…',
      },
    })

    expect(photoWrapper.find('[data-testid="composer-pet-avatar"]').exists()).toBe(true)
    expect(photoWrapper.find('[data-testid="composer-pet-walker"]').exists()).toBe(false)
    expect(photoWrapper.find('img.avatar-ring-img').attributes('src')).toBe('https://example.com/partner.png')
    expect(photoWrapper.find('[data-testid="composer-pet-micro-bubble"]').text()).toBe('Reading 4 files…')

    const monogramWrapper = mount(ComposerPetRail, {
      props: {
        avatarKind: 'avatar',
        name: 'Maya Lin',
        activityState: 'idle',
      },
    })
    expect(monogramWrapper.find('[data-testid="composer-avatar-monogram"]').text()).toBe('ML')

    photoWrapper.unmount()
    monogramWrapper.unmount()
  })

  it('transitions smoothly across idle, working, approval, and leapingToCanvas states', async () => {
    const wrapper = mount(ComposerPetRail, {
      props: {
        avatarKind: 'pet',
        name: 'Mochi',
        activityState: 'idle',
        statusHint: 'Reading 4 files…',
        leapingToCanvas: false,
      },
    })

    expect(wrapper.find('[data-testid="composer-pet-micro-bubble"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="composer-pet-approval-dot"]').exists()).toBe(false)

    await wrapper.setProps({ activityState: 'working' })
    expect(wrapper.find('[data-testid="composer-pet-micro-bubble"]').text()).toBe('Reading 4 files…')
    expect(wrapper.find('.pixel-pet-sprite').attributes('data-pet-state')).toBe('working')

    await wrapper.setProps({ activityState: 'approval', statusHint: 'Needs approval' })
    expect(wrapper.find('[data-testid="composer-pet-approval-dot"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-pet-micro-bubble"]').text()).toBe('Needs approval')

    await wrapper.setProps({ leapingToCanvas: true })
    expect(wrapper.find('[data-testid="composer-pet-walker"]').exists()).toBe(false)
    const trail = wrapper.find('[data-testid="composer-pet-canvas-trail"]')
    expect(trail.exists()).toBe(true)
    expect(trail.text()).toContain('On canvas…')

    await trail.trigger('click')
    expect(wrapper.emitted('toggle-whisper')).toHaveLength(1)

    wrapper.unmount()
  })

  it('persists hide/restore toggle in localStorage tinadec.composerPet.hidden.v1 and handles Alt+Space', async () => {
    const wrapper = mount(ComposerPetRail, {
      props: {
        avatarKind: 'pet',
        name: 'Mochi',
      },
    })

    // Clicking pet emits toggle-whisper
    await wrapper.find('[data-testid="composer-pet-trigger"]').trigger('click')
    expect(wrapper.emitted('toggle-whisper')).toHaveLength(1)

    // Alt+Space emits toggle-whisper
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', altKey: true }))
    expect(wrapper.emitted('toggle-whisper')).toHaveLength(2)

    // Clicking hide persists to localStorage and swaps to subtle restore paw
    await wrapper.find('[data-testid="composer-pet-hide"]').trigger('click')
    expect(window.localStorage.getItem(COMPOSER_PET_HIDDEN_STORAGE_KEY)).toBe('1')
    expect(wrapper.emitted('toggle-hidden')).toEqual([[true]])
    expect(wrapper.find('[data-testid="composer-pet-restore"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-pet-walker"]').exists()).toBe(false)

    // Remounting reads persisted hidden state
    const remounted = mount(ComposerPetRail, {
      props: { avatarKind: 'pet', name: 'Mochi' },
    })
    expect(remounted.find('[data-testid="composer-pet-restore"]').exists()).toBe(true)

    // Clicking restore brings pet back and clears storage flag
    await remounted.find('[data-testid="composer-pet-restore"]').trigger('click')
    expect(window.localStorage.getItem(COMPOSER_PET_HIDDEN_STORAGE_KEY)).toBe('0')
    expect(remounted.emitted('toggle-hidden')).toEqual([[false]])
    expect(remounted.find('[data-testid="composer-pet-walker"]').exists()).toBe(true)

    wrapper.unmount()
    remounted.unmount()
  })
})

describe('SessionPartnerWhisper.vue', () => {
  const sampleMessages: ComposerWhisperMessage[] = [
    { id: 'u1', role: 'user', content: 'What changed in HomePage?' },
    { id: 'a1', role: 'assistant', content: 'Updated header toggle and kept composer persistent.' },
  ]

  it('opens/closes cleanly, handles Esc, sends input and suggestion chips, and forwards IntelligentUiStream events', async () => {
    const wrapper = mount(SessionPartnerWhisper, {
      props: {
        open: false,
        name: 'Mochi',
        messages: sampleMessages,
      },
      global: {
        stubs: {
          IntelligentUiStream: IntelligentUiStreamStub,
        },
      },
    })

    expect(wrapper.find('[data-testid="session-partner-whisper"]').exists()).toBe(false)

    await wrapper.setProps({ open: true })
    expect(wrapper.find('[data-testid="session-partner-whisper"]').exists()).toBe(true)
    expect(wrapper.text()).toContain("Quick whisper · won't interrupt run")
    expect(wrapper.find('[data-testid="whisper-msg-user"]').text()).toContain('What changed in HomePage?')
    expect(wrapper.find('[data-testid="stub-iui-stream"]').attributes('data-compact')).toBe('true')

    // Forward ui-action & expand-spatial from IntelligentUiStream
    await wrapper.find('[data-testid="stub-ui-action"]').trigger('click')
    expect(wrapper.emitted('ui-action')?.[0]?.[0]).toMatchObject({ actionId: 'save-note', label: 'Save Note' })

    await wrapper.find('[data-testid="stub-expand-spatial"]').trigger('click')
    expect(wrapper.emitted('expand-spatial')?.[0]?.[0]).toMatchObject({ title: 'Architecture Map', boardId: 'board-1' })

    // Suggestion chip sends text immediately
    const chips = wrapper.findAll('[data-testid="whisper-suggestion-chip"]')
    expect(chips.length).toBe(3)
    await chips[0].trigger('click')
    expect(wrapper.emitted('send')?.[0]).toEqual(['Explain current step'])

    // Typing + Enter sends trimmed text and clears input
    const input = wrapper.find('[data-testid="whisper-input"]')
    await input.setValue('  Summarize diff  ')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')?.[1]).toEqual(['Summarize diff'])
    expect((input.element as HTMLInputElement).value).toBe('')

    // Pop-out button emits open-companion-window
    await wrapper.find('[data-testid="whisper-popout-btn"]').trigger('click')
    expect(wrapper.emitted('open-companion-window')).toHaveLength(1)

    // Esc closes the whisper bubble
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(1)

    // Close button also emits close
    await wrapper.find('[data-testid="whisper-close-btn"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(2)

    wrapper.unmount()
  })

  it('aligns pointer tail dead-center above the pet using parent composer width and anchorPercent', async () => {
    const host = document.createElement('div')
    Object.defineProperty(host, 'clientWidth', { configurable: true, value: 760 })
    document.body.appendChild(host)

    const wrapper = mount(SessionPartnerWhisper, {
      attachTo: host,
      props: {
        open: true,
        name: 'Mochi',
        avatarKind: 'pet',
        anchorPercent: 18,
      },
      global: {
        stubs: {
          IntelligentUiStream: IntelligentUiStreamStub,
        },
      },
    })

    const dialogEl = wrapper.find('[data-testid="session-partner-whisper"]').element as HTMLElement
    Object.defineProperty(dialogEl, 'offsetWidth', { configurable: true, value: 420 })
    Object.defineProperty(dialogEl, 'offsetParent', { configurable: true, value: host })

    // Trigger geometry sync via anchorPercent update
    await wrapper.setProps({ anchorPercent: 18.01 })
    await wrapper.setProps({ anchorPercent: 18 })

    // railWidth = 760 - 28 = 732; petCenterX = 14 + 0.18 * 732 + 20 = 165.76
    // bubbleLeft = 12; tailLeft = round(165.76 - 12 - 5) = 149px
    expect(wrapper.find('[data-testid="session-partner-whisper"]').attributes('style')).toContain('bottom: calc(100% + 36px)')
    expect(wrapper.find('[data-testid="whisper-tail"]').attributes('style')).toContain('left: 149px')

    // When pet patrols far right (70%), bubble shifts right and tail stays aligned over pet
    await wrapper.setProps({ anchorPercent: 70 })
    // petCenterX = 14 + 0.7 * 732 + 20 = 546.4 -> bubbleLeft = min(328, round(546.4 - 210)) = 328
    // tailLeft = round(546.4 - 328 - 5) = 213px
    expect(wrapper.find('[data-testid="session-partner-whisper"]').attributes('style')).toContain('left: 328px')
    expect(wrapper.find('[data-testid="whisper-tail"]').attributes('style')).toContain('left: 213px')

    wrapper.unmount()
    host.remove()
  })
})
