import pytest

from orbitalshield.config import get_settings
from orbitalshield.db import init_db, reset_engine


@pytest.fixture()
def db(tmp_path, monkeypatch):
    """Fresh SQLite database per test."""
    s = get_settings()
    monkeypatch.setattr(s, "data_dir", tmp_path)
    (tmp_path / "reports").mkdir()
    reset_engine(f"sqlite:///{tmp_path / 'test.db'}")
    init_db()
    from orbitalshield.services import eop
    eop.invalidate()
    yield
    reset_engine()
