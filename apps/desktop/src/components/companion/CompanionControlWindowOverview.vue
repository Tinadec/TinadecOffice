<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  Activity,
  CalendarClock,
  ExternalLink,
  Minimize2,
  PawPrint,
  ShieldCheck,
  Sparkles,
  Users,
} from '@lucide/vue'
import CompanionContactsRail from '@/components/companion/CompanionContactsRail.vue'
import CompanionThreadWorkspace from '@/components/companion/CompanionThreadWorkspace.vue'
import CompanionSchedulePlanTodoPanel from '@/components/companion/CompanionSchedulePlanTodoPanel.vue'
import CompanionStage from '@/components/pets/CompanionStage.vue'
import { companionApi, type CompanionAvatar } from '@/lib/companionApi'
import {
  activeCompanions,
  groupConversations,
  liveProposals,
  mainCompanion,
  selectedCompanion,
  selectedCompanionId,
  selectedConversationId,
  selectCompanion,
  selectConversation,
  useCompanionCenter,
} from '@/lib/companionStore'
import { useHostAccess } from '@/lib/hostAccess'
import type { PetState } from '@/pets/petRuntime'

export type ControlOverviewTab = 'roster' | 'groups' | 'plans' | 'autonomy' | 'stage'

const props = withDefaults(defineProps<{
  initialTab?: ControlOverviewTab
  initialCompanionId?: string | null
  speaking?: boolean
  emotion?: string | null
  stageState?: PetState
  showBackToCompact?: boolean
}>(), {
  initialTab: 'roster',
  initialCompanionId: null,
  speaking: false,
  emotion: null,
  stageState: 'idle',
  showBackToCompact: false,
})

const emit = defineEmits<{
  'back-compact': []
  'open-main-session': [sessionId: string]
}>()

const { t } = useI18n()
const { canAccessBackend } = useHostAccess()
useCompanionCenter()

const activeTab = ref<ControlOverviewTab>(props.initialTab)
const live2dAvatars = ref<CompanionAvatar[]>([])
const live2dSlugs = computed(() => live2dAvatars.value.map((item) => item.id))

const currentCompanion = computed(() =>
  selectedCompanion.value ?? mainCompanion.value ?? activeCompanions.value[0] ?? null,
)

const pendingProposals = computed(() =>
  liveProposals.value.filter((item) => item.status === 'proposed'),
)

const stagePetSlug = computed<string | null>(() => {
  const avatar = currentCompanion.value?.avatar?.trim() ?? ''
  if (avatar && live2dSlugs.value.includes(avatar)) return avatar
  return live2dSlugs.value[0] ?? null
})

async function loadAvatars(): Promise<void> {
  if (!canAccessBackend.value) return
  try {
    live2dAvatars.value = await companionApi.listCompanionAvatars()
  } catch {
    live2dAvatars.value = []
  }
}

watch(
  () => props.initialCompanionId,
  (id) => {
    if (id) selectCompanion(id)
  },
  { immediate: true },
)

watch(
  [activeCompanions, mainCompanion],
  ([bots, main]) => {
    if (!selectedCompanionId.value && bots.length > 0) {
      selectCompanion((main ?? bots[0]!).id)
    }
  },
  { immediate: true },
)

onMounted(() => {
  void loadAvatars()
})
</script>

