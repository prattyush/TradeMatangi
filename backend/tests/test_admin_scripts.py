"""The admin Scripts page: a read-only catalogue of scripts/, admin only, kept in step with the folder by these tests."""
import ast
import inspect
import json
import os
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.main import app
from app.routers import admin, desktop_settings
from app.services import scripts_catalogue as sc

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
CATEGORIES = {"Run the stack", "Database and backups", "Data and caches", "Probes and tests", "Browser acceptance checks", "Build and release"}
client = TestClient(app)


@pytest.fixture
def catalogue():
    return json.loads(sc.CATALOGUE_PATH.read_text(encoding="utf-8"))


def folder_files():
    return {f for f in os.listdir(SCRIPTS) if (SCRIPTS / f).is_file() and f != "catalogue.json"}


def test_every_script_has_an_entry_and_every_entry_a_script(catalogue):
    listed = [e["file"] for e in catalogue["scripts"]]
    assert len(listed) == len(set(listed)), "a script is listed twice"
    assert set(listed) == folder_files(), (
        f"missing from scripts/catalogue.json: {sorted(folder_files() - set(listed))}; "
        f"no such file: {sorted(set(listed) - folder_files())}")


def test_entries_are_well_formed(catalogue):
    for e in catalogue["scripts"]:
        where = e["file"]
        assert e["category"] in CATEGORIES, where
        assert e["safety"] in sc.SAFETY, where
        assert e["status"] in sc.STATUS, where
        for key in ("title", "summary", "details"):
            assert isinstance(e[key], str) and e[key].strip(), f"{where}: {key}"
        assert isinstance(e["needs"], list) and isinstance(e["docs"], list)
        assert e["examples"], f"{where}: needs at least one example"
        if e["status"] in ("needs update", "not run", "fixed", "superseded", "obsolete"):
            assert e.get("status_note") or e["status"] in ("superseded", "obsolete"), f"{where}: say why"
        for doc in e["docs"]:
            assert (SCRIPTS.parent / doc).exists(), f"{where}: doc {doc} does not exist"


def test_examples_name_their_own_script(catalogue):
    for e in catalogue["scripts"]:
        if e["file"] == "habits-ledger-fixture.mjs" or e["file"] == "native-replay-mock.mjs":
            continue  # fixtures imported by other checks
        assert any(e["file"] in example for example in e["examples"]), f"{e['file']}: no example mentions the file"


def test_destructive_scripts_say_what_they_need(catalogue):
    for e in catalogue["scripts"]:
        if e["safety"] == "destructive":
            assert e["needs"], f"{e['file']}: a destructive script must list what it needs (backend stopped...)"


def test_admin_gets_the_catalogue(monkeypatch, catalogue):
    monkeypatch.setattr(admin, "get_user_info", lambda _: {"is_admin": True})
    response = client.get("/api/admin/scripts", headers={"X-User-Id": "admin-user"})
    assert response.status_code == 200
    assert response.json() == catalogue


def test_non_admin_is_refused_on_both_routes(monkeypatch):
    monkeypatch.setattr(admin, "get_user_info", lambda _: {"is_admin": False})
    assert client.get("/api/admin/scripts", headers={"X-User-Id": "someone"}).status_code == 403
    with pytest.raises(HTTPException) as error:
        desktop_settings.require_admin("someone")
    assert error.value.status_code == 403
    # the desktop route is behind that same guard
    route = next(r for r in desktop_settings.router.routes if r.path.endswith("/admin/scripts"))
    assert any(d.call is desktop_settings.require_admin for d in route.dependant.dependencies)


@pytest.mark.asyncio
async def test_desktop_route_returns_the_same_payload(monkeypatch, catalogue):
    monkeypatch.setattr(admin, "get_user_info", lambda _: {"is_admin": True})
    assert await desktop_settings.scripts_catalogue("admin-user") == catalogue


def test_the_catalogue_code_never_runs_anything():
    for module in (sc,):
        tree = ast.parse(inspect.getsource(module))
        imported = {a.name.split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
        imported |= {(n.module or "").split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
        assert not imported & {"subprocess", "os", "shlex", "multiprocessing", "asyncio"}, imported
    source = inspect.getsource(admin.get_scripts_catalogue)
    assert "subprocess" not in source and "Popen" not in source


def test_missing_catalogue_is_a_clear_404(monkeypatch, tmp_path):
    monkeypatch.setattr(sc, "CATALOGUE_PATH", tmp_path / "nope.json")
    with pytest.raises(HTTPException) as error:
        sc.load_catalogue()
    assert error.value.status_code == 404
