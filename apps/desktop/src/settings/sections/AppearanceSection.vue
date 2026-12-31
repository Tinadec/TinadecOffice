<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, LayoutGrid, List, Moon, Monitor, Pipette, Plus, Sun } from '@lucide/vue'
import { UiButton, UiSelectField } from '@/components/ui'
import ColorField from '@/components/ui/color-field.vue'
import BackgroundPreview from '@/components/ui/background-preview.vue'
import PanelStyleControl from '@/components/ui/panel-style-control.vue'
import LivingWorkspaceFolder from '@/components/workspace/LivingWorkspaceFolder.vue'
import { FOLDER_TONE_PALETTES } from '@/components/workspace/workspaceVisuals'
import {
  UI_WORKSPACE_FOLDER_TONES,
  panelEffectFromLocal,
  useUiPreferences,
  type UiAppearancePreferencesDto,
  type UiWorkspaceFolderTone,
  type UiWorkspaceViewPreference,
} from '@/composables/useUiPreferences'
import { CUSTOM_ACCENT_KEY, DYNAMIC_ACCENT_KEY, useTheme, type AccentColor } from '@/composables/useTheme'
import { getDynamicPaletteRef } from '@/composables/useDynamicPalette'
import {
  contrastRatio,
  hexFromHsl,
  hslFromHex,
  isValidHexColor,
  previewSwatches,
} from '@/lib/monetExtract'
import { useBackground } from '@/composables/useBackground'
import { usePanelStyles, type PanelStyleSettings } from '@/composables/usePanelStyles'
import { useNotifications } from '@/composables/useNotifications'
import { CODE_FONTS, codeFont, codeFontStack, setCodeFont } from '@/lib/codeFont'

/**
 * Appearance section (D7.2, relaid 2026-09).
 *
 * Owns: theme/accent selection (with cross-window broadcast), custom accent
 * picking, global panel material control, and the custom background manager.
 * useBackground / usePanelStyles are module-level singletons shared with
 * App.vue, so this component mutates the same global state the shell reads.
 *
 * Layout contract: four grouped cards in causal order — theme, accent,
 * material, background — each following "title → hint → controls". The
 * background preview sits next to its own parameters so adjusting a slider
 * does not move the thing you are looking at.
 */
const { t } = useI18n()
const {
  theme,
  setTheme,
  accentColor,
  setAccentColor,
  customAccent,
  setCustomAccent,
  accentColors,
} = useTheme()

const {
  settings: backgroundSettings,
  setBackgroundType,
  setBackgroundSource,
  setBackgroundOpacity,
  setBackgroundBlur,
  setBackgroundSize,
  setBackgroundPosition,
  setBackgroundRepeat,
  selectFile: selectBackgroundFile,
  resetBackground,
} = useBackground()

const {
  panelStyle,
  applyPreset,
  updatePanelStyle,
} = usePanelStyles()

const {
  appearance: uiAppearance,
  updateAppearance,
} = useUiPreferences()

function handlePanelStyleUpdate(patch: Partial<PanelStyleSettings>): void {
  const next = patch.preset && patch.preset !== 'custom'
    && patch.effect === undefined
    && patch.opacity === undefined
    && patch.blur === undefined
    && patch.saturation === undefined
    ? applyPreset(patch.preset)
    : updatePanelStyle(patch)

  void updateAppearance({
    panel_preset: next.preset,
    panel_effect: panelEffectFromLocal(next.effect),
    panel_opacity: Math.round(next.opacity),
    panel_blur: Math.round(next.blur),
    panel_saturation: Math.round(next.saturation),
  } as Partial<UiAppearancePreferencesDto>)
}

const folderToneOptions = computed(() =>
  UI_WORKSPACE_FOLDER_TONES.map((tone) => ({
    tone,
    swatch: FOLDER_TONE_PALETTES[tone].swatch,
    ring: FOLDER_TONE_PALETTES[tone].swatchRing,
    label: t(`uiPreferences.folderTone.${tone}`),
  })),
)

