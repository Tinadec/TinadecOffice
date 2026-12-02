<script setup lang="ts">
// BrowserTabBar — the browser-style tab chrome of the feature panel (the UIE
// right-column stack). The UIE tab bar provides:
//   - a pinned Home tab (homePicker card),
//   - one tab per open feature card, with hover-revealed detach/close icons,
//   - dashed detached-window indicator tabs that focus the floating window,
//   - a `+` add tab that opens a dropdown menu listing every openable page
//     (like a browser's new-tab menu) instead of jumping straight Home,
//   - a collapse button,
//   - Chrome-style drag-to-detach (tab tearing) with Electron cursor polling.
//
// Shared styles come from apps/desktop/src/styles.css (.browser-tab-*).
import { Transition, computed, nextTick, onMounted, onUnmounted, ref, watch, type FunctionalComponent, type TransitionProps } from 'vue'

const MotionTransition: FunctionalComponent<TransitionProps> = (props, ctx) => Transition(props, ctx)
import {
  PanelsTopLeft,
  ExternalLink,
  Home as HomeIcon,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Plus,
  X,
  type LucideIcon,
} from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useCardTitle } from './cardTitle'
import { TooltipContent, TooltipPortal, TooltipProvider, TooltipRoot, TooltipTrigger } from 'reka-ui'
import { useDetachedTabs } from '@/composables/useDetachedTabs'
import { useDockDrag, type DockDropTarget } from '@/composables/useDockDrag'
import { recordPerfMark } from '@/lib/perfFreezeProbe'
import { catalogEntriesForPage } from './cards/home/featureCatalog'
import type { PersistedCardInstance, UiePageId, UieSlotId } from '../engine/types'

const { t, te } = useI18n()
const cardTitle = useCardTitle()
const collapseLabel = computed(() => t('context.collapsePanel', t('app.collapse')))

const props = defineProps<{
  /** Card instances in the stack, including the pinned homePicker. */
  instances: PersistedCardInstance[]
  activeTabId: string | null
  /** DescriptorId (or detached-window type) -> icon for per-tab icons. */
  iconFor: (descriptorId: string) => LucideIcon
  /** The pinned home card instance (tab 0). */
  homeInstance: PersistedCardInstance | null
  /** Owning column slot (drag source for dock splits). */
  slotId?: UieSlotId
  /** Dock pane id (drag source origin; main pane id on the feature panel). */
  paneId?: string
  /** Show the "restore single panel" button (dock has >1 panes). */
  canRestore?: boolean
  /** Page whose catalog entries the "+" menu lists (defaults to Home). */
  pageId?: UiePageId
  /** True when the Home right feature panel is expanded across the chat column. */
  maximized?: boolean
}>()

const emit = defineEmits<{
  home: []
  activate: [instanceId: string]
  close: [instanceId: string]
  detach: [instanceId: string]
  collapse: []
  'focus-detached': [windowId: number]
  /** Open a feature page from the "+" new-tab menu. */
  'open-panel': [descriptorId: string]
  /** A dock drop was committed by the shared drag state. */
  'dock-drop': [target: DockDropTarget, tabId: string]
  /** Restore the whole dock back to a single panel. */
  'restore-dock': []
  /** Toggle in-app maximize / restore of the Home feature panel. */
  'toggle-maximize': []
}>()

const showMaximizeAction = computed(
  () => (props.pageId ?? 'home') === 'home' && (!props.slotId || props.slotId === 'right'),
)
const maximizeLabel = computed(() =>
  props.maximized
    ? (te('context.restorePanel') ? String(t('context.restorePanel')) : '还原三栏布局')
    : (te('context.maximizePanel') ? String(t('context.maximizePanel')) : '最大化面板'),
)

function onTabBarDblClick(event: MouseEvent) {
  if (!showMaximizeAction.value) return
  const target = event.target as HTMLElement | null
  if (!target) return
  if (target.closest('button, a, input, [role="menuitem"]')) return
  emit('toggle-maximize')
}

const detached = useDetachedTabs()
const dockDrag = useDockDrag()