<template>
  <section
    class="control-overview"
    role="region"
    :aria-label="t('workspaceAxis.controlWindowTitle')"
    data-testid="companion-control-overview"
  >
    <header class="control-header">
      <div class="control-header-left">
        <Sparkles :size="16" aria-hidden="true" />
        <div class="control-title-wrap">
          <h1>{{ t('workspaceAxis.controlWindowTitle') }}</h1>
          <span class="control-live-sync">{{ t('workspaceAxis.controlWindowLiveSync') }}</span>
        </div>
      </div>

      <nav class="control-tabs" role="tablist" data-testid="control-overview-tabs">
        <button
          type="button"
          role="tab"
          class="control-tab"
          :class="{ 'is-active': activeTab === 'roster' }"
          :aria-selected="activeTab === 'roster'"
          data-testid="control-tab-roster"
          @click="activeTab = 'roster'"
        >
          <Sparkles :size="13" aria-hidden="true" />
          <span>{{ t('workspaceAxis.controlWindowTabRoster') }}</span>
          <span class="control-pill">{{ activeCompanions.length }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="control-tab"
          :class="{ 'is-active': activeTab === 'groups' }"
          :aria-selected="activeTab === 'groups'"
          data-testid="control-tab-groups"
          @click="activeTab = 'groups'"
        >
          <Users :size="13" aria-hidden="true" />
          <span>{{ t('workspaceAxis.controlWindowTabGroups') }}</span>
          <span class="control-pill">{{ groupConversations.length }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="control-tab"
          :class="{ 'is-active': activeTab === 'plans' }"
          :aria-selected="activeTab === 'plans'"
          data-testid="control-tab-plans"
          @click="activeTab = 'plans'"
        >
          <CalendarClock :size="13" aria-hidden="true" />
          <span>{{ t('workspaceAxis.controlWindowTabPlans') }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="control-tab"
          :class="{ 'is-active': activeTab === 'autonomy' }"
          :aria-selected="activeTab === 'autonomy'"
          data-testid="control-tab-autonomy"
          @click="activeTab = 'autonomy'"
        >
          <ShieldCheck :size="13" aria-hidden="true" />
          <span>{{ t('workspaceAxis.controlWindowTabAutonomy') }}</span>
          <span v-if="pendingProposals.length > 0" class="control-pill is-alert">{{ pendingProposals.length }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="control-tab"
          :class="{ 'is-active': activeTab === 'stage' }"
          :aria-selected="activeTab === 'stage'"
          data-testid="control-tab-stage"
          @click="activeTab = 'stage'"
        >
          <PawPrint :size="13" aria-hidden="true" />
          <span>{{ t('workspaceAxis.controlWindowTabStage') }}</span>
        </button>
      </nav>

      <div class="control-header-actions">
        <button
          v-if="showBackToCompact"
          type="button"
          class="control-compact-btn"
          data-testid="control-back-compact-btn"
          @click="emit('back-compact')"
        >
          <Minimize2 :size="13" aria-hidden="true" />
          <span>{{ t('workspaceAxis.controlWindowBackCompact') }}</span>
        </button>
      </div>
    </header>

    <div class="control-body">
      <aside class="control-rail" data-testid="control-overview-rail">
        <CompanionContactsRail
          :collapsed="false"
          :live2d-slugs="live2dSlugs"
          @select-chat="activeTab = 'roster'"
        />
      </aside>

      <main class="control-stage" data-testid="control-overview-stage">
        <!-- Tab 1: All Companions & DM Workspace -->
        <div v-if="activeTab === 'roster'" class="control-pane control-pane--thread" data-testid="control-pane-roster">
          <CompanionThreadWorkspace
            :companion="currentCompanion"
            :conversation-id="selectedConversationId"
            :live2d-slugs="live2dSlugs"
          />
        </div>

        <!-- Tab 2: Multi-Companion Group Chats -->
        <div v-else-if="activeTab === 'groups'" class="control-pane control-pane--groups" data-testid="control-pane-groups">
          <div class="control-groups-bar">
            <button
              v-for="grp in groupConversations"
              :key="grp.id"
              type="button"
              class="control-group-chip"
              :class="{ 'is-active': selectedConversationId === grp.id }"
              @click="selectConversation(grp.id)"
            >
              <Users :size="12" aria-hidden="true" />
              <span>{{ grp.title || grp.id }}</span>
            </button>
            <span v-if="groupConversations.length === 0" class="control-muted">
              {{ t('workspaceAxis.controlWindowNoGroups') }}
            </span>
          </div>
          <CompanionThreadWorkspace
            v-if="selectedConversationId || groupConversations.length > 0"
            :companion="currentCompanion"
            :conversation-id="selectedConversationId ?? groupConversations[0]?.id ?? null"
            :live2d-slugs="live2dSlugs"
          />
        </div>

        <!-- Tab 3: Schedules / Plans / Todos -->
        <div v-else-if="activeTab === 'plans'" class="control-pane control-pane--scroll" data-testid="control-pane-plans">
          <CompanionSchedulePlanTodoPanel
            :companion="currentCompanion"
            :active-conversation-id="selectedConversationId"
          />
        </div>

        <!-- Tab 4: Autonomy Supervision -->
        <div v-else-if="activeTab === 'autonomy'" class="control-pane control-pane--scroll" data-testid="control-pane-autonomy">
          <div class="control-supervision-grid">
            <article
              v-for="bot in activeCompanions"
              :key="bot.id"
              class="control-supervision-card"
              :data-companion-id="bot.id"
            >
              <div class="control-supervision-head">
                <strong>{{ bot.name }}</strong>
                <span class="control-status-pill" :class="bot.autonomy_paused ? 'is-paused' : 'is-active'">
                  <Activity :size="11" aria-hidden="true" />
                  {{ bot.autonomy_paused ? t('workspaceAxis.controlWindowAutonomyPaused') : t('workspaceAxis.controlWindowAutonomyActive') }}
                </span>
              </div>
              <p class="control-muted">{{ bot.tagline || bot.current_activity || 'idle' }}</p>
            </article>
          </div>

          <div v-if="pendingProposals.length > 0" class="control-proposals-list" data-testid="control-autonomy-proposals">
            <h3>{{ t('workspaceAxis.controlWindowPendingProposals', { count: pendingProposals.length }) }}</h3>
            <div v-for="prop in pendingProposals" :key="prop.proposalId" class="control-proposal-row">
              <div class="control-proposal-copy">
                <strong>{{ prop.action }}</strong>
                <span>{{ prop.summary }}</span>
              </div>
              <button
                v-if="prop.conversationId"
                type="button"
                class="control-jump-btn"
                @click="emit('open-main-session', prop.conversationId)"
              >
                <ExternalLink :size="12" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        <!-- Tab 5: Live2D Stage -->
        <div v-else class="control-pane control-pane--stage" data-testid="control-pane-stage">
          <div class="control-stage-showcase">
            <CompanionStage
              v-if="stagePetSlug"
              :pet-slug="stagePetSlug"
              :state="stageState"
              :speaking="speaking"
              :emotion="emotion"
              :height="340"
              :alt="currentCompanion?.name ?? ''"
            />
            <div v-else class="control-stage-fallback">
              <PawPrint :size="48" aria-hidden="true" />
              <p>{{ currentCompanion?.name || t('workspaceAxis.drawerNoCompanion') }}</p>
            </div>
          </div>
        </div>
      </main>
    </div>
  </section>
</template>

<style scoped>
.control-overview {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  background: var(--bg-primary, #0f172a);
  color: var(--text-primary, #f8fafc);
  overflow: hidden;
}

.control-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  background: var(--surface-raised, rgba(15, 23, 42, 0.9));
}

.control-header-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--accent-primary, #60a5fa);
}

.control-title-wrap {
  display: flex;
  flex-direction: column;
}

.control-title-wrap h1 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.control-live-sync {
  font-size: 11px;
  color: var(--text-secondary);
}

.control-tabs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface-section, rgba(148, 163, 184, 0.14)) 80%, transparent);
}

.control-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
}

