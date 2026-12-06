import { describe, expect, it } from 'vitest'
import type { DesktopPosition, DesktopStrategy, DesktopTradingSettings } from './contracts'
import { targetProfitLabel } from './targetProfitLabel'
import { targetSizeLabel } from '../../shared/charts/targetSize'

describe('target strategy size (Sprint 16, 3/4)', () => {
  it('names every size, and treats a missing or unknown one as Full', () => {
    expect([targetSizeLabel('full'), targetSizeLabel('half'), targetSizeLabel('three_quarter')]).toEqual(['Full', 'Half', '3/4'])
    expect([targetSizeLabel(undefined), targetSizeLabel(null), targetSizeLabel('quarter')]).toEqual(['Full', 'Full', 'Full'])
  })

  it('the take profit line says 3/4 (never Full) for a 3/4 strategy', () => {
    const settings = { desktop_pnl_display_mode: 'percent' } as DesktopTradingSettings
    const long = { side: 'LONG', quantity: 65, avg_entry_price: 100 } as DesktopPosition
    const pct = { strategy_type: 'TargetProfit', target_profit_is_pct: true, target_profit_value: 1.3, target_profit_size: 'three_quarter' } as DesktopStrategy
    expect(targetProfitLabel(pct, long, settings, 100_000)).toContain('3/4')
  })
})
