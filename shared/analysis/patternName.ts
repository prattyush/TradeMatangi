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

/** A label's value for a stats dimension; `expected_pattern` / `actual_pattern` are the category and strategy together. */
export function labelDimensionValue(label: PatternLabel, dimension: string): string {
  if (dimension === "expected_pattern" || dimension === "actual_pattern") {
    const side = dimension.split("_")[0];
    return patternName(label?.[`${side}_category`] as string | undefined, label?.[`${side}_strategy`] as string | undefined);
  }
  const value = label?.[dimension];
  return value === undefined || value === null ? "" : String(value);
}
