"""Ссылка портала в письме-приглашении — только зашифрованной (ревью
безопасности этапа 4).

Expand: поле ``OutboundEmail.link_sealed``. Данные: письма-приглашения,
заведённые миграцией ``0009``-эпохи, хранили ссылку (сырой токен) прямо в
теле. Неотправленные — ссылка из тела шифруется в ``link_sealed``, в теле
остаётся заглушка (задача отправки подставит ссылку обратно); остальные
(отправлены, отменены, не отправлены) — ссылка из тела вычищается: тела
восстановить нельзя, но и токен в таблице больше не лежит. Обратный шаг
пустой — вернуть токены в тела нечем и незачем.

На бою — шагом ``migrate_companies`` (тенантная аппка).
"""

import re

from django.db import migrations, models

#: Ссылка портала в теле: абсолютная (``https://<хост>/supplier/<токен>``)
#: или относительная (без ``PUBLIC_BASE_URL``).
LINK = re.compile(r"(?:https?://[^\s\"'<>]*)?/supplier/[A-Za-z0-9_-]+")


def seal_links(apps, schema_editor):
    from apps.tender.services.mail import sealed

    OutboundEmail = apps.get_model("tender", "OutboundEmail")
    for row in OutboundEmail.objects.filter(kind="invitation").iterator():
        found = LINK.search(row.body_text or "")
        if found is None:
            continue
        link = found.group(0)
        if row.status == "pending":
            row.link_sealed = sealed.seal(link, row.pk)
            mark = sealed.LINK_PLACEHOLDER
        else:
            row.link_sealed = ""
            mark = sealed.LINK_REMOVED
        row.body_text = LINK.sub(mark, row.body_text)
        row.body_html = LINK.sub(mark, row.body_html or "")
        row.save(update_fields=["link_sealed", "body_text", "body_html"])


class Migration(migrations.Migration):

    dependencies = [
        ("tender", "0011_periodic_tasks"),
    ]

    operations = [
        migrations.AddField(
            model_name="outboundemail",
            name="link_sealed",
            field=models.TextField(blank=True, default=""),
        ),
        migrations.RunPython(seal_links, migrations.RunPython.noop),
    ]
