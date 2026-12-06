/**

 * The durable run stream: one SSE reader for `/api/v1/runs/{id}/stream`, shared by the

 * chat controller (one handle per live run, with cursor resume) and by the compat

 * invoke path in `api.ts`.

 *

 * It moved out of `composables/` because nothing in it is bound to the Vue lifecycle -

 * the only wrapper that ever was (`useRunStream`) had no caller and no case - and

 * because the transport layer must be able to read the same wire without reaching into

 * a component folder for it. Two readers of one protocol is how a stream ends up

 * working in the chat panel and silently losing text everywhere else.

 */

import { ref } from 'vue'
import i18n from '@/i18n'
import { assertHostAccess } from './hostAccess'
import { runStorageId, storageHeaders } from './storageScope'
import { currentEndpointScope, rewriteApiPathForEndpoint, type EndpointInput } from './endpointScope'
import type { SseChunk } from '@/generated/client'

function gatewayUrl(): string {
  const g = globalThis as unknown as { window?: { tinadec?: { gatewayUrl?: () => string } } }
  return g.window?.tinadec?.gatewayUrl?.() ?? 'http://127.0.0.1:48730'
}

export type RunStreamStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed' | 'error'

export interface RunStreamOptions {
  storageId?: string
  runId: string
  cursor?: string | number | null
  onChunk?: (chunk: SseChunk) => void
  /** 收到所有去重后的 chunk（含 heartbeat/ack 等状态信号），供活性指示；不影响 onChunk 契约。 */
  onActivity?: (chunk: SseChunk) => void
  onError?: (error: Error) => void
  autoReconnect?: boolean
  fetchImpl?: typeof fetch
  reconnectDelayMs?: number
  /** Endpoint is captured when the stream is created so a later UI switch cannot retarget it. */
  endpoint?: EndpointInput
}

export interface RunStreamHandle {
  readonly status: { value: RunStreamStatus }
  readonly lastSeq: { value: number | null }
  readonly error: { value: Error | null }
  readonly seen: Set<string>
  connect: (cursor?: string | number | null) => void
  disconnect: () => void
  resetDedup: () => void
  pushChunkForTest: (chunk: SseChunk) => boolean
}

const activeStreams = new Map<RunStreamHandle, string>()
export function suspendStorageRunStreams(storageId: string): () => void {
  const handles = [...activeStreams].filter(([, scope]) => scope === storageId).map(([handle]) => handle)
  handles.forEach(handle => handle.disconnect())
  return () => handles.forEach(handle => handle.connect(handle.lastSeq.value))
}

