<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  FolderOpen,
  FolderPlus,
  MessageCircle,
  Sparkles,
  SquareTerminal,
} from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { ProjectDto } from '@/api'
import CompanionAvatar from '@/components/companion/CompanionAvatar.vue'
import PixelPetSprite from '@/components/composerPet/PixelPetSprite.vue'
import { useWelcomeIntent } from '@/composables/useWelcomeIntent'
import {
  useSessionPartnerBinding,
  type SessionPartnerFormat,
  type SessionPartnerOption,
} from '@/composables/useSessionPartnerBinding'
import { openCompanionPopoutWindow } from '@/composables/useCompanionDrawer'
import { liveProposals, refreshCompanionCenter } from '@/lib/companionStore'
import { useHostAccess } from '@/lib/hostAccess'
import { selectedStorage, selectionKey } from '@/lib/storageScope'
import { computeDropdownPlacement, type DropdownPlacement } from '@/lib/dropdownPlacement'

const props = withDefaults(defineProps<{
  projects?: ProjectDto[]
  selectedProjectId?: string | null
  sessionId?: string | null
}>(), {
  projects: () => [],
  selectedProjectId: null,
  sessionId: null,
})

const emit = defineEmits<{
  'select-project': [id: string | null]
  'create-project': []
}>()

const { t } = useI18n()
const { canAccessBackend } = useHostAccess()
const welcomeIntent = useWelcomeIntent()
const sessionPartner = useSessionPartnerBinding()

const menuOpen = ref(false)
const pillTriggerRef = ref<HTMLButtonElement | null>(null)
const popoverRef = ref<HTMLDivElement | null>(null)
const popoverId = `welcome-intent-menu-${useId()}`
const popoverStyle = ref<DropdownPlacement>({ position: 'fixed', left: '0px', top: '0px' })

const currentPartnerBinding = computed(() =>
  sessionPartner.getBindingForSession(props.sessionId),
)

const activePartnerTab = ref<SessionPartnerFormat>(currentPartnerBinding.value.avatarKind)

watch(
  () => currentPartnerBinding.value.avatarKind,
  (nextKind) => {
    activePartnerTab.value = nextKind
  },
)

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

const visiblePartnerOptions = computed(() =>
  sessionPartner.optionsForFormat(activePartnerTab.value),
)

function isPartnerOptionSelected(option: SessionPartnerOption): boolean {
  const cur = currentPartnerBinding.value
  return cur.avatarKind === option.avatarKind && cur.slug === option.slug
}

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
    activePartnerTab.value = currentPartnerBinding.value.avatarKind
    void sessionPartner.refreshCatalog()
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
    minWidth: 276,
    estimatedHeight: 380,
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

function chooseSessionPartner(option: SessionPartnerOption) {
  sessionPartner.setBindingForSession(props.sessionId, {
    avatarKind: option.avatarKind,
    slug: option.slug,
    name: option.name,
    avatarSrc: option.avatarSrc ?? null,
    entryModelJson: option.entryModelJson ?? null,
  })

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

function onDocumentPointerDown(event: PointerEvent) {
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

function onWindowResize() {
  if (menuOpen.value) positionPopover()
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
  document.addEventListener('keydown', onDocumentKeydown)
  window.addEventListener('resize', onWindowResize)
  void sessionPartner.refreshCatalog()
  if (canAccessBackend.value && welcomeIntent.companions.value.length === 0) {
    void refreshCompanionCenter().catch(() => {})
  }
})

onUnmounted(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  document.removeEventListener('keydown', onDocumentKeydown)
  window.removeEventListener('resize', onWindowResize)
})
</script>

