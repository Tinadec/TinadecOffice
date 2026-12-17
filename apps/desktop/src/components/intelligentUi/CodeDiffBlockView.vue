<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, Copy, FileCode2, GitCompareArrows } from '@lucide/vue'
import { resolveHighlightLanguage } from '@/lib/highlight'
import type { CodeDiffBlockProps } from '@/lib/intelligentUi'
import { tokenizeHighlightedLine, type HighlightToken } from './highlightTokens'

const props = defineProps<{
  propsData: CodeDiffBlockProps
  compact?: boolean
}>()

interface RenderedLine {
  kind: 'context' | 'add' | 'remove' | 'hunk' | 'meta'
  prefix: string
  tokens: HighlightToken[]
}

const copied = ref(false)

const isDiffMode = computed(
  () =>
    Boolean(props.propsData.diff) ||
    (props.propsData.before !== undefined && props.propsData.after !== undefined),
)

const resolvedLanguage = computed(() => {
  if (props.propsData.language) return resolveHighlightLanguage(props.propsData.language)
  const path = props.propsData.filePath ?? ''
  const ext = path.includes('.') ? path.slice(path.lastIndexOf('.') + 1) : ''
  return resolveHighlightLanguage(ext || (isDiffMode.value ? 'diff' : 'plaintext'))
})

const rawText = computed(() => {
  if (props.propsData.diff) return props.propsData.diff
  if (props.propsData.before !== undefined || props.propsData.after !== undefined) {
    const beforeLines = (props.propsData.before ?? '').split(/\r?\n/)
    const afterLines = (props.propsData.after ?? '').split(/\r?\n/)
    const out: string[] = []
    for (const line of beforeLines) {
      if (line.length > 0 || beforeLines.length > 1) out.push(`-${line}`)
    }
    for (const line of afterLines) {
      if (line.length > 0 || afterLines.length > 1) out.push(`+${line}`)
    }
    return out.join('\n')
  }
  return props.propsData.code ?? ''
})

const renderedLines = computed<RenderedLine[]>(() => {
  const text = rawText.value
  if (!text) return []
  const lines = text.split(/\r?\n/)
  const lang = resolvedLanguage.value

  if (!isDiffMode.value) {
    return lines.map((line) => ({
      kind: 'context',
      prefix: '',
      tokens: tokenizeHighlightedLine(line, lang),
    }))
  }

  return lines.map((line) => {
    if (line.startsWith('@@')) {
      return {
        kind: 'hunk',
        prefix: '',
        tokens: [{ text: line, className: 'hljs-meta' }],
      }
    }
    if (line.startsWith('+++') || line.startsWith('---')) {
      return {
        kind: 'meta',
        prefix: '',
        tokens: [{ text: line, className: 'hljs-meta' }],
      }
    }
    if (line.startsWith('+')) {
      const content = line.slice(1)
      return {
        kind: 'add',
        prefix: '+',
        tokens: tokenizeHighlightedLine(content, lang === 'diff' ? 'plaintext' : lang),
      }
    }
    if (line.startsWith('-')) {
      const content = line.slice(1)
      return {
        kind: 'remove',
        prefix: '-',
        tokens: tokenizeHighlightedLine(content, lang === 'diff' ? 'plaintext' : lang),
      }
    }
    const content = line.startsWith(' ') ? line.slice(1) : line
    return {
      kind: 'context',
      prefix: ' ',
      tokens: tokenizeHighlightedLine(content, lang === 'diff' ? 'plaintext' : lang),
    }
  })
})

const diffStats = computed(() => {
  let added = props.propsData.addedLines ?? 0
  let removed = props.propsData.removedLines ?? 0
  if (props.propsData.addedLines === undefined && props.propsData.removedLines === undefined) {
    for (const line of renderedLines.value) {
      if (line.kind === 'add') added += 1
      else if (line.kind === 'remove') removed += 1
    }
  }
  return { added, removed }
})

async function handleCopy() {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(rawText.value)
      copied.value = true
      setTimeout(() => {
        copied.value = false
      }, 1500)
    }
  } catch {
    // Clipboard unavailable in non-secure / headless contexts
  }
}
</script>

