"""Rename or merge a category, a strategy, or a category + strategy pair everywhere for one user (offline; see scripts/rename-pattern-names.py).

Category and strategy names are plain text copied onto many rows (labels, chart annotations, Deep Dive rows,
practice markers), so a rename rewrites each of them. This module is the pure part: it reads through a ``Source``
and returns the changes to make; it never writes. The script backs the changes up, applies them and verifies.

A change is ``{"table", "before", "after"}`` with native (boto3 resource) items:
  before and after       an update in place (the key is the same)
  before, after None     a delete
  before None, after     a new row (a key that changed: the old row is deleted by its own change)
"""
from __future__ import annotations

import json
from collections import Counter
from dataclasses import dataclass
from typing import Any, Protocol

MAX_NAME_LENGTH = 60

# (partition key, sort key) of each table this touches.
KEYS = {
    "TradeLabels": ("session_id", "round_trip_index"),
    "Orders": ("session_id", "order_id"),
    "PatternNames": ("user_id", "name_key"),
    "PatternAnnotations": ("chart_id", None),
    "DeepDiveSetups": ("user_id", "setup_key"),
    "DeepDiveTags": ("user_id", "tag_key"),
    "Sessions": ("session_id", None),
}


def key_of(table: str, item: dict) -> dict:
    hash_key, range_key = KEYS[table]
    return {k: item[k] for k in (hash_key, range_key) if k}


class Source(Protocol):
    """The rows of one user, per table. A missing table yields nothing."""

    user_id: str

    def labels(self) -> list[dict]: ...
    def order_labels(self) -> list[dict]: ...
    def names(self) -> list[dict]: ...
    def charts(self) -> list[dict]: ...
    def setups(self) -> list[dict]: ...
    def tags(self) -> list[dict]: ...
    def sessions(self) -> list[dict]: ...


@dataclass(frozen=True)
class Rename:
    """What to rename. ``kind`` is "category", "strategy" or "pair".

    category / strategy: ``old`` becomes ``new`` (``category`` limits a strategy rename to one category).
    pair: a row matches only when its category AND its strategy both equal the old pair; both move to the new pair.
    """
    kind: str
    old: str = ""
    new: str = ""
    category: str | None = None  # a strategy rename limited to one category
    old_category: str = ""
    old_strategy: str = ""
    new_category: str = ""
    new_strategy: str = ""

    def validate(self) -> "Rename":
        if self.kind not in ("category", "strategy", "pair"):
            raise ValueError("Kind must be 'category', 'strategy' or 'pair'")
        if self.kind == "pair":
            return self._validate_pair()
        if any((self.old_category, self.old_strategy, self.new_category, self.new_strategy)):
            raise ValueError("The category and strategy pair options only go with --kind pair")
        if self.category is not None and self.kind != "strategy":
            raise ValueError("--category only limits a strategy rename")
        for label, value in (("current name", self.old), ("new name", self.new)):
            if not value or not value.strip():
                raise ValueError(f"The {label} must not be empty")
        new = self._checked_name("new name", self.new)
        if self.old.strip() == new:
            raise ValueError("The new name is the same as the current one")
        return Rename(self.kind, self.old.strip(), new, self.category.strip() if self.category else None)

    @staticmethod
    def _checked_name(label: str, value: str) -> str:
        value = value.strip()
        if len(value) > MAX_NAME_LENGTH:
            raise ValueError(f"The {label} must be at most {MAX_NAME_LENGTH} characters")
        if "::" in value or "#" in value:
            raise ValueError(f"The {label} must not contain '::' or '#' (they build the stored keys)")
        return value

    def _validate_pair(self) -> "Rename":
        if self.old or self.new or self.category:
            raise ValueError("--kind pair takes --from-category, --from-strategy, --to-category and --to-strategy, not --from, --to or --category")
        values = {"current category": self.old_category, "current strategy": self.old_strategy,
                  "new category": self.new_category, "new strategy": self.new_strategy}
        for label, value in values.items():
            if not value or not value.strip():
                raise ValueError(f"The {label} must not be empty")
        old_category, old_strategy = self.old_category.strip(), self.old_strategy.strip()
        new_category = self._checked_name("new category", self.new_category)
        new_strategy = self._checked_name("new strategy", self.new_strategy)
        if (old_category, old_strategy) == (new_category, new_strategy):
            raise ValueError("The new category and strategy are the same as the current ones")
        return Rename("pair", old_category=old_category, old_strategy=old_strategy,
                      new_category=new_category, new_strategy=new_strategy)

    def swap(self, category: Any, strategy: Any) -> tuple[Any, Any]:
        """The (category, strategy) pair after the rename; unchanged when it does not match."""
        if self.kind == "pair":
            if category == self.old_category and strategy == self.old_strategy:
                return self.new_category, self.new_strategy
            return category, strategy
        if self.kind == "category":
            return (self.new, strategy) if category == self.old else (category, strategy)
        if strategy == self.old and (self.category is None or category == self.category):
            return category, self.new
        return category, strategy

    def name_changes(self) -> list[tuple[str, str, str]]:
        """(kind, old name, new name) for each name the shared name list may have to change."""
        if self.kind != "pair":
            return [(self.kind, self.old, self.new)]
        changes = []
        if self.old_category != self.new_category:
            changes.append(("category", self.old_category, self.new_category))
        if self.old_strategy != self.new_strategy:
            changes.append(("strategy", self.old_strategy, self.new_strategy))
        return changes

    def describe(self) -> str:
        if self.kind == "pair":
            return (f"Pair '{self.old_category}' / '{self.old_strategy}' -> "
                    f"'{self.new_category}' / '{self.new_strategy}'")
        scope = f" (only under the category '{self.category}')" if self.category else ""
        return f"{self.kind.capitalize()} '{self.old}' -> '{self.new}'{scope}"


