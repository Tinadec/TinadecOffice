import type { Router } from 'vue-router'
import i18n from '@/i18n'
import { homeController } from '@/controllers/HomeController'
import { useNotifications } from '@/composables/useNotifications'
import { useTheme } from '@/composables/useTheme'
import { contextMemoryApi } from '@/lib/contextMemoryApi'
import { copySpaceOptions, defaultSpaceOptions } from '@/lib/composerSettings'
import { focusDockCard, toggleHomeColumn, type HomeDockCardId } from '@/lib/homeDockSync'
import { toggleSessionPartner as togglePartnerWindow } from '@/lib/sessionPartner'
import { triggerSideQuestion } from '@/lib/sideQuestionApi'
import { sessionStorageId } from '@/lib/storageScope'
import type { CommandHost } from './appCommands'
import type { ComposerPage, SpaceToggle } from './composerCommands'

export interface UnifiedCommandHostOverrides {
  router: Router
  canStop?: () => boolean
  draft?: () => string
  setDraft?: (value: string) => void
  send?: (text: string, dispatch: 'queued' | 'parallel') => void
  stopRun?: () => void
  newSession?: () => void
  openComposerPage?: (page: ComposerPage) => void
  toggleSpaceOption?: (option: SpaceToggle) => void
}

function tr(key: string, fallback: string, params?: Record<string, unknown>): string {
  if (i18n.global.te(key)) {
    return params ? String(i18n.global.t(key, params)) : String(i18n.global.t(key))
  }
  return fallback
}

function resolveLatestRunId(): string | null {
  const activeId = homeController.stoppableRunId?.value
  if (activeId) return activeId
  const runs = homeController.runs?.value ?? []
  if (!runs.length) return null
  return runs[runs.length - 1]?.id ?? null
}

function buildConversationMarkdown(): string {
  const session = homeController.currentSession.value
  const title = session?.title?.trim() || 'Conversation'
  const lines: string[] = [`# ${title}`, '']
  const messages = homeController.messages?.value ?? []
  for (const msg of messages) {
    const role = msg.role === 'user' ? 'User' : msg.role === 'assistant' ? 'Assistant' : msg.role
    lines.push(`## ${role}`, '', (msg.content ?? '').trim(), '')
  }
  return lines.join('\n').trim() + '\n'
}

/**
 * Shared CommandHost factory so CommandPalette (Ctrl+K) and ComposerBar (`/`)
 * execute every command through the exact same runtime implementation.
 */
export function createUnifiedCommandHost(overrides: UnifiedCommandHostOverrides): CommandHost {
  const { router } = overrides
  const { notify } = useNotifications()
  const { theme, setTheme } = useTheme()

  function navigateTo(routeName: string): void {
    if (String(router.currentRoute.value.name ?? '') !== routeName) {
      void router.push({ name: routeName })
    }
  }

  function openDockCard(card: HomeDockCardId, extraDetail?: Record<string, unknown>): void {
    navigateTo('home')
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('tinadec:focus-home-dock', { detail: { card, ...extraDetail } }))
    } else {
      focusDockCard({ card, reason: 'command' })
    }
  }

  return {
    canStop: overrides.canStop ?? (() => Boolean(homeController.stoppableRunId.value)),
    draft: overrides.draft ?? (() => homeController.draft.value),
    setDraft: overrides.setDraft ?? ((value) => homeController.updateDraft(value)),
    send: overrides.send ?? ((text, dispatch) => {
      homeController.updateDraft(text)
      void homeController.sendMessage({ dispatch_mode: dispatch, target_run_id: null })
    }),
    stopRun: overrides.stopRun ?? (() => { void homeController.stopRun() }),
    newSession: overrides.newSession ?? (() => {
      void homeController.createSession(homeController.selectedProjectId.value ?? null)
    }),
    navigate: navigateTo,
    routeName: () => String(router.currentRoute.value.name ?? ''),
    toggleSessionPartner: () => {
      void togglePartnerWindow(homeController.selectedSessionId.value)
    },
    openSideChat: () => {
      openDockCard('side-chat')
    },
    askSideQuestion: (question: string) => {
      const clean = question.trim()
      if (!clean) {
        openDockCard('side-chat')
        return
      }
      const sessionId = homeController.selectedSessionId.value ?? null
      const parentRunId = resolveLatestRunId()
      if (!sessionId || !parentRunId) {
        notify.warning(tr('sideChat.btwRequiresRun', '请先在主线程发起一次对话后再使用 /btw'))
        return
      }
      openDockCard('side-chat')
      triggerSideQuestion({ question: clean, sessionId, parentRunId })
    },
    compactSession: () => {
      const sessionId = homeController.selectedSessionId.value
      if (!sessionId) {
        notify.info(tr('composer.compactNoSession', '当前没有可压缩的会话'))
        return
      }
      const storageId = sessionStorageId(sessionId)
      notify.info(tr('composer.compacting', '正在压缩当前会话上下文…'), { key: 'session-compact' })
      void contextMemoryApi.compactSessionContext(sessionId, { storageId })
        .then((res) => {
          if (res.status === 'skipped') {
            notify.info(tr('composer.compactSkipped', '当前上下文较短，暂无需压缩'), { key: 'session-compact' })
          } else {
            notify.success(
              tr('composer.compactDone', `已完成上下文压缩（覆盖 ${res.covered_messages} 条消息）`, { count: res.covered_messages }),
              { key: 'session-compact' },
            )
          }
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : tr('composer.compactFailed', '上下文压缩失败')
          notify.error(msg, { key: 'session-compact' })
        })
    },
    exportSession: () => {
      const messages = homeController.messages?.value ?? []
      if (!messages.length) {
        notify.info(tr('composer.exportEmpty', '当前会话暂无可导出内容'))
        return
      }
      const md = buildConversationMarkdown()
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(md)
          .then(() => notify.success(tr('composer.exportCopied', '已复制当前会话 Markdown 到剪贴板')))
          .catch(() => notify.error(tr('composer.exportFailed', '导出失败')))
      } else {
        notify.info(tr('composer.exportCopied', '已生成会话 Markdown'))
      }
    },
    focusAgent: (handle?: string) => {
      openDockCard('agent', handle ? { workerHandle: handle, reason: 'worker' } : { reason: 'worker' })
    },
    openComposerPage: overrides.openComposerPage ?? ((page: ComposerPage) => {
      navigateTo('home')
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('tinadec:open-composer-page', { detail: { page } }))
      }
    }),
    toggleSpaceOption: overrides.toggleSpaceOption ?? ((option: SpaceToggle) => {
      const current = homeController.composerSettings?.value
      const nextSpace = copySpaceOptions(current?.space_options ?? defaultSpaceOptions())
      const nextVal = !nextSpace[option]
      nextSpace[option] = nextVal
      if (typeof homeController.updateComposerSettings === 'function') {
        void homeController.updateComposerSettings({ space_options: nextSpace })
      }
      notify.info(`${option}: ${nextVal ? 'ON' : 'OFF'}`)
    }),
    openDockCard: (card: HomeDockCardId) => openDockCard(card),
    toggleTheme: () => {
      const next = theme.value === 'dark' ? 'light' : 'dark'
      setTheme(next)
    },
    toggleColumn: (slot: 'left' | 'right') => {
      navigateTo('home')
      toggleHomeColumn(slot)
    },
  }
}
