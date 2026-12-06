import { computed, ref, toValue, watch, type ComputedRef, type MaybeRefOrGetter } from 'vue'
import type { CompanionMessage } from '@/lib/companionApi'

export type CompanionChatLayout = 'bubble' | 'compact'

/** Consecutive messages from the same sender within 5 minutes group together in compact mode. */
export const COMPACT_GROUP_WINDOW_MS = 300_000

const STORAGE_KEY_PREFIX = 'tinadec:companion-chat-layout:'

export interface CompanionMessageGroupingContext {
  hasTopicSummary?: boolean
  hasTopicTitle?: boolean
  hasWorkSessions?: boolean
}

export function isCompanionChatLayout(value: unknown): value is CompanionChatLayout {
  return value === 'bubble' || value === 'compact'
}

/**
 * Default chat layout per conversation kind:
 * - DM (`private`) defaults to IM bubble style (`bubble`).
 * - Group (`group`) defaults to Discord/Workbench style (`compact`).
 */
export function defaultCompanionChatLayout(kind: string | null | undefined): CompanionChatLayout {
  return kind === 'group' ? 'compact' : 'bubble'
}

export function companionChatLayoutStorageKey(scopeId: string): string {
  return `${STORAGE_KEY_PREFIX}${scopeId}`
}

function readPersistedLayout(scopeId: string): CompanionChatLayout | null {
  if (!scopeId || typeof window === 'undefined' || !window.localStorage) return null
  try {
    const raw = window.localStorage.getItem(companionChatLayoutStorageKey(scopeId))
    return isCompanionChatLayout(raw) ? raw : null
  } catch {
    return null
  }
}

