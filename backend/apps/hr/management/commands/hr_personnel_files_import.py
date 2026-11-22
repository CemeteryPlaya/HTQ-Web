"""Перенести старый реестр «Документы» в личные дела сотрудников компании.

Шаг выкатки личного дела (этап 5) — после ``migrate_shared`` (типы файлов
``files/0009``) и ``migrate_companies`` (``hr/0039``…). Сначала
``--dry-run``: что будет перенесено и что пропущено, ничего не пишет. Без него
— перенос (``personnel_file/legacy_import.py``) и перевод старого реестра
компании в режим только чтения: дальше документы ведутся в деле. Если хоть
один файл не перенёсся, реестр остаётся открытым, а команда завершается
ошибкой — повторите её после исправления (уже перенесённое пропускается).
``--keep-writable`` — перенести, но реестр не закрывать.

``--company`` обязателен, умолчания на текущий ``search_path`` нет — как у
остальных команд с ``--company`` (см. ``hr_participant``).
"""

from django.core.management.base import BaseCommand, CommandError


class Command(BaseCommand):
    help = ("Перенести документы старого реестра «Документы» в личные дела сотрудников "
            "компании. Идемпотентно.")

    def add_arguments(self, parser):
        parser.add_argument("--company", dest="company", required=True,
                            help="slug компании. Умолчания нет намеренно.")
        parser.add_argument("--dry-run", action="store_true",
                            help="показать, что будет перенесено, ничего не записывая")
        parser.add_argument("--keep-writable", action="store_true",
                            help="не переводить старый реестр в режим только чтения")

    def handle(self, *args, **options):
        slug = options["company"]
        dry_run = options["dry_run"]
        from apps.companies import interface as companies

        if companies.get_company(slug) is None:
            raise CommandError(f"Компания {slug!r} не найдена в реестре.")
        if not companies.schema_exists(slug):
            raise CommandError(
                f"У компании {slug!r} нет схемы Postgres — SET search_path принял "
                f"бы её молча и данные ушли бы в public. Заведите схему: "
                f"manage.py company_create либо migrate_companies --company {slug}.")

        from apps.hr.personnel_file import legacy_import
        from apps.hr.services import document_service
        from htqweb.tenancy.db import use_company

        with use_company(slug):
            report = legacy_import.run(dry_run=dry_run)
            close_registry = not dry_run and not report.failed and not options["keep_writable"]
            if close_registry:
                document_service.set_legacy_readonly()

        mode = " (проба, ничего не записано)" if dry_run else ""
        self.stdout.write(f"Компания {slug}: перенос документов в личные дела{mode}")
        if dry_run:
            self.stdout.write(f"  будет перенесено: {len(report.planned)}")
            for row in report.planned:
                self.stdout.write(f"    #{row['id']} «{row['title']}» ({row['employee']}) "
                                  f"→ {row['item_code']}")
        else:
            self.stdout.write(f"  перенесено: {len(report.moved)}")
        self.stdout.write(f"  уже перенесено раньше: {report.already}")
        self.stdout.write(f"  пропущено: {len(report.skipped)}")
        for row in report.skipped:
            self.stdout.write(f"    #{row['id']} «{row['title']}» ({row['employee']}): "
                              f"{row['reason']}")
        if report.failed:
            self.stdout.write(f"  не перенесено из-за ошибки: {len(report.failed)}")
            for row in report.failed:
                self.stdout.write(f"    #{row['id']} «{row['title']}» ({row['employee']}): "
                                  f"{row['reason']}")
            raise CommandError(
                "Часть документов не перенесена — старый реестр оставлен открытым. "
                "Исправьте причину и повторите команду: перенесённое она пропустит.")
        if close_registry:
            self.stdout.write(self.style.SUCCESS(
                "Старый реестр «Документы» переведён в режим только чтения: документы "
                "сотрудников ведутся в личном деле."))
        elif not dry_run:
            self.stdout.write("Старый реестр «Документы» оставлен открытым (--keep-writable).")
