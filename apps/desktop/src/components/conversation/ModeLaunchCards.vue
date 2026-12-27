<script setup lang="ts">
import {
  ArrowUpRight,
  GraduationCap,
  Hexagon,
  Infinity as InfinityIcon,
  Layers3,
} from '@lucide/vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { SpaceOptionsDto } from '@/api'
import type { RunActivity, SubAgent, SupervisionEntry } from '@/lib/conversation/reducer'
import {
  focusDockCard,
  type HomeDockCardId,
  type OrchestrationDockSection,
  type SideChatDockTab,
  type SwarmDockTab,
} from '@/lib/homeDockSync'

const props = withDefaults(defineProps<{
  runId: string
  runStatus?: string
  activity: RunActivity | null
  spaceOptions?: SpaceOptionsDto | null
  isLatestTurn?: boolean
  revision?: number
}>(), {
  runStatus: 'idle',
  spaceOptions: null,
  isLatestTurn: false,
  revision: 0,
})

const { t, te, locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))

function tr(key: string, fallback: string, params?: Record<string, unknown>): string {
  if (te(key)) return params ? String(t(key, params)) : String(t(key))
  if (!params) return fallback
  return fallback.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? ''))
}

interface LaunchCardDescriptor {
  id: string
  kind: 'swarm' | 'orchestrator' | 'persistent' | 'advisor'
  card: HomeDockCardId
  title: string
  subtitle: string
  badge: string | null
  dots?: Array<{ key: string; status: SubAgent['status'] }>
  swarmTab?: SwarmDockTab
  sideChatTab?: SideChatDockTab
  orchestrationSection?: OrchestrationDockSection
}

const subAgents = computed<SubAgent[]>(() => {
  void props.revision
  if (!props.activity) return []
  return [...props.activity.tasks.values()].filter((agent) => !agent.isMain)
})

const supervisionEntries = computed<SupervisionEntry[]>(() => {
  void props.revision
  if (!props.activity) return []
  return props.activity.entries.filter((entry): entry is SupervisionEntry => entry.kind === 'supervision')
})

const latestPlanStats = computed(() => {
  void props.revision
  if (!props.activity) return null
  for (let i = props.activity.entries.length - 1; i >= 0; i -= 1) {
    const entry = props.activity.entries[i]
    if (entry?.kind === 'plan' && entry.steps.length > 0) {
      const done = entry.steps.filter((s) => s.status === 'completed').length
      return { done, total: entry.steps.length }
    }
  }
  return null
})

const hasMultiDepthDispatch = computed(() => {
  const byId = new Map(subAgents.value.map((a) => [a.taskId, a]))
  return subAgents.value.some((a) => Boolean(a.dispatchedBy && byId.has(a.dispatchedBy)))
})

