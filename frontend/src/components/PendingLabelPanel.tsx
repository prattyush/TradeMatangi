import { useFlashError } from '../hooks/useFlashError'
/**
 * PendingLabelPanel — compact in-session trade labeling surface.
 *
 * Shows two sub-sections:
 *  - "Pending exit labels": closed round-trips that haven't been exit-labeled yet.
 *    Each row is a compact button that opens a popup modal with Actual pattern + exit tag.
 *  - "Label current open trade": each currently-open leg with a button that opens a
 *    popup modal with Expected pattern + entry tag.
 *
 * Phase 28 Sprint 17: when the closed trade has no Expected pattern saved (the entry was never labelled), the exit popup also has an
 * **Expected** tab, so Actual and Expected can be entered together. When Expected exists the popup is as before.
 *
 * All data is sent via the existing `api.saveLabels` endpoint with the
 * `(session_id, round_trip_index)` composite key — the backend upsert preserves
 * whichever fields are already saved, so partial saves (entry-only or
 * exit-only) work without clobbering prior data.
 */
import { useState, useEffect } from 'react'
import api from '../services/api'
import type { PendingExitRt } from '../hooks/useSimulation'
import { patternName } from '../../../shared/analysis/patternName'
import { tradeOutcome, TRADE_OUTCOME_COLORS } from '../../../shared/tradeOutcome'
import BehaviorManagerModal from '../../../shared/analysis/behavior/BehaviorManagerModal'
import BehaviorPicker from '../../../shared/analysis/behavior/BehaviorPicker'
import { useBehaviorData } from '../../../shared/analysis/behavior/useBehaviorData'
import StatsPanel from '../../../shared/deepdive/ui/StatsPanel'
import type { StatsAllEntry } from '../../../shared/deepdive/types'

interface Props {
  sessionId: string
  pendingExitLabels: PendingExitRt[]
  /** Milestones display mode: show Profit / Loss for a closed trade instead of its amount. */
  hideAmounts?: boolean
  openLegs: { right: string | null; rtIndex: number; label: string; action?: 'BUY' | 'SELL' }[]
  savedEntryRtKeys: string[]
  onSaveEntry: (
    rtIndex: number,
    right: string | null,
    fields: { expected_category: string; expected_strategy: string; entry_tag: string },
  ) => Promise<void> | void
  onSaveExit: (
    rtIndex: number,
    right: string | null,
    fields: { actual_category: string; actual_strategy: string; exit_tag: string; expected_category?: string; expected_strategy?: string; entry_tag?: string },
  ) => Promise<void> | void
}

const inputStyle: React.CSSProperties = {
  width: '100%', padding: '6px 8px',
  background: '#0d1117', border: '1px solid #30363d',
  borderRadius: 4, color: '#e6edf3', fontSize: 12,
  boxSizing: 'border-box',
}

const selectStyle: React.CSSProperties = {
  flex: 1, padding: '6px 6px',
  background: '#0d1117', border: '1px solid #30363d',
  borderRadius: 4, color: '#e6edf3', fontSize: 12,
}

/** The Expected tab of the exit popup, once filled. */
interface ExpectedFields { cat: string; strat: string; tag: string; behaviors: Record<string, boolean> }

const rtKey = (sessionId: string, rtIndex: number, right: string | null) =>
  `${sessionId}#${rtIndex}#${right ?? 'EQ'}`

