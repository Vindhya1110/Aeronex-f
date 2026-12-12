"""A fresh clone has no data/demo folder; the demo setup must create it (it failed with FileNotFoundError for --city mumbai)."""
import importlib


def test_credentials_creates_the_missing_folder(tmp_path, monkeypatch):
    dd = importlib.import_module("tools.demo_data")
    base = tmp_path / "data" / "demo"                                  # does not exist yet
    monkeypatch.setattr(dd, "BASE", base)
    monkeypatch.setattr(dd, "CREDS", base / "credentials.json")
    c = dd.credentials()
    assert (base / "credentials.json").exists() and c["accounts"] and c["auth_secret"]
