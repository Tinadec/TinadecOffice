<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useId } from 'vue'
import {
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  FolderOpen,
  FolderPlus,
  Sparkles,
} from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { ProjectDto } from '@/api'
import CompanionAvatar from '@/components/companion/CompanionAvatar.vue'
import { useWelcomeIntent } from '@/composables/useWelcomeIntent'
import { openCompanionPopoutWindow } from '@/composables/useCompanionDrawer'
import { liveProposals, refreshCompanionCenter } from '@/lib/companionStore'
import { useHostAccess } from '@/lib/hostAccess'
import { selectedStorage, selectionKey } from '@/lib/storageScope'
import { computeDropdownPlacement, type DropdownPlacement } from '@/lib/dropdownPlacement'

const props = withDefaults(defineProps<{
  projects?: ProjectDto[]
  selectedProjectId?: string | null
}>(), {
  projects: () => [],
  selectedProjectId: null,
})

const emit = defineEmits<{
  'select-project': [id: string | null]
  'create-project': []
}>()

const { t } = useI18n()
const { canAccessBackend } = useHostAccess()
const welcomeIntent = useWelcomeIntent()

const menuOpen = ref(false)
const pillTriggerRef = ref<HTMLButtonElement | null>(null)
const popoverRef = ref<HTMLDivElement | null>(null)
const popoverId = `welcome-intent-menu-${useId()}`
const popoverStyle = ref<DropdownPlacement>({ position: 'fixed', left: '0px', top: '0px' })

const activeProjects = computed(() =>
  props.projects.filter((project) => project.lifecycle_status !== 'archived' && project.lifecycle_status !== 'trashed'),
)

const selectedProject = computed(() =>
  activeProjects.value.find(
    (project) =>
      project.id === props.selectedProjectId
      && (!project.storage_id || project.storage_id === selectedStorage.value),
  ) ?? null,
)

const pillLabel = computed(() => {
  if (welcomeIntent.isCompanionMode.value) {
    return welcomeIntent.activeCompanion.value?.name || t('welcomeLaunchpad.companionFallback')
  }
  return selectedProject.value?.name || t('welcomeLaunchpad.projectFallback')
})

const titleParts = computed<[string, string]>(() => {
  const token = '@@WELCOME_TARGET@@'
  const raw = welcomeIntent.isCompanionMode.value
    ? t('welcomeLaunchpad.companionTitle', { target: token })
    : t('welcomeLaunchpad.projectTitle', { target: token })
  const idx = raw.indexOf(token)
  if (idx === -1) return [raw, '']
  return [raw.slice(0, idx).trimEnd(), raw.slice(idx + token.length).trimStart()]
})

const toggleTooltip = computed(() =>
  welcomeIntent.isCompanionMode.value
    ? t('welcomeLaunchpad.switchToProject')
    : t('welcomeLaunchpad.switchToCompanion'),
)

function hasPendingProposalFor(companionId: string): boolean {
  return liveProposals.value.some(
    (item) => item.companionId === companionId && item.status === 'proposed',
  )
}

function companionDotClass(companionId: string, activity?: string | null): string {
  if (hasPendingProposalFor(companionId)) return 'is-pending'
  if (activity && activity !== 'idle' && activity !== 'paused') return 'is-running'
  return 'is-idle'
}

async function toggleMenu() {
  menuOpen.value = !menuOpen.value
  if (menuOpen.value) {
    await nextTick()
    positionPopover()
  }
}

function closeMenu(restoreFocus = false) {
  menuOpen.value = false
  if (restoreFocus) {
    pillTriggerRef.value?.focus({ preventScroll: true })
  }
}

function positionPopover() {
  const trigger = pillTriggerRef.value
  if (!trigger) return
  const rect = trigger.getBoundingClientRect()
  popoverStyle.value = computeDropdownPlacement(rect, window.innerWidth, window.innerHeight, {
    minWidth: 272,
    estimatedHeight: 310,
  })
}

function chooseProject(projectKey: string | null) {
  welcomeIntent.setMode('project')
  emit('select-project', projectKey)
  closeMenu()
}

function chooseCreateProject() {
  welcomeIntent.setMode('project')
  closeMenu()
  emit('create-project')
}

