"""Ссылка портала в письме-приглашении — только зашифрованной (ревью
безопасности этапа 4: в БД модуля нет ни одного сырого токена, T-21).

Тело письма хранится с заглушкой ``LINK_PLACEHOLDER`` вместо ссылки, сама
ссылка — в ``OutboundEmail.link_sealed``: AES-256-GCM, формат
``base64(nonce[12] + шифротекст)`` — тот же, что у токенов почты
(``apps/mail/services/crypto.py``). Код почты не импортируется: соседняя
аппка — только через её ``interface`` (``test_app_isolation``), а у её ключа
есть публичное умолчание для стенда. Ключ здесь — производная от
``SECRET_KEY`` с меткой назначения (как HMAC кодов OTP): он задан везде, где
работает Django, и не совпадает ни с одним другим ключом платформы.

Шифротекст привязан к строке письма (ключ строки — дополнительные данные
GCM): переложенный в другую строку не расшифруется. Расшифровка — только в
задаче отправки (``outbox.deliver``); после того как SMTP принял письмо,
письмо отменили или попытки кончились, поле стирается.
"""

from __future__ import annotations

import base64
import hashlib
import os

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from django.conf import settings

#: Заглушка ссылки в сохранённом теле (текст и HTML — без спецсимволов HTML).
LINK_PLACEHOLDER = "[[tender-portal-link]]"
#: Чем заменяется ссылка в теле уже отправленных писем (миграция ``0012``).
LINK_REMOVED = "[ссылка не хранится]"
_NONCE = 12


class SealError(Exception):
    """Шифротекст не расшифровывается: сменился ``SECRET_KEY`` или поле испорчено."""


def _cipher() -> AESGCM:
    key = hashlib.sha256(f"tender-mail-link:{settings.SECRET_KEY}".encode()).digest()
    return AESGCM(key)


def seal(link: str, row_id) -> str:
    nonce = os.urandom(_NONCE)
    data = _cipher().encrypt(nonce, link.encode("utf-8"), str(row_id).encode())
    return base64.b64encode(nonce + data).decode("ascii")


def unseal(value: str, row_id) -> str:
    try:
        raw = base64.b64decode(value)
        return _cipher().decrypt(raw[:_NONCE], raw[_NONCE:], str(row_id).encode()).decode()
    except Exception as exc:
        raise SealError("ссылка письма не расшифровывается") from exc