const featureInstances = computed(() =>
  props.instances.filter((i) => i.id !== props.homeInstance?.id),
)
const detachedTabs = computed(() => detached.detachedTabs.value)
// The "+" menu offers what the current page can host, not every feature page:
// companion cards belong to the companion center and must not appear on Home.
const menuFeatures = computed(() => catalogEntriesForPage(props.pageId ?? 'home'))

// ---- Scrollable tab strip: wheel scrolling, active-tab reveal, glass-safe fade ----
const tabStripRef = ref<HTMLElement | null>(null)
const canScrollLeft = ref(false)
const canScrollRight = ref(false)
const OVERFLOW_EPSILON = 1
let stripResizeObserver: ResizeObserver | null = null

function updateOverflowState() {
  const el = tabStripRef.value
  if (!el) {
    canScrollLeft.value = false
    canScrollRight.value = false
    return
  }
  const maxScroll = el.scrollWidth - el.clientWidth
  if (maxScroll <= OVERFLOW_EPSILON) {
    canScrollLeft.value = false
    canScrollRight.value = false
    return
  }
  canScrollLeft.value = el.scrollLeft > OVERFLOW_EPSILON
  canScrollRight.value = el.scrollLeft < maxScroll - OVERFLOW_EPSILON
}

function onStripWheel(event: WheelEvent) {
  const el = tabStripRef.value
  if (!el) return
  if (el.scrollWidth <= el.clientWidth) return

  const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1
  const rawDelta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  if (rawDelta === 0) return

  const delta = rawDelta * scale
  const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth)
  const prev = el.scrollLeft
  const next = Math.min(maxScroll, Math.max(0, prev + delta))

  if (next !== prev || event.deltaY !== 0) {
    event.preventDefault()
  }
  if (next !== prev) {
    el.scrollLeft = next
    updateOverflowState()
  }
}

let pendingRevealAfterExpand = false

function onStripTransitionEnd(event: TransitionEvent) {
  if (event.propertyName !== 'max-width') return
  const target = event.target as HTMLElement | null
  if (!target?.classList.contains('browser-tab')) return
  recordPerfMark('tab:transition-end', target.getAttribute('title') ?? undefined)
  updateOverflowState()
  if (pendingRevealAfterExpand && target.classList.contains('active')) {
    pendingRevealAfterExpand = false
    ensureTabHorizontallyVisible(target)
  }
}

function ensureTabHorizontallyVisible(tabEl: HTMLElement) {
  const strip = tabStripRef.value
  if (!strip) return
  const stripRect = strip.getBoundingClientRect()
  const tabRect = tabEl.getBoundingClientRect()
  if (tabRect.left < stripRect.left) {
    strip.scrollLeft -= stripRect.left - tabRect.left
  } else if (tabRect.right > stripRect.right) {
    strip.scrollLeft += tabRect.right - stripRect.right
  }
  updateOverflowState()
}

function scrollActiveTabIntoView() {
  const el = tabStripRef.value
  if (!el) return
  const activeEl = el.querySelector<HTMLElement>('.browser-tab.active')
  if (!activeEl || typeof activeEl.scrollIntoView !== 'function') return
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  activeEl.scrollIntoView({
    inline: 'nearest',
    block: 'nearest',
    behavior: reducedMotion ? 'auto' : 'smooth',
  })
}

watch(
  () => props.activeTabId,
  (nextId) => {
    recordPerfMark('tab:active-changed', nextId ?? 'null')
    pendingRevealAfterExpand = true
    void nextTick(() => {
      scrollActiveTabIntoView()
      updateOverflowState()
    })
  },
)

watch(
  [() => featureInstances.value.length, () => detachedTabs.value.length],
  () => {
    void nextTick(() => {
      updateOverflowState()
    })
  },
)

// ---- "+" new-tab dropdown menu ----
const menuOpen = ref(false)
const addButtonRef = ref<HTMLElement | null>(null)
const menuStyle = ref<Record<string, string>>({})

function toggleMenu() {
  if (menuOpen.value) {
    closeMenu()
  } else {
    openMenu()
  }
}

