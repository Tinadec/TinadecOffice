// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import zhCN from '@/locales/zh-CN'
import type { ConversationTurn as TurnModel } from '@/lib/conversation/turns'
import type { RunActivity } from '@/lib/conversation/reducer'
import ConversationTurn from './ConversationTurn.vue'

function createTestI18n() {
  return createI18n({
    legacy: false,
    locale: 'zh-CN',
    fallbackLocale: 'zh-CN',
    messages: { 'zh-CN': zhCN },
  })
}

function makeTurn(phase: 'cancelled' | 'failed', withTools: boolean): TurnModel {
  const activity: RunActivity = {
    runId: 'run-1',
    version: 1,
    firstAt: '2026-12-27T10:00:00Z',
    lastAt: '2026-12-27T10:00:05Z',
    entries: withTools
      ? [{
          kind: 'tool',
          id: 'tool-1',
          seq: 1,
          taskId: 't-1',
          agentInstanceId: null,
          toolId: 'read_file',
          status: 'completed',
          risk: 'low',
          requiresApproval: false,
          mutatesWorkspace: false,
          approvalId: null,
          argumentsSummary: 'README.md',
          resourcePath: 'README.md',
          command: null,
          cwd: null,
          query: null,
          toolSuccess: true,
          errorCategory: null,
          exitCode: null,
          timedOut: false,
          output: [],
          outputPartial: '',
          outputDropped: 0,
          terminalSessionId: null,
          changedPaths: [],
          startedAt: '2026-12-27T10:00:01Z',
          endedAt: '2026-12-27T10:00:02Z',
        }]
      : [],
    byId: new Map(),
    seen: new Set(),
    executionByApproval: new Map(),
    tasks: new Map(),
    failure: phase === 'failed' ? { category: 'runtime', message: 'boom' } : null,
    review: null,
    correction: null,
    advisorConsultations: [],
    persistentContinuations: [],
  }
  return {
    id: 'turn:u-1',
    user: {
      id: 'u-1',
      session_id: 's-1',
      role: 'user',
      content: '修复 solo 模式崩溃',
      created_at: '2026-12-27T10:00:00Z',
      attachments: [],
    } as never,
    runs: [{
      run: { id: 'run-1', status: phase, trigger_message_id: 'u-1' },
      activity,
      streamingText: null,
    }],
    answers: [],
    phase,
    startedAt: '2026-12-27T10:00:00Z',
    endedAt: '2026-12-27T10:00:05Z',
  }
}

describe('ConversationTurn non-destructive retry & continue', () => {
  it('emits retry (never edit/revert) when Retry is clicked on a cancelled turn without tools', async () => {
    const wrapper = mount(ConversationTurn, {
      props: {
        turn: makeTurn('cancelled', false),
        revision: 1,
        approvals: [],
        last: true,
      },
      global: { plugins: [createTestI18n()] },
    })

    expect(wrapper.find('[data-testid="turn-continue"]').exists()).toBe(false)
    const retryBtn = wrapper.get('[data-testid="turn-retry"]')
    await retryBtn.trigger('click')

    expect(wrapper.emitted('edit')).toBeUndefined()
    expect(wrapper.emitted('retry')).toEqual([[{ id: 'u-1', content: '修复 solo 模式崩溃', mode: 'retry' }]])
  })

  it('offers both Continue and Retry without emitting edit when partial tool work exists', async () => {
    const wrapper = mount(ConversationTurn, {
      props: {
        turn: makeTurn('failed', true),
        revision: 1,
        approvals: [],
        last: true,
      },
      global: { plugins: [createTestI18n()] },
    })

    await wrapper.get('[data-testid="turn-continue"]').trigger('click')
    await wrapper.get('[data-testid="turn-retry"]').trigger('click')

    expect(wrapper.emitted('edit')).toBeUndefined()
    expect(wrapper.emitted('retry')).toEqual([
      [{ id: 'u-1', content: '修复 solo 模式崩溃', mode: 'continue' }],
      [{ id: 'u-1', content: '修复 solo 模式崩溃', mode: 'retry' }],
    ])
  })
})