function chooseCompanion(companionId: string | null) {
  if (companionId) {
    welcomeIntent.selectCompanion(companionId)
  } else {
    welcomeIntent.setMode('companion')
  }
  closeMenu()
}

function openCompanionWindow() {
  closeMenu()
  void openCompanionPopoutWindow({
    companionId: welcomeIntent.activeCompanion.value?.id ?? null,
  })
}

function handleToggleIntent() {
  closeMenu()
  welcomeIntent.toggleMode()
}

function onDocumentPointerDown(event: MouseEvent) {
  if (!menuOpen.value) return
  const target = event.target as Node | null
  if (!target) return
  if (pillTriggerRef.value?.contains(target) || popoverRef.value?.contains(target)) return
  closeMenu()
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && menuOpen.value) {
    event.preventDefault()
    closeMenu(true)
  }
}

onMounted(() => {
  document.addEventListener('mousedown', onDocumentPointerDown)
  document.addEventListener('keydown', onDocumentKeydown)
  if (canAccessBackend.value && welcomeIntent.companions.value.length === 0) {
    void refreshCompanionCenter().catch(() => {})
  }
})

onUnmounted(() => {
  document.removeEventListener('mousedown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeydown)
})
</script>

<template>
  <!-- Interactive Launchpad hero above the persistent ComposerBar.
       Generous bottom spacing reserves the ridge stage for ComposerPetRail. -->
  <div class="welcome-screen welcome-launchpad" data-testid="welcome-launchpad">
    <div class="welcome-content welcome-launchpad-content">
      <div class="welcome-launchpad-row">
        <h1 class="welcome-title welcome-launchpad-title">
          <span v-if="titleParts[0]" class="welcome-title-phrase">{{ titleParts[0] }}</span>
          <button
            ref="pillTriggerRef"
            type="button"
            class="welcome-target-pill"
            :class="{
              'is-companion': welcomeIntent.isCompanionMode.value,
              'is-open': menuOpen,
            }"
            aria-haspopup="dialog"
            :aria-expanded="menuOpen"
            :aria-controls="popoverId"
            data-testid="welcome-target-pill"
            @click="toggleMenu"
          >
            <span class="welcome-target-pill-icon" aria-hidden="true">
              <CompanionAvatar
                v-if="welcomeIntent.isCompanionMode.value && welcomeIntent.activeCompanion.value"
                :companion="welcomeIntent.activeCompanion.value"
                :size="20"
              />
              <Sparkles
                v-else-if="welcomeIntent.isCompanionMode.value"
                :size="15"
              />
              <FolderOpen
                v-else-if="selectedProject"
                :size="15"
              />
              <Sparkles
                v-else
                :size="15"
              />
            </span>
            <span class="welcome-target-pill-label">{{ pillLabel }}</span>
            <ChevronDown
              :size="15"
              class="welcome-target-pill-chevron"
              :class="{ 'is-open': menuOpen }"
              aria-hidden="true"
            />
          </button>
          <span v-if="titleParts[1]" class="welcome-title-phrase">{{ titleParts[1] }}</span>
        </h1>

        <button
          type="button"
          class="welcome-intent-toggle"
          :class="{ 'is-companion': welcomeIntent.isCompanionMode.value }"
          :title="toggleTooltip"
          :aria-label="toggleTooltip"
          data-testid="welcome-intent-toggle"
          @click="handleToggleIntent"
        >
          <ArrowLeftRight :size="14" aria-hidden="true" />
        </button>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="menuOpen"
        :id="popoverId"
        ref="popoverRef"
        class="welcome-target-popover"
        :style="popoverStyle"
        role="dialog"
        :aria-label="t('welcomeLaunchpad.pickerTitle')"
        data-testid="welcome-target-popover"
      >
        <div class="wtp-section">
          <div class="wtp-section-label">{{ t('welcomeLaunchpad.sectionProjects') }}</div>
          <button
            type="button"
            class="wtp-row"
            :class="{ 'is-active': welcomeIntent.isProjectMode.value && !selectedProject }"
            data-testid="welcome-pick-free"
            @click="chooseProject(null)"
          >
            <Sparkles :size="14" class="wtp-row-icon" aria-hidden="true" />
            <span class="wtp-row-text">{{ t('workspaceAxis.freeWorkspace') }}</span>
            <Check
              v-if="welcomeIntent.isProjectMode.value && !selectedProject"
              :size="13"
              class="wtp-row-check"
              aria-hidden="true"
            />
          </button>

          <button
            v-for="project in activeProjects"
            :key="selectionKey(project)"
            type="button"
            class="wtp-row"
            :class="{
              'is-active':
                welcomeIntent.isProjectMode.value
                && selectedProject?.id === project.id
                && (!project.storage_id || project.storage_id === selectedStorage),
            }"
            :data-testid="`welcome-pick-project-${project.id}`"
            @click="chooseProject(selectionKey(project))"
          >
            <FolderOpen :size="14" class="wtp-row-icon" aria-hidden="true" />
            <span class="wtp-row-text">{{ project.name }}</span>
            <Check
              v-if="
                welcomeIntent.isProjectMode.value
                && selectedProject?.id === project.id
                && (!project.storage_id || project.storage_id === selectedStorage)
              "
              :size="13"
              class="wtp-row-check"
              aria-hidden="true"
            />
          </button>

          <button
            type="button"
            class="wtp-row wtp-row--subtle"
            data-testid="welcome-pick-new-project"
            @click="chooseCreateProject"
          >
            <FolderPlus :size="14" class="wtp-row-icon" aria-hidden="true" />
            <span class="wtp-row-text">{{ t('chat.openNewProject') }}</span>
          </button>
        </div>

        <div class="wtp-divider" />

        <div class="wtp-section">
          <div class="wtp-section-label">{{ t('welcomeLaunchpad.sectionCompanions') }}</div>

          <template v-if="welcomeIntent.companions.value.length > 0">
            <button
              v-for="bot in welcomeIntent.companions.value"
              :key="bot.id"
              type="button"
              class="wtp-row"
              :class="{
                'is-active':
                  welcomeIntent.isCompanionMode.value
                  && welcomeIntent.activeCompanion.value?.id === bot.id,
              }"
              :data-testid="`welcome-pick-companion-${bot.id}`"
              @click="chooseCompanion(bot.id)"
            >
              <CompanionAvatar :companion="bot" :size="18" class="wtp-bot-avatar" />
              <span class="wtp-row-copy">
                <span class="wtp-row-text">{{ bot.name }}</span>
                <span v-if="bot.tagline" class="wtp-row-sub">{{ bot.tagline }}</span>
              </span>
              <span
                class="wtp-dot"
                :class="companionDotClass(bot.id, bot.current_activity)"
                aria-hidden="true"
              />
              <Check
                v-if="
                  welcomeIntent.isCompanionMode.value
                  && welcomeIntent.activeCompanion.value?.id === bot.id
                "
                :size="13"
                class="wtp-row-check"
                aria-hidden="true"
              />
            </button>
          </template>
          <button
            v-else
            type="button"
            class="wtp-row"
            :class="{ 'is-active': welcomeIntent.isCompanionMode.value }"
            data-testid="welcome-pick-companion-default"
            @click="chooseCompanion(null)"
          >
            <Sparkles :size="14" class="wtp-row-icon" aria-hidden="true" />
            <span class="wtp-row-text">{{ t('welcomeLaunchpad.companionFallback') }}</span>
            <Check
              v-if="welcomeIntent.isCompanionMode.value"
              :size="13"
              class="wtp-row-check"
              aria-hidden="true"
            />
          </button>

          <button
            type="button"
            class="wtp-row wtp-row--popout"
            data-testid="welcome-open-companion-window"
            @click="openCompanionWindow"
          >
            <span class="wtp-row-text">{{ t('welcomeLaunchpad.openCompanionWindow') }}</span>
            <ArrowUpRight :size="13" class="wtp-row-arrow" aria-hidden="true" />
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.welcome-launchpad {
  overflow: visible;
  padding-bottom: 34px;
}