function openMenu() {
  menuOpen.value = true
  // Measure after the DOM slot for the menu has flushed so getBoundingClientRect
  // is not recomputed against a stale layout; the fixed position is computed
  // from the trigger button's viewport rect and never needs to be static.
  void nextTick(() => {
    const rect = addButtonRef.value?.getBoundingClientRect()
    if (!rect) return
    menuStyle.value = {
      top: `${rect.bottom + 6}px`,
      right: `${Math.max(4, window.innerWidth - rect.right)}px`,
    }
  })
}

function closeMenu() {
  menuOpen.value = false
}

function onSelect(descriptorId: string) {
  closeMenu()
  emit('open-panel', descriptorId)
}

function onDocPointerDown(event: MouseEvent) {
  if (!menuOpen.value) return
  const target = event.target as HTMLElement
  if (target.closest('.browser-tab-add') || target.closest('.feature-panel-menu')) return
  closeMenu()
}

function onDocKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') closeMenu()
}

function onDocResize() {
  closeMenu()
  updateOverflowState()
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocPointerDown)
  document.addEventListener('keydown', onDocKeydown)
  window.addEventListener('resize', onDocResize)
  if (typeof ResizeObserver !== 'undefined' && tabStripRef.value) {
    stripResizeObserver = new ResizeObserver(() => {
      updateOverflowState()
    })
    stripResizeObserver.observe(tabStripRef.value)
  }
  void nextTick(() => {
    updateOverflowState()
  })
})

// ---- Drag-to-split / drag-to-detach (shared dock drag state) ----
// The shared useDockDrag owns the 30px threshold, in-window drop target
// computation, and the Electron cursor polling that detaches a floating window
// when the cursor leaves the main window. The tab bar only seeds the drag and
// forwards the outcome (detach → floating window; dock drop → split/merge).
function onTabMouseDown(event: MouseEvent, instance: PersistedCardInstance) {
  // Prevent Chromium middle-click autoscroll inside the horizontally scrollable
  // tab strip so auxclick fires reliably and subsequent clicks aren't swallowed.
  if (event.button === 1) {
    event.preventDefault()
    return
  }
  // Only closable (non-pinned) cards can be torn out.
  if (instance.id === props.homeInstance?.id) return
  if (event.button !== 0) return
  // Don't start drag tracking when clicking the close/detach buttons.
  const target = event.target as HTMLElement
  if (target.closest('.browser-tab-close') || target.closest('.browser-tab-detach')) return

  dockDrag.startDrag(
    instance,
    {
      slotId: props.slotId ?? 'right',
      sourcePaneId: props.paneId ?? null,
      onDetach: (tabId) => emit('detach', tabId),
      onEnd: (target_, tabId) => {
        if (target_) emit('dock-drop', target_, tabId)
      },
    },
    { x: event.clientX, y: event.clientY },
  )
}

/** Right-click context menu on tabs for detach option. */
function onTabContextMenu(event: MouseEvent, instance: PersistedCardInstance) {
  event.preventDefault()
  event.stopPropagation()
  if (instance.id === props.homeInstance?.id) return
  emit('detach', instance.id)
}

function onTabClick(event: MouseEvent, instanceId: string) {
  // Suppress activation when the drag threshold was crossed (click follows drag).
  if (dockDrag.isDraggingTab(instanceId)) return
  recordPerfMark('tab:click', instanceId)
  emit('activate', instanceId)
}

/**
 * Close a feature tab with the conventional middle-click gesture.
 *
 * `auxclick` is used instead of `mousedown` so a middle button press never
 * starts the left-button drag-to-detach path.  Home is pinned and therefore
 * remains immune to both the close button and this gesture.  Preventing the
 * browser's default middle-button action also avoids autoscroll in the tab
 * strip while leaving right-click's detach context action untouched.
 */
function onTabAuxClick(event: MouseEvent, instance: PersistedCardInstance) {
  if (event.button !== 1) return
  event.preventDefault()
  event.stopPropagation()
  if (instance.id === props.homeInstance?.id) return
  emit('close', instance.id)
}