@dataclass
class Plan:
    changes: list[dict]
    notes: list[str]
    counts: Counter

    def add(self, table: str, before: dict | None, after: dict | None, what: str) -> None:
        self.changes.append({"table": table, "before": before, "after": after})
        self.counts[(table, what)] += 1


# ── Row rewriters (pure) ─────────────────────────────────────────────────────

def _label_fields(row: dict, rn: Rename) -> dict | None:
    """A TradeLabels-shaped row with the expected and actual pairs swapped, or None when nothing matches."""
    out, changed = dict(row), False
    for side in ("expected", "actual"):
        c_key, s_key = f"{side}_category", f"{side}_strategy"
        if c_key not in row and s_key not in row:
            continue
        category, strategy = rn.swap(row.get(c_key), row.get(s_key))
        if (category, strategy) != (row.get(c_key), row.get(s_key)):
            out[c_key], out[s_key] = category, strategy
            changed = True
    return out if changed else None


def rename_label(row: dict, rn: Rename) -> dict | None:
    return _label_fields(row, rn)


def rename_order_label(row: dict, rn: Rename) -> dict | None:
    """An Orders ``label:N`` row of a real session: the same label lives in ``mapped_label``."""
    mapped = row.get("mapped_label")
    as_text = isinstance(mapped, str)
    label = json.loads(mapped) if as_text else mapped
    if not isinstance(label, dict):
        return None
    new = _label_fields(label, rn)
    if new is None:
        return None
    return {**row, "mapped_label": json.dumps(new) if as_text else new}


def _swap_annotation(note: dict, rn: Rename, *, strategy_key: str) -> dict | None:
    category, strategy = note.get("category"), note.get(strategy_key)
    new_category, new_strategy = rn.swap(category, strategy)
    if (new_category, new_strategy) == (category, strategy):
        return None
    out = dict(note)
    if "category" in note:
        out["category"] = new_category
    if strategy_key in note:
        out[strategy_key] = new_strategy
    # The chart text the app writes is "<category> — <strategy>"; keep it in step when it still has that form.
    text = note.get("text")
    prefix = f"{category} — {strategy}"
    if isinstance(text, str) and category and strategy and text.startswith(prefix):
        out["text"] = f"{new_category} — {new_strategy}" + text[len(prefix):]
    return out