<template>
  <section class="iui-code-card" :class="{ 'is-compact': compact }">
    <header class="iui-code-header">
      <div class="iui-code-meta">
        <GitCompareArrows v-if="isDiffMode" :size="14" class="iui-code-icon" aria-hidden="true" />
        <FileCode2 v-else :size="14" class="iui-code-icon" aria-hidden="true" />
        <span class="iui-code-title">
          {{ propsData.filePath || propsData.title || (isDiffMode ? 'Diff' : 'Code') }}
        </span>
        <span v-if="propsData.language" class="iui-code-lang">{{ propsData.language }}</span>
      </div>

      <div class="iui-code-right">
        <div v-if="isDiffMode && (diffStats.added > 0 || diffStats.removed > 0)" class="iui-diff-stats">
          <span v-if="diffStats.added > 0" class="iui-stat-add">+{{ diffStats.added }}</span>
          <span v-if="diffStats.removed > 0" class="iui-stat-del">-{{ diffStats.removed }}</span>
        </div>
        <button
          type="button"
          class="iui-copy-btn"
          :aria-label="copied ? 'Copied' : 'Copy snippet'"
          @click="handleCopy"
        >
          <Check v-if="copied" :size="12" aria-hidden="true" />
          <Copy v-else :size="12" aria-hidden="true" />
          <span>{{ copied ? 'Copied' : 'Copy' }}</span>
        </button>
      </div>
    </header>

    <div class="iui-code-body">
      <pre class="iui-code-pre"><code class="hljs"><span
        v-for="(line, lineIdx) in renderedLines"
        :key="lineIdx"
        class="iui-code-line"
        :class="`kind-${line.kind}`"
      ><span v-if="isDiffMode" class="iui-diff-gutter">{{ line.prefix }}</span><span
        v-for="(tok, tokIdx) in line.tokens"
        :key="tokIdx"
        :class="tok.className"
      >{{ tok.text }}</span></span></code></pre>
    </div>
  </section>
</template>

<style scoped>
.iui-code-card {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-default));
  background: var(--bg-diff, var(--bg-secondary));
  overflow: hidden;
  min-width: 0;
}

.iui-code-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-muted, var(--border-default));
  background: var(--surface-raised, var(--bg-primary));
}

.iui-code-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.iui-code-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.iui-code-title {
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.iui-code-lang {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--text-muted);
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid var(--border-muted, var(--border-default));
}

.iui-code-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.iui-diff-stats {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.iui-stat-add {
  color: var(--accent-success, #1a7f37);
}

.iui-stat-del {
  color: var(--accent-danger, #cf222e);
}

.iui-copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-muted, var(--border-default));
  background: var(--surface-button, var(--bg-tertiary));
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}

.iui-copy-btn:hover {
  background: var(--surface-button-hover, var(--bg-hover));
  color: var(--text-primary);
  border-color: var(--border-default);
}

.iui-code-body {
  overflow-x: auto;
  max-height: 360px;
  overflow-y: auto;
}

.iui-code-pre {
  margin: 0;
  padding: 10px 0;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-primary);
}

.iui-code-pre code {
  display: block;
  background: transparent;
  padding: 0;
}

.iui-code-line {
  display: block;
  padding: 0 12px;
  white-space: pre;
}

.iui-code-line.kind-add {
  background: color-mix(in srgb, var(--accent-success, #3fb950) 12%, transparent);
}

.iui-code-line.kind-remove {
  background: color-mix(in srgb, var(--accent-danger, #f85149) 12%, transparent);
}

.iui-code-line.kind-hunk {
  background: color-mix(in srgb, var(--accent-info, #4a9eff) 10%, transparent);
  color: var(--text-secondary);
}

.iui-code-line.kind-meta {
  color: var(--text-muted);
}

.iui-diff-gutter {
  display: inline-block;
  width: 16px;
  user-select: none;
  color: var(--text-muted);
}

.iui-code-line.kind-add .iui-diff-gutter {
  color: var(--accent-success, #3fb950);
}

.iui-code-line.kind-remove .iui-diff-gutter {
  color: var(--accent-danger, #f85149);
}
</style>
