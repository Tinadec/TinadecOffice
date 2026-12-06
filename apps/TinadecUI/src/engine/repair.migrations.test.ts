import { describe, it, expect } from 'vitest'
import { repairLayout, type RepairContext } from './repair'
import { makeRegistry } from './__testUtils'

function makeCtx(): RepairContext {
  return { registry: makeRegistry(), preset: { nextInstanceId: () => `repair-${Math.random()}` } }
}

describe('repairLayout persisted migrations', () => {
  it('recovers to home preset when an obsolete market page snapshot has unreferenced cards', () => {
    const ctx = makeCtx()
    const out = repairLayout(
      {
        version: 1,
        pageId: 'market',
        columns: {},
        cards: { legacy: { id: 'legacy', descriptorId: 'nav', title: 'Legacy' } },
      },
      ctx,
    )

    expect(out.pageId).toBe('home')
    expect(Object.values(out.cards).length).toBeGreaterThan(0)
    expect(out.columns.left.primary.tabIds).toHaveLength(1)
    expect(out.columns.center.primary.tabIds).toHaveLength(1)
    expect(out.columns.right.primary.tabIds.length).toBeGreaterThan(0)
  })

  it('repairs legacy layouts that persisted more than one terminal panel', () => {
    const ctx = makeCtx()
    const out = repairLayout(
      {
        version: 1,
        pageId: 'home',
        columnOrder: ['left', 'center', 'right'],
        columns: {
          left: { width: 260, collapsed: false, surfaceMode: 'float', topInset: 8, primary: { stackId: 'primary', tabIds: [], activeTabId: null }, secondary: null, splitRatio: null },
          center: { width: 600, collapsed: false, surfaceMode: 'immersive', topInset: 8, primary: { stackId: 'primary', tabIds: [], activeTabId: null }, secondary: null, splitRatio: null },
          right: { width: 420, collapsed: false, surfaceMode: 'float', topInset: 48, primary: { stackId: 'primary', tabIds: ['terminal-a', 'terminal-b'], activeTabId: 'terminal-b' }, secondary: null, splitRatio: null },
        },
        cards: {
          'terminal-a': { id: 'terminal-a', descriptorId: 'terminal', title: '终端 A' },
          'terminal-b': { id: 'terminal-b', descriptorId: 'terminal', title: '终端 B' },
        },
        focusedCardId: 'terminal-b',
        gap: 8,
        edgeInset: 8,
      },
      ctx,
    )

    const terminals = Object.values(out.cards).filter((c) => c.descriptorId === 'terminal')
    expect(terminals).toHaveLength(1)
    expect(out.columns.right.primary.tabIds).toEqual(['terminal-a'])
    expect(out.columns.right.primary.activeTabId).toBe('terminal-a')
  })

  it('defaults legacy float-page JSON to an 8px edge inset', () => {
    const ctx = makeCtx()
    // Legacy snapshot: no edgeInset field.
    const home = repairLayout({ version: 1, pageId: 'home', columns: {}, cards: {} }, ctx)
    expect(home.edgeInset).toBe(8)
    const settings = repairLayout({ version: 1, pageId: 'settings', columns: {}, cards: {} }, ctx)
    expect(settings.edgeInset).toBe(8)
    const board = repairLayout({ version: 1, pageId: 'board', columns: {}, cards: {} }, ctx)
    expect(board.pageId).toBe('board')
    expect(board.edgeInset).toBe(8)
    const projectHub = repairLayout({ version: 1, pageId: 'projectHub', columns: {}, cards: {} }, ctx)
    expect(projectHub.pageId).toBe('projectHub')
    expect(projectHub.edgeInset).toBe(8)
  })

  it('defaults legacy app-page JSON to a flush edge inset', () => {
    const ctx = makeCtx()
    const code = repairLayout({ version: 1, pageId: 'code', columns: {}, cards: {} }, ctx)
    expect(code.edgeInset).toBe(0)
    const debug = repairLayout({ version: 1, pageId: 'debug', columns: {}, cards: {} }, ctx)
    expect(debug.edgeInset).toBe(0)
    // companionCenter is a float page too, but its default is asserted with a preset below.
    const legacyCenter = repairLayout({ version: 1, pageId: 'companionCenter', columns: {}, cards: {} }, ctx)
    expect(legacyCenter.pageId).toBe('companionCenter')
    expect(legacyCenter.edgeInset).toBe(8)
  })

  it('falls back to home for an unknown page id, without touching the companion page', () => {
    const ctx = makeCtx()
    const unknown = repairLayout({ version: 1, pageId: 'chatroom', columns: {}, cards: {} }, ctx)
    expect(unknown.pageId).toBe('home')
    // An empty persisted companionCenter entry stays on its page; navigation uses the preset.
    const legacy = repairLayout({ version: 1, pageId: 'companionCenter', columns: {}, cards: {} }, ctx)
    expect(legacy.pageId).toBe('companionCenter')
    expect(Object.keys(legacy.cards)).toHaveLength(0)
  })

  it('migrates a persisted home layout so the chat column is immersive', () => {
    const ctx = makeCtx()
    // A layout saved before the immersive mode existed: center column hosts the
    // chat card but still says 'float'. Repair must force it immersive.
    const out = repairLayout(
      {
        version: 1,
        pageId: 'home',
        columnOrder: ['left', 'center', 'right'],
        columns: {
          left: { width: 260, collapsed: false, surfaceMode: 'float', topInset: 8, primary: { stackId: 'primary', tabIds: ['n'], activeTabId: 'n' }, secondary: null, splitRatio: null },
          center: { width: 0, collapsed: false, surfaceMode: 'float', topInset: 8, primary: { stackId: 'primary', tabIds: ['c'], activeTabId: 'c' }, secondary: null, splitRatio: null },
          right: { width: 420, collapsed: false, surfaceMode: 'float', topInset: 48, primary: { stackId: 'primary', tabIds: [], activeTabId: null }, secondary: null, splitRatio: null },
        },
        cards: {
          n: { id: 'n', descriptorId: 'nav', title: '项目' },
          c: { id: 'c', descriptorId: 'chat', title: '聊天' },
        },
        focusedCardId: 'c',
        gap: 8,
      },
      ctx,
    )
    // The chat column becomes immersive; the non-chat columns stay float.
    expect(out.columns.center.surfaceMode).toBe('immersive')
    expect(out.columns.left.surfaceMode).toBe('float')
    expect(out.columns.right.surfaceMode).toBe('float')
  })

})
