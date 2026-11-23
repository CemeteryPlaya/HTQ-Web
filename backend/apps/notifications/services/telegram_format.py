"""Вид сообщения в Telegram: раздел и компания, заголовок, текст, кнопка «Открыть»."""

from __future__ import annotations

from html import escape
from urllib.parse import urlsplit

from . import groups

LIMIT = 4096
ELLIPSIS = "…"


def _button_ok(url: str) -> bool:
    if not url.startswith("https://"):
        return False
    host = (urlsplit(url).hostname or "").lower()
    return bool(host) and host != "localhost" and not host.endswith(".localhost")


def render(*, group_key: str, company_name: str | None, title: str, text: str,
           url: str) -> tuple[str, dict | None]:
    head = f"{groups.icon_of(group_key)} {escape(groups.label_of(group_key))}"
    if company_name:
        head += f" · {escape(company_name)}"
    head += f"\n<b>{escape(title)}</b>"
    markup = None
    tail = ""
    if url:
        if _button_ok(url):
            markup = {"inline_keyboard": [[{"text": "Открыть", "url": url}]]}
        else:
            tail = escape(url)
    body = escape(text) if text else ""
    fixed = len(head) + (1 if body else 0) + (1 + len(tail) if tail else 0)
    if body and fixed + len(body) > LIMIT:
        body = body[:max(LIMIT - fixed - len(ELLIPSIS), 0)]
        # Срез мог разрезать html-сущность (&amp;) — отбрасываем её огрызок.
        amp = body.rfind("&")
        if amp != -1 and ";" not in body[amp:]:
            body = body[:amp]
        body += ELLIPSIS
    parts = [head] + ([body] if body else []) + ([tail] if tail else [])
    return "\n".join(parts), markup