function changeWorkspaceView(view: UiWorkspaceViewPreference): void {
  void updateAppearance({ workspace_view: view })
}

function changeWorkspaceFolderTone(tone: UiWorkspaceFolderTone): void {
  void updateAppearance({ workspace_folder_tone: tone })
}

// Monet "follow background" accent: palette is extracted by the global
// watcher armed at startup; this section only renders its current state.
const dynamicPalette = getDynamicPaletteRef()
const hasPalette = computed(() => dynamicPalette.value !== null)
const resolvedTheme = computed<'dark' | 'light'>(() => {
  if (theme.value === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return theme.value
})
// One swatch, matching what the preset swatches show: the accent this palette
// actually applies in dark mode. Showing the whole role set (accent, button,
// surfaces) made the option read as a palette strip next to single-color
// swatches; the accent is the role the choice is about.
const dynamicSwatch = computed(() => dynamicPalette.value?.dark['--accent-primary'] ?? '')
const isFrozen = computed(
  () => accentColor.value === DYNAMIC_ACCENT_KEY && backgroundSettings.value.type !== 'image',
)

const backgroundSource = computed({
  get: () => backgroundSettings.value.source,
  set: (val: string) => setBackgroundSource(val),
})

const isHtmlBackground = computed(() => backgroundSettings.value.type === 'html')

/** Format hint per background type — HTML is markup, not a media file. */
const sourceHint = computed(() => {
  switch (backgroundSettings.value.type) {
    case 'image':
      return t('settings.bgImageFormats')
    case 'video':
      return t('settings.bgVideoFormats')
    case 'html':
      return t('settings.bgHtmlHint')
    default:
      return ''
  }
})

function changeTheme(newTheme: 'dark' | 'light' | 'system'): void {
  setTheme(newTheme)
  window.tinadec?.broadcastTheme?.(newTheme, accentColor.value)
}

function changeAccentColor(key: string): void {
  setAccentColor(key)
  window.tinadec?.broadcastTheme?.(theme.value, key)
}

function swatchStyle(color: AccentColor): Record<string, string> {
  if (color.swatchSplit) {
    return {
      '--swatch-color': resolvedTheme.value === 'dark' ? color.dark.accentBrand : color.light.accentBrand,
      '--swatch-dark': color.swatchSplit[0],
      '--swatch-light': color.swatchSplit[1],
    }
  }
  return { '--swatch-color': color.dark.accentPrimary }
}

// ── Custom accent picker ────────────────────────────────────────────────
// Draft state so dragging a slider previews live but only "应用" commits.
// `draftHex` is the source of truth for the color: the sliders are a rounded
// *view* of it (integer steps), so typing a hex keeps the exact value instead
// of being re-derived through lossy slider positions.
const pickerOpen = ref(false)
const pickerAnchor = ref<HTMLElement | null>(null)
const draftHue = ref(0)
const draftSat = ref(0)
const draftLig = ref(0)
const draftHex = ref('#18181b')
const canUseEyeDropper = typeof window !== 'undefined' && 'EyeDropper' in window

/** Sliders moved → recompute the hex from their (rounded) positions. */
const sliderColor = computed(() => hexFromHsl(draftHue.value, draftSat.value, draftLig.value))
/**
 * Guards the slider → hex sync. `openPicker` and `onHexInput` set the sliders
 * themselves; without this flag the watcher would immediately rewrite the hex
 * with the *rounded* slider value and destroy a typed/seeded color
 * (#123456 became #123354).
 */
let syncingFromSliders = false
const draftSwatches = computed(() =>
  previewSwatches((Number.parseInt(draftHex.value.slice(1), 16) | 0xff000000) >>> 0),
)
/** Contrast of the drafted accent against the page surface it will sit on. */
const draftContrast = computed(() => {
  const surface = resolvedTheme.value === 'dark' ? '#09090b' : '#ffffff'
  return contrastRatio(draftHex.value, surface)
})
const contrastWarning = computed(() => draftContrast.value < 4.5)

function openPicker(): void {
  const [h, s, l] = hslFromHex(customAccent.value)
  syncingFromSliders = false
  draftHue.value = h
  draftSat.value = s
  draftLig.value = l
  draftHex.value = customAccent.value
  pickerOpen.value = true
}

function closePicker(): void {
  pickerOpen.value = false
}

/** Slider input → keep the hex field in sync with the slider positions. */
watch([draftHue, draftSat, draftLig], () => {
  if (!syncingFromSliders) return
  syncingFromSliders = false
  draftHex.value = sliderColor.value
})

function onHexInput(value: string): void {
  draftHex.value = value
  if (!isValidHexColor(value)) return
  const [h, s, l] = hslFromHex(value)
  // Programmatic slider update — must not bounce back into draftHex.
  syncingFromSliders = false
  draftHue.value = h
  draftSat.value = s
  draftLig.value = l
}

/** A slider the user actually dragged: allow the rounded value to win. */
function onSliderInput(): void {
  syncingFromSliders = true
}

async function pickFromScreen(): Promise<void> {
  const Ctor = (window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper
  if (!Ctor) return
  try {
    const result = await new Ctor().open()
    onHexInput(result.sRGBHex)
  } catch {
    /* user cancelled the eyedropper — leave the draft untouched */
  }
}

function applyCustomAccent(): void {
  // Commit the exact hex the user sees, not a value re-derived from sliders.
  const committed = isValidHexColor(draftHex.value) ? draftHex.value : sliderColor.value
  setCustomAccent(committed)
  changeAccentColor(CUSTOM_ACCENT_KEY)
  pickerOpen.value = false
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!pickerOpen.value) return
  if (pickerAnchor.value?.contains(event.target as Node)) return
  pickerOpen.value = false
}

onMounted(() => document.addEventListener('pointerdown', onDocumentPointerDown))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocumentPointerDown))

