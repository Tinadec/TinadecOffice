// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import zhCN from '@/locales/zh-CN'
import CompanionComposer from './CompanionComposer.vue'
import {
  completeBotMention,
  extractAddressedCompanionIds,
  filterMentionCandidates,
  insertBotMentionAtCaret,
  parseBotMentionToken,
  type CompanionMentionCandidate,
} from './companionMentions'

vi.mock('@/components/ui', () => ({
  UiButton: defineComponent({
    name: 'UiButton',
    props: { disabled: Boolean },
    emits: ['click'],
    setup(props, { slots, attrs, emit }) {
      return () =>
        h(
          'button',
          {
            ...attrs,
            type: 'button',
            disabled: props.disabled,
            onClick: (e: MouseEvent) => emit('click', e),
          },
          slots.default?.(),
        )
    },
  }),
}))

const wrappers: VueWrapper[] = []

const sampleBots: CompanionMentionCandidate[] = [
  { id: 'bot-alice', name: 'Alice', tagline: 'Code reviewer' },
  { id: 'bot-alice-pro', name: 'Alice Pro', tagline: 'Architect' },
  { id: 'bot-bob', name: 'Bob', tagline: 'QA specialist' },
]

function mountComposer(
  props: Record<string, unknown> = {},
  slots: Record<string, string> = {},
) {
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    messages: { en, 'zh-CN': zhCN },
  })
  const wrapper = mount(CompanionComposer, {
    attachTo: document.body,
    props: {
      modelValue: '',
      ...props,
    },
    slots,
    global: {
      plugins: [i18n],
      stubs: {
        Teleport: true,
      },
    },
  })
  wrappers.push(wrapper)
  return wrapper
}

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  document.body.innerHTML = ''
})

describe('companionMentions helpers', () => {
  it('parses @mention token at start or after whitespace and ignores email addresses', () => {
    expect(parseBotMentionToken('@al', 3)).toEqual({ from: 0, query: 'al' })
    expect(parseBotMentionToken('hello @bo', 9)).toEqual({ from: 6, query: 'bo' })
    expect(parseBotMentionToken('mail@bob.com', 12)).toBeNull()
    expect(parseBotMentionToken('@bob hi', 7)).toBeNull()
  })

  it('ranks prefix matches ahead of substring matches and completes mentions cleanly', () => {
    const filtered = filterMentionCandidates(sampleBots, 'ali')
    expect(filtered.map((b) => b.id)).toEqual(['bot-alice', 'bot-alice-pro'])

    const completed = completeBotMention('Ask @ali now', 8, { from: 4, query: 'ali' }, sampleBots[0]!)
    expect(completed.text).toBe('Ask @Alice now')
    expect(completed.caret).toBe(10)

    const inserted = insertBotMentionAtCaret('Hi', 2, sampleBots[2]!)
    expect(inserted.text).toBe('Hi @Bob ')
    expect(inserted.caret).toBe(8)
  })

  it('extracts addressed companion IDs longest-name-first matching backend rules', () => {
    const ids = extractAddressedCompanionIds('Hey @Alice Pro and @Bob please review', sampleBots)
    expect(ids).toEqual(['bot-alice-pro', 'bot-bob'])
  })
})

