// A trade's category and strategy shown together: "Opening Breakout". A strategy name alone is ambiguous
// ("Breakout" under Opening and under Trading Range are different setups), so stats group on the pair.
// Same rule as backend/app/services/pattern_names.py.

export function patternName(category?: string | null, strategy?: string | null): string {
  const strat = (strategy ?? "").trim();
  if (!strat) return "";
  const cat = (category ?? "").trim();
  return cat ? `${cat} ${strat}` : strat;
}

type PatternLabel = Partial<Record<string, string | number | null | undefined>> | null | undefined;

/** "right" when the expected and the actual category + strategy agree, "wrong" when they differ, "" when either has no
 *  strategy (not compared). Same rule as `guess_outcome` in backend/app/services/pattern_names.py. */
export function guessOutcome(label: PatternLabel): "right" | "wrong" | "" {
  const expected = labelDimensionValue(label, "expected_pattern");
  const actual = labelDimensionValue(label, "actual_pattern");
  if (!expected || !actual) return "";
  return expected === actual ? "right" : "wrong";
}

/** A label's value for a stats dimension; `expected_pattern` / `actual_pattern` are the category and strategy together.
 *  `pattern_match` is the guess outcome ("Right guess", "Wrong guess", "Not compared"), and `guess_pair` is
 *  "expected → actual" (the rows of a guess breakdown), and `expected_guess` /
 *  `actual_guess` are one setup plus its outcome ("Opening Breakout · right"), the rows of the guess accuracy table. */
export function labelDimensionValue(label: PatternLabel, dimension: string): string {
  if (dimension === "pattern_match") {
    const outcome = guessOutcome(label);
    return outcome === "right" ? "Right guess" : outcome === "wrong" ? "Wrong guess" : "Not compared";
  }
  if (dimension === "guess_pair") {
    const expected = labelDimensionValue(label, "expected_pattern");
    const actual = labelDimensionValue(label, "actual_pattern");
    return expected && actual ? `${expected} → ${actual}` : "";
  }
  if (dimension === "expected_guess" || dimension === "actual_guess") {
    const outcome = guessOutcome(label);
    return outcome ? `${labelDimensionValue(label, `${dimension.split("_")[0]}_pattern`)} · ${outcome}` : "";
  }
  if (dimension === "expected_pattern" || dimension === "actual_pattern") {
    const side = dimension.split("_")[0];
    return patternName(label?.[`${side}_category`] as string | undefined, label?.[`${side}_strategy`] as string | undefined);
  }
  const value = label?.[dimension];
  return value === undefined || value === null ? "" : String(value);
}
