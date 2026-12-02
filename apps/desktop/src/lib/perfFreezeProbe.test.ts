import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getPerfProbeSnapshot,
  recordPerfMark,
  recordResizeCallback,
  resetPerfProbe,
} from './perfFreezeProbe'

describe('perfFreezeProbe', () => {
  afterEach(() => {
    resetPerfProbe()
    vi.restoreAllMocks()
  })

  it('records marks and emits a slow-phase stall warning above threshold', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    recordPerfMark('tab:click', 'git-1')
    recordPerfMark('diff:mount-done', '800x600', 145)

    const snap = getPerfProbeSnapshot()
    expect(snap.marks).toHaveLength(2)
    expect(snap.lastPhase).toBe('diff:mount-done(800x600)')
    expect(snap.stallCount).toBe(1)
    expect(snap.stalls[0].kind).toBe('slow-phase')
    expect(snap.stalls[0].gapMs).toBe(145)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('flags ResizeObserver storms once per burst window', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (let i = 0; i < 20; i += 1) {
      recordResizeCallback('useElementSize', 'test')
    }

    const snap = getPerfProbeSnapshot()
    expect(snap.resizeStormCount).toBe(1)
    expect(snap.stalls[0].kind).toBe('resize-storm')
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