.control-tab.is-active {
  background: var(--surface-raised, #1e293b);
  color: var(--accent-primary, #60a5fa);
  font-weight: 600;
}

.control-pill {
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface-section, rgba(148, 163, 184, 0.22)) 90%, transparent);
  font-size: 10px;
}

.control-pill.is-alert {
  background: var(--accent-primary, #2563eb);
  color: #ffffff;
}

.control-compact-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-card, rgba(148, 163, 184, 0.28));
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
}

.control-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr);
}

.control-rail {
  border-right: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
  overflow-y: auto;
  min-height: 0;
}

.control-stage {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.control-pane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.control-pane--scroll {
  overflow-y: auto;
  padding: 16px;
  gap: 16px;
}

.control-groups-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.16));
}

.control-group-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-card, rgba(148, 163, 184, 0.28));
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
  cursor: pointer;
}

.control-group-chip.is-active {
  border-color: var(--accent-primary, #2563eb);
  background: color-mix(in srgb, var(--accent-primary, #2563eb) 14%, transparent);
}

.control-supervision-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
}

.control-supervision-card {
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--border-card, rgba(148, 163, 184, 0.24));
  background: var(--surface-section, rgba(148, 163, 184, 0.08));
}

.control-supervision-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.control-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
}

.control-status-pill.is-active {
  background: rgba(16, 185, 129, 0.15);
  color: #10b981;
}

.control-status-pill.is-paused {
  background: rgba(245, 158, 11, 0.15);
  color: #f59e0b;
}

.control-proposals-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.control-proposal-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--border-card, rgba(148, 163, 184, 0.24));
  background: var(--surface-section, rgba(148, 163, 184, 0.08));
}

.control-proposal-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
}

.control-jump-btn {
  border: 0;
  background: transparent;
  color: var(--accent-primary, #60a5fa);
  cursor: pointer;
}

.control-pane--stage {
  align-items: center;
  justify-content: center;
}

.control-stage-showcase {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.control-stage-fallback {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  color: var(--text-secondary);
}

.control-muted {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
