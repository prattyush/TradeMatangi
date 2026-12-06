import assert from 'node:assert/strict'
import test from 'node:test'
import { nearestLine, stoplossSideProblem } from './lineShiftRules.ts'

test('a stoploss on the wrong side of the last price is refused, a target or limit order is not checked', () => {
  const sell = { side: 'SELL', order_type: 'STOPLOSS', is_stoploss: true }
  assert.equal(stoplossSideProblem(sell, 100, 95), null)
  assert.match(stoplossSideProblem(sell, 100, 100), /below the last price 100.00/)
  assert.match(stoplossSideProblem(sell, 100, 105), /below the last price/)
  const buy = { side: 'BUY', order_type: 'STOPLOSS', is_stoploss: true }
  assert.equal(stoplossSideProblem(buy, 100, 105), null)
  assert.match(stoplossSideProblem(buy, 100, 99), /above the last price/)
  assert.equal(stoplossSideProblem({ side: 'SELL', order_type: 'LIMIT' }, 100, 120), null)
  assert.equal(stoplossSideProblem({ side: 'SELL', order_type: 'TARGET' }, 100, 120), null)
  assert.equal(stoplossSideProblem(sell, null, 120), null, 'no last price: nothing to compare with')
  assert.equal(stoplossSideProblem({ side: 'SELL', order_type: 'TARGET', is_stoploss: true }, 100, 120) !== null, true, 'the stoploss flag counts')
})

test('the nearest line within reach is picked; lines off the scale are skipped', () => {
  const lines = [{ id: 'a', y: 100 }, { id: 'b', y: 106 }, { id: 'c', y: null }, { id: 'd', y: 300 }]
  assert.equal(nearestLine(lines, 104)?.id, 'b')
  assert.equal(nearestLine(lines, 101)?.id, 'a')
  assert.equal(nearestLine(lines, 200), null)
  assert.equal(nearestLine(lines, 108, 1), null)
})
