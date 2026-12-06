import { describe, expect, it } from 'vitest'
import { emptySpace, moveSpace, syncSpace, type SpatialSeed } from './spatial'
import { exportToSpatialLayout, importLegacySpatialLayout } from './spatialDocument'

describe('SpatialLayout migration compatibility', () => {
  it('bridges legacy SpatialLayout losslessly in both directions', () => {
    const seeds: SpatialSeed[] = [
      { id: 'anchor', groupId: 'run-a', role: 'anchor' },
      { id: 'task-1', groupId: 'run-a', role: 'task' },
      { id: 'legacy-card', groupId: 'run-legacy' },
    ]
    let legacy = syncSpace(emptySpace('session-42'), seeds)
    legacy = moveSpace(legacy, [{ id: 'task-1', x: -245.5, y: 112.25, width: 480, height: 220 }])
    legacy.items['task-1'].compact = false
    legacy.viewport = { x: -180, y: 95, zoom: 0.75 }

    const doc = importLegacySpatialLayout(legacy, { writerId: 'bridge-test' })
    // Add non-work whiteboard sticky; exportToSpatialLayout should keep `work` items cleanly
    doc.upsertObject({ id: 'note-1', kind: 'sticky', x: 50, y: 50, width: 200, height: 200 })

    const roundTrip = exportToSpatialLayout(doc)
    expect(roundTrip).toEqual(legacy)
    expect(roundTrip.items['legacy-card']).not.toHaveProperty('compact')
    expect(roundTrip.items['task-1'].compact).toBe(false)
  })
})
