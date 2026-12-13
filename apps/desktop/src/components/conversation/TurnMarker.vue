<script setup lang="ts">
import { AlertCircle, Archive, CircleStop, FolderOpen, Hand, MessageSquare, Pause, Play, RefreshCw, RotateCcw } from '@lucide/vue'
import { computed, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker'
import type { MarkerEntry, MarkerType } from '@/lib/conversation/reducer'
import { errorCategoryMessage } from '@/lib/apiError'

/**
 * One system line in the feed: compacted, interrupted, retrying, recovered, stopped,
 * failed. A failure says why in words, never only by colour.
 */
const props = defineProps<{ type: MarkerType; data?: MarkerEntry['data'] }>()
const { t, te } = useI18n()

const ICONS: Record<MarkerType, Component> = {
  compacted: Archive,
  interrupted: Hand,
  worker_interrupted: Hand,
  model_retry: RefreshCw,
  model_recovered: RefreshCw,
  recovered: RotateCcw,
  workspace_bound: FolderOpen,
  response_fallback: AlertCircle,
  run_failed: AlertCircle,
  run_cancelled: CircleStop,
  teammate_steered: MessageSquare,
  teammate_paused: Pause,
  teammate_resumed: Play,
}

const label = computed(() => {
  const data = props.data ?? {}
  switch (props.type) {
    case 'run_failed': {
      const reason = errorCategoryMessage(data.category, { t, te }) ?? data.message ?? data.category
      return reason ? t('conversation.marker.run_failed', { reason }) : t('conversation.marker.run_failed_unknown')
    }
    case 'model_retry':
      return t('conversation.marker.model_retry', { retry: data.retry ?? '?', limit: data.limit ?? '?' })
    case 'workspace_bound':
      return t('conversation.marker.workspace_bound', { root: data.root ?? '' })
    case 'teammate_steered': {
      const handle = data.handle ? `@${data.handle}` : ''
      const msg = typeof data.message === 'string' && data.message.trim() ? data.message.trim() : ''
      return te('conversation.marker.teammate_steered')
        ? t('conversation.marker.teammate_steered', { handle, message: msg })
        : `直发指令 ${handle}${msg ? `：${msg}` : ''}`
    }
    case 'teammate_paused': {
      const handle = data.handle ? `@${data.handle}` : ''
      return te('conversation.marker.teammate_paused')
        ? t('conversation.marker.teammate_paused', { handle })
        : `已暂停 ${handle}`
    }
    case 'teammate_resumed': {
      const handle = data.handle ? `@${data.handle}` : ''
      return te('conversation.marker.teammate_resumed')
        ? t('conversation.marker.teammate_resumed', { handle })
        : `已恢复 ${handle}`
    }
    default:
      return t(`conversation.marker.${props.type}`)
  }
})
/** The server's own words for a failure whose reason above is the translated category. */
const detail = computed(() => (props.type === 'run_failed' && errorCategoryMessage(props.data?.category, { t, te }) && typeof props.data?.message === 'string' ? props.data.message : undefined))
const tone = computed(() => (props.type === 'run_failed' ? 'danger' : props.type === 'model_retry' || props.type === 'response_fallback' ? 'warning' : 'muted'))
</script>

<template>
  <Marker class="conversation-marker" :data-tone="tone" :data-marker="type" :title="detail" data-testid="turn-marker">
    <MarkerIcon><component :is="ICONS[type]" aria-hidden="true" /></MarkerIcon>
    <MarkerContent>{{ label }}</MarkerContent>
  </Marker>
</template>

<style scoped>
.conversation-marker[data-tone='danger'] { color: var(--accent-danger); }
.conversation-marker[data-tone='warning'] { color: var(--accent-warning); }
</style>
