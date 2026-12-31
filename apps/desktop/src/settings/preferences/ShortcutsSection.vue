<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatCombo, isMacPlatform, PALETTE_COMBO, SETTINGS_COMBO } from '@/lib/keybindings'
import SettingsSection from '@/settings/ui/SettingsSection.vue'

const { t } = useI18n()
const filter = ref('')
const mac = isMacPlatform()

interface ShortcutEntry {
  id: string
  combo: string
  /** Display directly instead of formatCombo (e.g. Ctrl+`). */
  display?: string
  /** Key separator glyph; defaults to '+' (use '/' for arrow pairs). */
  sep?: string
  labelKey: string
  groupKey: string
}

// Only real, wired keybindings in this codebase (no invented shortcuts).
const SHORTCUTS: readonly ShortcutEntry[] = [
  { id: 'open-settings', combo: SETTINGS_COMBO, labelKey: 'settingsHub.openSettingsShortcut', groupKey: 'settingsHub.shortcutGroups.app' },
  { id: 'open-palette', combo: PALETTE_COMBO, labelKey: 'palette.title', groupKey: 'settingsHub.shortcutGroups.app' },
  { id: 'focus-search', combo: 'Mod+F', labelKey: 'settingsHub.focusSearchAction', groupKey: 'settingsHub.shortcutGroups.settingsPage' },
  { id: 'slash-search', combo: '/', labelKey: 'settingsHub.slashSearchAction', groupKey: 'settingsHub.shortcutGroups.settingsPage' },
  { id: 'esc-clear', combo: 'Escape', labelKey: 'settingsHub.escSearchAction', groupKey: 'settingsHub.shortcutGroups.settingsPage' },
  { id: 'nav-up-down', combo: 'ArrowUp', display: mac ? '↑ ↓' : '↑/↓', sep: '', labelKey: 'settingsHub.arrowNavAction', groupKey: 'settingsHub.shortcutGroups.settingsPage' },
  { id: 'search-enter', combo: 'Enter', labelKey: 'settingsHub.openResultAction', groupKey: 'settingsHub.shortcutGroups.settingsPage' },
  { id: 'save-json', combo: 'Mod+S', labelKey: 'settingsHub.saveShortcutAction', groupKey: 'settingsHub.shortcutGroups.editor' },
  { id: 'new-terminal', combo: 'Ctrl+Shift+T', labelKey: 'settingsHub.newTermShortcut', groupKey: 'settingsHub.shortcutGroups.terminal' },
  { id: 'close-terminal', combo: 'Ctrl+W', labelKey: 'settingsHub.closeTermShortcut', groupKey: 'settingsHub.shortcutGroups.terminal' },
  { id: 'next-terminal', combo: 'Ctrl+Tab', labelKey: 'settingsHub.nextTermShortcut', groupKey: 'settingsHub.shortcutGroups.terminal' },
  { id: 'focus-terminal', combo: 'Ctrl+`', display: 'Ctrl+`', labelKey: 'settingsHub.focusTermShortcut', groupKey: 'settingsHub.shortcutGroups.terminal' },
]

function splitKeys(formatted: string): string[] {
  return mac ? [formatted] : formatted.split('+').map(s => s.trim()).filter(Boolean)
}

const groups = computed(() => {
  const q = filter.value.trim().toLowerCase()
  const map = new Map<string, { label: string; items: { id: string; label: string; keys: string[]; sep: string }[] }>()
  for (const item of SHORTCUTS) {
    const label = t(item.labelKey)
    const formatted = item.display ?? formatCombo(item.combo, mac)
    if (q && !label.toLowerCase().includes(q) && !formatted.toLowerCase().includes(q)) continue
    const groupLabel = t(item.groupKey)
    if (!map.has(item.groupKey)) map.set(item.groupKey, { label: groupLabel, items: [] })
    const keys = item.id === 'nav-up-down' ? ['↑', '↓'] : item.display ? [item.display] : splitKeys(formatted)
    map.get(item.groupKey)!.items.push({ id: item.id, label, keys, sep: item.sep ?? '+' })
  }
  return [...map.values()]
})
</script>

<template>
  <div class="shortcuts-section">
    <div class="shortcuts-filter">
      <input
        v-model="filter"
        type="text"
        class="shortcuts-filter-input"
        :placeholder="t('settingsHub.shortcutFilterPlaceholder')"
        :aria-label="t('settingsHub.shortcutFilterPlaceholder')"
      />
    </div>

    <SettingsSection v-for="group in groups" :key="group.label" :title="group.label">
      <div
        v-for="item in group.items"
        :key="item.id"
        class="shortcut-row"
      >
        <span class="shortcut-label">{{ item.label }}</span>
        <span class="shortcut-keys">
          <template v-for="(k, idx) in item.keys" :key="idx">
            <span v-if="idx > 0 && item.sep" class="shortcut-plus">{{ item.sep }}</span>
            <kbd class="shortcut-kbd">{{ k }}</kbd>
          </template>
        </span>
      </div>
    </SettingsSection>
  </div>
</template>

<style scoped>
.shortcuts-section {
  display: flex;
  flex-direction: column;
}
.shortcuts-filter {
  margin-bottom: 4px;
}
.shortcuts-filter-input {
  width: 100%;
  height: 32px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--border-muted);
  background: var(--surface-input);
  color: var(--text-primary);
  font-size: 13px;
  font-family: inherit;
}
.shortcuts-filter-input:focus {
  outline: none;
  border-color: var(--focus-ring-color, var(--accent-primary));
}
.shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 16px;
  background-image: linear-gradient(var(--border-muted), var(--border-muted));
  background-size: calc(100% - 32px) 1px;
  background-position: 16px 0;
  background-repeat: no-repeat;
}
.shortcut-row:first-child {
  background-image: none;
}
.shortcut-label {
  font-size: 13px;
  color: var(--text-primary);
}
.shortcut-keys {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.shortcut-plus {
  font-size: 11px;
  color: var(--text-muted);
}
.shortcut-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 24px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid var(--border-default);
  background: var(--surface-section);
  color: var(--text-secondary);
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  font-weight: 500;
}
</style>
