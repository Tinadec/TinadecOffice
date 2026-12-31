<script setup lang="ts">
import { Edit, FileCode, RefreshCw } from '@lucide/vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api'
import { detectLanguage, useMonaco } from '@/composables/useMonaco'
import { UiButton, UiSkeleton } from '@/components/ui'
import { useNotifications } from '@/composables/useNotifications'
import { readFileText, type DirEntryDto, type ReadFileDataDto } from '@/lib/workspaceSearch'
import { useEditorPreferences } from '@/settings/preferences/editorTerminal'

const props = defineProps<{
  cwd: string
  filePath: string
}>()

const emit = defineEmits<{
  edit: [filePath: string, content: string]
}>()

const { t, locale } = useI18n()
const { getMonaco, isDark } = useMonaco()
const editorPrefs = useEditorPreferences().preferences
watch(editorPrefs, (p) => {
  editor?.updateOptions({
    fontSize: p.fontSize,
    tabSize: p.tabSize,
    wordWrap: p.wordWrap,
    minimap: { enabled: p.minimap },
    lineNumbers: p.lineNumbers ? 'on' : 'off',
    renderWhitespace: p.renderWhitespace,
    smoothScrolling: p.smoothScrolling,
  })
}, { deep: true })
const { notify } = useNotifications()

const containerRef = ref<HTMLDivElement | null>(null)
const loading = ref(false)
const content = ref('')
const fileSize = ref<number | null>(null)
const modifiedAt = ref<string | null>(null)

let editor: import('monaco-editor').editor.IStandaloneCodeEditor | null = null
let model: import('monaco-editor').editor.ITextModel | null = null

const language = computed(() => detectLanguage(props.filePath))

function formatSize(bytes: number | null): string {
  if (bytes === null) return '-'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDate(iso: string | null): string {
  if (!iso) return '-'
  try {
    return new Date(iso).toLocaleString(locale.value)
  } catch {
    return iso
  }
}

async function loadFile(): Promise<void> {
  if (!props.filePath) return
  loading.value = true
  try {
    // read_file gives text; only stat gives size and mtime. The old single call went
    // to code_editor, a tool id that does not exist, so opening a file always failed.
    const [file, meta] = await Promise.all([
      api.readFile(props.cwd, props.filePath),
      api.statEntry(props.cwd, props.filePath),
    ])
    content.value = readFileText(file.data as ReadFileDataDto)
    const entry = (meta.data as { entry?: DirEntryDto }).entry
    fileSize.value = typeof entry?.size === 'number' ? entry.size : null
    modifiedAt.value = typeof entry?.modified_at === 'string' ? entry.modified_at : null
    await renderEditor()
  } catch (err) {
    notify.error(err, { title: t('code.loadFileFailed'), source: 'code', key: 'code-file-load' })
  } finally {
    loading.value = false
  }
}

async function renderEditor(): Promise<void> {
  if (!containerRef.value) return
  const monaco = await getMonaco()

  if (model) {
    model.dispose()
    model = null
  }

  model = monaco.editor.createModel(content.value, language.value)

  if (editor) {
    editor.setModel(model)
    return
  }

  editor = monaco.editor.create(containerRef.value, {
    model,
    readOnly: true,
    theme: isDark.value ? 'vs-dark' : 'vs',
    automaticLayout: true,
    fontSize: editorPrefs.fontSize,
    lineNumbers: editorPrefs.lineNumbers ? 'on' : 'off',
    minimap: { enabled: editorPrefs.minimap },
    scrollBeyondLastLine: false,
    wordWrap: editorPrefs.wordWrap,
    tabSize: editorPrefs.tabSize,
    renderWhitespace: editorPrefs.renderWhitespace,
    bracketPairColorization: { enabled: true },
    smoothScrolling: editorPrefs.smoothScrolling,
  })
}

function handleEdit(): void {
  emit('edit', props.filePath, content.value)
}

onBeforeUnmount(() => {
  if (editor) {
    editor.dispose()
    editor = null
  }
  if (model) {
    model.dispose()
    model = null
  }
})

watch(() => [props.cwd, props.filePath], () => {
  void loadFile()
}, { immediate: true })

watch(language, (lang) => {
  if (model) {
    const monaco = (window as unknown as { Monaco?: typeof import('monaco-editor') }).Monaco
    if (monaco) {
      monaco.editor.setModelLanguage(model, lang)
    }
  }
})
</script>

<template>
  <div class="flex h-full flex-col">
    <div class="flex items-center gap-3 border-b border-border px-3 py-2">
      <FileCode :size="14" class="text-muted-foreground" />
      <span class="truncate text-sm font-medium">{{ filePath }}</span>
      <div class="ml-auto flex items-center gap-3 text-xs text-muted-foreground">
        <span v-if="fileSize !== null">{{ formatSize(fileSize) }}</span>
        <span v-if="modifiedAt">{{ formatDate(modifiedAt) }}</span>
        <UiButton variant="ghost" size="icon" class="h-7 w-7" :title="t('code.viewer.reload')" :disabled="loading" @click="loadFile">
          <RefreshCw :size="13" :class="{ 'animate-spin': loading }" />
        </UiButton>
        <UiButton variant="outline" size="sm" class="h-7" :title="t('code.viewer.editFile')" @click="handleEdit">
          <Edit :size="13" />
          <span>{{ t('code.viewer.edit') }}</span>
        </UiButton>
      </div>
    </div>

    <div class="relative flex-1">
      <div v-if="loading" class="absolute inset-0 z-10 flex flex-col gap-2 p-4">
        <UiSkeleton class="h-4 w-3/4" />
        <UiSkeleton class="h-4 w-1/2" />
        <UiSkeleton class="h-4 w-2/3" />
        <UiSkeleton class="h-4 w-5/6" />
        <UiSkeleton class="h-4 w-3/5" />
        <UiSkeleton class="h-4 w-4/5" />
        <UiSkeleton class="h-4 w-2/3" />
        <UiSkeleton class="h-4 w-3/4" />
      </div>
      <div ref="containerRef" class="h-full w-full" />
    </div>
  </div>
</template>