describe('CompanionComposer keyboard & IME behavior', () => {
  it('submits on Enter and does not submit on Shift+Enter', async () => {
    const wrapper = mountComposer({ modelValue: 'Hello companion' })
    const textarea = wrapper.get('[data-testid="companion-composer-input"]')

    await textarea.trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(wrapper.emitted('submit')).toBeUndefined()

    await textarea.trigger('keydown', { key: 'Enter', shiftKey: false })
    expect(wrapper.emitted('submit')).toHaveLength(1)
    expect(wrapper.emitted('submit')![0]).toEqual([{ body: 'Hello companion', addressedTo: [] }])
  })

  it('protects against IME composition Enter (isComposing, keyCode 229, compositionstart/end)', async () => {
    const wrapper = mountComposer({ modelValue: '你好' })
    const textarea = wrapper.get('[data-testid="companion-composer-input"]')

    // Native isComposing flag
    await textarea.trigger('keydown', { key: 'Enter', isComposing: true })
    expect(wrapper.emitted('submit')).toBeUndefined()

    // Legacy keyCode 229
    await textarea.trigger('keydown', { key: 'Enter', keyCode: 229 })
    expect(wrapper.emitted('submit')).toBeUndefined()

    // compositionstart -> Enter -> compositionend -> Enter
    await textarea.trigger('compositionstart')
    await textarea.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit')).toBeUndefined()

    await textarea.trigger('compositionend')
    await textarea.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit')).toHaveLength(1)
  })

  it('auto-grows textarea height up to maxRowsHeight and resets when cleared', async () => {
    const wrapper = mountComposer({ modelValue: '', maxRowsHeight: 160 })
    const textareaEl = wrapper.get('[data-testid="companion-composer-input"]').element as HTMLTextAreaElement
    Object.defineProperty(textareaEl, 'scrollHeight', { value: 240, configurable: true })

    textareaEl.value = 'line1\nline2\nline3\nline4'
    await wrapper.get('[data-testid="companion-composer-input"]').trigger('input')
    expect(textareaEl.style.height).toBe('160px')

    await wrapper.setProps({ modelValue: 'line1\nline2\nline3\nline4' })
    await flushPromises()
    await wrapper.setProps({ modelValue: '' })
    await flushPromises()
    expect(textareaEl.style.height).toBe('auto')
  })
})

