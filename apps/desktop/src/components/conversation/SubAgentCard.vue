<script setup lang="ts">
import { ChevronRight, Maximize2, MessageSquare } from '@lucide/vue'
import { computed, ref, toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useUie } from '@tinadec/ui'
import MarkdownRender from '@/components/MarkdownRender.vue'
import AgentPetAvatar from '@/components/pets/AgentPetAvatar.vue'
import SubAgentControlComposer from '@/components/teammate/SubAgentControlComposer.vue'
import { instanceKeyOf } from '@/lib/avatarAssignment'
import { useAgentDirectory } from '@/composables/useAgentDirectory'
import { useAutoDisclosure } from '@/composables/useAutoDisclosure'
import { useDelayedLoading } from '@/composables/useDelayedLoading'
import { useElapsed } from '@/composables/useElapsed'
import { useNotifications } from '@/composables/useNotifications'
import { formatDuration } from '@/lib/conversation/format'
import type { SubAgentNode } from '@/lib/conversation/grouping'
import { selectSubAgent } from '@/lib/conversation/selection'
import { conversationFlowRules } from '@/lib/conversationFlowStyle'
import { describeEntry } from './describeEntry'
import TurnActivity from './TurnActivity.vue'

const props = defineProps<{
  node: SubAgentNode
  runId: string
  workspaceRoot?: string | null
  /** The panel card shows the detail open and has no "open in panel" of its own. */
  expanded?: boolean
  inPanel?: boolean
}>()
const { t, te } = useI18n()
const { nameFor } = useAgentDirectory()
const { notify } = useNotifications()

const rules = conversationFlowRules
const agent = computed(() => props.node.agent)
const working = computed(() => props.node.status === 'running' || props.node.status === 'awaiting_approval')
const showSpinner = useDelayedLoading(working)
const controlHandle = computed(() => agent.value.handle || agent.value.taskKey || agent.value.agentSlug || agent.value.taskId)
const inlineSteerOpen = ref(false)

const name = computed(() => {
  const handle = agent.value.handle
  const display = nameFor(agent.value.agentSlug)
  return handle && display && handle.split('#')[0] !== display
    ? `${handle} · ${display}`
    : nameFor(handle ?? agent.value.agentSlug) || agent.value.taskKey || agent.value.taskId
})
const latest = computed(() => (working.value ? describeEntry(props.node.latest, t, props.workspaceRoot) : null))
const stepCount = computed(() => props.node.nodes.length)

const elapsed = useElapsed(toRef(() => agent.value.startedAt), toRef(() => (working.value ? null : agent.value.endedAt)))
const detailed = computed(() => rules.value.subAgent !== 'name')
const faceSize = computed(() => (detailed.value ? 32 : 22))
const duration = computed(() => (detailed.value && elapsed.value !== null ? formatDuration(elapsed.value, t) : null))
const result = computed(() => {
  if (rules.value.subAgent !== 'result' || working.value) return null
  const summary = agent.value.summary
  return summary ? firstLine(summary) : null
})

