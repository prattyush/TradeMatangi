import CollapsibleCard from "./CollapsibleCard";
import type { CycleIdentity, RiskFlag, RiskOutcome, RiskStat, RiskSummary } from "./performance";

/** The Stats "Risk" view (Phase 28 S41): how the exits paid against the first stop, and how the stop was treated. */

export const RISK_FLAG_TEXT: Record<RiskFlag, { title: string; note: string }> = {
  small_win_big_risk: {
    title: "Small win for a big risk",
    note: "The average exit paid under 0.5R. If this is common, the stop is too wide for the exits you take, or you leave early.",
  },
  widened: {
    title: "Stop moved further away",
    note: "The stop was pushed away from the entry after it was set. The R:R you planned shrank while the trade was open.",
  },
  averaged_early_exit: {
    title: "Added, then a quick small exit",
    note: "Several entries on a small win: size grew but the exit stayed small.",
  },
  beyond_stop: {
    title: "Exited beyond the stop",
    note: "The loss was bigger than the stop you set: it was moved, or the exit slipped. A profit later does not undo this habit.",
  },
};

const money = (n: number | null | undefined) =>
  n == null ? "—" : `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
export const rText = (n: number | null | undefined) => (n == null ? "—" : `${n.toFixed(2)}R`);
const pct = (n: number | null | undefined) => (n == null ? "—" : `${n.toFixed(0)}%`);
const tint = (n: number | null | undefined) => (n == null ? "" : n >= 0 ? "positive" : "negative");

const REASONS: Record<string, string> = {
  no_stop_recorded: "no stop was recorded (use Use as SL, or add a stop right after entering)",
  stop_not_on_loss_side: "the first stop was already at or past the entry price",
  no_entry: "no entry",
  not_available: "not available",
};

function Kpi({ title, stat, note }: { title: string; stat: RiskStat; note: string }) {
  return (
    <div className="pa-kpi">
      <span>{title}</span>
      <strong className={tint(stat.mean)}>{rText(stat.mean)}</strong>
      <small>
        median {rText(stat.median)} · {note}
      </small>
    </div>
  );
}

function OutcomeRow({ name, note, row }: { name: string; note?: string; row: RiskOutcome }) {
  return (
    <tr>
      <td style={{ textAlign: "left" }}>
        {name}
        {note && <small style={{ display: "block", color: "#94a3b8", whiteSpace: "normal", maxWidth: 360 }}>{note}</small>}
      </td>
      <td>{row.count}</td>
      <td>{pct(row.win_pct)}</td>
      <td className={tint(row.net_pnl)}>{row.count ? money(row.net_pnl) : "—"}</td>
      <td>{rText(row.mean_rr_avg)}</td>
      <td>{rText(row.mean_realized_r)}</td>
    </tr>
  );
}

function OutcomeTable({ children }: { children: React.ReactNode }) {
  return (
    <div className="pa-table-wrap">
      <table>
        <thead>
          <tr>
            <th style={{ textAlign: "left" }}>Group</th>
            <th>Trades</th>
            <th>Win %</th>
            <th>Net P&amp;L</th>
            <th>Avg exit R:R</th>
            <th>Realized R</th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export default function RiskView({
  risk,
  onOpenTrade,
}: {
  risk?: RiskSummary;
  onOpenTrade?: (identity: CycleIdentity) => void;
}) {
  if (!risk) {
    return (
      <section className="pa-card">
        <h3>Risk : Reward needs a newer server.</h3>
        <p>This server does not send the risk figures yet.</p>
      </section>
    );
  }
  if (!risk.closed) {
    return (
      <section className="pa-card">
        <h3>No closed trades in this filter.</h3>
        <p>Pick a wider date range or another session type.</p>
      </section>
    );
  }
  const reasons = Object.entries(risk.unmeasured_reasons ?? {});
  const widened = risk.widened;
  return (
    <>
      <section className="pa-kpis" aria-label="Risk reward summary">
        <div className="pa-kpi">
          <span>Trades with a stop</span>
          <strong>
            {risk.measured} / {risk.closed}
          </strong>
          <small>{risk.unmeasured ? `${risk.unmeasured} have no recorded stop and are not measured` : "every closed trade measured"}</small>
        </div>
        <Kpi title="Average exit R:R" stat={risk.rr_avg} note="the average exit against your first stop" />
        <Kpi title="Best exit R:R" stat={risk.rr_best} note="the best single exit of each trade" />
        <Kpi title="Worst profitable exit" stat={risk.rr_worst_profit} note="the smallest winning exit of each trade" />
        <Kpi title="Realized R" stat={risk.realized_r} note="net P&L over the risk you took first" />
        <Kpi title="R:R vs widest stop" stat={risk.rr_avg_widest} note="the same exit if the widest stop is the risk" />
      </section>

      <CollapsibleCard
        title="What did the winners pay for the risk?"
        note={<p>Trades grouped by the R:R of their average exit against the first stop. 1R = the distance from your first entry to your first stop.</p>}
      >
        <OutcomeTable>
          {risk.buckets.map((b) => (
            <OutcomeRow key={b.key} name={b.label} row={b} />
          ))}
        </OutcomeTable>
      </CollapsibleCard>

      <CollapsibleCard
        title="Stop discipline"
        note={<p>Habits that can hide behind a profit. Counts are per trade; a trade can carry more than one.</p>}
      >
        <OutcomeTable>
          {risk.flags.map((f) => (
            <OutcomeRow key={f.key} name={RISK_FLAG_TEXT[f.key]?.title ?? f.key} note={RISK_FLAG_TEXT[f.key]?.note} row={f} />
          ))}
        </OutcomeTable>
      </CollapsibleCard>

      <CollapsibleCard
        title="Stop moved away vs left alone"
        note={<p>Does pushing the stop further away turn out better or worse for you overall?</p>}
      >
        <OutcomeTable>
          <OutcomeRow name="Stop moved further away" row={widened.widened} />
          <OutcomeRow name="Stop left alone or tightened" row={widened.not_widened} />
        </OutcomeTable>
      </CollapsibleCard>

      <CollapsibleCard
        title="Exits beyond the stop"
        note={<p>Worst first. Open one to see the trade: the loss in R is how many times the risk you accepted.</p>}
      >
        {risk.beyond_stop.length ? (
          <div className="pa-table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={{ textAlign: "left" }}>Date</th>
                  <th style={{ textAlign: "left" }}>Symbol</th>
                  <th>Loss in R</th>
                  <th>Net P&amp;L</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {risk.beyond_stop.map((t) => (
                  <tr key={t.cycle_id}>
                    <td style={{ textAlign: "left" }}>{t.date ?? "—"}</td>
                    <td style={{ textAlign: "left" }}>{t.symbol ?? "—"}</td>
                    <td className="negative">{rText(-t.breach)}</td>
                    <td className={tint(t.net_pnl)}>{money(t.net_pnl)}</td>
                    <td>
                      {onOpenTrade && t.session_id && (
                        <button onClick={() => onOpenTrade({ session_id: t.session_id as string, cycle_id: t.cycle_id })}>Open</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>No trade left a loss beyond its stop in this filter.</p>
        )}
      </CollapsibleCard>

      {reasons.length > 0 && (
        <CollapsibleCard title="Trades not measured" note={<p>These are never guessed: the first stop must be recorded.</p>}>
          <ul>
            {reasons.map(([reason, count]) => (
              <li key={reason}>
                {count} {count === 1 ? "trade" : "trades"}: {REASONS[reason] ?? reason}
              </li>
            ))}
          </ul>
        </CollapsibleCard>
      )}
    </>
  );
}
