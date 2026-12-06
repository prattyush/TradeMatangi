"""Max Price strike search that skips strikes which cannot qualify (Phase 28).

Max Price picks the first strike from ATM outwards (CE up, PE down) whose premium at the reference time is at or below the user's cap.
Premiums fall as the strike moves away from the money, and one strike further out loses at most one strike gap of premium (the
call-spread / put-spread bound), in practice about half a gap near ATM. So a strike whose premium is ``P`` cannot be at or below the
cap for another ``(P - cap) / (factor * gap)`` strikes and the search jumps over them instead of probing each one. ``factor`` is below 1
on purpose (the owner's 0.75): it jumps further than the hard bound allows, and the strike before the landing is then tested and the
search walks back if it overshot, so the answer stays the first qualifying strike. From the second probe on, the slope actually seen
between the last two strikes above the cap sizes the jump too (the larger of the two), which is what keeps a "nothing qualifies" search
to a handful of probes instead of walking the whole window. Each probe on an uncached day is a full-day contract
fetch from the broker, which is why fewer probes matter.

The planner is pure: ``probe(step)`` returns the premium of the strike ``step`` strikes out from ATM, or None when that strike has no
observed price (no data, not traded yet). A strike without data is never used as a bound and is treated as not qualifying, as the
one-by-one scan did.
"""
from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from typing import Callable

logger = logging.getLogger(__name__)

JUMP_FACTOR = 0.75


@dataclass(frozen=True)
class StrikePick:
    step: int            # strikes out from ATM
    premium: float
    above_cap: bool      # no strike qualified: this is the closest one (the lowest premium seen), still above the cap
    probes: int          # how many strikes were actually looked at


def search_max_price(probe: Callable[[int], float | None], gap: float, cap: float, window: int, factor: float = JUMP_FACTOR, label: str = "") -> StrikePick | None:
    """The first step in ``0..window-1`` whose premium is at or below ``cap``; else the farthest step with data (``above_cap``); None if no step has data.

    One INFO line per search (``label`` says whose: symbol, side) shows the steps looked at in order, the pick and how many strikes the
    one-by-one scan would have looked at, which is how to see in the log that the jump is working. ``None`` in the list is a strike with no data.
    """
    known: dict[int, float | None] = {}
    pick = _plan(probe, gap, cap, window, factor, known)
    if pick is None:
        logger.info("max_price search %s cap=%.2f gap=%s window=%d: no strike has a price; looked at steps %s", label, cap, gap, window, list(known))
    else:
        scan = window if pick.above_cap else pick.step + 1
        logger.info(
            "max_price search %s cap=%.2f gap=%s window=%d: looked at %d strikes, steps %s; picked step %d premium %.2f%s; the one-by-one scan would look at %d",
            label, cap, gap, window, len(known), list(known), pick.step, pick.premium, " (ABOVE the cap, closest strike)" if pick.above_cap else "", scan,
        )
    return pick


def _plan(probe: Callable[[int], float | None], gap: float, cap: float, window: int, factor: float, known: dict[int, float | None]) -> StrikePick | None:
    if window <= 0 or gap <= 0:
        return None

    def look(step: int) -> float | None:
        if step not in known:
            known[step] = probe(step)
        return known[step]

    lo = -1            # the last step known to be above the cap
    hi: int | None = None
    step = 0
    while step < window:
        premium = look(step)
        if premium is None:
            step += 1
            continue
        if premium <= cap:
            hi = step
            break
        previous, lo = lo, step
        if lo == window - 1:
            break
        jump = math.floor((premium - cap) / (factor * gap))
        if previous >= 0 and known[previous] is not None:
            # Premiums are convex in the strike, so the fall per strike never speeds up going outwards: the slope seen between the
            # last two strikes above the cap bounds the rest. Real premiums fall far slower than a gap per strike, so this is the
            # bigger jump; a flat stretch (stale prices) means "to the end". An overshoot is walked back below.
            slope = (known[previous] - premium) / (lo - previous)
            jump = max(jump, math.floor((premium - cap) / slope) if slope > 0 else window)
        step = min(lo + max(1, jump), window - 1)

    if hi is None:
        # Nothing qualified where we looked. The farthest strike with data has the lowest premium; the end of the window may have none.
        for tail in range(window - 1, lo, -1):
            premium = look(tail)
            if premium is None:
                continue
            if premium <= cap:
                hi = tail
            else:
                return StrikePick(tail, premium, True, len(known))
            break
        if hi is None:
            if lo < 0:
                return None
            return StrikePick(lo, known[lo], True, len(known))  # type: ignore[arg-type]

    # The landing may have jumped over qualifying strikes: test the strike before it, then bisect while it also qualifies.
    low, high, first = lo, hi, True
    while high - low > 1:
        mid = high - 1 if first else (low + high) // 2
        first = False
        premium = look(mid)
        if premium is not None and premium <= cap:
            high = mid
        else:
            low = mid
    return StrikePick(high, known[high], False, len(known))  # type: ignore[arg-type]


def linear_reference(probe: Callable[[int], float | None], cap: float, window: int) -> int | None:
    """The one-by-one scan this planner replaces (kept for tests): the first step whose premium is at or below the cap."""
    for step in range(window):
        premium = probe(step)
        if premium is not None and premium <= cap:
            return step
    return None
