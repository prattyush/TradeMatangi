import { describe, expect, it } from 'vitest'
import { orderLineLabel } from './orderLineLabel'
import type { DesktopOrder, DesktopPosition, DesktopTradingSettings } from './contracts'

const position = { side: 'LONG', quantity: 100, avg_entry_price: 100, entry_commission: 0 } as DesktopPosition
const order = (extra: Partial<DesktopOrder> = {}) => ({ side: 'SELL', order_type: 'STOPLOSS', quantity: 40, trigger_price: 95, limit_price: 0, is_stoploss: true, ...extra }) as DesktopOrder
const percent = { desktop_pnl_display_mode: 'percent' } as DesktopTradingSettings
const value = { desktop_pnl_display_mode: 'value' } as DesktopTradingSettings

describe('orderLineLabel', () => {
  it('shows order, whole-position and session P&L in percent mode', () => {
    expect(orderLineLabel(order(), position, percent, 20000, 110, 1000, 0)).toBe('SL 40 -1.0% | -2.5% | -2.6%')
  })
  it('drops the session figure without a price or total, and in compact mode', () => {
    expect(orderLineLabel(order(), position, percent, 20000)).toBe('SL 40 -1.0% | -2.5%')
    expect(orderLineLabel(order(), position, percent, 20000, 110, 1000, 0, true)).toBe('SL 40 -1.0%')
  })
  it('uses currency in value mode and handles shorts', () => {
    expect(orderLineLabel(order({ order_type: 'LIMIT', is_stoploss: false, limit_price: 110, quantity: 100 }), position, value, 20000)).toBe('L +1000 | +1000')
    const short = { ...position, side: 'SHORT', quantity: 50 } as DesktopPosition
    expect(orderLineLabel(order({ side: 'BUY', quantity: 25, trigger_price: 110 }), short, percent, 10000)).toBe('SL 25 -2.5% | -5.0%')
  })
  it('shows no P&L at all in Milestones mode', () => {
    const milestones = { desktop_pnl_display_mode: 'milestones' } as DesktopTradingSettings
    expect(orderLineLabel(order(), position, milestones, 20000, 110, 1000, 0)).toBe('SL 40')
    expect(orderLineLabel(order({ order_type: 'LIMIT', is_stoploss: false, limit_price: 110, quantity: 100 }), position, milestones, 20000)).toBe('L 100')
  })
  describe('Milestones: a line whose fill would take the day to half of Max loss', () => {
    // capital 20000, Max loss 10% (2000): half is a day total of -1000. Long 100 from 100, price now 110, day P&L +1000.
    const milestones = { desktop_pnl_display_mode: 'milestones', guardrail_ban_capital_pct: 10 } as DesktopTradingSettings
    it('stays plain while the resulting total is above the half-way line', () => {
      expect(orderLineLabel(order({ trigger_price: 95 }), position, milestones, 20000, 110, 1000, 0)).toBe('SL 40')
    })
    it('shows the order, position and total loss % like P&L % mode once it would cross', () => {
      const text = orderLineLabel(order({ trigger_price: 85 }), position, milestones, 20000, 110, 1000, 0)
      expect(text).toMatch(/^SL 40 -3\.0% \| -7\.5% \| -7\.\d%$/)
      expect(text).toBe(orderLineLabel(order({ trigger_price: 85 }), position, percent, 20000, 110, 1000, 0))
    })
    it('applies to a limit exit and to a short, and leaves the popup (compact) and a missing price alone', () => {
      expect(orderLineLabel(order({ order_type: 'LIMIT', is_stoploss: false, limit_price: 80, quantity: 100 }), position, milestones, 20000, 110, 1000, 0)).toMatch(/^L -\d+\.\d% \| -\d+\.\d% \| -\d+\.\d%$/)
      const short = { ...position, side: 'SHORT' } as DesktopPosition
      expect(orderLineLabel(order({ side: 'BUY', trigger_price: 130 }), short, milestones, 20000, 90, 1000, 0)).toMatch(/^SL 40 .*%$/)
      expect(orderLineLabel(order({ trigger_price: 85 }), position, milestones, 20000, 110, 1000, 0, true)).toBe('SL 40')
      expect(orderLineLabel(order({ trigger_price: 85 }), position, milestones, 20000)).toBe('SL 40')
    })
    it('stays plain with no Max loss set', () => {
      expect(orderLineLabel(order({ trigger_price: 85 }), position, { desktop_pnl_display_mode: 'milestones' } as DesktopTradingSettings, 20000, 110, 1000, 0)).toBe('SL 40')
    })
  })
  it('keeps the plain label for non-exit orders', () => {
    expect(orderLineLabel(order({ side: 'BUY', order_type: 'LIMIT', quantity: 75 }), position, percent, 20000)).toBe('BL 75')
  })
})