.welcome-launchpad-content {
  align-items: center;
  justify-content: center;
}

.welcome-launchpad-row {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  max-width: 100%;
  flex-wrap: wrap;
}

.welcome-launchpad-title {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 9px;
  margin: 0;
  font-size: clamp(22px, 2.4vw, 28px);
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: -0.025em;
  color: var(--text-primary);
  text-align: center;
}

.welcome-target-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: min(320px, 68vw);
  height: 40px;
  padding: 0 13px 0 11px;
  border-radius: 12px;
  border: 1px solid var(--border-default);
  background: var(--surface-raised, var(--surface-input));
  color: var(--text-primary);
  font-family: inherit;
  font-size: inherit;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1;
  cursor: pointer;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05), 0 4px 12px rgba(0, 0, 0, 0.04);
  transition:
    border-color 140ms ease,
    background-color 140ms ease,
    box-shadow 140ms ease,
    transform 120ms cubic-bezier(0.16, 1, 0.3, 1);
}

.welcome-target-pill:hover {
  border-color: color-mix(in srgb, var(--accent-primary) 42%, var(--border-default));
  background: var(--surface-hover, var(--surface-raised));
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
}

.welcome-target-pill:active {
  transform: scale(0.985);
}

.welcome-target-pill.is-open {
  border-color: color-mix(in srgb, var(--accent-primary) 58%, var(--border-default));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-primary) 14%, transparent);
}

