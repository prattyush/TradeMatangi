import { describe, expect, it } from 'vitest'
import { afterSavedExit } from '../../shared/analysis/labeling/pendingExit'

const rows = [{ round_trip_index: 0, right: null }, { round_trip_index: 1, right: 'CE' }]

describe('pending exit rows after a saved exit label', () => {
  it('drops the saved trade once its Expected is saved too', () => {
    expect(afterSavedExit(rows, 0, null, true)).toEqual([rows[1]])
    expect(afterSavedExit(rows, 1, 'CE', true)).toEqual([rows[0]])
  })
  it('keeps every row when the trade still has no Expected pattern', () => {
    expect(afterSavedExit(rows, 0, null, false)).toEqual(rows)
  })
  it('leaves other trades alone, whatever the leg', () => {
    expect(afterSavedExit(rows, 1, 'PE', true)).toEqual(rows)
  })
})
