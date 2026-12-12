"""The catalogue of the scripts in ``scripts/`` shown on the admin Scripts page.

Read only. The page lists each script with what it does, what it needs, how dangerous it is and example commands;
nothing here runs a script, takes a path from a request or starts a process. The data is ``scripts/catalogue.json``;
``tests/test_admin_scripts.py`` fails when it and the folder drift apart.
"""
import json
from pathlib import Path

from fastapi import HTTPException

CATALOGUE_PATH = Path(__file__).resolve().parents[3] / "scripts" / "catalogue.json"
SAFETY = ("read-only", "writes", "destructive")
STATUS = ("current", "fixed", "needs update", "superseded", "obsolete", "not run")


def load_catalogue() -> dict:
    try:
        return json.loads(CATALOGUE_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="The scripts catalogue is not on this server (scripts/catalogue.json)")
    except ValueError:
        raise HTTPException(status_code=500, detail="The scripts catalogue could not be read")
