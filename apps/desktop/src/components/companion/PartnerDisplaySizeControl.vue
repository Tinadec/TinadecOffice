<script setup lang="ts">
/**
 * Partner Appearance Size Controls (`伙伴形象大小设置`).
 *
 * Reusable across:
 *   - `PetsSection.vue` (full mode: all 4 surfaces + 3 global presets + reset)
 *   - `CompanionMinimalWorkspace.vue` (`···` Display Options popover: compact mode for sidebar & stage)
 *   - `SessionPartnerWhisper.vue` (inline avatar drawer: compact mode for composer pet/Live2D/avatar)
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Maximize2, RotateCcw } from '@lucide/vue'
import {
  PARTNER_SIZE_LIMITS,
  usePartnerDisplaySize,
  type PartnerDisplayPreset,
  type PartnerDisplaySurface,
} from '@/composables/usePartnerDisplaySize'

const props = withDefaults(defineProps<{
  mode?: 'full' | 'compact'
  surfaces?: readonly PartnerDisplaySurface[]
  showPresets?: boolean
  showHeader?: boolean
}>(), {
  mode: 'full',
  surfaces: () => ['composer', 'stage', 'sidebar', 'floating'],
  showPresets: true,
  showHeader: true,
})

const { t } = useI18n()
const displaySize = usePartnerDisplaySize()

interface SliderRow {
  surface: PartnerDisplaySurface
  field: 'composerPx' | 'stagePx' | 'sidebarPx' | 'floatingPx'
  labelKey: string
  min: number
  max: number
  step: number
  value: number
}

const rows = computed<SliderRow[]>(() => {
  const all: SliderRow[] = [
    {
      surface: 'composer',
      field: 'composerPx',
      labelKey: 'partnerSize.surfaceComposer',
      min: PARTNER_SIZE_LIMITS.composerPx.min,
      max: PARTNER_SIZE_LIMITS.composerPx.max,
      step: PARTNER_SIZE_LIMITS.composerPx.step,
      value: displaySize.sizes.value.composerPx,
    },
    {
      surface: 'stage',
      field: 'stagePx',
      labelKey: 'partnerSize.surfaceStage',
      min: PARTNER_SIZE_LIMITS.stagePx.min,
      max: PARTNER_SIZE_LIMITS.stagePx.max,
      step: PARTNER_SIZE_LIMITS.stagePx.step,
      value: displaySize.sizes.value.stagePx,
    },
    {
      surface: 'sidebar',
      field: 'sidebarPx',
      labelKey: 'partnerSize.surfaceSidebar',
      min: PARTNER_SIZE_LIMITS.sidebarPx.min,
      max: PARTNER_SIZE_LIMITS.sidebarPx.max,
      step: PARTNER_SIZE_LIMITS.sidebarPx.step,
      value: displaySize.sizes.value.sidebarPx,
    },
    {
      surface: 'floating',
      field: 'floatingPx',
      labelKey: 'partnerSize.surfaceFloating',
      min: PARTNER_SIZE_LIMITS.floatingPx.min,
      max: PARTNER_SIZE_LIMITS.floatingPx.max,
      step: PARTNER_SIZE_LIMITS.floatingPx.step,
      value: displaySize.sizes.value.floatingPx,
    },
  ]
  return all.filter((row) => props.surfaces.includes(row.surface))
})

const presets: Array<{ id: PartnerDisplayPreset; labelKey: string }> = [
  { id: 'compact', labelKey: 'partnerSize.presetCompact' },
  { id: 'standard', labelKey: 'partnerSize.presetStandard' },
  { id: 'large', labelKey: 'partnerSize.presetLarge' },
]

function onSliderInput(field: SliderRow['field'], event: Event): void {
  const raw = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(raw)) return
  displaySize.setSize({ [field]: raw })
}
</script>

<template>
  <div
    class="partner-size-control"
    :class="`is-${mode}`"
    data-testid="partner-display-size-control"
  >
    <div v-if="showHeader" class="partner-size-head">
      <div class="partner-size-title-wrap">
        <Maximize2 :size="13" class="partner-size-icon" aria-hidden="true" />
        <div class="partner-size-copy">
          <span class="partner-size-title">{{ t('partnerSize.title') }}</span>
          <span v-if="mode === 'full'" class="partner-size-hint">{{ t('partnerSize.hint') }}</span>
        </div>
      </div>

      <button
        v-if="!displaySize.isDefault.value"
        type="button"
        class="partner-size-reset"
        :title="t('partnerSize.reset')"
        data-testid="partner-size-reset-btn"
        @click="displaySize.reset()"
      >
        <RotateCcw :size="11" aria-hidden="true" />
        <span>{{ t('partnerSize.reset') }}</span>
      </button>
    </div>

    <div v-if="showPresets" class="partner-size-presets" role="group" :aria-label="t('partnerSize.title')">
      <button
        v-for="preset in presets"
        :key="preset.id"
        type="button"
        class="partner-size-preset-btn"
        :class="{ 'is-active': displaySize.activePreset.value === preset.id }"
        :data-testid="`partner-size-preset-${preset.id}`"
        @click="displaySize.applyPreset(preset.id)"
      >
        {{ t(preset.labelKey) }}
      </button>
    </div>

    <div class="partner-size-sliders">
      <label
        v-for="row in rows"
        :key="row.field"
        class="partner-size-row"
      >
        <div class="partner-size-row-head">
          <span class="partner-size-label">{{ t(row.labelKey) }}</span>
          <span class="partner-size-value" :data-testid="`partner-size-value-${row.surface}`">{{ row.value }}px</span>
        </div>
        <input
          type="range"
          class="partner-size-range"
          :min="row.min"
          :max="row.max"
          :step="row.step"
          :value="row.value"
          :data-testid="`partner-size-slider-${row.surface}`"
          @input="onSliderInput(row.field, $event)"
        />
      </label>
    </div>
  </div>
</template>

<style scoped>
.partner-size-control {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.partner-size-control.is-full {
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid var(--border-primary, var(--border-muted));
  background: var(--bg-secondary, var(--surface-section));
}

.partner-size-control.is-compact {
  gap: 7px;
  padding: 4px 2px 2px;
}

.partner-size-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.partner-size-title-wrap {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  min-width: 0;
}

.partner-size-icon {
  margin-top: 2px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.partner-size-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.partner-size-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.partner-size-control.is-compact .partner-size-title {
  font-size: 11px;
  color: var(--text-secondary);
}

.partner-size-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

.partner-size-reset {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
  border-radius: 6px;
  border: 1px solid var(--border-primary, var(--border-muted));
  background: transparent;
  color: var(--text-secondary);
  font-size: 10.5px;
  cursor: pointer;
  flex-shrink: 0;
}

.partner-size-reset:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.partner-size-presets {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3px;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--border-primary, var(--border-muted));
  background: var(--bg-tertiary, transparent);
}

.partner-size-preset-btn {
  padding: 4px 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.partner-size-preset-btn:hover {
  color: var(--text-primary);
}

.partner-size-preset-btn.is-active {
  background: rgba(255, 255, 255, 0.11);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
}

:global(:root[data-theme="light"]) .partner-size-preset-btn.is-active {
  background: var(--bg-primary, #fff);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.partner-size-sliders {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 14px;
}

.partner-size-control.is-compact .partner-size-sliders {
  grid-template-columns: 1fr;
  gap: 6px;
}

.partner-size-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.partner-size-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.partner-size-label {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.partner-size-control.is-compact .partner-size-label {
  font-size: 11px;
}

.partner-size-value {
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}

.partner-size-range {
  width: 100%;
  height: 4px;
  margin: 2px 0;
  accent-color: var(--text-primary);
  cursor: pointer;
}
</style>
