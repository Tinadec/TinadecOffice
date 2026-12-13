<script setup lang="ts">
import SideChatPanel from '@/components/sideChat/SideChatPanel.vue'
import { highlightedDockCard } from '@/lib/homeDockSync'
</script>

<template>
  <div
    class="side-chat-card-shell"
    data-dock-card="side-chat"
    :data-dock-highlighted="highlightedDockCard === 'side-chat' ? 'true' : undefined"
  >
    <SideChatPanel />
  </div>
</template>

<style scoped>
.side-chat-card-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
</style>