function firstLine(text: string): string {
  const line = text.split('\n').find((part) => part.trim()) ?? ''
  return line.replace(/^\s*(?:[#>]+\s*|[-*+]\s+)/, '').replace(/[*`_]+/g, '').trim()
}

const expandable = computed(() => props.expanded === true || props.inPanel === true || rules.value.subAgentDetail === 'inline')
const open = useAutoDisclosure(toRef(() => props.expanded === true || (rules.value.subAgentOpen === 'running' && working.value))).open
const detailId = computed(() => `sub-agent-${agent.value.taskId}`)

function toggle() {
  if (!expandable.value) return
  open.value = !open.value
}

function toggleInlineSteer() {
  inlineSteerOpen.value = !inlineSteerOpen.value
}

function openInPanel() {
  selectSubAgent({ runId: props.runId, taskId: agent.value.taskId })
  let uie: ReturnType<typeof useUie> | null
  try { uie = useUie() } catch { uie = null }
  if (!uie) {
    notify.info(t('conversation.agents.openedInPanel'))
    return
  }
  uie.bus.dispatch({
    command: { type: 'openCard', scope: uie.scope.value, descriptorId: 'agent', slotId: 'right', title: t('context.homeAgent') },
    source: 'user',
    expectedRevision: uie.snapshot.value.revision,
  })
}
</script>

<template>
  <article
    class="conversation-card conversation-sub-agent"
    :class="{ 'is-in-panel': inPanel, 'is-working': working }"
    :data-status="node.status"
    data-testid="sub-agent-card"
  >
    <div class="conversation-sub-agent-row">
      <span class="conversation-sub-agent-face" :class="{ spinning: showSpinner }">
        <AgentPetAvatar
          :instance-key="instanceKeyOf(runId, agent.taskId)"
          :agent-id="agent.agentSlug"
          :size="faceSize"
          :alt="name"
        />
      </span>
      <div class="conversation-sub-agent-body">
        <header class="conversation-sub-agent-head">
          <component
            :is="expandable ? 'button' : 'div'"
            :type="expandable ? 'button' : undefined"
            class="conversation-sub-agent-toggle"
            :aria-expanded="expandable ? open : undefined"
            :aria-controls="expandable ? detailId : undefined"
            data-testid="sub-agent-toggle"
            @click="toggle"
          >
            <span class="conversation-sub-agent-name" :class="{ shimmer: working }">{{ name }}</span>
            <span v-if="stepCount > 0" class="conversation-sub-agent-steps">{{ stepCount }}</span>
            <span v-if="duration" class="conversation-sub-agent-time">{{ duration }}</span>
            <span class="conversation-sub-agent-badge" :data-status="node.status">
              {{ t(`conversation.agents.status.${node.status}`) }}
            </span>
            <ChevronRight v-if="expandable" class="conversation-fold-chevron" :class="{ 'is-open': open }" aria-hidden="true" />
          </component>
          <button
            v-if="!inPanel && controlHandle"
            type="button"
            class="conversation-icon-button"
            :class="{ 'is-active': inlineSteerOpen }"
            :aria-label="te('teammateControl.steerAction') ? String(t('teammateControl.steerAction')) : 'Direct message'"
            :title="te('teammateControl.steerAction') ? String(t('teammateControl.steerAction')) : 'Direct message'"
            data-testid="sub-agent-steer-toggle"
            @click="toggleInlineSteer"
          >
            <MessageSquare :size="12" aria-hidden="true" />
          </button>
          <button
            v-if="!inPanel"
            type="button"
            class="conversation-icon-button"
            :aria-label="t('conversation.agents.openInPanel')"
            :title="t('conversation.agents.openInPanel')"
            data-testid="sub-agent-open-panel"
            @click="openInPanel"
          >
            <Maximize2 :size="12" aria-hidden="true" />
          </button>
        </header>
        <p v-if="detailed && agent.title" class="conversation-sub-agent-task">
          <span class="conversation-sub-agent-connector" aria-hidden="true">└</span>{{ agent.title }}
        </p>
        <p v-if="latest" class="conversation-sub-agent-latest shimmer" data-testid="sub-agent-latest">{{ latest }}</p>
        <p v-else-if="result" class="conversation-sub-agent-result" data-testid="sub-agent-result">{{ result }}</p>
      </div>
    </div>

    <div v-if="open" :id="detailId" class="conversation-sub-agent-detail" :class="{ 'is-capped': !inPanel }" data-testid="sub-agent-detail">
      <TurnActivity v-if="node.nodes.length" :nodes="node.nodes" :run-id="runId" :workspace-root="workspaceRoot" />
      <div v-if="agent.summary" class="message-content assistant conversation-sub-agent-summary" data-testid="sub-agent-summary">
        <MarkdownRender :content="agent.summary" />
      </div>
    </div>

    <div v-if="!inPanel && inlineSteerOpen && controlHandle" class="conversation-sub-agent-inline-steer" data-testid="sub-agent-inline-steer">
      <SubAgentControlComposer
        variant="dock"
        :run-id="runId"
        :handle="controlHandle"
        :display-name="name"
        :status="node.status"
        :task-summary="agent.title"
        @close="inlineSteerOpen = false"
      />
    </div>
  </article>
</template>

<style scoped>
.conversation-sub-agent {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border-card);
  background: var(--surface-raised);
  transition: border-color 140ms ease, background-color 140ms ease;
}
.conversation-sub-agent.is-working {
  border-color: color-mix(in srgb, var(--accent-primary) 34%, var(--border-card));
}
.conversation-sub-agent.is-in-panel {
  border-radius: 8px;
  background: var(--surface-canvas, var(--bg-primary));
}
.conversation-sub-agent[data-status='cancelled'] { opacity: 0.72; }
.conversation-sub-agent-row { display: flex; align-items: flex-start; gap: 9px; }
.conversation-sub-agent-body { display: flex; flex: 1; flex-direction: column; gap: 3px; min-width: 0; }
.conversation-sub-agent-head { display: flex; align-items: center; gap: 4px; }
.conversation-sub-agent-face { display: inline-flex; flex: none; padding-top: 1px; }
.conversation-sub-agent-face.spinning { animation: sub-agent-face-pulse 1.4s ease-in-out infinite; }
@keyframes sub-agent-face-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.55; } }
@media (prefers-reduced-motion: reduce) { .conversation-sub-agent-face.spinning { animation: none; } }
.conversation-sub-agent-toggle { display: flex; flex: 1; align-items: center; gap: 6px; min-width: 0; padding: 2px 0; border: 0; color: inherit; background: transparent; font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
div.conversation-sub-agent-toggle { cursor: default; }
.conversation-sub-agent-toggle:focus-visible { outline: 1px solid hsl(var(--ring)); border-radius: 4px; }
.conversation-sub-agent-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-primary); font-weight: 600; }
.conversation-sub-agent-steps { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 16px; padding: 0 5px; border-radius: 999px; background: var(--surface-section); color: var(--text-muted); font-size: 10px; font-variant-numeric: tabular-nums; flex-shrink: 0; }
.conversation-sub-agent-time { flex-shrink: 0; white-space: nowrap; font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.conversation-sub-agent-badge { flex-shrink: 0; white-space: nowrap; padding: 1px 6px; border-radius: 999px; font-size: 10.5px; font-weight: 600; color: var(--text-muted); background: var(--surface-section); }
.conversation-sub-agent-badge[data-status='running'] { color: var(--accent-primary); background: color-mix(in srgb, var(--accent-primary) 12%, transparent); }
.conversation-sub-agent-badge[data-status='awaiting_approval'] { color: var(--accent-warning); background: color-mix(in srgb, var(--accent-warning) 14%, transparent); }
.conversation-sub-agent-badge[data-status='failed'], .conversation-sub-agent-badge[data-status='blocked'] { color: var(--accent-danger); background: color-mix(in srgb, var(--accent-danger) 12%, transparent); }
.conversation-sub-agent-badge[data-status='completed'] { color: var(--accent-success); background: color-mix(in srgb, var(--accent-success) 10%, transparent); }
.conversation-fold-chevron.is-open { transform: rotate(90deg); }
.conversation-icon-button.is-active { color: var(--accent-primary); background: color-mix(in srgb, var(--accent-primary) 12%, transparent); }
.conversation-sub-agent-task { display: flex; gap: 6px; margin: 0; font-size: 12px; color: var(--text-secondary); overflow-wrap: anywhere; }
.conversation-sub-agent-connector { color: var(--text-muted); }
.conversation-sub-agent-latest { margin: 0; padding-left: 14px; font-size: 11px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.conversation-sub-agent-result { margin: 0; padding-left: 14px; font-size: 11px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.conversation-sub-agent-detail { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; padding-top: 8px; border-top: 1px solid var(--border-card); }
.conversation-sub-agent-detail.is-capped { max-height: 20rem; overflow-y: auto; overscroll-behavior: contain; }
.conversation-sub-agent-summary { font-size: 12px; }
.conversation-sub-agent-inline-steer { margin-top: 6px; }
</style>