<template>
  <!-- Quiet native Welcome hero above the persistent ComposerBar.
       Left: 18px inline target (Project + Session Partner dual-picker in project mode,
       or Autonomous Companion picker in companion mode).
       Right: original 28x28 borderless toggle exclusively switching Work Session <-> Autonomous Companion. -->
  <div class="welcome-screen welcome-launchpad" data-testid="welcome-launchpad">
    <div class="welcome-content">
      <div class="welcome-title-row">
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
            <CompanionAvatar
              v-if="welcomeIntent.isCompanionMode.value && welcomeIntent.activeCompanion.value"
              :companion="welcomeIntent.activeCompanion.value"
              :size="16"
              class="welcome-target-avatar"
            />
            <span class="welcome-target-pill-label">{{ pillLabel }}</span>
            <ChevronDown
              :size="13"
              class="welcome-target-pill-chevron"
              :class="{ 'is-open': menuOpen }"
              aria-hidden="true"
            />
          </button>
          <span v-if="titleParts[1]" class="welcome-title-phrase">{{ titleParts[1] }}</span>
        </h1>

        <button
          type="button"
          class="welcome-title-action welcome-intent-toggle"
          :class="{ 'is-companion': welcomeIntent.isCompanionMode.value }"
          :title="toggleTooltip"
          :aria-label="toggleTooltip"
          data-testid="welcome-intent-toggle"
          @click="handleToggleIntent"
        >
          <SquareTerminal v-if="welcomeIntent.isCompanionMode.value" :size="15" aria-hidden="true" />
          <MessageCircle v-else :size="15" aria-hidden="true" />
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
        <!-- PROJECT MODE: Single-column two-section picker (1. Project, 2. Session Partner Avatar) -->
        <template v-if="welcomeIntent.isProjectMode.value">
          <div class="wtp-section" data-testid="welcome-section-projects">
            <div class="wtp-section-label">{{ t('welcomeLaunchpad.sectionProjects') }}</div>
            <button
              type="button"
              class="wtp-row"
              :class="{ 'is-active': !selectedProject }"
              data-testid="welcome-pick-free"
              @click="chooseProject(null)"
            >
              <Sparkles :size="14" class="wtp-row-icon" aria-hidden="true" />
              <span class="wtp-row-text">{{ t('workspaceAxis.freeWorkspace') }}</span>
              <Check
                v-if="!selectedProject"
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
                  selectedProject?.id === project.id
                  && (!project.storage_id || project.storage_id === selectedStorage),
              }"
              :data-testid="`welcome-pick-project-${project.id}`"
              @click="chooseProject(selectionKey(project))"
            >
              <FolderOpen :size="14" class="wtp-row-icon" aria-hidden="true" />
              <span class="wtp-row-text">{{ project.name }}</span>
              <Check
                v-if="
                  selectedProject?.id === project.id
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

          <div class="wtp-section" data-testid="welcome-section-partner-avatar">
            <div class="wtp-section-head">
              <span class="wtp-section-label">{{ t('welcomeLaunchpad.sectionSessionPartner') }}</span>
              <span class="wtp-section-current">{{ currentPartnerBinding.name }}</span>
            </div>

            <div class="wtp-format-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                class="wtp-format-tab"
                :class="{ 'is-active': activePartnerTab === 'pet' }"
                :aria-selected="activePartnerTab === 'pet'"
                data-testid="welcome-partner-tab-pet"
                @click="activePartnerTab = 'pet'"
              >
                {{ t('welcomeLaunchpad.formatPet') }}
              </button>
              <button
                type="button"
                role="tab"
                class="wtp-format-tab"
                :class="{ 'is-active': activePartnerTab === 'live2d' }"
                :aria-selected="activePartnerTab === 'live2d'"
                data-testid="welcome-partner-tab-live2d"
                @click="activePartnerTab = 'live2d'"
              >
                {{ t('welcomeLaunchpad.formatLive2d') }}
              </button>
              <button
                type="button"
                role="tab"
                class="wtp-format-tab"
                :class="{ 'is-active': activePartnerTab === 'avatar' }"
                :aria-selected="activePartnerTab === 'avatar'"
                data-testid="welcome-partner-tab-avatar"
                @click="activePartnerTab = 'avatar'"
              >
                {{ t('welcomeLaunchpad.formatAvatar') }}
              </button>
            </div>

            <div class="wtp-partner-list">
              <button
                v-for="option in visiblePartnerOptions"
                :key="option.id"
                type="button"
                class="wtp-row"
                :class="{ 'is-active': isPartnerOptionSelected(option) }"
                :data-testid="`welcome-pick-partner-${option.avatarKind}-${option.slug}`"
                @click="chooseSessionPartner(option)"
              >
                <span class="wtp-partner-thumb" aria-hidden="true">
                  <PixelPetSprite
                    v-if="option.avatarKind === 'pet'"
                    :pet-slug="option.slug"
                    :sprite-url="option.avatarSrc ?? null"
                    :size="18"
                  />
                  <CompanionAvatar
                    v-else-if="option.avatarKind === 'avatar'"
                    :avatar="option.slug"
                    :name="option.name"
                    :size="18"
                    rounded="circle"
                  />
                  <Sparkles v-else :size="13" class="wtp-live2d-icon" />
                </span>
                <span class="wtp-row-text">{{ option.name }}</span>
                <span v-if="option.subtitle" class="wtp-partner-tag">{{ option.subtitle }}</span>
                <Check
                  v-if="isPartnerOptionSelected(option)"
                  :size="13"
                  class="wtp-row-check"
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>
        </template>

        <!-- AUTONOMOUS COMPANION MODE: Pick which Autonomous Companion to chat with or open independent window -->
        <template v-else>
          <div class="wtp-section" data-testid="welcome-section-companions">
            <div class="wtp-section-label">{{ t('welcomeLaunchpad.sectionCompanions') }}</div>

            <template v-if="welcomeIntent.companions.value.length > 0">
              <button
                v-for="bot in welcomeIntent.companions.value"
                :key="bot.id"
                type="button"
                class="wtp-row"
                :class="{
                  'is-active': welcomeIntent.activeCompanion.value?.id === bot.id,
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
                  v-if="welcomeIntent.activeCompanion.value?.id === bot.id"
                  :size="13"
                  class="wtp-row-check"
                  aria-hidden="true"
                />
              </button>
            </template>
            <button
              v-else
              type="button"
              class="wtp-row is-active"
              data-testid="welcome-pick-companion-default"
              @click="chooseCompanion(null)"
            >
              <Sparkles :size="14" class="wtp-row-icon" aria-hidden="true" />
              <span class="wtp-row-text">{{ t('welcomeLaunchpad.companionFallback') }}</span>
              <Check :size="13" class="wtp-row-check" aria-hidden="true" />
            </button>

            <div class="wtp-divider" />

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
        </template>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* Balanced clearance for ComposerPetRail (pixel pet / Live2D / circular avatar badge) */
