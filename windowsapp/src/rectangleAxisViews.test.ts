// A drawing never highlights the price scale or the time axis: the Lightweight rectangle offers no axis views at all.
import { describe, expect, it } from 'vitest'
import { RectanglePrimitive } from '../../frontend/src/indicators/rectanglePrimitive'

describe('Lightweight rectangle', () => {
  it('has no price-scale tag and no time-axis tag', () => {
    const rectangle = new RectanglePrimitive({ time: 1_000, price: 100 }, { time: 2_000, price: 120 })
    expect(rectangle.priceAxisViews()).toEqual([])
    expect(rectangle.timeAxisViews()).toEqual([])
  })
})
