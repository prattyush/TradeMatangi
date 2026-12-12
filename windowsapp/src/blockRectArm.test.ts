import { afterEach, describe, expect, it, vi } from 'vitest'
import { armBlockRect, blockRectBounds, blockRectTarget, disarmBlockRect, isBlockRectArmed, onBlockRectArmChange, reportBlockRect } from '../../shared/charts/blockRectArm'

const drawn = (over = {}) => ({ instrument: { kind: 'option', right: 'CE', strike: 24000, expiry: '2026-12-10' }, points: [{ timestamp: 1, price: 105 }, { timestamp: 2, price: 95 }], intervalSecs: 180, ...over })

describe('Draw block rectangle arming', () => {
  afterEach(() => disarmBlockRect())

  it('takes the next rectangle once, and only when armed', () => {
    const handler = vi.fn()
    expect(reportBlockRect(drawn())).toBe(false)
    armBlockRect(handler)
    expect(isBlockRectArmed()).toBe(true)
    expect(reportBlockRect(drawn())).toBe(true)
    expect(handler).toHaveBeenCalledTimes(1)
    expect(isBlockRectArmed()).toBe(false)
    expect(reportBlockRect(drawn())).toBe(false)
  })

  it('ignores a rectangle without two points or a chart interval, and stays armed', () => {
    armBlockRect(() => undefined)
    expect(reportBlockRect(drawn({ points: [{ timestamp: 1, price: 100 }] }))).toBe(false)
    expect(reportBlockRect(drawn({ intervalSecs: 0 }))).toBe(false)
    expect(isBlockRectArmed()).toBe(true)
  })

  it('never takes a rectangle drawn on a Day or Week chart (the trading charts History view), and stays armed', () => {
    const handler = vi.fn()
    armBlockRect(handler)
    expect(reportBlockRect(drawn({ intervalSecs: 86400 }))).toBe(false)
    expect(reportBlockRect(drawn({ intervalSecs: 7 * 86400 }))).toBe(false)
    expect(handler).not.toHaveBeenCalled()
    expect(isBlockRectArmed()).toBe(true)
    expect(reportBlockRect(drawn({ intervalSecs: 3600 }))).toBe(true) // the largest minute chart still counts
  })

  it('tells listeners when it is armed and disarmed', () => {
    const seen: boolean[] = []
    const off = onBlockRectArmChange(() => seen.push(isBlockRectArmed()))
    armBlockRect(() => undefined)
    disarmBlockRect()
    off()
    expect(seen).toEqual([true, false])
  })

  it('gives the backend the right, strike and expiry of an option chart and nothing for the underlying', () => {
    expect(blockRectTarget({ kind: 'option', right: 'PE', strike: 24100, expiry: '2026-12-10' })).toEqual({ right: 'PE', strike: 24100, expiry: '2026-12-10' })
    expect(blockRectTarget({ kind: 'index', symbol: 'NIFTY' })).toEqual({ right: null, strike: null, expiry: null })
  })

  it('uses the box top and bottom whichever corner was drawn first', () => {
    expect(blockRectBounds([{ price: 105 }, { price: 95 }])).toEqual({ price_min: 95, price_max: 105 })
  })
})
