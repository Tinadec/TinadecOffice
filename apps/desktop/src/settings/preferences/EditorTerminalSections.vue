<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RotateCcw } from '@lucide/vue'
import { UiButton, UiSelectField, UiSwitch } from '@/components/ui'
import SettingsSection from '@/settings/ui/SettingsSection.vue'
import SettingRow from '@/settings/ui/SettingRow.vue'
import { useEditorPreferences, useTerminalPreferences } from '@/settings/preferences/editorTerminal'
import { codeFont, codeFontStack, setCodeFont, CODE_FONTS } from '@/lib/codeFont'

const props = defineProps<{
  mode: 'editor' | 'terminal'
}>()

const { t } = useI18n()
const editor = useEditorPreferences()
const terminal = useTerminalPreferences()

const fontOptions = computed(() => CODE_FONTS.map(f => ({
  value: f.id,
  label: f.id === 'system' ? t('settings.codeFontSystem') : f.label,
})))

const wrapOptions = computed(() => [
  { value: 'off', label: t('settingsHub.wrap.off') },
  { value: 'on', label: t('settingsHub.wrap.on') },
])

const wsOptions = computed(() => [
  { value: 'none', label: t('settingsHub.whitespace.none') },
  { value: 'selection', label: t('settingsHub.whitespace.selection') },
  { value: 'all', label: t('settingsHub.whitespace.all') },
])

const cursorOptions = computed(() => [
  { value: 'bar', label: t('settingsHub.cursor.bar') },
  { value: 'block', label: t('settingsHub.cursor.block') },
  { value: 'underline', label: t('settingsHub.cursor.underline') },
])
</script>

