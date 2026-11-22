/**
 * «Обложка» личного дела — шапка вкладки.
 *
 * Повторяет реквизиты настоящей обложки дела (п. 186–187 Правил
 * документирования № 236): организация и подразделение, номер дела, заголовок
 * (ФИО), крайние даты, срок хранения. Слева — корешок с четырьмя проколами:
 * дело подшивают «не менее чем на четыре прокола» (п. 185) — это узнаваемая
 * деталь папки, а не украшение, поэтому она одна на экране.
 *
 * Под реквизитами — полнота дела по блокам перечня: ширина отрезка — сколько
 * в блоке требуемых документов, заливка — сколько из них уже есть. После
 * увольнения — полоса «Закрытие и архив» (`ArchiveStrip`).
 *
 * «Печать» — бланки в xlsx: личная карточка Т-2, обложка, внутренняя опись и
 * лист-заверитель. Опись и заверитель перечисляют все документы дела, поэтому
 * их выгружает только держатель права на паспортные данные (сервер отвечает
 * 403 остальным — пункт меню у них неактивен с пояснением).
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Pencil, Printer, Settings2 } from 'lucide-react';

import {
  downloadPersonnelFileForm, type PersonnelFile, type PersonnelFileForm, type PersonnelFilePatch,
} from '@/api/personnelFile';
import { Button } from '@/components/ui/button';
import { fromIsoDate } from '@/components/ui/date-input';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import { ArchiveStrip } from './ArchiveStrip';
import { blockProgress, totalProgress } from './progress';

const FORMS: { form: PersonnelFileForm; key: string; fallback: string; full: boolean }[] = [
  { form: 't2', key: 'hr.personnelFile.print.t2', fallback: 'Личная карточка Т-2', full: false },
  { form: 'cover', key: 'hr.personnelFile.print.cover', fallback: 'Обложка дела', full: false },
  { form: 'inventory', key: 'hr.personnelFile.print.inventory', fallback: 'Внутренняя опись', full: true },
  { form: 'certification', key: 'hr.personnelFile.print.certification', fallback: 'Лист-заверитель', full: true },
];

const SHORT_TITLES: Record<number, { key: string; fallback: string }> = {
  1: { key: 'hr.personnelFile.cover.block1', fallback: 'Приём' },
  2: { key: 'hr.personnelFile.cover.block2', fallback: 'Специальные' },
  3: { key: 'hr.personnelFile.cover.block3', fallback: 'Период работы' },
  4: { key: 'hr.personnelFile.cover.block4', fallback: 'Увольнение' },
  5: { key: 'hr.personnelFile.cover.block5', fallback: 'Медсправки' },
};

interface Props {
  data: PersonnelFile;
  onPatch: (body: PersonnelFilePatch) => void;
  busy: boolean;
}

export function FileCover({ data, onPatch, busy }: Props) {
  const { t } = useTranslation();
  const canEdit = data.can_edit;
  // Дело в архиве не правится (сервер — 409): номер — тоже.
  const numberEditable = canEdit && data.archive.state !== 'archived';
  const [editingNumber, setEditingNumber] = useState(false);
  const [number, setNumber] = useState(data.file.number ?? '');
  const [downloading, setDownloading] = useState(false);
  useEffect(() => setNumber(data.file.number ?? ''), [data.file.number]);

  const progress = blockProgress(data);
  const total = totalProgress(data);
  const missing = data.summary.missing;

  const saveNumber = () => {
    onPatch({ number: number.trim() || null });
    setEditingNumber(false);
  };

  const download = async (form: PersonnelFileForm, label: string) => {
    setDownloading(true);
    try {
      await downloadPersonnelFileForm(data.employee_id, form,
        `${label} — ${data.employee_name || data.employee_id}.xlsx`);
    } catch (err) {
      reportApiError(err, t('hr.common.unknownError'));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <section
      aria-label={t('hr.personnelFile.cover.label', 'Обложка личного дела')}
      className="relative overflow-hidden rounded-3xl border bg-card shadow-2xs"
    >
      {/* Корешок с четырьмя проколами (п. 185 Правил № 236). */}
      <div
        aria-hidden
        className="absolute inset-y-0 left-0 hidden w-9 flex-col items-center justify-evenly bg-primary sm:flex"
      >
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className="h-2 w-2 rounded-full bg-background shadow-inner" />
        ))}
      </div>

      <div className="grid gap-5 p-5 sm:py-6 sm:pl-16 sm:pr-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              {[data.company_name, data.requisites.keeper_unit || t('hr.personnelFile.cover.hrDept', 'Отдел кадров')]
                .filter(Boolean).join(' · ')}
            </p>

            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground">
                {t('hr.personnelFile.cover.fileNo', 'Дело №')}
              </span>
              {editingNumber ? (
                <form
                  className="flex items-center gap-2"
                  onSubmit={(e) => { e.preventDefault(); saveNumber(); }}
                >
                  <Input
                    autoFocus
                    value={number}
                    onChange={(e) => setNumber(e.target.value)}
                    aria-label={t('hr.personnelFile.number', 'Номер дела')}
                    className="h-9 w-40 font-mono"
                  />
                  <Button type="submit" size="sm" disabled={busy}>{t('common.save', 'Сохранить')}</Button>
                  <Button type="button" size="sm" variant="ghost"
                    onClick={() => { setNumber(data.file.number ?? ''); setEditingNumber(false); }}>
                    {t('common.cancel', 'Отмена')}
                  </Button>
                </form>
              ) : (
                <>
                  {/* Моноширинный — только сам номер: у надписи «без номера»
                      он давал разреженный «машинописный» вид. */}
                  {data.file.number
                    ? <span className="font-mono text-2xl font-semibold tracking-tight">{data.file.number}</span>
                    : (
                      <span className="text-base italic text-muted-foreground">
                        {t('hr.personnelFile.cover.noNumber', 'без номера')}
                      </span>
                    )}
                  {numberEditable && (
                    <Button size="sm" variant="ghost" className="h-8 gap-1.5 px-2 text-muted-foreground"
                      onClick={() => setEditingNumber(true)}>
                      <Pencil className="h-3.5 w-3.5" />
                      {data.file.number
                        ? t('common.edit', 'Изменить')
                        : t('hr.personnelFile.cover.assignNumber', 'Присвоить номер')}
                    </Button>
                  )}
                </>
              )}
            </div>

            <h3 className="mt-1 text-xl font-bold tracking-tight">{data.employee_name}</h3>
            <p className="text-sm text-muted-foreground">
              {[
                data.personnel_number && t('hr.personnelFile.cover.personnelNumber', 'таб. № {{n}}', { n: data.personnel_number }),
                data.position_title, data.department_name,
              ].filter(Boolean).join(' · ') || '—'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" className="gap-1.5" disabled={downloading}>
                  <Printer className="h-4 w-4" aria-hidden />
                  {t('hr.personnelFile.print.label', 'Печать')}
                  <ChevronDown className="h-3.5 w-3.5 opacity-60" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                  {t('hr.personnelFile.print.hint', 'Бланки в Excel для печати и подписи')}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {FORMS.map(({ form, key, fallback, full }) => {
                  const label = t(key, fallback);
                  const blocked = full && !data.sensitive_visible;
                  return (
                    <DropdownMenuItem key={form} disabled={blocked}
                      onSelect={() => { void download(form, label); }}>
                      <span className="flex flex-col">
                        <span>{label}</span>
                        {blocked && (
                          <span className="text-xs text-muted-foreground">
                            {t('hr.personnelFile.print.needsPassport',
                              'Выгружает кадровик с правом на паспортные данные: в бланке все документы дела')}
                          </span>
                        )}
                      </span>
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
            {canEdit && (
              <Button asChild size="sm" variant="ghost" className="gap-1.5">
                <Link to="/hr/personnel-file/settings">
                  <Settings2 className="h-4 w-4" />
                  {t('hr.personnelFile.settingsLink', 'Состав дела в компании')}
                </Link>
              </Button>
            )}
          </div>
        </div>

        <dl className="grid gap-x-8 gap-y-3 border-t pt-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-muted-foreground">{t('hr.personnelFile.cover.dates', 'Крайние даты')}</dt>
            <dd className="font-medium">
              {fromIsoDate(data.file.opened_at ?? data.hire_date) || '—'}
              {' — '}
              {fromIsoDate(data.file.closed_at) || t('hr.personnelFile.cover.open', 'ведётся')}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t('hr.personnelFile.cover.storage', 'Срок хранения')}</dt>
            <dd className="font-medium">
              {data.storage.permanent
                ? t('hr.personnelFile.cover.permanent', 'Постоянно')
                : t('hr.personnelFile.cover.years75', '75 лет')}
            </dd>
            {data.storage.permanent && (
              <dd className="text-xs text-muted-foreground">
                {t('hr.personnelFile.cover.permanentReason',
                  'есть государственная награда, почётное звание или учёная степень ({{basis}})',
                  { basis: data.storage.basis })}
              </dd>
            )}
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t('hr.personnelFile.registry.status', 'Статус')}</dt>
            <dd className="font-medium">
              {data.dismissed
                ? t('hr.personnelFile.registry.dismissed', 'Уволен {{date}}', {
                  date: fromIsoDate(data.termination_date) || '',
                })
                : t('hr.personnelFile.registry.active', 'Работает')}
            </dd>
          </div>
        </dl>

        <ArchiveStrip data={data} />

        {total.total > 0 && (
          <div>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <span className="font-semibold">{t('hr.personnelFile.cover.completeness', 'Полнота дела')}</span>
              <span className={cn('font-medium', missing > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400')}>
                {missing > 0
                  ? t('hr.personnelFile.cover.missing', 'Не хватает {{n}}', { n: missing })
                  : t('hr.personnelFile.registry.complete', 'Комплект')}
                <span className="ml-2 font-normal text-muted-foreground">
                  {t('hr.personnelFile.cover.doneOf', '{{done}} из {{total}}', total)}
                </span>
              </span>
            </div>
            <ol className="flex gap-1.5">
              {progress.map((p) => {
                const title = SHORT_TITLES[p.block];
                const label = title ? t(title.key, title.fallback) : p.title;
                return (
                  <li key={p.block} className="min-w-0" style={{ flex: `${p.total} 1 0%` }}
                    title={`${p.title}: ${p.done} / ${p.total}`}>
                    <div className="h-2 overflow-hidden rounded-full bg-muted">
                      <div
                        className={cn('h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none',
                          p.done === p.total ? 'bg-emerald-500' : 'bg-primary')}
                        style={{ width: `${(p.done / p.total) * 100}%` }}
                      />
                    </div>
                    <div className="mt-1 truncate text-[11px] text-muted-foreground">
                      {label} {p.done}/{p.total}
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
      </div>
    </section>
  );
}

export default FileCover;