function dedupKey(chunk: SseChunk): string {
  return `${chunk.run_id}:${chunk.seq}`
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

/** Parse one complete SSE event. Fields may be split across multiple data lines. */
export function parseRunSseBlock(block: string, fallbackRunId?: string): SseChunk | null {
  let id: string | null = null
  let event: string | null = null
  const dataLines: string[] = []
  for (const rawLine of block.replace(/\r/g, '').split('\n')) {
    if (!rawLine || rawLine.startsWith(':')) continue
    const separator = rawLine.indexOf(':')
    const field = separator === -1 ? rawLine : rawLine.slice(0, separator)
    const value = separator === -1 ? '' : rawLine.slice(separator + 1).replace(/^ /, '')
    if (field === 'id') id = value.trim()
    else if (field === 'event') event = value.trim()
    else if (field === 'data') dataLines.push(value)
  }
  const data = dataLines.join('\n')
  if (!data) return null
  try {
    const root = asRecord(JSON.parse(data))
    const payload = asRecord(root.payload)
    const seqValue = root.seq ?? payload.seq ?? id
    const runId = String(root.run_id ?? root.runId ?? payload.run_id ?? payload.runId ?? fallbackRunId ?? '')
    // No default: a frame whose kind cannot be named is not guessed into one. Guessing
    // 'delta' here used to be harmless because Core wrote that kind; now nothing does, so a
    // guess would render as a silently dropped frame instead of a visible contract break.
    const kind = String(root.kind ?? root.event ?? payload.kind ?? event ?? '')
    if (!kind) return null
    const chunk: SseChunk = {
      run_id: runId,
      turn_id: (root.turn_id ?? root.turnId ?? payload.turn_id ?? payload.turnId ?? null) as string | null,
      message_id: (root.message_id ?? root.messageId ?? payload.message_id ?? payload.messageId ?? null) as string | null,
      seq: Number(seqValue ?? 0),
      kind,
      occurred_at: String(root.occurred_at ?? root.occurredAt ?? payload.occurred_at ?? payload.occurredAt ?? new Date().toISOString()),
      payload: Object.keys(payload).length > 0 ? payload : root,
    }
    return Number.isFinite(chunk.seq) ? chunk : null
  } catch {
    return null
  }
}

/**
 * The run stream keeps a frame's business fields inside `payload`: Core writes
 * `delta` as a sibling of `kind`, and parseRunSseBlock nests the whole frame there when
 * a frame carries no explicit payload of its own. Reading `chunk.delta` off the chunk
 * instead is silently always undefined, which is how the AI commit-message panel could
 * stream a reply and still show nothing.
 */
export function runStreamDelta(chunk: SseChunk): string {
  const payload = chunk.payload as Record<string, unknown>
  return typeof payload.delta === 'string' ? payload.delta : ''
}

function isTerminal(kind: string): boolean {
  return kind === 'done' || kind === 'error'
}

/**
 * Lifecycle-free durable run stream. HomeController owns one handle per run;
 * the Vue composable below only adds component unmount cleanup.
 */
export function createRunStream(options: RunStreamOptions): RunStreamHandle {
  const endpointScope = currentEndpointScope(options.endpoint)
  const storageId = options.storageId ?? runStorageId(options.runId, endpointScope)
  const status = ref<RunStreamStatus>('idle')
  const lastSeq = ref<number | null>(options.cursor == null ? null : Number(options.cursor))
  const error = ref<Error | null>(null)
  const seen = new Set<string>()
  const fetchImpl = options.fetchImpl ?? fetch
  let abort: AbortController | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let attempt = 0
  let stopped = true
  let connecting = false
  let reconnectRequested = false

  function resetDedup() {
    seen.clear()
  }

  function dispatch(chunk: SseChunk): boolean {
    const key = dedupKey(chunk)
    if (seen.has(key)) return false
    seen.add(key)
    if (lastSeq.value == null || chunk.seq > lastSeq.value) lastSeq.value = chunk.seq
    // onActivity 收到所有去重后的 chunk（含 ack/heartbeat 等状态信号），供上层做
    // 活性指示；onChunk 仍只收业务 chunk（heartbeat 被过滤），保持既有消费者契约。
    options.onActivity?.(chunk)
    if (chunk.kind !== 'heartbeat') options.onChunk?.(chunk)
    return true
  }

  function scheduleReconnect(reason: Error) {
    error.value = reason
    options.onError?.(reason)
    if (stopped || options.autoReconnect === false) {
      status.value = 'error'
      return
    }
    status.value = 'reconnecting'
    const base = options.reconnectDelayMs ?? 500
    const delay = Math.min(30_000, base * Math.pow(2, attempt++))
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      void connectWithCursor(lastSeq.value)
    }, delay)
  }

  async function connectWithCursor(cursor: string | number | null) {
    if (stopped || connecting) return
    connecting = true
    abort?.abort()
    const connectionAbort = new AbortController()
    abort = connectionAbort
    status.value = attempt === 0 ? 'connecting' : 'reconnecting'
    const search = cursor == null ? '' : `?after_seq=${encodeURIComponent(String(cursor))}`
    const rawPath = `/api/v1/runs/${encodeURIComponent(options.runId)}/stream${search}`
    const routedPath = rewriteApiPathForEndpoint(rawPath, endpointScope, { gatewayBase: gatewayUrl() })
    const headers = storageHeaders(rawPath, { storageId, endpointId: endpointScope })
    headers.set('accept', 'text/event-stream')
    if (cursor != null) headers.set('last-event-id', String(cursor))
    try {
      await assertHostAccess(routedPath, connectionAbort.signal)
      if (stopped || connectionAbort.signal.aborted) return
      const response = await fetchImpl(`${gatewayUrl()}${routedPath}`, {
        headers,
        signal: connectionAbort.signal,
      })
      if (stopped || connectionAbort.signal.aborted) { await response.body?.cancel().catch(() => {}); return }
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new Error(text || i18n.global.t('home.stream.httpFailed', { status: response.status }))
      }
      const reader = response.body?.getReader()
      if (!reader) throw new Error(i18n.global.t('home.stream.noBody'))
      status.value = 'open'
      attempt = 0
      error.value = null
      const decoder = new TextDecoder()
      let buffer = ''
      let trailingCr = false
      const appendNormalized = (chunk: string, final = false) => {
        if (trailingCr) {
          chunk = chunk.startsWith('\n') ? chunk.slice(1) : chunk
          buffer += '\n'
          trailingCr = false
        }
        if (!chunk) return
        if (!final && chunk.endsWith('\r')) {
          trailingCr = true
          chunk = chunk.slice(0, -1)
        }
        if (chunk.indexOf('\r') !== -1) {
          chunk = chunk.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
        }
        buffer += chunk
      }
      while (true) {
        const { done, value } = await reader.read()
        if (stopped || connectionAbort.signal.aborted) { await reader.cancel().catch(() => {}); return }
        if (done) break
        appendNormalized(decoder.decode(value, { stream: true }))
        let boundary: number
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          const chunk = parseRunSseBlock(block, options.runId)
          if (!chunk) continue
          dispatch(chunk)
          if (isTerminal(chunk.kind)) {
            stopped = true
            activeStreams.delete(handle)
            status.value = 'closed'
            await reader.cancel().catch(() => {})
            return
          }
        }
      }
      appendNormalized(decoder.decode(), true)
      const finalBlock = buffer.trim()
      if (finalBlock && !stopped) {
        const chunk = parseRunSseBlock(finalBlock, options.runId)
        if (chunk) {
          dispatch(chunk)
          if (isTerminal(chunk.kind)) {
            stopped = true
            activeStreams.delete(handle)
            status.value = 'closed'
            return
          }
        }
      }
      if (!stopped) scheduleReconnect(new Error(i18n.global.t('home.stream.closedEarly')))
    } catch (cause) {
      if (stopped || connectionAbort.signal.aborted) return
      if (cause instanceof DOMException && cause.name === 'AbortError') return
      scheduleReconnect(cause instanceof Error ? cause : new Error(String(cause)))
    } finally {
      connecting = false
      if (reconnectRequested && !stopped) { reconnectRequested = false; void connectWithCursor(lastSeq.value) }
    }
  }

  function connect(cursor?: string | number | null) {
    stopped = false
    activeStreams.set(handle, storageId)
    if (cursor !== undefined) lastSeq.value = cursor == null ? null : Number(cursor)
    if (connecting) { reconnectRequested = true; return }
    void connectWithCursor(lastSeq.value)
  }

  function disconnect() {
    stopped = true
    reconnectRequested = false
    activeStreams.delete(handle)
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = null
    abort?.abort()
    abort = null
    status.value = 'closed'
  }

  const handle: RunStreamHandle = {
    status,
    lastSeq,
    error,
    seen,
    connect,
    disconnect,
    resetDedup,
    pushChunkForTest: dispatch,
  }
  return handle
}