<template>
  <div class="editor-terminal-section">
    <!-- Terminal preferences (xterm.js, live-synced to all terminal instances) -->
    <template v-if="mode === 'terminal'">
      <SettingsSection :title="t('settingsHub.termGroups.appearance')">
        <template #actions>
          <UiButton variant="ghost" size="sm" @click="terminal.reset()">
            <RotateCcw :size="13" />
            {{ t('settingsHub.resetToDefault') }}
          </UiButton>
        </template>

        <SettingRow
          anchor="terminal-font-family"
          :label="t('settingsHub.terminalFont')"
          :tip="t('settingsHub.terminalFontTip')"
          for-id="terminal-font-family"
        >
          <UiSelectField
            id="terminal-font-family"
            :value="codeFont"
            :options="fontOptions"
            @change="setCodeFont"
          />
        </SettingRow>

        <SettingRow
          anchor="terminal-font-size"
          :label="t('settingsHub.fontSize')"
          :source="`${terminal.preferences.fontSize}px`"
          for-id="terminal-font-size"
        >
          <UiSelectField
            id="terminal-font-size"
            :value="String(terminal.preferences.fontSize)"
            :options="[10, 11, 12, 13, 14, 15, 16, 18, 20].map(n => ({ value: String(n), label: `${n}px` }))"
            @change="v => terminal.update({ fontSize: Number(v) })"
          />
        </SettingRow>

        <SettingRow
          anchor="terminal-line-height"
          :label="t('settingsHub.lineHeight')"
          :source="String(terminal.preferences.lineHeight)"
        >
          <div class="sr-segment" role="radiogroup" :aria-label="t('settingsHub.lineHeight')">
            <button
              v-for="lh in [1, 1.2, 1.4, 1.6]"
              :key="lh"
              type="button"
              role="radio"
              class="sr-segment-btn"
              :aria-checked="terminal.preferences.lineHeight === lh"
              @click="terminal.update({ lineHeight: lh })"
            >
              {{ lh.toFixed(1) }}
            </button>
          </div>
        </SettingRow>
      </SettingsSection>

      <SettingsSection :title="t('settingsHub.termGroups.behavior')">
        <SettingRow
          anchor="terminal-cursor-style"
          :label="t('settingsHub.cursorStyle')"
          for-id="terminal-cursor-style"
        >
          <UiSelectField
            id="terminal-cursor-style"
            :value="terminal.preferences.cursorStyle"
            :options="cursorOptions"
            @change="v => terminal.update({ cursorStyle: v as 'block' | 'bar' | 'underline' })"
          />
        </SettingRow>

        <SettingRow
          anchor="terminal-cursor-blink"
          :label="t('settingsHub.cursorBlink')"
          for-id="terminal-cursor-blink"
        >
          <UiSwitch
            id="terminal-cursor-blink"
            :model-value="terminal.preferences.cursorBlink"
            @update:model-value="terminal.update({ cursorBlink: $event })"
          />
        </SettingRow>

        <SettingRow
          anchor="terminal-scrollback"
          :label="t('settingsHub.scrollbackLines')"
          :tip="t('settingsHub.scrollbackTip')"
          for-id="terminal-scrollback"
        >
          <UiSelectField
            id="terminal-scrollback"
            :value="String(terminal.preferences.scrollback)"
            :options="[1000, 5000, 10000, 20000, 50000].map(n => ({ value: String(n), label: n.toLocaleString() }))"
            @change="v => terminal.update({ scrollback: Number(v) })"
          />
        </SettingRow>
      </SettingsSection>

      <!-- Real monospace preview -->
      <SettingsSection :title="t('settingsHub.previewLabel')">
        <div class="editor-mono-preview" :style="{ fontFamily: codeFontStack(codeFont), fontSize: `${terminal.preferences.fontSize}px`, lineHeight: String(terminal.preferences.lineHeight) }">
          PS C:\workspace> git status<br>
          <span class="preview-dim">On branch main · nothing to commit</span>
        </div>
      </SettingsSection>
    </template>

    <!-- Editor (Monaco) preferences -->
    <template v-else>
      <SettingsSection :title="t('settingsHub.editorGroups.text')">
        <template #actions>
          <UiButton variant="ghost" size="sm" @click="editor.reset()">
            <RotateCcw :size="13" />
            {{ t('settingsHub.resetToDefault') }}
          </UiButton>
        </template>

        <SettingRow
          anchor="editor-font-size"
          :label="t('settingsHub.fontSize')"
          :tip="t('settingsHub.editorFontTip')"
          for-id="editor-font-size"
        >
          <UiSelectField
            id="editor-font-size"
            :value="String(editor.preferences.fontSize)"
            :options="[10, 11, 12, 13, 14, 15, 16, 18, 20, 24].map(n => ({ value: String(n), label: `${n}px` }))"
            @change="v => editor.update({ fontSize: Number(v) })"
          />
        </SettingRow>

        <SettingRow
          anchor="editor-tab-size"
          :label="t('settingsHub.tabSize')"
          for-id="editor-tab-size"
        >
          <UiSelectField
            id="editor-tab-size"
            :value="String(editor.preferences.tabSize)"
            :options="[2, 4, 8].map(n => ({ value: String(n), label: t('settingsHub.spacesCount', { n }) }))"
            @change="v => editor.update({ tabSize: Number(v) })"
          />
        </SettingRow>

        <SettingRow
          anchor="editor-word-wrap"
          :label="t('settingsHub.wordWrap')"
          for-id="editor-word-wrap"
        >
          <UiSelectField
            id="editor-word-wrap"
            :value="editor.preferences.wordWrap"
            :options="wrapOptions"
            @change="v => editor.update({ wordWrap: v as 'off' | 'on' })"
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection :title="t('settingsHub.editorGroups.view')">
        <SettingRow
          anchor="editor-minimap"
          :label="t('settingsHub.minimap')"
          for-id="editor-minimap"
        >
          <UiSwitch
            id="editor-minimap"
            :model-value="editor.preferences.minimap"
            @update:model-value="editor.update({ minimap: $event })"
          />
        </SettingRow>

        <SettingRow
          anchor="editor-line-numbers"
          :label="t('settingsHub.lineNumbers')"
          for-id="editor-line-numbers"
        >
          <UiSwitch
            id="editor-line-numbers"
            :model-value="editor.preferences.lineNumbers"
            @update:model-value="editor.update({ lineNumbers: $event })"
          />
        </SettingRow>

        <SettingRow
          anchor="editor-whitespace"
          :label="t('settingsHub.renderWhitespace')"
          for-id="editor-whitespace"
        >
          <UiSelectField
            id="editor-whitespace"
            :value="editor.preferences.renderWhitespace"
            :options="wsOptions"
            @change="v => editor.update({ renderWhitespace: v as 'none' | 'selection' | 'all' })"
          />
        </SettingRow>

        <SettingRow
          anchor="editor-smooth-scrolling"
          :label="t('settingsHub.smoothScrolling')"
          for-id="editor-smooth-scrolling"
        >
          <UiSwitch
            id="editor-smooth-scrolling"
            :model-value="editor.preferences.smoothScrolling"
            @update:model-value="editor.update({ smoothScrolling: $event })"
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection :title="t('settingsHub.previewLabel')">
        <pre class="editor-code-preview" :style="{ fontSize: `${editor.preferences.fontSize}px` }"><code><span v-if="editor.preferences.lineNumbers" class="preview-dim">1  </span>export async function loadConfig(root: string) {<br><span v-if="editor.preferences.lineNumbers" class="preview-dim">2  </span>{{ ' '.repeat(editor.preferences.tabSize) }}const path = resolve(root, 'tinadec.toml');<br><span v-if="editor.preferences.lineNumbers" class="preview-dim">3  </span>{{ ' '.repeat(editor.preferences.tabSize) }}return parse(await readFile(path, 'utf8'));<br><span v-if="editor.preferences.lineNumbers" class="preview-dim">4  </span>}</code></pre>
      </SettingsSection>
    </template>
  </div>
</template>

<style scoped>
.editor-mono-preview, .editor-code-preview {
  margin: 0;
  padding: 14px 16px;
  font-family: var(--font-mono, monospace);
  color: var(--text-primary);
  background: var(--surface-raised);
  border: 1px solid var(--border-muted);
  border-radius: 10px;
  white-space: pre-wrap;
  overflow-x: auto;
}
.editor-code-preview {
  line-height: 1.6;
}
.preview-dim {
  color: var(--text-muted);
}
</style>