const cards = computed<LaunchCardDescriptor[]>(() => {
  void props.revision
  const out: LaunchCardDescriptor[] = []
  const opts = props.spaceOptions
  const advisors = props.activity?.advisorConsultations ?? []
  const continuations = props.activity?.persistentContinuations ?? []

  // 1. Swarm right-dock card launcher
  const swarmActive = Boolean(props.isLatestTurn && opts?.swarm_board)
  if (swarmActive) {
    const running = subAgents.value.filter((a) => a.status === 'running').length
    const total = subAgents.value.length
    const planText = latestPlanStats.value
      ? tr('modeLaunch.taskProgress', isZh.value ? '{done}/{total} 任务' : '{done}/{total} tasks', latestPlanStats.value)
      : null
    const workerText = total > 0
      ? tr('modeLaunch.workerProgress', isZh.value ? '{active}/{total} 成员活跃' : '{active}/{total} active', { active: running, total })
      : tr('modeLaunch.swarmReady', isZh.value ? '查看蜂群成员、共享任务板与消息流' : 'Inspect swarm roster, shared tasks & board')
    out.push({
      id: `swarm:${props.runId}`,
      kind: 'swarm',
      card: 'swarm',
      title: tr('modeLaunch.swarmTitle', isZh.value ? '蜂群工作台' : 'Swarm Mission'),
      subtitle: [workerText, planText].filter(Boolean).join(' · '),
      badge: opts?.max_parallel_workers ? `×${opts.max_parallel_workers}` : null,
      dots: subAgents.value.slice(0, 6).map((a) => ({ key: a.taskId, status: a.status })),
      swarmTab: 'overview',
    })
  }

  // 2. Orchestrator -> reuses 'orchestration' card
  const orchestratorActive = Boolean(
    (props.isLatestTurn && (opts?.hierarchical_delegation || opts?.strict_review_gate))
    || hasMultiDepthDispatch.value,
  )
  if (orchestratorActive) {
    const latestReview = supervisionEntries.value[supervisionEntries.value.length - 1] ?? null
    const reviewBadge = latestReview
      ? latestReview.decision.toUpperCase()
      : opts?.strict_review_gate
        ? tr('modeLaunch.reviewGateShort', isZh.value ? '审查门禁' : 'Review Gate')
        : null
    const subtitle = subAgents.value.length > 0
      ? tr('modeLaunch.orchestratorWorkers', isZh.value ? '层级委派 · {count} 个执行节点' : 'Hierarchy · {count} delegated nodes', { count: subAgents.value.length })
      : tr('modeLaunch.orchestratorReady', isZh.value ? '查看多层委派拓扑与独立终审结论' : 'Inspect delegation tree & review gate')
    out.push({
      id: `orchestrator:${props.runId}`,
      kind: 'orchestrator',
      card: 'orchestration',
      title: tr('modeLaunch.orchestratorTitle', isZh.value ? '指挥与审查' : 'Orchestrator & Review'),
      subtitle,
      badge: reviewBadge,
      orchestrationSection: 'review',
    })
  }

  // 3. Persistent -> reuses 'live-digest' card
  const persistentActive = Boolean(
    (props.isLatestTurn && opts?.persistent_run)
    || continuations.length > 0,
  )
  if (persistentActive) {
    const latestCont = continuations[continuations.length - 1] ?? null
    const planText = latestPlanStats.value
      ? tr('modeLaunch.stepProgress', isZh.value ? '{done}/{total} 步完成' : '{done}/{total} steps done', latestPlanStats.value)
      : tr('modeLaunch.persistentReady', isZh.value ? '查看长程里程碑、续跑与上下文水位' : 'Track milestones, auto-continue & context waterline')
    out.push({
      id: `persistent:${props.runId}`,
      kind: 'persistent',
      card: 'live-digest',
      title: tr('modeLaunch.persistentTitle', isZh.value ? '持久续航' : 'Persistent Run'),
      subtitle: latestCont?.pendingSteps
        ? `${planText} · ${tr('modeLaunch.pendingSteps', isZh.value ? '剩余 {count} 步' : '{count} remaining', { count: latestCont.pendingSteps })}`
        : planText,
      badge: continuations.length > 0
        ? tr('modeLaunch.autoContinueBadge', isZh.value ? '续跑 #{count}' : 'Continue #{count}', { count: continuations.length })
        : null,
    })
  }

  // 4. Assistant Advisor -> reuses 'side-chat' ('advisor' tab)
  const advisorActive = Boolean(
    (props.isLatestTurn && opts?.advisor_enabled)
    || advisors.length > 0,
  )
  if (advisorActive) {
    const latest = advisors[advisors.length - 1] ?? null
    const modelName = latest?.model || opts?.advisor_model?.model || null
    const subtitle = latest?.advicePreview
      ? latest.advicePreview
      : tr('modeLaunch.advisorReady', isZh.value ? '查看主模型向顾问模型的会诊记录与建议' : 'Inspect advisor consultations & guidance')
    out.push({
      id: `advisor:${props.runId}`,
      kind: 'advisor',
      card: 'side-chat',
      title: tr('modeLaunch.advisorTitle', isZh.value ? '顾问会诊' : 'Advisor Consult'),
      subtitle,
      badge: advisors.length > 0
        ? `${modelName ? `${modelName} · ` : ''}${advisors.length}`
        : modelName,
      sideChatTab: 'advisor',
    })
  }

  return out
})