// ── Background ──────────────────────────────────────────────────────────
const notifications = useNotifications()

async function browseForBackground(): Promise<void> {
  await selectBackgroundFile()
}

function resetBackgroundToDefault(): void {
  resetBackground()
  notifications.notify.success({ message: t('settings.resetBackground'), source: 'settings' })
}
</script>

<template>
  <div class="appearance-section" data-testid="appearance-section">
    <h2>{{ t('settings.appearance') }}</h2>

    <!-- ── 1. Theme ─────────────────────────────────────────────────── -->
    <section class="appearance-group" id="setting-theme" data-setting-id="theme">
      <div class="appearance-group-head">
        <h3>{{ t('settings.theme') }}</h3>
        <button
          v-if="theme !== 'dark'"
          type="button"
          class="sr-mini-reset"
          :title="t('settingsHub.resetToDefault')"
          :aria-label="t('settingsHub.resetToDefault')"
          @click="changeTheme('dark')"
        >
          ↺
        </button>
      </div>
      <div class="theme-options" role="radiogroup" :aria-label="t('settings.theme')" data-testid="theme-options">
        <button type="button" role="radio" :aria-checked="theme === 'dark'" :class="['theme-option', { active: theme === 'dark' }]" data-testid="theme-dark" @click="changeTheme('dark')">
          <Moon :size="16" />
          {{ t('settings.dark') }}
        </button>
        <button type="button" role="radio" :aria-checked="theme === 'light'" :class="['theme-option', { active: theme === 'light' }]" data-testid="theme-light" @click="changeTheme('light')">
          <Sun :size="16" />
          {{ t('settings.light') }}
        </button>
        <button type="button" role="radio" :aria-checked="theme === 'system'" :class="['theme-option', { active: theme === 'system' }]" data-testid="theme-system" @click="changeTheme('system')">
          <Monitor :size="16" />
          {{ t('settings.system') }}
        </button>
      </div>
    </section>

    <!-- ── Code font ──────────────────────────────────────────────────── -->
    <section class="appearance-group" id="setting-code-font" data-setting-id="code-font">
      <div class="appearance-group-head">
        <h3>{{ t('settings.codeFont') }}</h3>
        <button
          v-if="codeFont !== 'jetbrains-mono'"
          type="button"
          class="sr-mini-reset"
          :title="t('settingsHub.resetToDefault')"
          :aria-label="t('settingsHub.resetToDefault')"
          @click="setCodeFont('jetbrains-mono')"
        >
          ↺
        </button>
      </div>
      <div class="code-font-options" role="radiogroup" :aria-label="t('settings.codeFont')" data-testid="code-font-options">
        <button
          v-for="font in CODE_FONTS"
          :key="font.id"
          type="button"
          role="radio"
          :aria-checked="codeFont === font.id"
          :class="['code-font-option', { active: codeFont === font.id }]"
          :data-testid="`code-font-${font.id}`"
          @click="setCodeFont(font.id)"
        >
          <span class="code-font-name">{{ font.id === 'system' ? t('settings.codeFontSystem') : font.label }}<small v-if="!font.bundled">{{ t('settings.codeFontSystemBadge') }}</small></span>
          <span class="code-font-sample" :style="{ fontFamily: codeFontStack(font.id) }">{ 0O 1lI } =&gt; {{ t('settings.codeFontSampleWord') }}</span>
        </button>
      </div>
    </section>

    <!-- ── 2. Accent ────────────────────────────────────────────────── -->
    <section class="appearance-group" id="setting-accent-color" data-setting-id="accent-color">
      <div class="appearance-group-head">
        <h3>{{ t('settings.accentColor') }}</h3>
      </div>

      <div class="accent-color-grid" data-testid="accent-colors">
        <button
          v-for="color in accentColors"
          :key="color.key"
          :class="['accent-color-swatch', { 'accent-color-swatch--split': Boolean(color.swatchSplit), active: accentColor === color.key }]"
          :style="swatchStyle(color)"
          :data-accent-key="color.key"
          :title="t(color.labelKey)"
          :aria-label="t(color.labelKey)"
          @click="changeAccentColor(color.key)"
        >
          <span class="accent-color-dot" :class="{ 'accent-color-dot--split': Boolean(color.swatchSplit) }"></span>
          <Check v-if="accentColor === color.key" :size="14" class="accent-color-check" />
        </button>

        <!-- Custom color entry + popover -->
        <span ref="pickerAnchor" class="custom-accent-anchor">
          <button
            :class="['accent-color-swatch', 'accent-color-swatch--custom', { active: accentColor === CUSTOM_ACCENT_KEY }]"
            :style="{ '--swatch-color': customAccent }"
            :title="t('settings.accentCustom')"
            :aria-label="t('settings.accentCustom')"
            data-testid="accent-custom"
            @click="openPicker()"
          >
            <span
              class="accent-color-dot"
              :class="{ 'accent-color-dot--spectrum': accentColor !== CUSTOM_ACCENT_KEY }"
            ></span>
            <Plus
              v-if="accentColor !== CUSTOM_ACCENT_KEY"
              :size="16"
              :stroke-width="3"
              class="custom-accent-plus"
            />
            <Check v-else :size="14" class="accent-color-check" />
          </button>

          <div v-if="pickerOpen" class="custom-accent-pop" data-testid="custom-accent-pop">
            <ColorField
              class="custom-accent-field"
              :hue="draftHue"
              :saturation="draftSat"
              :lightness="draftLig"
              :label="t('settings.accentCustom')"
              :saturation-label="t('settings.saturation')"
              :lightness-label="t('settings.lightness')"
              @direct-input="onSliderInput()"
              @update:saturation="draftSat = $event"
              @update:lightness="draftLig = $event"
            />

            <div class="custom-accent-row">
              <label class="appearance-label" for="ca-hue">{{ t('settings.hue') }}</label>
              <input
                id="ca-hue"
                class="param-slider param-slider--hue"
                type="range"
                min="0"
                max="360"
                step="1"
                v-model.number="draftHue"
                @input="onSliderInput()"
              />
              <span class="custom-accent-value">{{ draftHue }}°</span>
            </div>

            <div class="custom-accent-hex">
              <input
                class="custom-accent-hexfield"
                type="text"
                spellcheck="false"
                :aria-label="t('settings.accentHexLabel')"
                :value="draftHex"
                @input="onHexInput(($event.target as HTMLInputElement).value)"
              />
              <button
                v-if="canUseEyeDropper"
                class="custom-accent-eyedrop"
                type="button"
                :title="t('settings.pickFromScreen')"
                :aria-label="t('settings.pickFromScreen')"
                @click="pickFromScreen()"
              >
                <Pipette :size="14" />
              </button>
            </div>

            <div class="custom-accent-preview">
              <span
                v-for="(swatch, i) in draftSwatches"
                :key="i"
                class="custom-accent-preview-dot"
                :style="{ background: swatch }"
              ></span>
            </div>
            <p v-if="contrastWarning" class="custom-accent-warning" data-testid="contrast-warning">
              {{ t('settings.accentLowContrast') }}
            </p>

            <div class="custom-accent-actions">
              <UiButton variant="outline" size="sm" @click="closePicker()">{{ t('settings.cancel') }}</UiButton>
              <UiButton size="sm" @click="applyCustomAccent()">{{ t('settings.apply') }}</UiButton>
            </div>
          </div>
        </span>

        <!-- "Follow background" closes the swatch row, pushed to the right. -->
        <button
          :class="['accent-dynamic-option', { active: accentColor === DYNAMIC_ACCENT_KEY }]"
          :disabled="!hasPalette"
          data-testid="accent-dynamic"
          :title="t('settings.accentFollowBackground')"
          :aria-label="t('settings.accentFollowBackground')"
          @click="changeAccentColor(DYNAMIC_ACCENT_KEY)"
        >
          <Check v-if="accentColor === DYNAMIC_ACCENT_KEY" :size="14" class="accent-dynamic-check" />
          <span class="accent-dynamic-label">{{ t('settings.accentFollowBackground') }}</span>
          <span class="accent-dynamic-swatch" :style="{ background: dynamicSwatch }"></span>
        </button>
      </div>

      <p v-if="isFrozen" class="accent-color-hint" data-testid="dynamic-frozen-hint">
        {{ t('settings.accentDynamicFrozen') }}
      </p>
    </section>

    <!-- ── 3. Material ──────────────────────────────────────────────── -->
    <section class="appearance-group" id="setting-global-material" data-setting-id="global-material">
      <div class="appearance-group-head">
        <h3>{{ t('settings.globalMaterial') }}</h3>
      </div>
      <PanelStyleControl
        :label="t('settings.globalMaterial')"
        :settings="panelStyle"
        hide-label
        @update="handlePanelStyleUpdate($event)"
      />
    </section>

    <!-- ── 3.5 Workspace Visuals ────────────────────────────────────── -->
    <section class="appearance-group" id="setting-workspace-visuals" data-setting-id="workspace-visuals" data-testid="appearance-workspace-visuals">
      <div class="appearance-group-head">
        <h3>{{ t('uiPreferences.workspaceVisualsTitle') }}</h3>
      </div>

      <div class="workspace-visuals-grid">
        <div class="workspace-visuals-controls">
          <div class="workspace-visual-block">
            <span class="appearance-label">{{ t('uiPreferences.workspaceViewLabel') }}</span>
            <div class="theme-options" role="radiogroup" :aria-label="t('uiPreferences.workspaceViewLabel')">
              <button
                type="button"
                role="radio"
                :aria-checked="uiAppearance.workspace_view === 'grid'"
                :class="['theme-option', { active: uiAppearance.workspace_view === 'grid' }]"
                data-testid="workspace-view-grid"
                @click="changeWorkspaceView('grid')"
              >
                <LayoutGrid :size="15" />
                <span>{{ t('uiPreferences.workspaceViewGrid') }}</span>
              </button>
              <button
                type="button"
                role="radio"
                :aria-checked="uiAppearance.workspace_view === 'list'"
                :class="['theme-option', { active: uiAppearance.workspace_view === 'list' }]"
                data-testid="workspace-view-list"
                @click="changeWorkspaceView('list')"
              >
                <List :size="15" />
                <span>{{ t('uiPreferences.workspaceViewList') }}</span>
              </button>
            </div>
          </div>

          <div class="workspace-visual-block">
            <span class="appearance-label">{{ t('uiPreferences.folderToneLabel') }}</span>
            <div class="folder-tone-swatches" role="radiogroup" :aria-label="t('uiPreferences.folderToneLabel')">
              <button
                v-for="item in folderToneOptions"
                :key="item.tone"
                type="button"
                role="radio"
                :aria-checked="uiAppearance.workspace_folder_tone === item.tone"
                class="folder-tone-chip"
                :class="{ active: uiAppearance.workspace_folder_tone === item.tone }"
                :style="{ '--tone-swatch': item.swatch, '--tone-ring': item.ring }"
                :title="item.label"
                :aria-label="item.label"
                :data-testid="`folder-tone-${item.tone}`"
                @click="changeWorkspaceFolderTone(item.tone)"
              >
                <span class="folder-tone-dot">
                  <Check v-if="uiAppearance.workspace_folder_tone === item.tone" :size="12" class="folder-tone-check" />
                </span>
                <span class="folder-tone-name">{{ item.label }}</span>
              </button>
            </div>
          </div>
        </div>

        <div class="workspace-visuals-preview" data-testid="appearance-folder-mini-preview">
          <LivingWorkspaceFolder compact :tone="uiAppearance.workspace_folder_tone" />
          <span class="workspace-visuals-preview-caption">{{ t('uiPreferences.folderPreviewCaption') }}</span>
        </div>
      </div>
    </section>

    <!-- ── 4. Background ────────────────────────────────────────────── -->
    <section class="appearance-group" id="setting-background" data-setting-id="background">
      <div class="appearance-group-head">
        <h3>{{ t('settings.background') }}</h3>
      </div>

      <div class="background-type-options" data-testid="background-types">
        <button :class="['bg-type-option', { active: backgroundSettings.type === 'none' }]" @click="setBackgroundType('none')">
          {{ t('settings.bgNone') }}
        </button>
        <button :class="['bg-type-option', { active: backgroundSettings.type === 'image' }]" @click="setBackgroundType('image')">
          {{ t('settings.bgImage') }}
        </button>
        <button :class="['bg-type-option', { active: backgroundSettings.type === 'video' }]" @click="setBackgroundType('video')">
          {{ t('settings.bgVideo') }}
        </button>
        <button :class="['bg-type-option', { active: backgroundSettings.type === 'html' }]" @click="setBackgroundType('html')">
          {{ t('settings.bgHtml') }}
        </button>
      </div>

      <div v-if="backgroundSettings.type !== 'none'" class="bg-editor">
        <!-- Preview stays beside the controls it reflects. -->
        <BackgroundPreview :settings="backgroundSettings" :height="168" />

        <div class="bg-editor-fields">
          <div class="background-source-section">
            <h4 class="bg-group-title">{{ t('settings.backgroundSource') }}</h4>
            <div v-if="isHtmlBackground" class="source-input-row">
              <textarea
                class="bg-html-input"
                spellcheck="false"
                :value="backgroundSource"
                :placeholder="t('settings.bgSourcePlaceholder')"
                @input="setBackgroundSource(($event.target as HTMLTextAreaElement).value)"
              ></textarea>
            </div>
            <div v-else class="source-input-row">
              <input
                class="source-input bg-source-input"
                type="text"
                :value="backgroundSource"
                :placeholder="t('settings.bgSourcePlaceholder')"
                @input="setBackgroundSource(($event.target as HTMLInputElement).value)"
              />
              <UiButton variant="outline" size="sm" @click="browseForBackground()">
                {{ t('settings.browse') }}
              </UiButton>
            </div>
            <p v-if="sourceHint" class="bg-format-hint">{{ sourceHint }}</p>
          </div>

          <div class="bg-params">
            <h4 class="bg-group-title">{{ t('settings.backgroundParams') }}</h4>
            <div class="bg-param-row">
              <label class="appearance-label" for="bg-opacity">{{ t('settings.opacity') }}</label>
              <input
                id="bg-opacity"
                class="param-slider"
                type="range"
                min="0"
                max="100"
                step="1"
                :value="backgroundSettings.opacity"
                @input="setBackgroundOpacity(Number(($event.target as HTMLInputElement).value))"
              />
              <span class="param-value">{{ Math.round(backgroundSettings.opacity) }}%</span>
            </div>
            <div class="bg-param-row">
              <label class="appearance-label" for="bg-blur">{{ t('settings.blur') }}</label>
              <input
                id="bg-blur"
                class="param-slider"
                type="range"
                min="0"
                max="20"
                step="1"
                :value="backgroundSettings.blur"
                @input="setBackgroundBlur(Number(($event.target as HTMLInputElement).value))"
              />
              <span class="param-value">{{ backgroundSettings.blur }}px</span>
            </div>

            <div class="bg-param-row bg-param-row--selects">
              <div class="bg-param">
                <label class="appearance-label" for="bg-size">{{ t('settings.bgSize') }}</label>
                <UiSelectField
                  id="bg-size"
                  :value="backgroundSettings.size"
                  :aria-label="t('settings.bgSize')"
                  :options="[
                    { value: 'cover', label: t('settings.bgSizeCover') },
                    { value: 'contain', label: t('settings.bgSizeContain') },
                    { value: 'auto', label: t('settings.bgSizeAuto') },
                  ]"
                  @change="(value) => setBackgroundSize(value as 'cover' | 'contain' | 'auto')"
                />
              </div>
              <div class="bg-param">
                <label class="appearance-label" for="bg-position">{{ t('settings.bgPosition') }}</label>
                <UiSelectField
                  id="bg-position"
                  :value="backgroundSettings.position"
                  :aria-label="t('settings.bgPosition')"
                  :options="[
                    { value: 'center', label: t('settings.bgPositionCenter') },
                    { value: 'top', label: t('settings.bgPositionTop') },
                    { value: 'bottom', label: t('settings.bgPositionBottom') },
                    { value: 'left', label: t('settings.bgPositionLeft') },
                    { value: 'right', label: t('settings.bgPositionRight') },
                  ]"
                  @change="(value) => setBackgroundPosition(value as 'center' | 'top' | 'bottom' | 'left' | 'right')"
                />
              </div>
              <div class="bg-param">
                <label class="appearance-label" for="bg-repeat">{{ t('settings.bgRepeat') }}</label>
                <UiSelectField
                  id="bg-repeat"
                  :value="backgroundSettings.repeat"
                  :aria-label="t('settings.bgRepeat')"
                  :options="[
                    { value: 'repeat', label: t('settings.bgRepeatRepeat') },
                    { value: 'no-repeat', label: t('settings.bgRepeatNoRepeat') },
                    { value: 'repeat-x', label: t('settings.bgRepeatRepeatX') },
                    { value: 'repeat-y', label: t('settings.bgRepeatRepeatY') },
                  ]"
                  @change="(value) => setBackgroundRepeat(value as 'repeat' | 'no-repeat' | 'repeat-x' | 'repeat-y')"
                />
              </div>
            </div>

            <div class="bg-actions">
              <UiButton variant="outline" size="sm" @click="resetBackgroundToDefault()">
                {{ t('settings.resetBackground') }}
              </UiButton>
            </div>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
