<script setup lang="ts">
import { computed } from 'vue'
import { Network } from '@lucide/vue'
import MarkdownDiagram from '@/components/MarkdownDiagram.vue'
import type { DiagramBlockProps } from '@/lib/intelligentUi'

const props = defineProps<{
  propsData: DiagramBlockProps
  compact?: boolean
}>()

const hasCode = computed(() => props.propsData.code.trim().length > 0)
</script>

<template>
  <section class="iui-diagram-card" :class="{ 'is-compact': compact }">
    <header v-if="propsData.title || propsData.diagramType" class="iui-diagram-header">
      <div class="iui-diagram-title-row">
        <Network :size="14" class="iui-diagram-icon" aria-hidden="true" />
        <span class="iui-diagram-title">{{ propsData.title || 'Diagram' }}</span>
      </div>
      <span v-if="propsData.diagramType" class="iui-diagram-kind">{{ propsData.diagramType }}</span>
    </header>

    <div class="iui-diagram-stage">
      <MarkdownDiagram v-if="hasCode" :code="propsData.code" />
      <p v-else class="iui-diagram-empty">Waiting for diagram source…</p>
    </div>

    <footer v-if="propsData.caption" class="iui-diagram-caption">
      {{ propsData.caption }}
    </footer>
  </section>
</template>

<style scoped>
.iui-diagram-card {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-island, 12px);
  border: 1px solid var(--border-card, var(--border-default));
  background: var(--surface-section, var(--bg-secondary));
  overflow: hidden;
  min-width: 0;
}

.iui-diagram-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--border-muted, var(--border-default));
  background: var(--surface-raised, var(--bg-primary));
}

.iui-diagram-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.iui-diagram-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.iui-diagram-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.iui-diagram-kind {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--text-muted);
  padding: 2px 6px;
  border-radius: 5px;
  border: 1px solid var(--border-muted, var(--border-default));
  background: var(--bg-tertiary, var(--bg-secondary));
}

.iui-diagram-stage {
  padding: 12px 14px;
  overflow-x: auto;
  background: var(--surface-section, var(--bg-secondary));
}

.iui-diagram-card.is-compact .iui-diagram-stage {
  padding: 10px 10px;
}

.iui-diagram-empty {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.iui-diagram-caption {
  padding: 8px 12px;
  border-top: 1px solid var(--border-muted, var(--border-default));
  font-size: 11.5px;
  color: var(--text-secondary);
}
</style>
