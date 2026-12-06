from __future__ import annotations

from sqlalchemy.orm import Session

from ..models import Notification


def notify(session: Session, level: str, kind: str, title: str, body: str | None = None, link: str | None = None):
    session.add(Notification(level=level, kind=kind, title=title, body=body, link=link))