function onHomeMouseDown(event: MouseEvent) {
  if (event.button === 1) {
    event.preventDefault()
  }
}

/** Pinned Home is never closable, but still consumes middle-click autoscroll. */
function onHomeAuxClick(event: MouseEvent) {
  if (event.button !== 1) return
  event.preventDefault()
  event.stopPropagation()
}

onUnmounted(() => {
  document.removeEventListener('pointerdown', onDocPointerDown)
  document.removeEventListener('keydown', onDocKeydown)
  window.removeEventListener('resize', onDocResize)
  stripResizeObserver?.disconnect()
  stripResizeObserver = null
  dockDrag.cancel()
})
</script>

<template>
  <div class="browser-tab-bar uie-stack-tabbar" @dblclick="onTabBarDblClick">
    <!-- Scrollable tab strip: pinned Home, open feature tabs, and detached indicators -->
    <div
      ref="tabStripRef"
      class="browser-tab-strip"
      :class="{
        'has-overflow-left': canScrollLeft,
        'has-overflow-right': canScrollRight,
      }"
      @scroll.passive="updateOverflowState"
      @transitionend="onStripTransitionEnd"
      @wheel="onStripWheel"
    >
      <!-- Pinned Home tab -->
      <button
        type="button"
        class="browser-tab browser-tab-home"
        :class="{ active: activeTabId === homeInstance?.id }"
        :title="t('context.homeTitle')"
        @click="emit('home')"
        @mousedown="onHomeMouseDown"
        @auxclick="onHomeAuxClick"
      >
        <HomeIcon :size="14" class="browser-tab-icon" />
        <span class="browser-tab-label">{{ t('context.homeTabLabel') }}</span>
      </button>

      <!-- Open feature tabs -->
      <button
        v-for="inst in featureInstances"
        :key="inst.id"
        type="button"
        class="browser-tab"
        :class="{ active: activeTabId === inst.id, 'tab-dragging': dockDrag.isDraggingTab(inst.id) }"
        :title="cardTitle(inst)"
        @click="onTabClick($event, inst.id)"
        @mousedown="onTabMouseDown($event, inst)"
        @auxclick="onTabAuxClick($event, inst)"
        @contextmenu="onTabContextMenu($event, inst)"
      >
        <component :is="iconFor(inst.descriptorId)" :size="14" class="browser-tab-icon" />
        <span class="browser-tab-label">{{ cardTitle(inst) }}</span>
        <span
          class="browser-tab-detach"
          :title="t('context.detachTab')"
          @click.stop="emit('detach', inst.id)"
        >
          <ExternalLink :size="11" />
        </span>
        <span
          class="browser-tab-close"
          :title="t('app.close')"
          @click.stop="emit('close', inst.id)"
        >
          <X :size="11" />
        </span>
      </button>

      <!-- Detached window indicators (click to focus the floating window) -->
      <button
        v-for="dt in detachedTabs"
        :key="dt.tabId"
        type="button"
        class="browser-tab browser-tab-detached"
        :title="t('context.detachedTabHint', { title: cardTitle({ descriptorId: dt.type, title: dt.title }) })"
        @click="emit('focus-detached', dt.windowId)"
      >
        <component :is="iconFor(dt.type)" :size="14" class="browser-tab-icon" />
        <span class="browser-tab-label">{{ cardTitle({ descriptorId: dt.type, title: dt.title }) }}</span>
        <ExternalLink :size="10" class="browser-tab-detached-icon" />
      </button>
    </div>

    <!-- Pinned right-side actions: never scrolled or squeezed out regardless of tab count -->
    <div class="browser-tab-actions">
      <!-- Add tab: opens the new-tab dropdown (no longer goes straight Home) -->
      <button
        ref="addButtonRef"
        type="button"
        class="browser-tab-add"
        :class="{ active: menuOpen }"
        :title="t('context.homeNewTab')"
        :aria-label="t('context.homeNewTab')"
        :aria-haspopup="'menu'"
        :aria-expanded="menuOpen"
        @click="toggleMenu"
      >
        <Plus :size="14" />
      </button>

      <!-- Restore single panel (dock has more than one pane) -->
      <TooltipProvider :delay-duration="300">
        <TooltipRoot v-if="canRestore">
          <TooltipTrigger as-child>
            <button
              type="button"
              class="browser-tab-collapse"
              :aria-label="t('context.restoreDock')"
              @click="emit('restore-dock')"
            >
              <PanelsTopLeft :size="16" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipPortal>
            <TooltipContent side="bottom" align="end" :side-offset="6" class="uie-action-tooltip">
              {{ t('context.restoreDock') }}
            </TooltipContent>
          </TooltipPortal>
        </TooltipRoot>

        <!-- In-app maximize / restore of the Home feature panel (3-col <-> 2-col). -->
        <TooltipRoot v-if="showMaximizeAction">
          <TooltipTrigger as-child>
            <button
              type="button"
              class="browser-tab-collapse browser-tab-maximize"
              :class="{ active: maximized }"
              data-testid="feature-panel-maximize-btn"
              :aria-label="maximizeLabel"
              :aria-pressed="Boolean(maximized)"
              @click="emit('toggle-maximize')"
            >
              <Minimize2 v-if="maximized" :size="15" aria-hidden="true" />
              <Maximize2 v-else :size="15" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipPortal>
            <TooltipContent side="bottom" align="end" :side-offset="6" class="uie-action-tooltip">
              {{ maximizeLabel }}
            </TooltipContent>
          </TooltipPortal>
        </TooltipRoot>

        <!-- Collapse preserves every pane and tab in the column. -->
        <TooltipRoot>
          <TooltipTrigger as-child>
            <button
              type="button"
              class="browser-tab-collapse"
              :aria-label="collapseLabel"
              @click="emit('collapse')"
            >
              <PanelRightClose :size="16" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipPortal>
            <TooltipContent side="bottom" align="end" :side-offset="6" class="uie-action-tooltip">
              {{ collapseLabel }}
            </TooltipContent>
          </TooltipPortal>
        </TooltipRoot>
      </TooltipProvider>
    </div>

    <!-- New-tab dropdown: teleported to body so the panel's overflow clipping
         never cuts it off; position:fixed right-aligned to the + button.
         Compact list — each item is [small monochrome icon] + [title] only. -->
    <Teleport to="body">
      <MotionTransition name="ui-pop">
        <div
          v-if="menuOpen"
          class="feature-panel-menu"
          role="menu"
          :style="menuStyle"
        >
          <button
            v-for="feature in menuFeatures"
            :key="feature.descriptorId"
            type="button"
            class="feature-panel-menu-item"
            role="menuitem"
            @click="onSelect(feature.descriptorId)"
          >
            <component :is="feature.icon" :size="14" class="feature-panel-menu-icon" />
            <span class="feature-panel-menu-title">{{ t(feature.titleKey) }}</span>
          </button>
        </div>
      </MotionTransition>
    </Teleport>
  </div>
