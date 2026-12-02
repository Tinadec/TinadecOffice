// perfFreezeProbe.ts — Lightweight main-thread stall, ResizeObserver oscillation,
// and UI transition probe for diagnosing renderer freezes without distorting fast frames.

export interface PerfMarkEntry {
  ts: number
  phase: string
  detail?: string
  durationMs?: number
}

export interface PerfStallEntry {
  ts: number
  gapMs: number
  kind: 'heartbeat' | 'longtask' | 'slow-phase' | 'resize-storm'
  lastPhase: string | null
  detail?: string
}

export interface PerfProbeSnapshot {
  installed: boolean
  lastPhase: string | null
  lastMarkAt: number | null
  maxHeartbeatGapMs: number
  maxLongTaskMs: number
  stallCount: number
  longTaskCount: number
  resizeStormCount: number
  marks: PerfMarkEntry[]
  stalls: PerfStallEntry[]
}

const MAX_MARKS = 80
const MAX_STALLS = 40
const HEARTBEAT_INTERVAL_MS = 250
const HEARTBEAT_STALL_THRESHOLD_MS = 500
const LONGTASK_WARN_MS = 120
const SLOW_PHASE_WARN_MS = 80
const RESIZE_WINDOW_MS = 500
const RESIZE_STORM_THRESHOLD = 16

const marks: PerfMarkEntry[] = []
const stalls: PerfStallEntry[] = []
const resizeWindows = new Map<string, { windowStart: number; count: number; warned: boolean }>()

let installed = false
let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let perfObserver: PerformanceObserver | null = null
let lastBeat = 0
let maxHeartbeatGapMs = 0
let maxLongTaskMs = 0
let longTaskCount = 0
let resizeStormCount = 0

function now(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

function pushMark(entry: PerfMarkEntry): void {
  marks.push(entry)
  if (marks.length > MAX_MARKS) marks.shift()
}

function syncRootProbeDataset(): void {
  if (typeof document === 'undefined' || !document.documentElement) return
  const last = marks.length > 0 ? marks[marks.length - 1] : null
  const lastLabel = last ? (last.detail ? `${last.phase}(${last.detail})` : last.phase) : 'none'
  document.documentElement.dataset.perfProbe =
    `gap=${Math.round(maxHeartbeatGapMs)};lt=${Math.round(maxLongTaskMs)};stalls=${stalls.length};storms=${resizeStormCount};last=${lastLabel}`
}

function pushStall(entry: PerfStallEntry): void {
  stalls.push(entry)
  if (stalls.length > MAX_STALLS) stalls.shift()
  syncRootProbeDataset()
  console.warn(
    `[perf-probe] ${entry.kind}: ${Math.round(entry.gapMs)}ms | lastPhase=${entry.lastPhase ?? 'none'}${entry.detail ? ` | ${entry.detail}` : ''}`,
  )
}

export function recordPerfMark(phase: string, detail?: string, durationMs?: number): void {
  const ts = now()
  pushMark({ ts, phase, detail, durationMs })
  if (durationMs !== undefined && durationMs >= SLOW_PHASE_WARN_MS) {
    pushStall({
      ts,
      gapMs: durationMs,
      kind: 'slow-phase',
      lastPhase: phase,
      detail,
    })
  } else {
    syncRootProbeDataset()
  }
}

export function recordResizeCallback(source: string, detail?: string): void {
  const ts = now()
  let bucket = resizeWindows.get(source)
  if (!bucket || ts - bucket.windowStart > RESIZE_WINDOW_MS) {
    bucket = { windowStart: ts, count: 1, warned: false }
    resizeWindows.set(source, bucket)
    return
  }
  bucket.count += 1
  if (bucket.count >= RESIZE_STORM_THRESHOLD && !bucket.warned) {
    bucket.warned = true
    resizeStormCount += 1
    pushStall({
      ts,
      gapMs: ts - bucket.windowStart,
      kind: 'resize-storm',
      lastPhase: source,
      detail: `${bucket.count} callbacks in ${Math.round(ts - bucket.windowStart)}ms${detail ? ` (${detail})` : ''}`,
    })
  }
}

export function getPerfProbeSnapshot(): PerfProbeSnapshot {
  const last = marks.length > 0 ? marks[marks.length - 1] : null
  return {
    installed,
    lastPhase: last ? (last.detail ? `${last.phase}(${last.detail})` : last.phase) : null,
    lastMarkAt: last ? last.ts : null,
    maxHeartbeatGapMs: Math.round(maxHeartbeatGapMs),
    maxLongTaskMs: Math.round(maxLongTaskMs),
    stallCount: stalls.length,
    longTaskCount,
    resizeStormCount,
    marks: [...marks],
    stalls: [...stalls],
  }
}

export function resetPerfProbe(): void {
  marks.length = 0
  stalls.length = 0
  resizeWindows.clear()
  maxHeartbeatGapMs = 0
  maxLongTaskMs = 0
  longTaskCount = 0
  resizeStormCount = 0
}

export function installPerfFreezeProbe(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  lastBeat = now()

  heartbeatTimer = setInterval(() => {
    const current = now()
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      lastBeat = current
      return
    }
    const elapsed = current - lastBeat
    lastBeat = current
    const lag = Math.max(0, elapsed - HEARTBEAT_INTERVAL_MS)
    if (lag > maxHeartbeatGapMs) {
      maxHeartbeatGapMs = lag
      syncRootProbeDataset()
    }
    if (lag >= HEARTBEAT_STALL_THRESHOLD_MS) {
      const last = marks.length > 0 ? marks[marks.length - 1] : null
      pushStall({
        ts: current,
        gapMs: lag,
        kind: 'heartbeat',
        lastPhase: last ? last.phase : null,
        detail: last?.detail,
      })
    }
  }, HEARTBEAT_INTERVAL_MS)
  // Avoid keeping test Node workers alive when timer runs in Node-like test mocks.
  if (typeof heartbeatTimer === 'object' && heartbeatTimer !== null && 'unref' in heartbeatTimer) {
    ;(heartbeatTimer as { unref: () => void }).unref()
  }

  if (typeof PerformanceObserver !== 'undefined') {
    try {
      const supported = PerformanceObserver.supportedEntryTypes ?? []
      if (supported.includes('longtask')) {
        perfObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            longTaskCount += 1
            if (entry.duration > maxLongTaskMs) maxLongTaskMs = entry.duration
            if (entry.duration >= LONGTASK_WARN_MS) {
              const last = marks.length > 0 ? marks[marks.length - 1] : null
              pushStall({
                ts: entry.startTime,
                gapMs: entry.duration,
                kind: 'longtask',
                lastPhase: last ? last.phase : null,
                detail: last?.detail,
              })
            }
          }
        })
        perfObserver.observe({ entryTypes: ['longtask'] })
      }
    } catch {
      // Ignore unsupported PerformanceObserver environments.
    }
  }

  ;(window as unknown as Record<string, unknown>).__tinadecPerfProbe = {
    getSnapshot: getPerfProbeSnapshot,
    reset: resetPerfProbe,
    record: recordPerfMark,
  }
}