def rename_annotations(notes: list, rn: Rename, *, strategy_key: str = "strategy_name") -> tuple[list, bool]:
    out, changed = [], False
    for note in notes or []:
        swapped = _swap_annotation(note, rn, strategy_key=strategy_key) if isinstance(note, dict) else None
        changed = changed or swapped is not None
        out.append(swapped if swapped is not None else note)
    return out, changed


def rename_pair_key(key: str, rn: Rename) -> str:
    """'category::strategy' -> the renamed key (any other shape is returned unchanged)."""
    category, sep, strategy = key.partition("::")
    if not sep:
        return key
    new_category, new_strategy = rn.swap(category, strategy)
    return f"{new_category}::{new_strategy}"


def _json_field(row: dict, name: str):
    raw = row.get(name)
    if raw in (None, ""):
        return None, False
    return (json.loads(raw), True) if isinstance(raw, str) else (raw, False)


def rename_chart(row: dict, rn: Rename, notes: list[str]) -> dict | None:
    """A PatternAnnotations row: annotations, top patterns and the risk/reward keys (JSON text)."""
    out, changed = dict(row), False
    parsed, as_text = _json_field(row, "annotations")
    if isinstance(parsed, list):
        new, did = rename_annotations(parsed, rn)
        if did:
            out["annotations"], changed = (json.dumps(new) if as_text else new), True
    parsed, as_text = _json_field(row, "top_patterns")
    if isinstance(parsed, dict):
        slots, did = {}, False
        for slot, entry in parsed.items():
            swapped = _swap_annotation(entry, rn, strategy_key="strategy_name") if isinstance(entry, dict) else None
            did = did or swapped is not None
            slots[slot] = swapped if swapped is not None else entry
        if did:
            out["top_patterns"], changed = (json.dumps(slots) if as_text else slots), True
    parsed, as_text = _json_field(row, "risk_reward_ratios")
    if isinstance(parsed, dict):
        ratios, did = {}, False
        for key, value in parsed.items():
            new_key = rename_pair_key(key, rn)
            if new_key != key:
                did = True
                if new_key in parsed or new_key in ratios:
                    # A merge met a ratio already stored under the target: the target's value stays.
                    notes.append(f"chart {row.get('chart_id')}: risk/reward of '{key}' dropped, '{new_key}' already has one")
                    continue
            ratios[new_key] = value
        if did:
            out["risk_reward_ratios"], changed = (json.dumps(ratios) if as_text else ratios), True
    return out if changed else None


def rename_practice(row: dict, rn: Rename) -> dict | None:
    """A Sessions row whose ``practice`` marker names the renamed category or strategy."""
    raw = row.get("practice")
    if not raw:
        return None
    as_text = isinstance(raw, str)
    marker = json.loads(raw) if as_text else dict(raw)
    category, strategy = rn.swap(marker.get("category"), marker.get("strategy"))
    if (category, strategy) == (marker.get("category"), marker.get("strategy")):
        return None
    marker = {**marker, "category": category, "strategy": strategy}
    return {**row, "practice": json.dumps(marker) if as_text else marker}


def rename_setup(row: dict, rn: Rename) -> dict | None:
    """A DeepDiveSetups row; the sort key embeds the pair, so the result may carry a new ``setup_key``."""
    key, sep, rest = row["setup_key"].partition("#")
    new_key = rename_pair_key(key, rn)
    category, strategy = rn.swap(row.get("category"), row.get("strategy"))
    out = {**row, "setup_key": new_key + sep + rest, "category": category, "strategy": strategy}
    parsed, as_text = _json_field(row, "annotations")
    if isinstance(parsed, list):
        new, did = rename_annotations(parsed, rn, strategy_key="strategy")
        if did:
            out["annotations"] = json.dumps(new) if as_text else new
    return out if out != row else None


def rename_tag(row: dict, rn: Rename) -> dict | None:
    """A DeepDiveTags row: ``<category>::<strategy>#<tag id>``."""
    key, sep, rest = row["tag_key"].partition("#")
    category, strategy = rn.swap(row.get("category"), row.get("strategy"))
    out = {**row, "tag_key": rename_pair_key(key, rn) + sep + rest, "category": category, "strategy": strategy}
    return out if out != row else None