</template>

<style scoped>
/* Base layout & responsive label folding come from .browser-tab-* in styles.css;
   scoped rules refine monochrome pill contrast and action icon micro-motion. */
.uie-stack-tabbar {
  flex-shrink: 0;
}

.browser-tab {
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  transition:
    max-width var(--duration-pop, 180ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    padding var(--duration-pop, 180ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    gap var(--duration-pop, 180ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    border-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    box-shadow var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}

.browser-tab:hover {
  background: var(--surface-hover);
  border-color: var(--border-muted);
  color: var(--text-primary);
}

.browser-tab.active {
  color: var(--text-primary);
  background: var(--surface-raised);
  border-color: var(--border-default, var(--border-muted));
  box-shadow: var(--shadow-card-subtle, 0 1px 2px rgba(0, 0, 0, 0.08));
}

.browser-tab-close,
.browser-tab-detach {
  opacity: 0;
  transform: scale(0.88);
  transition:
    width var(--duration-panel, 240ms) var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1)),
    margin-left var(--duration-panel, 240ms) var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1)),
    opacity var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    transform var(--duration-tap, 120ms) var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1)),
    background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}

.browser-tab.active .browser-tab-close {
  opacity: 0.65;
  transform: scale(1);
}

.browser-tab:hover .browser-tab-close,
.browser-tab:focus-within .browser-tab-close,
.browser-tab:hover .browser-tab-detach,
.browser-tab:focus-within .browser-tab-detach {
  opacity: 0.8;
  transform: scale(1);
}

