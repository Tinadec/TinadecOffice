// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { normalizeEventEnvelope } from './api'

describe('event envelope compatibility', () => {
  it('accepts the older top-level type/seq/ts shape', () => {
    const legacy = {
      v: '1.0',
      type: 'run.started',
      seq: 3,
      ts: '2026-01-01T00:00:00Z',
      request_id: 'req',
      trace_id: 'tr',
      capabilities: ['a'],
      payload: { sequence: 99 },
    }
    const event = normalizeEventEnvelope(legacy)
    expect(event.type).toBe('run.started')
    expect(event.seq).toBe(3)
    expect(event.ts).toBe('2026-01-01T00:00:00Z')
    expect(event.request_id).toBe('req')
    expect(event.trace_id).toBe('tr')
    expect(event.capabilities).toEqual(['a'])
  })
})
