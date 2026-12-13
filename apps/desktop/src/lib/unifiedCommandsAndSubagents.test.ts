// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { appRoutes } from '@/router'
import {
  appCommands,
  availableCommands,
  dockPanelCommands,
  parseSlashCommand,
  slashCommands,
  type CommandHost,
} from '@/lib/appCommands'
import { applyEvent, createFeedState } from '@/lib/conversation/reducer'
import { groupRun } from '@/lib/conversation/grouping'

function makeHost(overrides: Partial<CommandHost> = {}): CommandHost {
  return {
    canStop: () => false,
    draft: () => '',
    setDraft: vi.fn(),
    send: vi.fn(),
    stopRun: vi.fn(),
    newSession: vi.fn(),
    navigate: vi.fn(),
    routeName: () => 'home',
    askSideQuestion: vi.fn(),
    compactSession: vi.fn(),
    exportSession: vi.fn(),
    openSideChat: vi.fn(),
    focusAgent: vi.fn(),
    openComposerPage: vi.fn(),
    toggleSpaceOption: vi.fn(),
    openDockCard: vi.fn(),
    toggleTheme: vi.fn(),
    toggleColumn: vi.fn(),
    ...overrides,
  }
}

describe('Unified CommandRegistry parity & router integrity', () => {
  it('registers every right-dock panel, setting, and first-tier slash command with unique ids and valid routes', () => {
    const ids = appCommands.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(dockPanelCommands.length).toBeGreaterThanOrEqual(15)
    expect(dockPanelCommands.some((c) => c.dockCard === 'side-chat')).toBe(true)

    const registeredRouteNames = new Set<string>()
    for (const r of appRoutes) {
      if (typeof r.name === 'string') registeredRouteNames.add(r.name)
      for (const child of r.children ?? []) {
        if (typeof child.name === 'string') registeredRouteNames.add(child.name)
      }
    }
    for (const cmd of appCommands) {
      if (cmd.route) {
        expect(registeredRouteNames.has(cmd.route), `Unknown route "${cmd.route}" in ${cmd.id}`).toBe(true)
      }
    }
  })

  it('parses /btw, /compact, /agent, /side, /model, /plan, and /diff cleanly', () => {
    const btw = parseSlashCommand('/btw 为什么这里用了异步？')
    expect(btw.kind).toBe('run')
    if (btw.kind === 'run') {
      expect(btw.command.id).toBe('session.btw')
      expect(btw.argument).toBe('为什么这里用了异步？')
    }

    const btwIncomplete = parseSlashCommand('/btw')
    expect(btwIncomplete.kind).toBe('incomplete')

    const compact = parseSlashCommand('/compact')
    expect(compact.kind).toBe('run')
    if (compact.kind === 'run') expect(compact.command.id).toBe('session.compact')

    const agent = parseSlashCommand('/agent @coder#1')
    expect(agent.kind).toBe('run')
    if (agent.kind === 'run') {
      const host = makeHost()
      agent.command.run(host, agent.argument)
      expect(host.focusAgent).toHaveBeenCalledWith('coder#1')
    }

    const slashes = new Set(slashCommands().map((c) => c.slash))
    for (const required of ['new', 'btw', 'compact', 'export', 'side', 'agent', 'model', 'mode', 'permission', 'context', 'plan', 'spec', 'worktree', 'diff', 'terminal', 'theme']) {
      expect(slashes.has(required), `Missing slash /${required}`).toBe(true)
    }

    const host = makeHost()
    const paletteCmds = availableCommands(host)
    expect(paletteCmds.some((c) => c.id === 'session.btw')).toBe(true)
    expect(paletteCmds.some((c) => c.id === 'session.compact')).toBe(true)
    expect(paletteCmds.some((c) => c.id === 'settings.model')).toBe(true)
    expect(paletteCmds.some((c) => c.id === 'panel.sideChat')).toBe(true)
  })
})

describe('Sub-agent timeline steer/pause/resume event backflow', () => {
  it('routes team.teammate_steered, paused, and resumed events into the target sub-agent timeline', () => {
    const state = createFeedState()
    const runId = 'run-steer-1'
    const taskId = 'task-sub-1'

    const env = (seq: number, ts: string, type: string, payload: Record<string, unknown>) => ({
      v: '1',
      request_id: `req-${seq}`,
      trace_id: `trace-${seq}`,
      capabilities: [],
      seq,
      ts,
      type,
      run_id: runId,
      payload,
    })

    applyEvent(state, env(1, '2026-12-13T03:00:00Z', 'worker.assigned', {
      task_id: taskId, task_key: 'impl#1', handle: 'impl#1', agent_slug: 'coder', title: 'Implement API',
    }))
    applyEvent(state, env(2, '2026-12-13T03:00:05Z', 'team.teammate_steered', {
      handle: 'impl#1', message: 'Use strict schema validation', delivery_mode: 'injected_next_turn', urgent: true,
    }))
    applyEvent(state, env(3, '2026-12-13T03:00:08Z', 'team.teammate_paused', {
      handle: 'impl#1', reason: 'Checking logs',
    }))
    applyEvent(state, env(4, '2026-12-13T03:00:12Z', 'team.teammate_resumed', {
      handle: 'impl#1', status: 'working',
    }))

    const run = state.runs.get(runId)!
    const grouped = groupRun(run, true)
    expect(grouped.agents).toHaveLength(1)
    const markers = grouped.agents[0]!.nodes.filter((n) => n.type === 'marker')
    expect(markers.map((m) => m.entry.type)).toEqual([
      'teammate_steered',
      'teammate_paused',
      'teammate_resumed',
    ])
    expect(markers[0]!.entry.data.message).toBe('Use strict schema validation')
  })
})
