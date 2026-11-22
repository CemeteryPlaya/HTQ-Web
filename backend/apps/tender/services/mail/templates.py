"""Шаблоны писем поставщикам (T4.1; мастер-план T-25): приглашение со
ссылкой, продление срока, напоминание за 24 часа, отмена, итог (выбран / не
выбран) и код подтверждения устройства (T4.2).

Каждый шаблон — ``Letter`` из темы, простого текста и простого HTML (без
картинок и внешних ресурсов: почтовые клиенты их режут, а письмо с одной
ссылкой меньше похоже на рассылку). Значения в HTML экранируются. Время —
по Алматы (``PLATFORM_TIME_ZONE``): поставщик сверяет срок со своими часами.

Ссылка на портал есть только в приглашении: сырой токен существует лишь в
момент выпуска ссылки, в остальных письмах поставщик идёт по ссылке из
приглашения — так и написано в тексте.
"""

from __future__ import annotations

import html
from dataclasses import dataclass
from datetime import datetime
from zoneinfo import ZoneInfo

from django.conf import settings

#: Маска кода в сохраняемой копии письма OTP (код в таблицу не пишется).
CODE_MASK = "••••••"


@dataclass(frozen=True)
class Letter:
    subject: str
    text: str
    html: str


def when(value: datetime | None) -> str:
    """«25.11.2026 18:00 (Алматы)» — срок в поясе платформы."""
    if value is None:
        return "—"
    local = value.astimezone(ZoneInfo(settings.PLATFORM_TIME_ZONE))
    return f"{local:%d.%m.%Y %H:%M} (время Алматы)"


def _greeting(name: str) -> str:
    return f"Здравствуйте, {name}!" if name else "Здравствуйте!"


_SIGNATURE = ("Письмо отправлено автоматически, отвечать на него не нужно — "
              "вопросы по тендеру задавайте закупщику заказчика.")


def _letter(subject: str, paragraphs: list[str], *, link: str | None = None,
            link_label: str = "") -> Letter:
    """Текст и HTML из одних абзацев; ссылка — отдельной строкой и кнопкой."""
    text_parts = list(paragraphs)
    html_parts = [f"<p>{html.escape(part)}</p>" for part in paragraphs]
    if link:
        text_parts.insert(2, f"{link_label}: {link}")
        safe = html.escape(link, quote=True)
        html_parts.insert(2, f'<p><a href="{safe}">{html.escape(link_label)}</a><br>'
                             f'<span style="color:#666">{safe}</span></p>')
    text_parts.append(_SIGNATURE)
    html_parts.append(f'<p style="color:#666;font-size:12px">{html.escape(_SIGNATURE)}</p>')
    body_html = ('<!doctype html><html lang="ru"><body style="font-family:Arial,sans-serif;'
                 'font-size:14px;line-height:1.5;color:#111">' + "".join(html_parts)
                 + "</body></html>")
    return Letter(subject=subject, text="\n\n".join(text_parts) + "\n", html=body_html)


def invitation(*, customer: str, name: str, number: str, deadline_at, link: str) -> Letter:
    return _letter(
        f"Приглашение к участию в тендере {number} — {customer}",
        [_greeting(name),
         f"{customer} приглашает вас подать коммерческое предложение по тендеру {number}. "
         f"Приём предложений — до {when(deadline_at)}.",
         "Ссылка персональная: она закрепится за устройством, на котором вы её откроете. "
         "Не пересылайте её другим. Если понадобится открыть предложение на другом "
         "устройстве, на странице тендера можно получить код подтверждения на этот адрес."],
        link=link, link_label="Открыть приглашение")


def extension(*, customer: str, name: str, number: str, deadline_at) -> Letter:
    return _letter(
        f"Срок приёма предложений по тендеру {number} продлён",
        [_greeting(name),
         f"{customer} продлил приём предложений по тендеру {number}: новый срок — "
         f"{when(deadline_at)}.",
         "Продолжить работу с предложением можно по ссылке из письма-приглашения."])


def reminder(*, customer: str, name: str, number: str, deadline_at) -> Letter:
    return _letter(
        f"Тендер {number}: до конца приёма предложений меньше суток",
        [_greeting(name),
         f"Приём предложений по тендеру {number} ({customer}) завершится "
         f"{when(deadline_at)}. Вы ещё не отправили предложение.",
         "Открыть предложение можно по ссылке из письма-приглашения. Если участвовать "
         "не планируете — отметьте отказ на той же странице, заказчик будет знать."])


def cancellation(*, customer: str, name: str, number: str, reason: str) -> Letter:
    paragraphs = [_greeting(name), f"{customer} отменил тендер {number}. Ссылка на "
                                   f"предложение больше не действует."]
    if reason:
        paragraphs.append(f"Причина: {reason}")
    paragraphs.append("Спасибо за участие.")
    return _letter(f"Тендер {number} отменён", paragraphs)


def result(*, customer: str, name: str, number: str, won: bool) -> Letter:
    if won:
        return _letter(
            f"Тендер {number}: ваше предложение выбрано",
            [_greeting(name),
             f"{customer} подвёл итоги тендера {number}: ваше предложение выбрано "
             f"(полностью или по части позиций).",
             "Выбранные позиции видны на странице тендера по ссылке из письма-приглашения. "
             "Договор или счёт с вами оформит закупщик — он свяжется отдельно."])
    return _letter(
        f"Тендер {number}: итоги",
        [_greeting(name),
         f"{customer} подвёл итоги тендера {number}. К сожалению, в этот раз выбрано "
         f"предложение другого поставщика.",
         "Спасибо за участие — будем рады вашим предложениям в следующих тендерах."])


def otp(*, customer: str, number: str, code: str, minutes: int) -> Letter:
    return _letter(
        f"Код подтверждения для тендера {number}",
        [_greeting(""),
         f"Код для открытия предложения по тендеру {number} ({customer}) на новом "
         f"устройстве: {code}",
         f"Код действует {minutes} минут. После ввода кода предложение откроется на "
         f"новом устройстве, а на прежнем ссылка перестанет работать.",
         "Если вы не запрашивали код — просто удалите письмо; ссылку никто не получит."])
