import { strikeRuleFromStart, type StrikeRule } from '../strikeRule'
import { SymbolSearch } from '../../../shared/SymbolSearch'
import { premiumPresetsFor as thresholdValuesFor, withSavedPremium } from '../../../shared/optionPremiumPresets'
import { useFlashError } from '../hooks/useFlashError'
import { useState, useEffect, useRef, useCallback, CSSProperties, ReactNode } from 'react'
import { SessionState } from '../hooks/useSimulation'
import api, { SymbolInfo } from '../services/api'
import { InstrumentConfig } from '../hooks/useSimulation'
import KotakTOTPModal from './KotakTOTPModal'
import ConfirmModal from './ConfirmModal'

interface Props {
  sessionState: SessionState
  activeSessionType?: string
  currentSymbol: string
  currentDate: string
  onSymbolChange: (symbol: string) => void
  onDateChange: (date: string) => void
  onStart: (startTime: string, speed: number, instrumentConfig: InstrumentConfig) => Promise<void>
  onStop: () => Promise<void>
  onPause: () => Promise<void>
  onResume: () => Promise<void>
  onOptionsReady: (cfg: OptionsReadyConfig | null) => void
  lastStartedContext?: { symbol: string; date: string; sessionType: string; instrumentType: 'equity' | 'options' } | null
  extraControls?: ReactNode
  isRealTradingUser?: boolean
  // Stepwise replayer props
  stepwise?: boolean
  barPaused?: boolean
  barIndex?: number
  totalBars?: number
  onNextBar?: () => Promise<void>
  addMode?: boolean
  lockedSpeed?: number | null
  /** The Replay / Stepwise start switch changed (the wallet shown beside it follows it: Replay and Stepwise have separate wallets). */
  onStepwiseModeChange?: (on: boolean) => void
}

export interface OptionsReadyConfig {
  strike: number
  ceStrike: number
  peStrike: number
  expiry: string
  atmStrike: number
  underlyingPrice: number
  /** How the strikes were picked at start; reused by the per-pane Re-select button. */
  strikeRule?: StrikeRule
}

const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }
const label: CSSProperties = { fontSize: 13, color: '#8b949e' }
const selectStyle: CSSProperties = {
  background: '#161b22', border: '1px solid #30363d', color: '#e6edf3',
  borderRadius: 6, padding: '5px 10px', fontSize: 13,
}
const inputStyle: CSSProperties = { ...selectStyle, width: 110 }

function btn(color: string, disabled = false): CSSProperties {
  return {
    background: disabled ? '#21262d' : color,
    color: disabled ? '#484f58' : '#fff',
    border: 'none', borderRadius: 6, padding: '7px 16px', fontSize: 13,
    cursor: disabled ? 'not-allowed' : 'pointer', fontWeight: 600,
  }
}

function toggleBtn(active: boolean, disabled = false): CSSProperties {
  return {
    background: active ? '#1f6feb' : '#21262d',
    color: active ? '#fff' : (disabled ? '#484f58' : '#8b949e'),
    border: `1px solid ${active ? '#1f6feb' : '#30363d'}`,
    borderRadius: 6, padding: '5px 12px', fontSize: 12,
    cursor: disabled ? 'not-allowed' : 'pointer', fontWeight: active ? 600 : 400,
  }
}