export default function PendingLabelPanel({
  sessionId,
  pendingExitLabels,
  hideAmounts = false,
  openLegs,
  savedEntryRtKeys,
  onSaveEntry,
  onSaveExit,
}: Props) {
  const [strategies, setStrategies] = useState<string[]>([])
  const [categories, setCategories] = useState<string[]>([])
  const [entryTags, setEntryTags] = useState<string[]>([])
  const [exitTags, setExitTags] = useState<string[]>([])
  const [exitsExpanded, setExitsExpanded] = useState(false)
  // Phase 26: the user's Deep Dive percentages for the Expected Pattern. Loaded on its own, never awaited by anything else:
  // a failure or an older server just means no panel, and saving a label does not depend on it.
  const [deepDive, setDeepDive] = useState<StatsAllEntry[]>([])
  useEffect(() => { let alive = true; api.getDeepDiveStats().then(rows => { if (alive) setDeepDive(Array.isArray(rows) ? rows : []) }, () => undefined); return () => { alive = false } }, [])
  useEffect(() => { setExitsExpanded(false) }, [sessionId])
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useFlashError(error, 'PendingLabelPanel')

  const [openPopup, setOpenPopup] = useState<{
    mode: 'entry' | 'exit'
    rtIndex: number
    right: string | null
    label: string
    action?: 'BUY' | 'SELL'
    pnl?: number
    closedAt?: number
    strategyName?: string
  } | null>(null)

  useEffect(() => {
    Promise.all([
      api.patternListStrategies().catch(() => ({ strategies: [] })),
      api.patternListCategories().catch(() => ({ categories: [] })),
      api.getEntryTags().catch(() => []),
      api.getExitTags().catch(() => []),
    ]).then(([ss, cs, ets, xts]) => {
      setStrategies((ss as { strategies: string[] }).strategies)
      setCategories((cs as { categories: string[] }).categories)
      setEntryTags(ets as string[])
      setExitTags(xts as string[])
    }).catch(() => {})
  }, [])

  // Phase 28 Sprint 17: does the closed trade of an open exit popup still lack an Expected pattern? Read from the saved label (not the
  // in-memory entry keys); on any failure the Expected tab is simply not offered and the popup works as before.
  const [expectedMissing, setExpectedMissing] = useState(false)
  const [openedBy, setOpenedBy] = useState<string | undefined>(undefined)
  // The Actual pattern already saved for the trade (an exit saved before its Expected was entered), so reopening does not ask for it again.
  const [savedActual, setSavedActual] = useState<{ cat: string; strat: string; tag: string } | undefined>(undefined)
  const exitPopupIndex = openPopup?.mode === 'exit' ? openPopup.rtIndex : null
  useEffect(() => {
    setExpectedMissing(false)
    setOpenedBy(undefined)
    setSavedActual(undefined)
    if (exitPopupIndex === null) return
    let alive = true
    api.getLabels(sessionId).then(labels => {
      if (!alive) return
      const existing = labels.find(l => l.round_trip_index === exitPopupIndex)
      setExpectedMissing(!(existing?.expected_category || existing?.expected_strategy))
      if (existing?.actual_category || existing?.actual_strategy) {
        setSavedActual({ cat: existing.actual_category ?? '', strat: existing.actual_strategy ?? '', tag: existing.exit_tag || 'AS_PER_PATTERN' })
      }
    }, () => undefined)
    api.getRoundTrips(sessionId).then(trips => {
      if (alive) setOpenedBy(trips.find(trip => trip.index === exitPopupIndex)?.entry_trades[0]?.side)
    }, () => undefined)
    return () => { alive = false }
  }, [sessionId, exitPopupIndex])

  const hasPendingExits = pendingExitLabels.length > 0
  const openLegsNeedingLabel = openLegs.filter(o => {
    const key = rtKey(sessionId, o.rtIndex, o.right)
    return !savedEntryRtKeys.includes(key)
  })
  const hasOpenEntries = openLegsNeedingLabel.length > 0

  if (!hasPendingExits && !hasOpenEntries) {
    return null
  }

  const handleSaveEntry = async (
    rtIndex: number,
    right: string | null,
    expCat: string,
    expStrat: string,
    entryTag: string,
    behaviors: Record<string, boolean>,
  ) => {
    const key = rtKey(sessionId, rtIndex, right)
    setSavingKey(key)
    setError(null)
    try {
      await onSaveEntry(rtIndex, right, {
        expected_category: expCat,
        expected_strategy: expStrat,
        entry_tag: entryTag,
      })
      // The label is saved first; a failing behavior save keeps the popup open so Save can be retried.
      if (Object.keys(behaviors).length) await api.saveBehaviorMarks(sessionId, rtIndex, behaviors)
      setOpenPopup(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setSavingKey(null)
    }
  }

  const handleSaveExit = async (
    rtIndex: number,
    right: string | null,
    actCat: string,
    actStrat: string,
    exitTag: string,
    behaviors: Record<string, boolean>,
    expected?: ExpectedFields,
  ) => {
    const key = rtKey(sessionId, rtIndex, right)
    setSavingKey(key)
    setError(null)
    try {
      await onSaveExit(rtIndex, right, {
        actual_category: actCat,
        actual_strategy: actStrat,
        exit_tag: exitTag,
        // Only sent when the Expected tab was filled, so an ordinary exit save is exactly what it was.
        ...(expected ? { expected_category: expected.cat, expected_strategy: expected.strat, entry_tag: expected.tag } : {}),
      })
      const marks = { ...(expected?.behaviors ?? {}), ...behaviors }
      if (Object.keys(marks).length) await api.saveBehaviorMarks(sessionId, rtIndex, marks)
      setOpenPopup(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setSavingKey(null)
    }
  }

  return (
    <>
      <div style={{
        borderTop: '1px solid #30363d', paddingTop: 8,
        display: 'flex', flexDirection: 'column', gap: 4,
      }}>
        {hasPendingExits && (
          <div style={{ fontSize: 10, color: '#8b949e', fontWeight: 600, marginBottom: 2 }}>
            📝 Pending exit ({pendingExitLabels.length})
          </div>
        )}
        {pendingExitLabels.length > 2 && <button
          type="button"
          aria-expanded={exitsExpanded}
          onClick={() => setExitsExpanded(value => !value)}
          style={{ background: 'none', border: 'none', color: '#58a6ff', cursor: 'pointer', textAlign: 'left', padding: '2px 0', fontSize: 11 }}
        >{exitsExpanded ? 'Show fewer pending exits' : `Show all ${pendingExitLabels.length} pending exits`}</button>}
        {(exitsExpanded ? pendingExitLabels : pendingExitLabels.slice(0, 2)).map(rt => {
          const ageMin = Math.max(1, Math.round((Date.now() - rt.closed_at) / 60000))
          const legName = rt.right || 'EQ'
          // The Expected strategy, when one was entered, says more than CE / PE: it shows which setup keeps failing.
          const strategyName = patternName(rt.expected_category, rt.expected_strategy)
          const outcome = tradeOutcome(rt.pnl)
          return (
            <button
              key={rtKey(sessionId, rt.round_trip_index, rt.right)}
              onClick={() => setOpenPopup({
                mode: 'exit', rtIndex: rt.round_trip_index, right: rt.right,
                label: legName, pnl: rt.pnl, closedAt: rt.closed_at, strategyName,
              })}
              disabled={savingKey === rtKey(sessionId, rt.round_trip_index, rt.right)}
              style={{
                background: '#161b22', border: '1px solid #30363d',
                borderRadius: 4, padding: '6px 10px', cursor: 'pointer',
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                fontSize: 11, color: '#e6edf3', textAlign: 'left',
              }}
              data-testid="pendingexit-btn"
            >
              {strategyName ? (
                <span style={{ minWidth: 0, flex: 1, marginRight: 8 }}>
                  <span title={strategyName} data-testid="pendingexit-strategy" style={{ display: 'block', color: '#58a6ff', fontWeight: 600, lineHeight: 1.25, overflowWrap: 'anywhere' }}>{strategyName}</span>
                  <span style={{ display: 'block', fontSize: 10, color: '#484f58' }}>{legName} · {ageMin}m ago</span>
                </span>
              ) : (
                <span>{legName} <span style={{ color: '#484f58' }}>{ageMin}m ago</span></span>
              )}
              {hideAmounts ? (
                <span data-testid="pendingexit-outcome" style={{ color: TRADE_OUTCOME_COLORS[outcome.tone], fontWeight: 600, flexShrink: 0 }}>{outcome.text}</span>
              ) : (
                <span style={{ color: rt.pnl >= 0 ? '#26a641' : '#f85149', flexShrink: 0 }}>
                  {rt.pnl >= 0 ? '+' : ''}{rt.pnl.toFixed(2)}
                </span>
              )}
            </button>
          )
        })}

        {hasOpenEntries && (
          <div style={{ fontSize: 10, color: '#8b949e', fontWeight: 600, marginTop: hasPendingExits ? 4 : 0, marginBottom: 2 }}>
            🏷 Label open trade
          </div>
        )}
        {openLegsNeedingLabel.map(o => (
          <button
            key={rtKey(sessionId, o.rtIndex, o.right)}
            onClick={() => setOpenPopup({
              mode: 'entry', rtIndex: o.rtIndex, right: o.right,
              label: o.label, action: o.action,
            })}
            disabled={savingKey === rtKey(sessionId, o.rtIndex, o.right)}
            style={{
              background: '#161b22', border: '1px solid #30363d',
              borderRadius: 4, padding: '6px 10px', cursor: 'pointer',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              fontSize: 11, color: '#e6edf3', textAlign: 'left',
            }}
            data-testid="entry-btn"
          >
            <span>{o.label}</span>
            <span style={{ color: '#58a6ff' }}>🏷</span>
          </button>
        ))}


      </div>

      {openPopup && (
        <LabelPopup
          sessionId={sessionId}
          mode={openPopup.mode}
          rtIndex={openPopup.rtIndex}
          right={openPopup.right}
          label={openPopup.label}
          action={openPopup.action}
          deepDive={deepDive}
          pnl={openPopup.pnl}
          closedAt={openPopup.closedAt}
          strategyName={openPopup.strategyName}
          hideAmounts={hideAmounts}
          categories={categories}
          strategies={strategies}
          entryTags={entryTags}
          exitTags={exitTags}
          expectedMissing={openPopup.mode === 'exit' && expectedMissing}
          savedActual={openPopup.mode === 'exit' ? savedActual : undefined}
          openedBy={openedBy}
          saving={savingKey === rtKey(sessionId, openPopup.rtIndex, openPopup.right)}
          onClose={() => setOpenPopup(null)}
          onSaveEntry={handleSaveEntry}
          onSaveExit={handleSaveExit}
        />
      )}
    </>
  )
}

function LabelPopup({
  sessionId,
  mode,
  rtIndex,
  right,
  label,
  action,
  deepDive,
  pnl,
  closedAt,
  strategyName,
  hideAmounts,
  categories,
  strategies,
  entryTags,
  exitTags,
  expectedMissing,
  savedActual,
  openedBy,
  saving,
  onClose,
  onSaveEntry,
  onSaveExit,
}: {
  sessionId: string
  mode: 'entry' | 'exit'
  rtIndex: number
  right: string | null
  label: string
  action?: 'BUY' | 'SELL'
  deepDive: StatsAllEntry[]
  pnl?: number
  closedAt?: number
  /** The Expected category + strategy entered for this trade, shown in the header in place of the leg. */
  strategyName?: string
  hideAmounts?: boolean
  categories: string[]
  strategies: string[]
  entryTags: string[]
  exitTags: string[]
  /** Exit popup of a trade with no Expected saved: offer the Expected tab too. */
  expectedMissing: boolean
  /** The Actual already saved for this trade, put in the form once it has been read (only while the form is still empty). */
  savedActual?: { cat: string; strat: string; tag: string }
  /** The side that opened the trade (for the Deep Dive percentages of the Expected tab). */
  openedBy?: string
  saving: boolean
  onClose: () => void
  onSaveEntry: (rtIndex: number, right: string | null, expCat: string, expStrat: string, entryTag: string, behaviors: Record<string, boolean>) => void
  onSaveExit: (rtIndex: number, right: string | null, actCat: string, actStrat: string, exitTag: string, behaviors: Record<string, boolean>, expected?: ExpectedFields) => void
}) {
  const [cat, setCat] = useState('')
  const [strat, setStrat] = useState('')
  const [tag, setTag] = useState('AS_PER_PATTERN')
  // Behavior questions of this popup's type: entry questions when labeling an entry, exit questions for an exit.
  const behavior = useBehaviorData(api, sessionId)
  const [behaviors, setBehaviors] = useState<Record<string, boolean>>({})
  const [managing, setManaging] = useState(false)
  // The Expected tab (exit popup of a trade that never got an Expected pattern).
  const [tab, setTab] = useState<'actual' | 'expected'>('actual')
  const [expCat, setExpCat] = useState('')
  const [expStrat, setExpStrat] = useState('')
  const [expTag, setExpTag] = useState('AS_PER_PATTERN')
  const [expBehaviors, setExpBehaviors] = useState<Record<string, boolean>>({})

  useEffect(() => {
    if (!savedActual) return
    setCat(current => current || savedActual.cat)
    setStrat(current => current || savedActual.strat)
    setTag(current => (current && current !== 'AS_PER_PATTERN' ? current : savedActual.tag))
  }, [savedActual])

  const isEntry = mode === 'entry'
  const showTabs = !isEntry && expectedMissing
  const expectedFilled = showTabs && Boolean(expCat || expStrat)
  // Expected alone would be stored as the Actual too (the server fills a blank Actual from Expected) and count as a right guess: ask for both.
  const needsActual = expectedFilled && !(cat && strat)
  const ageMin = closedAt ? Math.max(1, Math.round((Date.now() - closedAt) / 60000)) : null

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 9998,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: 'rgba(0,0,0,0.6)',
      }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}
    >
      <div style={{
        width: 440, maxHeight: '80vh', overflow: 'auto',
        padding: 20, background: '#161b22',
        border: '1px solid #30363d', borderRadius: 10,
      }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: isEntry ? '#58a6ff' : '#f0883e', marginBottom: 4 }}>
          {isEntry ? '🏷 Label Entry' : '📝 Label Exit'}
        </div>
        <div style={{ fontSize: 12, color: '#8b949e', marginBottom: 16 }}>
          {strategyName ? (
            <>
              <span data-testid="label-popup-strategy" style={{ color: '#58a6ff', fontWeight: 600 }}>{strategyName}</span>
              <span style={{ marginLeft: 6, color: '#484f58' }}>· {label}</span>
            </>
          ) : label}
          {pnl !== undefined && (hideAmounts ? (
            <span data-testid="label-popup-outcome" style={{ marginLeft: 8, color: TRADE_OUTCOME_COLORS[tradeOutcome(pnl).tone], fontWeight: 600 }}>
              {tradeOutcome(pnl).text}
            </span>
          ) : (
            <span style={{ marginLeft: 8, color: pnl >= 0 ? '#26a641' : '#f85149' }}>
              {pnl >= 0 ? '+' : ''}{pnl.toFixed(2)}
            </span>
          ))}
          {ageMin !== null && (
            <span style={{ marginLeft: 8, color: '#484f58' }}>closed {ageMin}m ago</span>
          )}
        </div>

        {showTabs && (
          <div role="tablist" aria-label="Pattern" style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
            {(['actual', 'expected'] as const).map(name => (
              <button
                key={name} type="button" role="tab" aria-selected={tab === name}
                onClick={() => setTab(name)}
                style={{
                  flex: 1, padding: '5px 8px', fontSize: 12, fontWeight: 600, cursor: 'pointer', borderRadius: 6,
                  background: tab === name ? '#1f6feb' : '#21262d', color: tab === name ? '#fff' : '#8b949e',
                  border: `1px solid ${tab === name ? '#1f6feb' : '#30363d'}`,
                }}
              >{name === 'actual' ? 'Actual' : 'Expected'}{name === 'expected' && expectedFilled ? ' ✓' : ''}</button>
            ))}
          </div>
        )}

        {/* Both tabs stay mounted (the inactive one hidden), so a behavior checklist keeps its answers when the tab is switched. */}
        <div style={{ display: showTabs && tab === 'expected' ? 'none' : 'block' }}>
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 10, color: '#484f58', marginBottom: 4 }}>
            {isEntry ? 'Expected' : 'Actual'} Pattern
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <select value={cat} onChange={e => setCat(e.target.value)} style={selectStyle}>
              <option value="">— Category —</option>
              {categories.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            <select value={strat} onChange={e => setStrat(e.target.value)} style={selectStyle}>
              <option value="">— Strategy —</option>
              {strategies.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
        </div>

        {isEntry && cat && strat && <div style={{ marginBottom: 12 }}><StatsPanel entries={deepDive} category={cat} strategy={strat} trade={{ right, action }} /></div>}

        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 10, color: '#484f58', marginBottom: 4 }}>
            {isEntry ? 'Entry' : 'Exit'} Tag
          </div>
          <input
            list={`tag-${rtIndex}-${right ?? 'EQ'}-${mode}`}
            value={tag}
            onChange={e => setTag(e.target.value)}
            placeholder={isEntry ? 'Entry tag' : 'Exit tag'}
            style={inputStyle}
          />
          <datalist id={`tag-${rtIndex}-${right ?? 'EQ'}-${mode}`}>
            {(isEntry ? entryTags : exitTags).map(t => <option key={t} value={t} />)}
          </datalist>
        </div>

        {behavior.status === 'ready' && (
          <div style={{ marginBottom: 16 }}>
            <BehaviorPicker kind={mode} questions={behavior.questions} initial={behavior.markedFor(rtIndex)}
              onAnswersChange={setBehaviors} onManage={() => setManaging(true)} />
          </div>
        )}
        {behavior.status === 'error' && (
          <div role="note" style={{ marginBottom: 16, fontSize: 11, color: '#8b949e' }}>Behavior questions unavailable: {behavior.error}</div>
        )}
        </div>
        {showTabs && (
          <div role="tabpanel" aria-label="Expected pattern" style={{ display: tab === 'expected' ? 'block' : 'none' }}>
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 10, color: '#484f58', marginBottom: 4 }}>Expected Pattern</div>
              <div style={{ display: 'flex', gap: 6 }}>
                <select aria-label="Expected category" value={expCat} onChange={e => setExpCat(e.target.value)} style={selectStyle}>
                  <option value="">— Category —</option>
                  {categories.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
                <select aria-label="Expected strategy" value={expStrat} onChange={e => setExpStrat(e.target.value)} style={selectStyle}>
                  <option value="">— Strategy —</option>
                  {strategies.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
            </div>
            {expCat && expStrat && <div style={{ marginBottom: 12 }}><StatsPanel entries={deepDive} category={expCat} strategy={expStrat} trade={{ right, action: openedBy }} /></div>}
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 10, color: '#484f58', marginBottom: 4 }}>Entry Tag</div>
              <input list={`tag-${rtIndex}-${right ?? 'EQ'}-expected`} value={expTag} onChange={e => setExpTag(e.target.value)} placeholder="Entry tag" style={inputStyle} />
              <datalist id={`tag-${rtIndex}-${right ?? 'EQ'}-expected`}>
                {entryTags.map(t => <option key={t} value={t} />)}
              </datalist>
            </div>
            {behavior.status === 'ready' && (
              <div style={{ marginBottom: 16 }}>
                <BehaviorPicker kind="entry" questions={behavior.questions} initial={behavior.markedFor(rtIndex)}
                  onAnswersChange={setExpBehaviors} onManage={() => setManaging(true)} />
              </div>
            )}
          </div>
        )}
        {needsActual && <div role="note" style={{ marginBottom: 12, fontSize: 11, color: '#f0883e' }}>Pick the Actual pattern too (Actual tab), so the Expected one is not counted as a match.</div>}
        {managing && <BehaviorManagerModal api={api} zIndex={10000} onClose={() => setManaging(false)} onChanged={() => void behavior.refresh()} />}

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button
            onClick={onClose}
            style={{
              background: '#21262d', border: '1px solid #30363d',
              color: '#8b949e', borderRadius: 6, padding: '7px 14px',
              fontSize: 12, cursor: 'pointer',
            }}
          >
            Cancel
          </button>
          <button
            onClick={() => {
              if (isEntry) onSaveEntry(rtIndex, right, cat, strat, tag, behaviors)
              else onSaveExit(rtIndex, right, cat, strat, tag, behaviors, expectedFilled ? { cat: expCat, strat: expStrat, tag: expTag, behaviors: expBehaviors } : undefined)
            }}
            disabled={saving || needsActual}
            style={{
              background: '#1f6feb', border: 'none',
              color: '#fff', borderRadius: 6, padding: '7px 14px',
              fontSize: 12, fontWeight: 600, cursor: saving || needsActual ? 'not-allowed' : 'pointer',
              opacity: saving || needsActual ? 0.6 : 1,
            }}
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}