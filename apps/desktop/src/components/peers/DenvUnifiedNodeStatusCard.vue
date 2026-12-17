<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Cpu, RefreshCw, Terminal } from '@lucide/vue'
import {
  companionDenvBridgeApi,
  type DetectedExternalAgentDto,
  type OfficeUnifiedNodeCatalogDto,
} from '@/lib/companionDenvBridgeApi'
import { useHostAccess } from '@/lib/hostAccess'

const { t } = useI18n()
const { canAccessBackend } = useHostAccess()

const catalog = ref<OfficeUnifiedNodeCatalogDto | null>(null)
const externalAgents = ref<DetectedExternalAgentDto[]>([])
const loading = ref(false)
const probing = ref(false)

const displayAgents = computed<DetectedExternalAgentDto[]>(() => {
  if (externalAgents.value.length > 0) return externalAgents.value
  return catalog.value?.external_agents ?? []
})

async function loadNodeStatus(): Promise<void> {
  if (!canAccessBackend.value) return
  loading.value = true
  try {
    const [cat, agents] = await Promise.all([
      companionDenvBridgeApi.getUnifiedNodeCatalog(),
      companionDenvBridgeApi.listExternalAgents(),
    ])
    catalog.value = cat
    externalAgents.value = agents
  } finally {
    loading.value = false
  }
}

async function handleProbe(): Promise<void> {
  if (!canAccessBackend.value || probing.value) return
  probing.value = true
  try {
    externalAgents.value = await companionDenvBridgeApi.probeExternalAgents()
    const freshCatalog = await companionDenvBridgeApi.getUnifiedNodeCatalog()
    if (freshCatalog) catalog.value = freshCatalog
  } finally {
    probing.value = false
  }
}

onMounted(() => {
  void loadNodeStatus()
})
</script>

<template>
  <section class="unified-node-card" data-testid="denv-unified-node-status-card">
    <header class="unified-node-head">
      <div class="unified-node-title-wrap">
        <Cpu :size="16" aria-hidden="true" />
        <div>
          <h3>{{ t('peers.unifiedNode.title') }}</h3>
          <p class="unified-node-subtitle">{{ t('peers.unifiedNode.subtitle') }}</p>
        </div>
      </div>
      <button
        type="button"
        class="unified-node-probe-btn"
        :disabled="loading || probing"
        data-testid="denv-probe-external-agents-btn"
        @click="handleProbe"
      >
        <RefreshCw :size="13" :class="{ 'animate-spin': loading || probing }" aria-hidden="true" />
        <span>{{ t('peers.unifiedNode.probeNow') }}</span>
      </button>
    </header>

    <div class="unified-node-metrics" data-testid="denv-unified-node-metrics">
      <div class="unified-node-metric">
        <span class="metric-label">{{ t('peers.unifiedNode.ringLabel') }}</span>
        <strong class="metric-value" data-testid="denv-node-ring">{{ catalog?.ring ?? 'office' }}</strong>
      </div>
      <div class="unified-node-metric">
        <span class="metric-label">{{ t('peers.unifiedNode.providerProxy') }}</span>
        <strong class="metric-value" data-testid="denv-provider-proxy-status">
          {{ catalog?.provider_proxy_enabled ? t('peers.unifiedNode.proxyEnabled') : t('peers.unifiedNode.proxyDisabled') }}
        </strong>
      </div>
      <div v-if="catalog" class="unified-node-metric">
        <span class="metric-label">{{ t('peers.unifiedNode.workspacesCount', { count: catalog.workspaces_count }) }}</span>
        <strong class="metric-value">{{ t('peers.unifiedNode.modesCount', { count: catalog.modes_count }) }}</strong>
      </div>
    </div>

    <div class="unified-node-agents">
      <h4 class="unified-node-agents-heading">
        <Terminal :size="13" aria-hidden="true" />
        <span>{{ t('peers.unifiedNode.externalAgentsTitle') }}</span>
      </h4>
      <div v-if="displayAgents.length > 0" class="unified-node-agents-list" data-testid="denv-external-agents-list">
        <div
          v-for="agent in displayAgents"
          :key="agent.agent_id"
          class="unified-node-agent-row"
          :data-agent-id="agent.agent_id"
          data-testid="denv-external-agent-row"
        >
          <div class="agent-row-copy">
            <strong>{{ agent.display_name }}</strong>
            <span class="agent-row-meta">
              {{ agent.adapter_kind }}<template v-if="agent.version"> · {{ agent.version }}</template>
            </span>
          </div>
          <span class="agent-row-status" :class="agent.available ? 'is-available' : 'is-missing'">
            {{ agent.available ? t('peers.unifiedNode.available') : t('peers.unifiedNode.unavailable') }}
          </span>
        </div>
      </div>
      <p v-else class="unified-node-empty" data-testid="denv-external-agents-empty">
        {{ t('peers.unifiedNode.noExternalAgents') }}
      </p>
    </div>
  </section>
</template>

<style scoped>
.unified-node-card {
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid var(--border-card, rgba(148, 163, 184, 0.24));
  background: var(--surface-section, rgba(148, 163, 184, 0.08));
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.unified-node-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.unified-node-title-wrap {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  color: var(--accent-primary, #2563eb);
}

.unified-node-title-wrap h3 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.unified-node-subtitle {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.unified-node-probe-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-card, rgba(148, 163, 184, 0.3));
  background: var(--surface-raised, transparent);
  color: var(--text-primary);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.unified-node-probe-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.unified-node-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.unified-node-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface-raised, #ffffff) 70%, transparent);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.16));
  min-width: 120px;
}

.metric-label {
  font-size: 10.5px;
  color: var(--text-secondary);
}

.metric-value {
  font-size: 12px;
  color: var(--text-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.unified-node-agents {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.unified-node-agents-heading {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.unified-node-agents-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.unified-node-agent-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.16));
  background: color-mix(in srgb, var(--surface-raised, #ffffff) 65%, transparent);
}

.agent-row-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  font-size: 12px;
}

.agent-row-meta {
  font-size: 10.5px;
  color: var(--text-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.agent-row-status {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
}

.agent-row-status.is-available {
  background: rgba(16, 185, 129, 0.15);
  color: #10b981;
}

.agent-row-status.is-missing {
  background: rgba(148, 163, 184, 0.18);
  color: var(--text-secondary);
}

.unified-node-empty {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-secondary);
}
</style>
