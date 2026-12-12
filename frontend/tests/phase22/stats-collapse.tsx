import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import CollapsibleCard from "../../../shared/analysis/CollapsibleCard";
import { GuessAccuracy } from "../../../shared/analysis/PerformanceDashboard";
import "../../../shared/analysis/performance.css";

// Stats cards: a text-only card and the real Guess accuracy table, each with a Minimize / Expand button, open by default.
const guessing = {
  by_expected: [{ key: "Opening Breakout", compared: 15, right: 6, wrong: 9, right_pct: 40, right_net: 2015, wrong_net: -5019, right_mean: 336, wrong_mean: -558, net_pnl: -3004 }],
  by_actual: [],
} as any;

function Harness() {
  const [tab, setTab] = useState("one");
  return (
    <div className="pa-overlay" style={{ position: "static", padding: 16 }}>
      <button onClick={() => setTab(tab === "one" ? "two" : "one")}>switch tab</button>
      {tab === "one" ? (
        <>
          <CollapsibleCard title="Beyond the final P&L" note={<p>Open a cycle below and select Analyze price path.</p>}>
            <p className="pa-footnote">A target and a stoploss occur in different conditions.</p>
          </CollapsibleCard>
          <GuessAccuracy guessing={guessing} onSelect={() => {}} />
        </>
      ) : <p>other tab</p>}
    </div>
  );
}
createRoot(document.getElementById("test-root")!).render(<Harness />);