describe('CompanionComposer stop button & controls', () => {
  it('shows stop button while streaming and emits stop when clicked', async () => {
    const wrapper = mountComposer({ modelValue: '', canStop: false })
    expect(wrapper.find('[data-testid="companion-composer-stop"]').exists()).toBe(false)

    await wrapper.setProps({ canStop: true })
    const stopBtn = wrapper.get('[data-testid="companion-composer-stop"]')
    await stopBtn.trigger('click')
    expect(wrapper.emitted('stop')).toHaveLength(1)
  })

  it('disables send button when empty, disabled, or busy and shows spinner while busy', async () => {
    const wrapper = mountComposer({ modelValue: '   ', busy: false })
    expect((wrapper.get('[data-testid="companion-composer-send"]').element as HTMLButtonElement).disabled).toBe(true)

    await wrapper.setProps({ modelValue: 'ping' })
    expect((wrapper.get('[data-testid="companion-composer-send"]').element as HTMLButtonElement).disabled).toBe(false)

    await wrapper.setProps({ busy: true })
    expect((wrapper.get('[data-testid="companion-composer-send"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.find('.companion-send-spinner').exists()).toBe(true)
  })

  it('supports voice toggle and attachment entry + extensible slots', async () => {
    const wrapper = mountComposer(
      {
        modelValue: 'hello',
        showVoiceToggle: true,
        voiceEnabled: false,
        voiceSupported: true,
        attachmentsEnabled: true,
      },
      {
        'toolbar-left': '<button data-testid="new-topic-btn">New Topic</button>',
        'toolbar-right': '<label data-testid="also-main-toggle">Also send</label>',
        header: '<div data-testid="topic-title-bar">Topic Title</div>',
      },
    )

    expect(wrapper.find('[data-testid="new-topic-btn"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="also-main-toggle"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="topic-title-bar"]').exists()).toBe(true)

    await wrapper.get('[data-testid="companion-composer-voice-toggle"]').trigger('click')
    expect(wrapper.emitted('toggle-voice')).toHaveLength(1)

    expect(wrapper.find('[data-testid="companion-attach-btn"]').exists()).toBe(true)
    const fileInput = wrapper.get('[data-testid="companion-file-input"]').element as HTMLInputElement
    const mockFile = new File(['hello'], 'notes.txt', { type: 'text/plain' })
    Object.defineProperty(fileInput, 'files', { value: [mockFile], configurable: true })
    await wrapper.get('[data-testid="companion-file-input"]').trigger('change')
    expect(wrapper.emitted('attach')).toHaveLength(1)
    expect(wrapper.emitted('attach')![0]![0]).toEqual([mockFile])
  })

  it('does not render broken attachment button when attachmentsEnabled is false', () => {
    const wrapper = mountComposer({ modelValue: '', attachmentsEnabled: false })
    expect(wrapper.find('[data-testid="companion-attach-btn"]').exists()).toBe(false)
  })
})

describe('CompanionComposer @Bot mention menu', () => {
  it('opens on @ typing, navigates with keyboard, completes mention instead of submitting, and resolves addressedTo on send', async () => {
    const draft = ref('')
    const i18n = createI18n({
      legacy: false,
      locale: 'en',
      messages: { en, 'zh-CN': zhCN },
    })
    const wrapper = mount(
      defineComponent({
        components: { CompanionComposer },
        setup() {
          const submitted = ref<Array<{ body: string; addressedTo: string[] }>>([])
          return { draft, sampleBots, submitted }
        },
        template: `
          <CompanionComposer
            v-model="draft"
            :mention-candidates="sampleBots"
            @submit="submitted.push($event)"
          />
        `,
      }),
      {
        attachTo: document.body,
        global: {
          plugins: [i18n],
          stubs: { Teleport: true },
        },
      },
    )
    wrappers.push(wrapper)

    const textarea = wrapper.get('[data-testid="companion-composer-input"]')
    const el = textarea.element as HTMLTextAreaElement
    el.value = 'Hey @al'
    el.setSelectionRange(7, 7)
    await textarea.trigger('input')
    await flushPromises()

    expect(wrapper.find('[data-testid="companion-mention-menu"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="companion-mention-option-bot-alice"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="companion-mention-option-bot-alice-pro"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="companion-mention-option-bot-bob"]').exists()).toBe(false)

    // Move to second option (Alice Pro) and press Enter to complete (must NOT submit)
    await textarea.trigger('keydown', { key: 'ArrowDown' })
    await textarea.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(draft.value).toBe('Hey @Alice Pro ')
    expect(wrapper.find('[data-testid="companion-mention-menu"]').exists()).toBe(false)
    expect((wrapper.vm as { submitted: Array<{ body: string; addressedTo: string[] }> }).submitted).toHaveLength(0)

    // Now finish message and press Enter to submit -> addressedTo has bot-alice-pro
    draft.value = 'Hey @Alice Pro check this'
    await flushPromises()
    await textarea.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect((wrapper.vm as { submitted: Array<{ body: string; addressedTo: string[] }> }).submitted).toEqual([
      { body: 'Hey @Alice Pro check this', addressedTo: ['bot-alice-pro'] },
    ])
  })

  it('opens mention menu from toolbar button and inserts @Bot on click', async () => {
    const wrapper = mountComposer({
      modelValue: 'Please check',
      mentionCandidates: sampleBots,
    })

    await wrapper.get('[data-testid="companion-mention-trigger"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="companion-mention-menu"]').exists()).toBe(true)
    await wrapper.get('[data-testid="companion-mention-option-bot-bob"]').trigger('mousedown')
    await flushPromises()

    expect(wrapper.emitted('mention-select')?.[0]).toEqual([sampleBots[2]])
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toContain('@Bob')
  })

  it('closes mention menu on Escape', async () => {
    const wrapper = mountComposer({
      modelValue: '',
      mentionCandidates: sampleBots,
    })
    const textarea = wrapper.get('[data-testid="companion-composer-input"]')
    const el = textarea.element as HTMLTextAreaElement
    el.value = '@'
    el.setSelectionRange(1, 1)
    await textarea.trigger('input')
    await flushPromises()
    expect(wrapper.find('[data-testid="companion-mention-menu"]').exists()).toBe(true)

    await textarea.trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.find('[data-testid="companion-mention-menu"]').exists()).toBe(false)
  })
})