.browser-tab-close:hover,
.browser-tab-detach:hover {
  opacity: 1;
  background: var(--surface-button-hover, var(--surface-hover));
  color: var(--text-primary);
}

.browser-tab-close:active,
.browser-tab-detach:active {
  transform: scale(0.92);
}

.browser-tab-add,
.browser-tab-collapse {
  transition:
    transform var(--duration-tap, 120ms) var(--ease-spring-soft, cubic-bezier(0.16, 1, 0.3, 1)),
    background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}

.browser-tab-add:active,
.browser-tab-collapse:active {
  transform: scale(0.94);
}

/* Pack action buttons inside .browser-tab-actions flush together while keeping
   standalone .browser-tab-collapse compatibility in other tab bars. */
.browser-tab-actions .browser-tab-collapse,
.browser-tab-collapse + .browser-tab-collapse {
  margin-left: 0;
}

.browser-tab-maximize.active {
  color: var(--text-primary);
  background: var(--surface-hover);
}

/* Highlight the + button while its menu is open. */
.browser-tab-add.active {
  color: var(--text-primary);
  background: var(--surface-hover);
}

/* New-tab dropdown menu — compact, styled with the shared surface tokens so
   it matches the panel material (opaque/translucent/blur). Teleported to body,
   so these scoped rules still apply (the element keeps its data-v scoping
   attribute). */
.feature-panel-menu {
  position: fixed;
  z-index: 200;
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 164px;
  max-width: 224px;
  padding: 4px;
  background: var(--surface-raised);
  border: 1px solid var(--border-default, var(--border-card));
  border-radius: 10px;
  box-shadow: var(--shadow-panel);
  transform-origin: top right;
}

.feature-panel-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  text-align: left;
  background: transparent;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  transition:
    background-color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1)),
    color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}

.feature-panel-menu-item:hover {
  background: var(--surface-hover);
}

/* Single-color small icon matching the tab bar: inherits the muted text color,
   no background tile. */
.feature-panel-menu-icon {
  flex-shrink: 0;
  color: var(--text-secondary);
  transition: color var(--duration-tap, 120ms) var(--ease-snappy, cubic-bezier(0.2, 0, 0, 1));
}

.feature-panel-menu-item:hover .feature-panel-menu-icon {
  color: var(--text-primary);
}

.feature-panel-menu-title {
  min-width: 0;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

@media (prefers-reduced-motion: reduce) {
  .browser-tab,
  .browser-tab-close,
  .browser-tab-detach,
  .browser-tab-add,
  .browser-tab-collapse,
  .feature-panel-menu-item,
  .feature-panel-menu-icon {
    transition: none;
  }
  .browser-tab-close,
  .browser-tab-detach,
  .browser-tab-add:active,
  .browser-tab-collapse:active {
    transform: none;
  }
}

:global([data-reduced-motion='true']) .browser-tab,
:global([data-reduced-motion='true']) .browser-tab-close,
:global([data-reduced-motion='true']) .browser-tab-detach,
:global([data-reduced-motion='true']) .browser-tab-add,
:global([data-reduced-motion='true']) .browser-tab-collapse,
:global([data-reduced-motion='true']) .feature-panel-menu-item,
:global([data-reduced-motion='true']) .feature-panel-menu-icon {
  transition: none;
}

:global([data-reduced-motion='true']) .browser-tab-close,
:global([data-reduced-motion='true']) .browser-tab-detach,
:global([data-reduced-motion='true']) .browser-tab-add:active,
:global([data-reduced-motion='true']) .browser-tab-collapse:active {
  transform: none;
}
</style>
