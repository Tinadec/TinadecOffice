<script setup lang="ts">
/**
 * Drop-in stream renderer combining `MarkdownRender.vue` and `IntelligentUiRenderer.vue`.
 *
 * Splits assistant/companion markdown via `splitIntelligentUiSegments` so prose,
 * standard code blocks, Mermaid/Pele diagrams, and inline OpenUI / A2UI / SpatialSlice
 * blocks render seamlessly in one continuous conversation stream.
 */
import { computed } from 'vue'
import MarkdownRender from '@/components/MarkdownRender.vue'
import type { DocumentRef } from '@/lib/documentPath'
import {
  splitIntelligentUiSegments,
  type ExpandSpatialEvent,
  type UiActionEvent,
} from '@/lib/intelligentUi'
import IntelligentUiRenderer from './IntelligentUiRenderer.vue'

const props = withDefaults(
  defineProps<{
    content: string
    streaming?: boolean
    compact?: boolean
    interactive?: boolean
    specIdPrefix?: string
    docRefs?: ((raw: string) => DocumentRef | null) | null
    docRefsVersion?: number
  }>(),
  {
    streaming: false,
    compact: false,
    interactive: true,
  },
)

const emit = defineEmits<{
  'ui-action': [event: UiActionEvent]
  'expand-spatial': [event: ExpandSpatialEvent]
  'open-doc': [ref: DocumentRef]
}>()

const segments = computed(() =>
  splitIntelligentUiSegments(props.content, {
    streaming: props.streaming,
    specIdPrefix: props.specIdPrefix,
  }),
)
</script>

<template>
  <div class="iui-stream" :class="{ 'is-compact': compact }">
    <template v-for="seg in segments" :key="seg.id">
      <MarkdownRender
        v-if="seg.kind === 'markdown'"
        :content="seg.content"
        :streaming="streaming"
        :doc-refs="docRefs"
        :doc-refs-version="docRefsVersion"
        @open-doc="emit('open-doc', $event)"
      />
      <div v-else class="iui-stream-block">
        <IntelligentUiRenderer
          :spec="seg.spec"
          :streaming="seg.streaming"
          :error="seg.error"
          :compact="compact"
          :interactive="interactive"
          @ui-action="emit('ui-action', $event)"
          @expand-spatial="emit('expand-spatial', $event)"
        />
      </div>
    </template>
  </div>
</template>

<style scoped>
.iui-stream {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  width: 100%;
}

.iui-stream.is-compact {
  gap: 8px;
}

.iui-stream-block {
  min-width: 0;
  width: 100%;
}
</style>
