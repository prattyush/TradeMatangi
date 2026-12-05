"""How a trade's category and strategy are shown together in stats.

A strategy name alone is ambiguous ("Breakout" under Opening and under Trading Range
are different setups), so stats group on the pair and show "<category> <strategy>".
The client has the same rule in shared/analysis/patternName.ts.
"""

from __future__ import annotations


def pattern_display_name(category: str | None, strategy: str | None) -> str:
    """"Opening Breakout"; the strategy alone without a category; "" when there is no strategy."""
    strat = (strategy or "").strip()
    if not strat:
        return ""
    cat = (category or "").strip()
    return f"{cat} {strat}" if cat else strat


def label_pattern(label: dict | None, side: str) -> str:
    """The display name of a label's expected or actual category + strategy."""
    label = label or {}
    return pattern_display_name(label.get(f"{side}_category"), label.get(f"{side}_strategy"))


def guess_outcome(label: dict | None) -> str:
    """"right" when the expected and the actual category + strategy are the same, "wrong" when they differ, and ""
    when either side has no strategy (not compared)."""
    expected, actual = label_pattern(label, "expected"), label_pattern(label, "actual")
    if not expected or not actual:
        return ""
    return "right" if expected == actual else "wrong"
