import type { AnalysisTrade } from '../api'

export interface ContractTab { key: string; label: string; right: string; strike: number; expiry: string; exchange?: string; product?: string; trades: AnalysisTrade[] }
/** A contract to chart that has no trade of its own (the other side of the traded strike on the day's Notes chart). */
export interface ExtraContract { right: string; strike: number; expiry: string; exchange?: string; product?: string }

/** The strikes a session started with (an options session always has a CE and a PE, whichever was traded). */
export interface SessionStrikes { strike?: number | null; strike_ce?: number | null; strike_pe?: number | null; expiry?: string | null }

/**
 * The CE / PE the day's trades did not touch, so the Notes chart always has both sides: for each expiry traded on only one side, the other
 * side at the session's own strike (`strike_pe` / `strike_ce`, else its `strike`), taken from a session of that expiry. Without a session
 * strike (an older backend) it falls back to the traded contract's strike.
 */
export function missingSideContracts(trades: AnalysisTrade[], sessions: readonly SessionStrikes[] = []): ExtraContract[] {
  const traded = contractTabs(trades)
  const extra: ExtraContract[] = []
  for (const tab of traded) {
    const other = tab.right === 'CE' ? 'PE' : tab.right === 'PE' ? 'CE' : ''
    if (!other || traded.some(t => t.right === other && t.expiry === tab.expiry) || extra.some(e => e.right === other && e.expiry === tab.expiry)) continue
    const session = sessions.find(s => s.expiry === tab.expiry && (other === 'PE' ? s.strike_pe ?? s.strike : s.strike_ce ?? s.strike) != null)
    const strike = session ? (other === 'PE' ? session.strike_pe ?? session.strike : session.strike_ce ?? session.strike) : null
    extra.push({ right: other, strike: strike ?? tab.strike, expiry: tab.expiry, exchange: tab.exchange, product: tab.product })
  }
  return extra
}

export function contractTabs(trades: AnalysisTrade[], extra: readonly ExtraContract[] = []): ContractTab[] {
  const tabs = new Map<string, ContractTab>()
  const tabKey = (c: ExtraContract) => [c.right, c.strike, c.expiry, c.exchange ?? '', c.product ?? ''].join(':')
  for (const trade of trades) {
    if (!trade.right || trade.strike == null || !trade.expiry) continue
    const key = [trade.right, trade.strike, trade.expiry, trade.exchange ?? '', trade.product ?? ''].join(':')
    if (!tabs.has(key)) tabs.set(key, {key, label: `${trade.right} ${trade.strike}`, right:trade.right,strike:trade.strike,expiry:trade.expiry,exchange:trade.exchange,product:trade.product,trades:[]})
    tabs.get(key)!.trades.push(trade)
  }
  for (const contract of extra) {
    const key = tabKey(contract)
    if (!tabs.has(key)) tabs.set(key, { key, label: `${contract.right} ${contract.strike}`, ...contract, trades: [] })
  }
  return [...tabs.values()].sort((a,b)=>a.right.localeCompare(b.right)||a.strike-b.strike||a.expiry.localeCompare(b.expiry)||a.key.localeCompare(b.key))
}