.welcome-launchpad {
  overflow: visible;
  padding-bottom: 24px;
}

.welcome-launchpad-title {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.28em;
  min-width: 0;
  margin: 0;
  font-size: 18px;
  font-weight: 500;
  line-height: 1.35;
  letter-spacing: -0.015em;
  color: var(--text-primary);
}

.welcome-title-phrase {
  color: var(--text-primary);
}

/* Native inline selectable word: borderless and flat at rest, whisper-soft hover highlight */
.welcome-target-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: min(320px, 60vw);
  padding: 1px 5px 2px;
  margin: 0 -4px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: inherit;
  font-weight: 500;
  letter-spacing: inherit;
  line-height: 1.3;
  vertical-align: baseline;
  cursor: pointer;
  transition:
    background-color 120ms ease,
    color 120ms ease;
}

.welcome-target-pill:hover,
.welcome-target-pill.is-open {
  background: var(--bg-hover, var(--surface-hover));
}

.welcome-target-pill:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-primary) 50%, transparent);
  outline-offset: 2px;
}

.welcome-target-avatar {
  flex-shrink: 0;
  margin-right: 1px;
}

.welcome-target-pill-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-bottom: 1px dashed color-mix(in srgb, var(--text-primary) 28%, transparent);
  padding-bottom: 1px;
  transition: border-color 120ms ease;
}

.welcome-target-pill:hover .welcome-target-pill-label,
.welcome-target-pill.is-open .welcome-target-pill-label {
  border-bottom-color: color-mix(in srgb, var(--text-primary) 55%, transparent);
}

.welcome-target-pill-chevron {
  flex-shrink: 0;
  color: var(--text-muted);
  opacity: 0.72;
  transform: translateY(0.5px);
  transition: transform 150ms ease, color 120ms ease, opacity 120ms ease;
}

.welcome-target-pill:hover .welcome-target-pill-chevron,
.welcome-target-pill.is-open .welcome-target-pill-chevron {
  opacity: 1;
  color: var(--text-secondary);
}

.welcome-target-pill-chevron.is-open {
  transform: translateY(0.5px) rotate(180deg);
}

/* Original Tinadec right-edge ghost icon button: borderless 28x28 */
.welcome-intent-toggle {
  border: 0;
  padding: 0;
  flex-shrink: 0;
}

.welcome-intent-toggle.is-companion {
  color: var(--text-primary);
}
</style>

<style>
.welcome-target-popover {
  z-index: 120;
  width: 276px;
  max-height: min(410px, calc(100vh - 40px));
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  border-radius: 11px;
  border: 1px solid var(--border-default, var(--border-muted));
  background: var(--surface-raised);
  color: var(--text-primary);
  box-shadow: var(--shadow-panel, 0 12px 30px rgba(0, 0, 0, 0.14));
  backdrop-filter: var(--material-filter-raised, blur(16px));
  -webkit-backdrop-filter: var(--material-filter-raised, blur(16px));
}

.wtp-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.wtp-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.wtp-section-label {
  padding: 4px 8px 3px;
  font-size: 10.5px;
  font-weight: 500;
  letter-spacing: 0.02em;
  color: var(--text-muted);
}

.wtp-section-current {
  padding: 4px 8px 3px;
  font-size: 10.5px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wtp-divider {
  height: 1px;
  margin: 6px 6px;
  background: var(--border-subtle, var(--border-muted));
}

.wtp-format-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 2px;
  padding: 2px;
  margin: 2px 4px 4px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface-muted, var(--surface-section)) 76%, transparent);
  border: 1px solid var(--border-subtle, var(--border-muted));
}

.wtp-format-tab {
  height: 24px;
  padding: 0 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}

.wtp-format-tab:hover:not(.is-active) {
  color: var(--text-primary);
}

.wtp-format-tab.is-active {
  background: var(--surface-raised);
  color: var(--text-primary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.wtp-partner-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.wtp-partner-thumb {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
}

.wtp-live2d-icon {
  color: var(--text-secondary);
}

.wtp-partner-tag {
  font-size: 10.5px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.wtp-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 450;
  text-align: left;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}

.wtp-row:hover {
  background: var(--surface-hover);
}

.wtp-row.is-active {
  background: var(--surface-selected);
  font-weight: 500;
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
  color: var(--text-primary);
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
