"""Max Price strike search: the jump planner must pick the same strike as the one-by-one scan, with fewer probes."""
import math
import random

import pytest

from app.services.strike_search import linear_reference, search_max_price


def bs_call(spot, strike, vol, years):
    d1 = (math.log(spot / strike) + 0.5 * vol * vol * years) / (vol * math.sqrt(years))
    d2 = d1 - vol * math.sqrt(years)
    cdf = lambda x: 0.5 * (1 + math.erf(x / math.sqrt(2)))
    return spot * cdf(d1) - strike * cdf(d2)


def counting(curve):
    calls = []
    def probe(step):
        calls.append(step)
        return curve(step)
    return probe, calls


@pytest.mark.parametrize("gap,spot", [(50, 24510.0), (100, 71730.0)])
def test_matches_the_linear_scan_on_black_scholes_curves_with_fewer_probes(gap, spot):
    rng = random.Random(7)
    fewer = total = 0
    for _ in range(300):
        vol, days = rng.uniform(0.08, 0.35), rng.uniform(0.2, 7)
        atm = round(spot / gap) * gap
        curve = lambda step, atm=atm, vol=vol, days=days: round(bs_call(spot, atm + step * gap, vol, days / 365), 2) or 0.05
        cap = rng.choice([5, 10, 20, 30, 50, 75, 100, 150])
        probe, calls = counting(curve)
        pick = search_max_price(probe, gap, cap, 50)
        expected = linear_reference(curve, cap, 50)
        if expected is None:
            assert pick is not None and pick.above_cap and curve(pick.step) == min(curve(s) for s in range(50))
        else:
            assert pick is not None and pick.step == expected and not pick.above_cap
        assert pick.probes == len(set(calls)) <= 50
        total += 1
        fewer += pick.probes < (expected + 1 if expected is not None else 50)
    assert fewer > total * 0.5  # most searches look at fewer strikes than the scan would


def test_the_owners_example_jumps_four_strikes_from_200_to_a_cap_of_50():
    # Gap 50, floor((200 - 50) / 37.5) = 4: the second probe is the strike four out, not the next one.
    probe, calls = counting(lambda step: 200 - 25 * step)
    pick = search_max_price(probe, 50, 50, 50)
    assert calls[:2] == [0, 4] and pick.step == 6 and pick.premium == 50


def test_an_overshooting_jump_is_walked_back_to_the_first_qualifying_strike():
    # Premiums drop 45 per strike (0.9 of the gap, faster than the 0.75 estimate): the first jump lands too far.
    curve = lambda step: max(1.0, 400 - 45 * step)
    pick = search_max_price(curve, 50, 100, 50)
    assert pick.step == linear_reference(curve, 100, 50) == 7
    assert not pick.above_cap


def test_a_cap_below_every_premium_probes_the_far_end_and_picks_the_closest_strike():
    probe, calls = counting(lambda step: 300 - 5 * step)
    pick = search_max_price(probe, 50, 1, 50)
    assert pick.above_cap and pick.step == 49 and pick.premium == 55
    assert len(calls) <= 4  # premiums only fall outwards: the last strike above the cap proves the rest


def test_atm_at_or_below_the_cap_is_taken_without_looking_further():
    probe, calls = counting(lambda step: 80 - step)
    pick = search_max_price(probe, 50, 100, 50)
    assert (pick.step, pick.premium, calls) == (0, 80, [0])


def test_a_strike_without_data_is_skipped_and_never_used_as_a_bound():
    missing = {0, 2, 3}
    curve = lambda step: None if step in missing else 400 - 20 * step
    pick = search_max_price(curve, 50, 300, 50)
    assert pick.step == linear_reference(curve, 300, 50) == 5
    nothing = search_max_price(lambda step: None, 50, 100, 50)
    assert nothing is None


def test_when_the_end_of_the_window_has_no_data_the_closest_is_the_farthest_strike_that_does():
    curve = lambda step: None if step >= 40 else 500 - 3 * step
    pick = search_max_price(curve, 50, 10, 50)
    assert pick.above_cap and pick.step == 39 and pick.premium == 383


def test_noisy_non_monotone_prices_still_end_on_a_qualifying_strike():
    rng = random.Random(3)
    for _ in range(200):
        base = [max(1.0, 250 - 12 * step) for step in range(50)]
        noisy = [value * rng.uniform(0.85, 1.15) for value in base]
        cap = rng.choice([20, 40, 60, 90])
        pick = search_max_price(lambda step: noisy[step], 50, cap, 50)
        assert pick is not None
        assert (pick.premium <= cap) != pick.above_cap


def test_the_window_bounds_the_search():
    pick = search_max_price(lambda step: 500 - step, 50, 100, 5)
    assert pick.above_cap and pick.step == 4
    assert search_max_price(lambda step: 1.0, 50, 100, 0) is None


def test_one_info_line_per_search_shows_the_probed_steps_and_the_scan_it_replaces(caplog):
    import logging
    with caplog.at_level(logging.INFO, logger="app.services.strike_search"):
        search_max_price(lambda step: 200 - 25 * step, 50, 50, 50, label="NIFTY CE 2026-12-01")
        search_max_price(lambda step: 300 - 5 * step, 50, 1, 50, label="NIFTY PE 2026-12-01")
    lines = [r.getMessage() for r in caplog.records if r.name == "app.services.strike_search"]
    assert len(lines) == 2
    assert "NIFTY CE 2026-12-01" in lines[0] and "steps [0, 4, 6, 5]" in lines[0] and "picked step 6" in lines[0] and "would look at 7" in lines[0]
    assert "ABOVE the cap" in lines[1] and "would look at 50" in lines[1]