function openLaunchCard(item: LaunchCardDescriptor): void {
  focusDockCard({
    card: item.card,
    reason: 'mode-launch',
    runId: props.runId,
    swarmTab: item.swarmTab ?? null,
    sideChatTab: item.sideChatTab ?? null,
    orchestrationSection: item.orchestrationSection ?? null,
  }, {
    title: tr(`uie.cardTitle.${item.card}`, item.title),
  })
}
</script>

<template>
  <div v-if="cards.length > 0" class="mode-launch-cards" data-testid="mode-launch-cards">
    <button
      v-for="item in cards"
      :key="item.id"
      type="button"
      class="mode-launch-card"
      :class="`is-${item.kind}`"
      :data-testid="`mode-launch-card-${item.kind}`"
      @click="openLaunchCard(item)"
    >
      <span class="mode-launch-card__icon" aria-hidden="true">
        <Hexagon v-if="item.kind === 'swarm'" :size="14" />
        <Layers3 v-else-if="item.kind === 'orchestrator'" :size="14" />
        <InfinityIcon v-else-if="item.kind === 'persistent'" :size="14" />
        <GraduationCap v-else :size="14" />
      </span>

      <span class="mode-launch-card__body">
        <span class="mode-launch-card__head">
          <strong class="mode-launch-card__title">{{ item.title }}</strong>
          <span v-if="item.badge" class="mode-launch-card__badge">{{ item.badge }}</span>
          <span v-if="item.dots && item.dots.length > 0" class="mode-launch-card__dots" aria-hidden="true">
            <span
              v-for="dot in item.dots"
              :key="dot.key"
              class="mode-launch-card__dot"
              :class="`is-${dot.status}`"
            />
          </span>
        </span>
        <span class="mode-launch-card__sub">{{ item.subtitle }}</span>
      </span>

      <span class="mode-launch-card__cta">
        <span>{{ t('modeLaunch.openPanel') }}</span>
        <ArrowUpRight :size="12" aria-hidden="true" />
      </span>
    </button>
  </div>
</template>

<style scoped>
.mode-launch-cards {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mode-launch-card {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 11px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-secondary);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.16s ease, background 0.16s ease;
}

.mode-launch-card:hover {
  background: var(--bg-hover, var(--bg-secondary));
  border-color: var(--border-default, var(--border-subtle));
}

.mode-launch-card.is-swarm:hover {
  border-color: color-mix(in srgb, #f59e0b 50%, var(--border-subtle));
}

.mode-launch-card.is-orchestrator:hover {
  border-color: color-mix(in srgb, #a371f7 50%, var(--border-subtle));
}

.mode-launch-card.is-persistent:hover {
  border-color: color-mix(in srgb, #3fb950 50%, var(--border-subtle));
}

.mode-launch-card.is-advisor:hover {
  border-color: color-mix(in srgb, #58a6ff 50%, var(--border-subtle));
}

.mode-launch-card__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  flex-shrink: 0;
  background: color-mix(in srgb, var(--text-primary) 7%, transparent);
}

.mode-launch-card.is-swarm .mode-launch-card__icon {
  color: #f59e0b;
  background: color-mix(in srgb, #f59e0b 14%, transparent);
}

.mode-launch-card.is-orchestrator .mode-launch-card__icon {
  color: #a371f7;
  background: color-mix(in srgb, #a371f7 14%, transparent);
}

.mode-launch-card.is-persistent .mode-launch-card__icon {
  color: #3fb950;
  background: color-mix(in srgb, #3fb950 14%, transparent);
}

.mode-launch-card.is-advisor .mode-launch-card__icon {
  color: #58a6ff;
  background: color-mix(in srgb, #58a6ff 14%, transparent);
}

.mode-launch-card__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.mode-launch-card__head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.mode-launch-card__title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.mode-launch-card__badge {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  max-width: 150px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.mode-launch-card__dots {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.mode-launch-card__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-muted);
}

.mode-launch-card__dot.is-running { background: #f59e0b; }
.mode-launch-card__dot.is-completed { background: #3fb950; }
.mode-launch-card__dot.is-waiting { background: #58a6ff; }
.mode-launch-card__dot.is-failed,
.mode-launch-card__dot.is-blocked { background: #f85149; }

.mode-launch-card__sub {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.mode-launch-card__cta {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.mode-launch-card:hover .mode-launch-card__cta {
  color: var(--text-primary);
}
</style>