.welcome-target-pill.is-companion {
  border-color: color-mix(in srgb, var(--accent-primary) 34%, var(--border-default));
  background: color-mix(in srgb, var(--accent-primary) 7%, var(--surface-raised, var(--surface-input)));
}

.welcome-target-pill-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--accent-primary);
}

.welcome-target-pill-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.welcome-target-pill-chevron {
  flex-shrink: 0;
  color: var(--text-muted);
  transition: transform 160ms ease, color 140ms ease;
}

.welcome-target-pill-chevron.is-open {
  transform: rotate(180deg);
  color: var(--text-primary);
}

.welcome-intent-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 999px;
  border: 1px solid var(--border-muted, var(--border-default));
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  flex-shrink: 0;
  transition:
    background-color 140ms ease,
    border-color 140ms ease,
    color 140ms ease,
    transform 140ms cubic-bezier(0.16, 1, 0.3, 1);
}

.welcome-intent-toggle:hover {
  background: var(--surface-hover);
  border-color: var(--border-default);
  color: var(--text-primary);
}

.welcome-intent-toggle:active {
  transform: scale(0.93);
}

.welcome-intent-toggle.is-companion {
  color: var(--accent-primary);
  border-color: color-mix(in srgb, var(--accent-primary) 34%, var(--border-default));
  background: color-mix(in srgb, var(--accent-primary) 8%, transparent);
}
</style>

<style>
.welcome-target-popover {
  z-index: 90;
  width: 280px;
  max-height: 360px;
  overflow-y: auto;
  padding: 6px;
  border-radius: 14px;
  border: 1px solid var(--border-default);
  background: var(--surface-raised);
  color: var(--text-primary);
  box-shadow: var(--shadow-panel, 0 14px 36px rgba(0, 0, 0, 0.16));
  backdrop-filter: var(--material-filter-raised, blur(16px));
  -webkit-backdrop-filter: var(--material-filter-raised, blur(16px));
}

.wtp-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.wtp-section-label {
  padding: 5px 9px 4px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-muted);
}

.wtp-divider {
  height: 1px;
  margin: 6px 6px;
  background: var(--border-subtle, var(--border-muted));
}

.wtp-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}

.wtp-row:hover {
  background: var(--surface-hover);
}

.wtp-row.is-active {
  background: var(--surface-selected);
}

.wtp-row--subtle {
  color: var(--text-secondary);
}

.wtp-row--popout {
  margin-top: 2px;
  color: var(--text-secondary);
  justify-content: space-between;
}

.wtp-row--popout:hover {
  color: var(--text-primary);
}

.wtp-row-icon {
  flex-shrink: 0;
  color: var(--text-secondary);
}

.wtp-bot-avatar {
  flex-shrink: 0;
}

.wtp-row-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.wtp-row-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wtp-row-sub {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wtp-row-check {
  flex-shrink: 0;
  color: var(--accent-primary);
}

.wtp-row-arrow {
  flex-shrink: 0;
  color: var(--text-muted);
}

.wtp-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
}

.wtp-dot.is-idle {
  background: color-mix(in srgb, var(--text-muted) 45%, transparent);
}

.wtp-dot.is-running {
  background: #10b981;
}

.wtp-dot.is-pending {
  background: #f59e0b;
}
</style>