function formatLocalDate(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${dd}`
}

function lastWeekday(): string {
  const d = new Date()
  const day = d.getDay()
  if (day === 6) d.setDate(d.getDate() - 1)
  else if (day === 0) d.setDate(d.getDate() - 2)
  return formatLocalDate(d)
}

export const START_STEPWISE_KEY = 'startStepwiseMode'

export function todayIST(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

const STRIKE_INTERVALS: Record<string, number> = {
  NIFTY: 50, BSESEN: 100, RELIND: 5, TATMOT: 5, TATPOW: 5,
}

const OPTIONS_ONLY_SYMBOLS = new Set(['NIFTY', 'BSESEN'])

export default function SessionControls({
  sessionState, activeSessionType, currentSymbol, currentDate,
  onSymbolChange, onDateChange,
  onStart, onStop, onPause, onResume,
  onOptionsReady,
  lastStartedContext = null,
  extraControls,
  isRealTradingUser = false,
  stepwise = false,
  barPaused = false,
  barIndex = 0,
  totalBars = 0,
  onNextBar,
  addMode = false,
  lockedSpeed = null,
  onStepwiseModeChange,
}: Props) {
  const [symbols, setSymbols] = useState<SymbolInfo[]>([])
  const [startTime, setStartTime] = useState('09:15')
  const [speed, setSpeed] = useState(1.0)
  const [loading, setLoading] = useState(false)
  const [dateError, setDateError] = useState<string | null>(null)
  useFlashError(dateError, 'SessionControls')
  const [startError, setStartError] = useState<string | null>(null)
  useFlashError(startError, 'SessionControls')
  const [showTOTP, setShowTOTP] = useState(false)
  const [pendingStart, setPendingStart] = useState<(() => Promise<void>) | null>(null)
  const [overrideConfirm, setOverrideConfirm] = useState<{ config: InstrumentConfig; message: string; startTime: string; speed: number } | null>(null)

  const [instrumentType, setInstrumentType] = useState<'equity' | 'options'>(
    OPTIONS_ONLY_SYMBOLS.has(currentSymbol) ? 'options' : 'equity'
  )
  const [optionsOffset, setOptionsOffset] = useState(0)
  const [stepwiseMode, setStepwiseMode] = useState(() => localStorage.getItem(START_STEPWISE_KEY) === 'true')
  useEffect(() => { onStepwiseModeChange?.(stepwiseMode) }, [stepwiseMode, onStepwiseModeChange])
  const [liveSessionType, setLiveSessionType] = useState<'paper' | 'real'>('paper')
  const [realAllocationPct, setRealAllocationPct] = useState('100')

  // Max price threshold
  const [maxThreshold, setMaxThreshold] = useState(() => parseFloat(localStorage.getItem('maxPriceThresholdCE') ?? '50'))

  // Max price threshold mode — read from localStorage, defaults to 'otm'
  const strikeMode = (localStorage.getItem('maxPriceMode') ?? 'otm') as string
  const isIndex = OPTIONS_ONLY_SYMBOLS.has(currentSymbol)

  // Throttle ref for time-picker scroll: one step per 180ms to prevent runaway scrolling
  const timeScrollThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const timeInputRef = useRef<HTMLInputElement | null>(null)

  const handleTimeWheel = useCallback((e: WheelEvent) => {
    if (addMode) return
    e.preventDefault()
    if (timeScrollThrottleRef.current) return
    timeScrollThrottleRef.current = setTimeout(() => {
      timeScrollThrottleRef.current = null
    }, 180)
    const direction = e.deltaY > 0 ? 1 : -1
    setStartTime(prev => {
      const [h, m] = prev.split(':').map(Number)
      const totalMins = Math.max(0, Math.min(23 * 60 + 59, h * 60 + m + direction))
      return `${String(Math.floor(totalMins / 60)).padStart(2, '0')}:${String(totalMins % 60).padStart(2, '0')}`
    })
  }, [addMode])

  useEffect(() => {
    const el = timeInputRef.current
    if (!el) return
    el.addEventListener('wheel', handleTimeWheel, { passive: false })
    return () => el.removeEventListener('wheel', handleTimeWheel)
  }, [handleTimeWheel])

  const idle = addMode || sessionState === 'idle' || sessionState === 'ended'
  const running = sessionState === 'running'
  const paused = sessionState === 'paused'
  const today = formatLocalDate(new Date())
  const isToday = currentDate === todayIST()
  const displayedLiveType = !idle && (activeSessionType === 'real' || activeSessionType === 'paper') ? activeSessionType : liveSessionType
  const isRealMode = !idle && activeSessionType ? activeSessionType === 'real' : isToday && isRealTradingUser && displayedLiveType === 'real'
  const isPaperMode = !idle && activeSessionType ? activeSessionType === 'paper' : isToday && !isRealMode

  useEffect(() => {
    if (addMode && lockedSpeed != null) setSpeed(lockedSpeed)
  }, [addMode, lockedSpeed])

  // Load symbols once on mount; set date to last weekday
  useEffect(() => {
    api.getSymbols()
      .then(list => {
        setSymbols(list)
        if (list.length > 0 && !list.find(s => s.symbol === currentSymbol)) {
          onSymbolChange(list[0].symbol)
        }
      })
      .catch(() => {})
    if (!addMode && (!currentDate || currentDate === '2026-05-06')) onDateChange(lastWeekday())
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Reset stale local form state when the add-session draft switches symbols.
  useEffect(() => {
    if (OPTIONS_ONLY_SYMBOLS.has(currentSymbol) && instrumentType !== 'options') {
      setInstrumentType('options')
    }
    setStartError(null)
    setDateError(null)
    setOverrideConfirm(null)
    setMaxThreshold(parseFloat(localStorage.getItem('maxPriceThresholdCE') ?? String(thresholdValuesFor(currentSymbol)[0] ?? 50)))
  }, [currentSymbol, currentDate]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleDateChange = (d: string) => {
    if (!d) return
    const [y, mo, day] = d.split('-').map(Number)
    const dow = new Date(y, mo - 1, day).getDay()
    if (dow === 0 || dow === 6) {
      setDateError('Markets are closed on weekends — please choose a weekday')
      return
    }
    setDateError(null)
    setStartError(null)
    onDateChange(d)
  }

  const handleSymbolChange = (sym: string) => {
    setStartError(null)
    onSymbolChange(sym)
    if (OPTIONS_ONLY_SYMBOLS.has(sym)) setInstrumentType('options')
    else if (symbols.find(item => item.symbol === sym)?.option_eligible === false) setInstrumentType('equity')
  }

  const getCurrentIstTime = () => {
    const now = new Date()
    const istMins = (now.getUTCHours() * 60 + now.getUTCMinutes() + 5 * 60 + 30) % (24 * 60)
    return `${String(Math.floor(istMins / 60)).padStart(2, '0')}:${String(istMins % 60).padStart(2, '0')}`
  }

  const _doStart = async () => {
    if (!currentDate || dateError) return
    setStartError(null)
    setLoading(true)
    try {
      const sessionType = isToday ? liveSessionType : (stepwiseMode ? 'stepwise' : 'sim')
      let config: InstrumentConfig = { symbol: currentSymbol, date: currentDate, instrument_type: 'equity' }

      if (instrumentType === 'options') {
        try {
          // Live sessions use current IST time for ATM; sim/stepwise use the configured start time
          const isLiveSession = sessionType === 'paper' || sessionType === 'real'
          const priceQueryTime = isLiveSession ? getCurrentIstTime() : startTime
          const [priceRes, expiryRes] = await Promise.all([
            api.getPriceAt(currentSymbol, currentDate, priceQueryTime, isLiveSession ? 'live' : 'replay'),
            api.getExpiry(currentSymbol, currentDate, 'trading'),
          ])
          const interval = symbols.find(item => item.symbol === currentSymbol)?.strike_interval ?? STRIKE_INTERVALS[currentSymbol] ?? 50
          const atmStrike = Math.round(priceRes.price / interval) * interval

          // Check if max-price threshold mode is active (indices only)
          const strikeMode = (localStorage.getItem('maxPriceMode') ?? 'otm')
          const isIndex = currentSymbol === 'NIFTY' || currentSymbol === 'BSESEN'
          let ceStrike: number, peStrike: number
          const defaultThreshold = String(thresholdValuesFor(currentSymbol)[0] ?? 50)
          const thresholdCE = parseFloat(localStorage.getItem('maxPriceThresholdCE') ?? defaultThreshold)
          const thresholdPE = parseFloat(localStorage.getItem('maxPriceThresholdPE') ?? defaultThreshold)

          if (isIndex && strikeMode === 'threshold') {
            const refTime = isLiveSession ? getCurrentIstTime() : startTime
            const [ceRes, peRes] = await Promise.all([
              api.findStrikeByPrice(currentSymbol, currentDate, expiryRes.expiry, 'CE', thresholdCE, refTime, isLiveSession ? 'live' : 'replay'),
              api.findStrikeByPrice(currentSymbol, currentDate, expiryRes.expiry, 'PE', thresholdPE, refTime, isLiveSession ? 'live' : 'replay'),
            ])
            ceStrike = ceRes.strike
            peStrike = peRes.strike
          } else {
            ceStrike = atmStrike + optionsOffset * interval
            peStrike = atmStrike - optionsOffset * interval
          }
          const cfg: OptionsReadyConfig = {
            strike: atmStrike,
            ceStrike,
            peStrike,
            expiry: expiryRes.expiry,
            atmStrike,
            underlyingPrice: priceRes.price,
            strikeRule: strikeRuleFromStart(isIndex, strikeMode, optionsOffset, thresholdCE, thresholdPE),
          }
          onOptionsReady(cfg)
          config = {
            symbol: currentSymbol,
            date: currentDate,
            instrument_type: 'options',
            strike: cfg.strike,
            expiry: cfg.expiry,
            strike_ce: cfg.ceStrike,
            strike_pe: cfg.peStrike,
            session_type: sessionType,
          }
        } catch (e) {
          setStartError(e instanceof Error ? e.message : 'Could not fetch options data — check backend connection')
          setLoading(false)
          return
        }
      } else {
        onOptionsReady(null)
        config = { symbol: currentSymbol, date: currentDate, instrument_type: 'equity', session_type: sessionType }
      }

      if (sessionType === 'real') {
        const allocation = Number(realAllocationPct)
        if (!Number.isFinite(allocation) || allocation <= 0 || allocation > 100) throw new Error('Real capital allocation must be between 0 and 100%.')
        config.allocation_pct = allocation / 100
      }
      // Real trading always preserves the existing session and broker history.
      // Only practice modes can offer to replace a previous run.
      if (sessionType === 'sim' || sessionType === 'paper' || sessionType === 'stepwise') {
        try {
          const existing = await api.checkExistingSession({
            symbol: currentSymbol,
            date: currentDate,
            session_type: sessionType,
            instrument_type: config.instrument_type,
          })
          const localDuplicate = lastStartedContext?.symbol === currentSymbol &&
            lastStartedContext.date === currentDate &&
            lastStartedContext.sessionType === sessionType &&
            lastStartedContext.instrumentType === config.instrument_type
          if (existing.exists || localDuplicate) {
            const startTimeParam = isToday ? '09:15:00' : startTime + ':00'
            const speedParam = isToday ? 1.0 : speed
            setOverrideConfirm({
              config,
              message: `A previous ${sessionType} ${config.instrument_type} session exists for ${currentSymbol} on ${currentDate}. Delete its data and start clean? Choose No to keep previous history visible and start another clean run from the selected time.`,
              startTime: startTimeParam,
              speed: speedParam,
            })
            return
          }
        } catch {
          // A just-started current-day session may not be queryable yet. The
          // local context still protects it from being silently replaced.
          const localDuplicate = lastStartedContext?.symbol === currentSymbol &&
            lastStartedContext.date === currentDate &&
            lastStartedContext.sessionType === sessionType &&
            lastStartedContext.instrumentType === config.instrument_type
          if (localDuplicate) {
            setOverrideConfirm({
              config,
              message: `A previous ${sessionType} ${config.instrument_type} session exists for ${currentSymbol} on ${currentDate}. Delete its data and start clean? Choose No to keep previous history visible and start another clean run from the selected time.`,
              startTime: isToday ? '09:15:00' : startTime + ':00',
              speed: isToday ? 1.0 : speed,
            })
            return
          }
        }
      }

      await onStart(isToday ? '09:15:00' : startTime + ':00', isToday ? 1.0 : speed, config)
    } catch (e) {
      setStartError(e instanceof Error ? e.message : 'Failed to start session')
    } finally {
      setLoading(false)
    }
  }

  const handleStart = async () => {
    if (!currentDate || dateError) return
    if (isRealMode) {
      // Check Kotak authentication before starting real session
      setLoading(true)
      try {
        const status = await api.executionBrokerStatus()
        if (!status.authenticated && status.broker === "kite") {
          setStartError("Kite token is missing or expired. Update it in Admin Settings before starting.")
          setLoading(false)
          return
        }
        if (!status.authenticated) {
          // Store the start action and show TOTP modal
          setPendingStart(() => _doStart)
          setShowTOTP(true)
          setLoading(false)
          return
        }
      } catch {
        // If we can't check status, try starting anyway (server will reject with 401)
      } finally {
        setLoading(false)
      }
    }
    await _doStart()
  }

  const canStart = idle && !loading && !!currentDate && !dateError

  return (
    <>
    {showTOTP && (
      <KotakTOTPModal
        onSuccess={async () => {
          setShowTOTP(false)
          if (pendingStart) {
            const fn = pendingStart
            setPendingStart(null)
            await fn()
          }
        }}
        onCancel={() => {
          setShowTOTP(false)
          setPendingStart(null)
          setLoading(false)
        }}
      />
    )}
    {overrideConfirm && (
      <ConfirmModal
        message={overrideConfirm.message}
        onYes={async () => {
          const finalConfig: InstrumentConfig = { ...overrideConfirm.config, override: true }
          try {
            await onStart(overrideConfirm.startTime, overrideConfirm.speed, finalConfig)
          } catch {
            // onStart error handling is in handleStartSession
          } finally {
            setLoading(false)
            setOverrideConfirm(null)
          }
        }}
        onNo={async () => {
          try {
            await onStart(overrideConfirm.startTime, overrideConfirm.speed, overrideConfirm.config)
          } catch {
            // onStart error handling is in handleStartSession
          } finally {
            setLoading(false)
            setOverrideConfirm(null)
          }
        }}
      />
    )}
    <div style={{ padding: '10px 16px', background: '#161b22', borderBottom: '1px solid #30363d' }}>
      <div style={row}>
        <label style={label}>
          Symbol&nbsp;
          <SymbolSearch value={currentSymbol} options={symbols} onChange={handleSymbolChange} disabled={!idle} />
        </label>

        {/* Instrument type toggle */}
        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <button
            style={toggleBtn(instrumentType === 'equity', !idle || OPTIONS_ONLY_SYMBOLS.has(currentSymbol))}
            onClick={() => idle && !OPTIONS_ONLY_SYMBOLS.has(currentSymbol) && setInstrumentType('equity')}
            title={OPTIONS_ONLY_SYMBOLS.has(currentSymbol) ? 'NIFTY can only trade options' : undefined}
          >
            Equity
          </button>
          <button
            disabled={!idle || symbols.find(item => item.symbol === currentSymbol)?.option_eligible === false}
            style={toggleBtn(instrumentType === 'options', !idle || symbols.find(item => item.symbol === currentSymbol)?.option_eligible === false)}
            onClick={() => idle && setInstrumentType('options')}
          >
            Options
          </button>
        </div>

        <label style={label}>
          Date&nbsp;
          <input
            type="date" value={currentDate} max={today}
            onChange={e => handleDateChange(e.target.value)}
            style={inputStyle} disabled={!idle || addMode}
          />
        </label>

        {!isPaperMode && (
          <label style={label}>
            Start Time&nbsp;
            <input
              ref={timeInputRef}
              type="time" step="60" value={startTime}
              onChange={e => setStartTime(e.target.value)}
              style={inputStyle} disabled={!idle || addMode}
            />
          </label>
        )}

        {isRealMode && idle && <label style={label}>Capital % <input aria-label="Real Day capital allocation percent" type="number" min="0.01" max="100" step="0.01" style={{ ...inputStyle, width: 65 }} value={realAllocationPct} onChange={event => setRealAllocationPct(event.target.value)} title="Share of the broker account reference allocated to Day trading" /></label>}
        {isToday && isRealTradingUser ? (
          <div style={{ display: 'flex', border: '1px solid #30363d', borderRadius: 6, overflow: 'hidden' }}>
            {(['paper', 'real'] as const).map(mode => <button key={mode} type="button" disabled={!idle} aria-pressed={displayedLiveType === mode} onClick={() => setLiveSessionType(mode)} style={{ border: 0, padding: '4px 8px', cursor: 'pointer', fontWeight: 700, fontSize: 11, color: displayedLiveType === mode ? '#fff' : '#8b949e', background: displayedLiveType === mode ? (mode === 'real' ? '#b62324' : '#1a7f37') : '#161b22' }}>{mode === 'paper' ? 'PAPER' : 'REAL'}</button>)}
          </div>
        ) : isRealMode ? (
          <span style={{
            background: 'rgba(248,81,73,0.15)', color: '#f85149', border: '1px solid #f85149',
            borderRadius: 6, padding: '4px 10px', fontSize: 12, fontWeight: 700,
            letterSpacing: 1,
          }}>● REAL</span>
        ) : isPaperMode ? (
          <span style={{
            background: '#0d4f2e', color: '#3fb950', border: '1px solid #3fb950',
            borderRadius: 6, padding: '4px 10px', fontSize: 12, fontWeight: 700,
            letterSpacing: 1,
          }}>● LIVE</span>
        ) : (
          <>
            {!stepwiseMode && (
              <label style={label}>
                Speed&nbsp;
                <input
                  type="number" min={0.05} max={100} step={0.05} value={speed}
                  onChange={e => setSpeed(parseFloat(e.target.value) || 1)}
                  style={{ ...inputStyle, width: 70 }} disabled={!idle || addMode}
                />
                <span style={{ marginLeft: 4 }}>x</span>
              </label>
            )}
            <button
              style={toggleBtn(stepwiseMode, !idle)}
              onClick={() => idle && setStepwiseMode(p => { localStorage.setItem(START_STEPWISE_KEY, String(!p)); return !p })}
              title="Stepwise mode: advance one bar at a time for mental practice"
            >
              Stepwise
            </button>
          </>
        )}

        {/* OTM offset — hidden when threshold mode is active for indices */}
        {(!isIndex || strikeMode !== 'threshold') && (
          <label style={{ ...label, fontSize: 12, opacity: instrumentType === 'equity' ? 0.4 : 1 }}>
            OTM&nbsp;
            <input
              type="number"
              value={optionsOffset}
              onChange={e => setOptionsOffset(parseInt(e.target.value) || 0)}
              style={{ ...inputStyle, width: 55, fontSize: 12 }}
              min={-10} max={10}
              disabled={instrumentType === 'equity' || !idle}
            />
            <span style={{ marginLeft: 4, fontSize: 11, color: '#484f58' }}>(0=ATM)</span>
          </label>
        )}

        {/* Max Price Threshold dropdown — replaces OTM when threshold mode is active */}
        {isIndex && strikeMode === 'threshold' && instrumentType === 'options' && (
          <label style={{ ...label, fontSize: 12 }}>
            Max Price&nbsp;
            <select
              value={maxThreshold}
              disabled={!idle}
              style={{ ...inputStyle, width: 64, fontSize: 11 }}
              onChange={e => {
                const v = Number(e.target.value)
                setMaxThreshold(v)
                localStorage.setItem('maxPriceThresholdCE', String(v))
                localStorage.setItem('maxPriceThresholdPE', String(v))
                api.updateUserSettings({ max_price_threshold_ce: v, max_price_threshold_pe: v }).catch(() => {})
              }}
            >
              {withSavedPremium(thresholdValuesFor(currentSymbol), maxThreshold).map(v => (
                <option key={v} value={v}>₹{v}{!thresholdValuesFor(currentSymbol).includes(v) ? ' (saved)' : ''}</option>
              ))}
            </select>
            <span style={{ marginLeft: 4, fontSize: 11, color: '#484f58' }}>(CE & PE)</span>
          </label>
        )}

        {idle && (
          <button
            style={btn(isRealMode ? '#b62324' : isPaperMode ? '#1a7f37' : stepwiseMode ? '#6e40c9' : '#1f6feb', !canStart)}
            onClick={handleStart}
            disabled={!canStart}
          >
            {loading
              ? (instrumentType === 'options' ? 'Fetching strike…' : 'Loading data…')
              : isRealMode ? 'Start Real Trading'
              : isPaperMode ? 'Start Paper Trading'
              : stepwiseMode ? 'Start Stepwise'
              : 'Start Replay'}
          </button>
        )}
        {running && stepwise && (
          <button
            style={btn('#1f6feb', !barPaused)}
            onClick={barPaused && onNextBar ? onNextBar : undefined}
            disabled={!barPaused}
            title={barPaused ? 'Advance to next bar' : 'Processing bar…'}
          >
            ▶ Next Bar{totalBars > 0 ? ` (${barIndex} of ${totalBars})` : ''}
          </button>
        )}
        {running && !stepwise && (
          <button
            style={btn('#6e40c9', isToday)}
            onClick={isToday ? undefined : onPause}
            disabled={isToday}
            title={isToday ? 'Pause not available in live trading' : undefined}
          >Pause</button>
        )}
        {paused && <button style={btn('#1f6feb')} onClick={onResume}>Resume</button>}
        {(running || paused) && <button style={btn('#b62324')} onClick={onStop}>Stop</button>}
        {sessionState === 'ended' && (
          <span style={{ ...label, color: '#f85149' }}>Session ended — configure above and restart</span>
        )}

        {!addMode && extraControls}
      </div>


    </div>
    </>
  )
}
