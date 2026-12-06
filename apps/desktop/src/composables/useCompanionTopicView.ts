import { computed, ref, type ComputedRef, type Ref } from 'vue'
import type { CompanionMessage } from '@/lib/companionApi'
import type { CompanionTopicMessage, CompanionTopicSummaryDto } from '@/lib/companionTopicApi'
import type { CompanionMentionCandidate } from '@/components/companion/companionMentions'

export type CompanionTopicViewMode = 'closed' | 'drawer' | 'focus'

export interface CompanionTopicParticipant {
  kind: 'user' | 'companion'
  companionId?: string | null
  name: string
  avatar?: string | null
}

export interface CompanionTopicSummaryView {
  topicId: string
  parentConversationId?: string | null
  rootMessageId: string
  title: string | null
  replyCount: number
  participants: CompanionTopicParticipant[]
  lastReplyPreview: string | null
  lastReplyAt: string | null
}

export interface ActiveCompanionTopic {
  topicId: string
  parentConversationId: string
  parentConversationKind?: 'private' | 'group'
  rootMessageId: string
  title: string | null
  rootMessage?: CompanionMessage | null
  mentionCandidates?: readonly CompanionMentionCandidate[]
}

const activeTopic: Ref<ActiveCompanionTopic | null> = ref(null)
const topicViewMode: Ref<CompanionTopicViewMode> = ref('closed')
const lastTopicSummaryEvent: Ref<{ seq: number; summary: CompanionTopicSummaryDto } | null> = ref(null)
const lastMirroredMessageEvent: Ref<{ seq: number; message: CompanionTopicMessage } | null> = ref(null)
let eventSeq = 0

export function openCompanionTopicDrawer(topic: ActiveCompanionTopic): void {
  activeTopic.value = { ...topic }
  topicViewMode.value = 'drawer'
}

export function openCompanionTopicFocus(topic: ActiveCompanionTopic): void {
  activeTopic.value = { ...topic }
  topicViewMode.value = 'focus'
}

export function expandCompanionTopicToFocus(): void {
  if (!activeTopic.value) return
  topicViewMode.value = 'focus'
}

export function dockCompanionTopicToRight(): void {
  if (!activeTopic.value) return
  topicViewMode.value = 'drawer'
}

export function closeCompanionTopic(): void {
  activeTopic.value = null
  topicViewMode.value = 'closed'
}

export function updateActiveCompanionTopic(patch: Partial<ActiveCompanionTopic>): void {
  if (!activeTopic.value) return
  activeTopic.value = {
    ...activeTopic.value,
    ...patch,
  }
}

export function emitCompanionTopicSummaryUpdate(summary: CompanionTopicSummaryDto): void {
  if (activeTopic.value && activeTopic.value.topicId === summary.topic_id) {
    activeTopic.value = {
      ...activeTopic.value,
      title: summary.topic_title ?? activeTopic.value.title,
    }
  }
  lastTopicSummaryEvent.value = { seq: ++eventSeq, summary }
}

export function emitCompanionMirroredMessage(message: CompanionTopicMessage): void {
  lastMirroredMessageEvent.value = { seq: ++eventSeq, message }
}

export function resetCompanionTopicView(): void {
  activeTopic.value = null
  topicViewMode.value = 'closed'
  lastTopicSummaryEvent.value = null
  lastMirroredMessageEvent.value = null
  eventSeq = 0
}

export interface UseCompanionTopicViewReturn {
  activeTopic: Ref<ActiveCompanionTopic | null>
  viewMode: Ref<CompanionTopicViewMode>
  isOpen: ComputedRef<boolean>
  isDrawerOpen: ComputedRef<boolean>
  isFocusOpen: ComputedRef<boolean>
  lastTopicSummaryEvent: Ref<{ seq: number; summary: CompanionTopicSummaryDto } | null>
  lastMirroredMessageEvent: Ref<{ seq: number; message: CompanionTopicMessage } | null>
  openDrawer: (topic: ActiveCompanionTopic) => void
  openFocus: (topic: ActiveCompanionTopic) => void
  expandToFocus: () => void
  dockToRight: () => void
  close: () => void
  updateTopic: (patch: Partial<ActiveCompanionTopic>) => void
  notifyTopicSummaryUpdate: (summary: CompanionTopicSummaryDto) => void
  notifyMirroredMessage: (message: CompanionTopicMessage) => void
}

export function useCompanionTopicView(): UseCompanionTopicViewReturn {
  const isOpen = computed(() => Boolean(activeTopic.value) && topicViewMode.value !== 'closed')
  const isDrawerOpen = computed(() => Boolean(activeTopic.value) && topicViewMode.value === 'drawer')
  const isFocusOpen = computed(() => Boolean(activeTopic.value) && topicViewMode.value === 'focus')

  return {
    activeTopic,
    viewMode: topicViewMode,
    isOpen,
    isDrawerOpen,
    isFocusOpen,
    lastTopicSummaryEvent,
    lastMirroredMessageEvent,
    openDrawer: openCompanionTopicDrawer,
    openFocus: openCompanionTopicFocus,
    expandToFocus: expandCompanionTopicToFocus,
    dockToRight: dockCompanionTopicToRight,
    close: closeCompanionTopic,
    updateTopic: updateActiveCompanionTopic,
    notifyTopicSummaryUpdate: emitCompanionTopicSummaryUpdate,
    notifyMirroredMessage: emitCompanionMirroredMessage,
  }
}
