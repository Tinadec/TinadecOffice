<script setup lang="ts">
import { computed, provide } from 'vue'
import SwarmWorkbenchPanel from '@/components/swarm/SwarmWorkbenchPanel.vue'
import { selectPrimaryRunId } from '@/composables/useLiveDigest'
import { homeController } from '@/controllers/HomeController'
import { highlightedDockCard } from '@/lib/homeDockSync'
import { selectionIdentity } from '@/lib/storageScope'

const c = homeController

provide('agentCard:sessionId', c.selectedSessionId)

const activeRunId = computed<string | null>(() => c.stoppableRunId?.value ?? null)

const primaryRunId = computed<string | null>(() => {
  if (activeRunId.value) return activeRunId.value
  return selectPrimaryRunId(c.runs.value)
})

const storageId = computed<string | undefined>(() => {
  const sessionKey = c.selectedSessionId.value
  if (!sessionKey) return undefined
  return selectionIdentity(sessionKey).storageId
})
</script>

<template>
  <div
    class="swarm-card-host"
    data-dock-card="swarm"
    :data-dock-highlighted="highlightedDockCard === 'swarm' ? 'true' : undefined"
  >
    <SwarmWorkbenchPanel
      :session-id="c.selectedSessionId.value"
      :run-id="primaryRunId"
      :active-run-id="activeRunId"
      :runs="c.runs.value"
      :feed="c.conversationFeed"
      :workspace-root="c.currentProject.value?.path ?? null"
      :space-options="c.currentSession.value?.space_options ?? null"
      :storage-id="storageId"
    />
  </div>
</template>

<style scoped>
.swarm-card-host {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
</style>
