import mimetypes

from fastapi.testclient import TestClient

from shinbot.app import create_app
from shinbot.config import Config


def test_registry_entries_cannot_break_scripts_or_downloads(tmp_path, monkeypatch):
    """Windows programs register their own types, and browsers refuse a module sent as plain text."""
    before = {name: mimetypes.guess_type("file" + name)[0] for name in (".js", ".csv")}
    mimetypes.add_type("text/plain", ".js")
    mimetypes.add_type("application/vnd.ms-excel", ".csv")
    try:
        config = Config(data=tmp_path, coordinate=False)
        client = TestClient(create_app(config), base_url=config.origin)
        assert client.get("/static/app.js").headers["content-type"].startswith("text/javascript")
        assert mimetypes.guess_type("week.csv")[0] == "text/csv"
    finally:
        for extension, kind in before.items():
            mimetypes.add_type(kind, extension)