# ── The plan ────────────────────────────────────────────────────────────────

def build_plan(source: Source, rn: Rename) -> Plan:
    rn = rn.validate()
    plan = Plan(changes=[], notes=[], counts=Counter())
    used: Counter = Counter()  # names still in use after the rename: (kind, name)

    def use(category: Any, strategy: Any) -> None:
        if category:
            used[("category", category)] += 1
        if strategy:
            used[("strategy", strategy)] += 1

    for row in source.labels():
        new = rename_label(row, rn)
        if new:
            plan.add("TradeLabels", row, new, "updated")
        for side in ("expected", "actual"):
            use(*[(new or row).get(f"{side}_{part}") for part in ("category", "strategy")])
    for row in source.order_labels():
        new = rename_order_label(row, rn)
        if new:
            plan.add("Orders", row, new, "updated")
    for row in source.charts():
        new = rename_chart(row, rn, plan.notes)
        if new:
            plan.add("PatternAnnotations", row, new, "updated")
        parsed, _ = _json_field(new or row, "annotations")
        for note in parsed if isinstance(parsed, list) else []:
            if isinstance(note, dict):
                use(note.get("category"), note.get("strategy_name"))
    for row in source.sessions():
        new = rename_practice(row, rn)
        if new:
            plan.add("Sessions", row, new, "updated")

    # Deep Dive: a changed sort key is a delete plus a new row, and a key that already exists is a merge.
    setups = {r["setup_key"]: r for r in source.setups()}
    taken = set(setups)
    for row in setups.values():
        new = rename_setup(row, rn)
        use(*[(new or row).get(part) for part in ("category", "strategy")])
        if new is None:
            continue
        if new["setup_key"] == row["setup_key"]:
            plan.add("DeepDiveSetups", row, new, "updated")
        elif new["setup_key"] in taken:
            plan.add("DeepDiveSetups", row, None, "dropped (the target day already exists)")
            plan.notes.append(f"Deep Dive day {row['setup_key']} dropped: {new['setup_key']} already exists and is kept")
        else:
            taken.add(new["setup_key"])
            plan.add("DeepDiveSetups", None, new, "created")
            plan.add("DeepDiveSetups", row, None, "deleted (re-keyed)")
    tag_names: dict[str, list[str]] = {}
    for row in source.tags():
        new = rename_tag(row, rn)
        use(*[(new or row).get(part) for part in ("category", "strategy")])
        if new:
            plan.add("DeepDiveTags", None, new, "created")
            plan.add("DeepDiveTags", row, None, "deleted (re-keyed)")
        final = new or row
        if final.get("status") == "active":
            tag_names.setdefault(final["tag_key"].partition("#")[0], []).append(str(final.get("name", "")).casefold())
    for dive, names in tag_names.items():
        duplicates = sorted(n for n, c in Counter(names).items() if c > 1)
        if duplicates:
            plan.notes.append(f"Deep Dive {dive} now has active tags with the same name: {', '.join(duplicates)} (rename or archive one)")

    # The name list: add each new name, drop each old name once nothing uses it any more.
    existing = {r["name_key"]: r for r in source.names()}
    for kind, old_name, new_name in rn.name_changes():
        old_key, new_key = f"{kind}#{old_name}", f"{kind}#{new_name}"
        if plan.changes and new_key not in existing:
            plan.add("PatternNames", None, {"user_id": source.user_id, "name_key": new_key, "kind": kind, "name": new_name}, "created")
        if old_key in existing:
            if used[(kind, old_name)] == 0:
                plan.add("PatternNames", existing[old_key], None, "deleted")
            else:
                plan.notes.append(f"'{old_name}' stays in the {kind} list: it is still used by {used[(kind, old_name)]} row(s)")
    return plan


def order_changes(changes: list[dict]) -> list[dict]:
    """New rows first, then updates, then deletes: an interruption leaves a duplicate, never a gap."""
    def rank(change):
        if change["before"] is None:
            return 0
        return 2 if change["after"] is None else 1
    return sorted(changes, key=rank)