function writePersistedLayout(scopeId: string, layout: CompanionChatLayout): void {
  if (!scopeId || typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(companionChatLayoutStorageKey(scopeId), layout)
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function removePersistedLayout(scopeId: string): void {
  if (!scopeId || typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.removeItem(companionChatLayoutStorageKey(scopeId))
  } catch {
    // Ignore storage errors.
  }
}

/** Shared reactive map so header toggles, message stream, and topic panel stay in sync. */
const layoutOverrides = ref<Record<string, CompanionChatLayout>>({})
const hydratedScopes = new Set<string>()

function hydrateScope(scopeId: string | null | undefined): void {
  if (!scopeId || hydratedScopes.has(scopeId)) return
  hydratedScopes.add(scopeId)
  const persisted = readPersistedLayout(scopeId)
  if (persisted) {
    layoutOverrides.value = {
      ...layoutOverrides.value,
      [scopeId]: persisted,
    }
  }
}

export function resetCompanionChatLayoutCache(): void {
  layoutOverrides.value = {}
  hydratedScopes.clear()
}

export interface UseCompanionChatLayoutReturn {
  scopeId: ComputedRef<string>
  defaultLayout: ComputedRef<CompanionChatLayout>
  layout: ComputedRef<CompanionChatLayout>
  isBubble: ComputedRef<boolean>
  isCompact: ComputedRef<boolean>
  hasOverride: ComputedRef<boolean>
  setLayout: (next: CompanionChatLayout) => void
  toggleLayout: () => CompanionChatLayout
  resetLayout: () => void
}

/**
 * Per-conversation dual chat layout preference (`bubble` vs `compact`).
 *
 * - DM (`private`) defaults to `bubble` (QQ/Feishu IM style).
 * - Group (`group`) defaults to `compact` (Discord/Workbench style).
 * - User can toggle independently per DM or group; overrides persist in `localStorage`.
 * - Invalid/corrupted persisted values safely fall back to the conversation kind default.
 */
export function useCompanionChatLayout(
  scopeIdSource: MaybeRefOrGetter<string | null | undefined>,
  conversationKindSource?: MaybeRefOrGetter<string | null | undefined>,
): UseCompanionChatLayoutReturn {
  const scopeId = computed(() => (toValue(scopeIdSource) ?? '').trim())
  const defaultLayout = computed<CompanionChatLayout>(() =>
    defaultCompanionChatLayout(toValue(conversationKindSource)),
  )

  watch(
    scopeId,
    (id) => {
      if (id) hydrateScope(id)
    },
    { immediate: true },
  )

  const layout = computed<CompanionChatLayout>(() => {
    const id = scopeId.value
    if (id && isCompanionChatLayout(layoutOverrides.value[id])) {
      return layoutOverrides.value[id]!
    }
    return defaultLayout.value
  })

  const isBubble = computed(() => layout.value === 'bubble')
  const isCompact = computed(() => layout.value === 'compact')
  const hasOverride = computed(() => Boolean(scopeId.value && layoutOverrides.value[scopeId.value]))

  function setLayout(next: CompanionChatLayout): void {
    const id = scopeId.value
    if (!id || !isCompanionChatLayout(next)) return
    hydratedScopes.add(id)
    layoutOverrides.value = {
      ...layoutOverrides.value,
      [id]: next,
    }
    writePersistedLayout(id, next)
  }

  function toggleLayout(): CompanionChatLayout {
    const next: CompanionChatLayout = layout.value === 'bubble' ? 'compact' : 'bubble'
    setLayout(next)
    return next
  }

  function resetLayout(): void {
    const id = scopeId.value
    if (!id) return
    const next = { ...layoutOverrides.value }
    delete next[id]
    layoutOverrides.value = next
    removePersistedLayout(id)
  }

  return {
    scopeId,
    defaultLayout,
    layout,
    isBubble,
    isCompact,
    hasOverride,
    setLayout,
    toggleLayout,
    resetLayout,
  }
}

function messageSenderKey(msg: CompanionMessage): string | null {
  if (msg.author_kind === 'system') return null
  if (msg.author_kind === 'companion') {
    const id = typeof msg.author_companion_id === 'string' ? msg.author_companion_id.trim() : ''
    if (id) return `companion:${id}`
    const name = typeof msg.author_name === 'string' ? msg.author_name.trim() : ''
    return name ? `companion_name:${name}` : null
  }
  const extra = msg as Record<string, unknown>
  const explicitUserId = typeof extra.author_id === 'string' && extra.author_id.trim()
    ? extra.author_id.trim()
    : typeof extra.sender_id === 'string' && extra.sender_id.trim()
      ? extra.sender_id.trim()
      : null
  return explicitUserId ? `user:${explicitUserId}` : 'user:self'
}

function parseTimestampMs(iso: string | null | undefined): number | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

/**
 * Determines whether `curr` should visually fold into `prev` in `compact` (Discord/Workbench) mode.
 *
 * Rules (aligned with TinadecDenv MainStage / f33_chat_style_switcher):
 * - Only groups when `layout === 'compact'`.
 * - System notices, topic roots, or messages with work-session cards never merge.
 * - Sender identity (`author_kind` + `author_companion_id` / user id) must match strictly
 *   (two bots with identical display names but different IDs never merge).
 * - Time delta must satisfy `0 <= curr - prev <= 300_000` (5 minutes inclusive).
 */
export function canGroupCompanionMessages(
  prev: CompanionMessage | null | undefined,
  curr: CompanionMessage,
  layout: CompanionChatLayout,
  prevCtx?: CompanionMessageGroupingContext,
  currCtx?: CompanionMessageGroupingContext,
): boolean {
  if (layout !== 'compact' || !prev) return false
  if (prev.author_kind === 'system' || curr.author_kind === 'system') return false
  if (prevCtx?.hasTopicSummary || prevCtx?.hasTopicTitle || prevCtx?.hasWorkSessions) return false
  if (currCtx?.hasTopicSummary || currCtx?.hasTopicTitle || currCtx?.hasWorkSessions) return false

  const prevSender = messageSenderKey(prev)
  const currSender = messageSenderKey(curr)
  if (!prevSender || !currSender || prevSender !== currSender) return false

  const prevMs = parseTimestampMs(prev.created_at)
  const currMs = parseTimestampMs(curr.created_at)
  if (prevMs === null || currMs === null) return false

  const delta = currMs - prevMs
  return delta >= 0 && delta <= COMPACT_GROUP_WINDOW_MS
}

export function messageAlignment(
  msg: CompanionMessage,
  layout: CompanionChatLayout,
): 'start' | 'end' | 'center' {
  if (msg.author_kind === 'system') return 'center'
  if (layout === 'bubble' && msg.author_kind === 'user') return 'end'
  return 'start'
}
