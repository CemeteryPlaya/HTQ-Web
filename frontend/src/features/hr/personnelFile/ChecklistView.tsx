/**
 * Чек-лист документов личного дела — раздел «Документы» вкладки.
 *
 * Сверху — анкета подбора (`ProfilePanel`: какие категории подобраны и почему,
 * правка — по кнопке) и фильтр: «Не хватает» (то, что нужно сделать), «Всё дело» (что
 * относится к сотруднику) и «Весь перечень». Блоки идут в порядке подшивки
 * (номер блока — настоящая последовательность дела), в шапке блока — сколько
 * требуемых документов уже есть.
 *
 * Строка пункта — две строки: название, затем статус, правовое основание,
 * срок хранения и «Что подходит» (подсказка раскрывается под строкой по
 * кнопке); файл грузится прямо в пункт.
 * Реквизиты документа для описи (дата, номер, листы) свёрнуты в строку и
 * правятся по кнопке «Реквизиты». Документ открывается в общем предпросмотре
 * по кнопке «Просмотр» (`FilePreview`, грузится лениво).
 */
import { Suspense, lazy, useRef, useState, type ChangeEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  CheckCircle2, ChevronDown, CircleAlert, CircleDashed, Download, Eye, FileText, Loader2, Lock,
  Paperclip, Sparkles,
} from 'lucide-react';

import { filesApi } from '@/api/files';
import {
  PERSONNEL_FILE_OWNER,
  downloadPersonnelFileForm, patchPersonnelFileEntry, personnelFileKey,
  type PersonnelFile, type PersonnelFileDocument, type PersonnelFileEntryPatch,
  type PersonnelFileForm, type PersonnelFileItem, type PersonnelFilePatch, type PersonnelItemStatus,
} from '@/api/personnelFile';
import { acceptableFile } from '@/components/files/fileChecks';
import { Button } from '@/components/ui/button';
import { DateInput, fromIsoDate } from '@/components/ui/date-input';
import { Input } from '@/components/ui/input';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import { ProfilePanel } from './ProfilePanel';
import { blockProgress, filterCounts, visibleItems, type ChecklistFilter } from './progress';

export interface UploadRules { formats: string[]; max_mb: number }

/** Предпросмотр документа (волна 2, R2.7) — только динамическим импортом,
 *  как в `FilesPanel`: окно и его рендеры грузятся по первому «Просмотру». */
const FilePreview = lazy(() => import('@/components/files/FilePreview')
  .then((m) => ({ default: m.FilePreview })));

const STATUS: Record<PersonnelItemStatus, {
  icon: typeof CheckCircle2; tone: string; key: string; fallback: string;
}> = {
  present: { icon: CheckCircle2, tone: 'text-emerald-600 dark:text-emerald-400', key: 'present', fallback: 'Есть' },
  done: { icon: CheckCircle2, tone: 'text-emerald-600 dark:text-emerald-400', key: 'done', fallback: 'Отмечено' },
  missing: { icon: CircleAlert, tone: 'text-red-600 dark:text-red-400', key: 'missing', fallback: 'Нет' },
  none: { icon: CircleDashed, tone: 'text-muted-foreground', key: 'none', fallback: 'При наличии' },
  not_required: { icon: CircleDashed, tone: 'text-muted-foreground/60', key: 'not_required', fallback: 'Не требуется' },
  generated: { icon: Sparkles, tone: 'text-sky-600 dark:text-sky-400', key: 'generated', fallback: 'Собирает система' },
  restricted: { icon: Lock, tone: 'text-amber-600 dark:text-amber-400', key: 'restricted', fallback: 'Скрыто' },
};

function today(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Пункты, которые собирает система, — и бланк, которым они выгружаются. */
const GENERATED_FORMS: Partial<Record<string, PersonnelFileForm>> = {
  pf_inventory: 'inventory',
  pf_certification_sheet: 'certification',
};

/* ─── Документ пункта и его реквизиты для описи ──────────────────────── */

function DocumentRow({
  employeeId, doc, canEdit,
}: { employeeId: number; doc: PersonnelFileDocument; canEdit: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const entry = doc.entry;
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(entry?.title ?? '');
  const [docDate, setDocDate] = useState(entry?.doc_date ?? '');
  const [docNumber, setDocNumber] = useState(entry?.doc_number ?? '');
  const [sheets, setSheets] = useState(entry?.sheets != null ? String(entry.sheets) : '');
  const [previewOpen, setPreviewOpen] = useState(false);
  // Каждое открытие — новая выдача ссылки и запись `file_downloaded`. mime в
  // строке нет: вид решает расширение имени. Режим ссылки намеренно не
  // используется — у подсистемы файлов одна ссылка без `dl=1`.
  const loadLink = () => filesApi.link(PERSONNEL_FILE_OWNER, employeeId, doc.document_id, doc.file_id);
  const previewLabel = t('files.preview.view', 'Просмотр');

  const save = useMutation({
    mutationFn: (body: PersonnelFileEntryPatch) => patchPersonnelFileEntry(employeeId, entry?.id ?? 0, body),
    onSuccess: (_saved, body) => {
      toast.success('extracted_at' in body
        ? t('hr.personnelFile.returnedToFile', 'Документ возвращён в дело')
        : t('hr.personnelFile.entrySaved', 'Реквизиты документа сохранены'));
      setOpen(false);
      qc.invalidateQueries({ queryKey: personnelFileKey(employeeId) });
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  const summary = entry
    ? [entry.title && `«${entry.title}»`, entry.doc_number && `№ ${entry.doc_number}`,
      fromIsoDate(entry.doc_date),
      entry.sheets != null && t('hr.personnelFile.sheetsN', '{{n}} л.', { n: entry.sheets })]
      .filter(Boolean).join(' · ')
    : '';

  return (
    <li className={cn('rounded-lg bg-muted/40 px-3 py-2', entry?.extracted_at && 'opacity-70')}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
        <span className="flex min-w-0 items-center gap-2">
          <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">{doc.name}</span>
          {doc.version_no > 1 && <span className="text-xs text-muted-foreground">v{doc.version_no}</span>}
          {/* Есть при любом праве и у изъятого: документ остаётся в папке. */}
          <Button type="button" size="icon" variant="ghost"
            className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground sm:min-h-7 sm:min-w-7"
            aria-label={previewLabel} title={previewLabel} onClick={() => setPreviewOpen(true)}>
            <Eye className="h-3.5 w-3.5" aria-hidden />
          </Button>
          {/* Изъят перед архивом: в папке остаётся, в опись не идёт. */}
          {entry?.extracted_at && (
            <span className="shrink-0 rounded-full bg-amber-500/15 px-2 text-[11px] text-amber-800 dark:text-amber-300">
              {t('hr.personnelFile.extractedOn', 'изъят {{date}}', { date: fromIsoDate(entry.extracted_at) })}
            </span>
          )}
        </span>
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          {summary || t('hr.personnelFile.entryEmpty', 'реквизиты для описи не заполнены')}
          {canEdit && entry?.extracted_at && (
            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={save.isPending}
              onClick={() => save.mutate({ extracted_at: null })}>
              {t('hr.personnelFile.returnToFile', 'Вернуть в дело')}
            </Button>
          )}
          {canEdit && entry && (
            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setOpen((v) => !v)}
              aria-expanded={open}>
              {t('hr.personnelFile.entryEdit', 'Реквизиты')}
            </Button>
          )}
        </span>
      </div>
      {open && entry && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {/* Заголовок — как документ назовётся во внутренней описи; пусто —
              название пункта перечня. */}
          <Input value={title} onChange={(e) => setTitle(e.target.value)} className="h-8 w-full sm:w-72"
            placeholder={t('hr.personnelFile.entryTitle', 'Заголовок в описи (по умолчанию — название пункта)')}
            aria-label={t('hr.personnelFile.entryTitleLabel', 'Заголовок документа в описи')} />
          <DateInput value={docDate} onChange={setDocDate} className="h-8 w-32"
            aria-label={t('hr.personnelFile.docDate', 'Дата документа')} />
          <Input value={docNumber} onChange={(e) => setDocNumber(e.target.value)} className="h-8 w-32"
            placeholder={t('hr.personnelFile.docNumber', '№ документа')} />
          <Input value={sheets} onChange={(e) => setSheets(e.target.value.replace(/\D/g, ''))}
            className="h-8 w-20" inputMode="numeric" placeholder={t('hr.personnelFile.sheets', 'Листов')} />
          <Button size="sm" disabled={save.isPending} onClick={() => save.mutate({
            title: title.trim(),
            doc_date: docDate || null,
            doc_number: docNumber,
            sheets: sheets ? Number(sheets) : null,
          })}>
            {t('common.save', 'Сохранить')}
          </Button>
        </div>
      )}
      {previewOpen && (
        <Suspense fallback={null}>
          <FilePreview open={previewOpen} onOpenChange={setPreviewOpen} name={doc.name} mime=""
            loadLink={loadLink} />
        </Suspense>
      )}
    </li>
  );
}

/* ─── Пункт перечня ──────────────────────────────────────────────────── */

function ItemRow({
  employeeId, item, canEdit, onMark, rules, uploading, onUpload, onOpenMilitary, onDownload,
}: {
  employeeId: number;
  item: PersonnelFileItem;
  canEdit: boolean;
  onMark: (code: string, value: string | null) => void;
  rules: UploadRules;
  uploading: boolean;
  onUpload: (file: File) => void;
  onOpenMilitary?: () => void;
  /** Выгрузка бланка, который собирает система; нет права — не передаётся. */
  onDownload?: (form: PersonnelFileForm, label: string) => void;
}) {
  const { t } = useTranslation();
  const status = STATUS[item.status];
  const Icon = status.icon;
  const form = item.status === 'generated' ? GENERATED_FORMS[item.code] : undefined;
  // Пункт, который закрывается данными (`auto`), ручной отметки не имеет.
  const isMark = !item.has_file && !item.generated && !item.auto;
  // Скрытый пункт (нет права на паспортные данные) — без кнопки: сервер такой
  // тип всё равно не примет.
  const canUpload = canEdit && item.has_file && item.status !== 'restricted';
  const inputRef = useRef<HTMLInputElement>(null);
  const [hintOpen, setHintOpen] = useState(false);
  const hintId = `pf-hint-${item.code}`;
  const onFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = ''; // тот же файл можно выбрать ещё раз
    if (file && acceptableFile(t, file, rules)) onUpload(file);
  };

  return (
    <li className={cn('px-4 py-3', item.status === 'not_required' && 'opacity-60')}>
      <div className="flex items-start gap-3">
        <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', status.tone)} aria-hidden />
        <div className="min-w-0 flex-1">
          {/* «Вне дела» (блок 5) пункт не помечает: это говорят заголовок
              блока и срок хранения. */}
          <span className="text-sm font-medium">{item.title}</span>
          {item.reason && (
            <p className="mt-0.5 flex items-center gap-1 text-xs text-primary/90">
              <Sparkles className="h-3 w-3 shrink-0" aria-hidden />
              {t('hr.personnelFile.neededBecause', 'Нужен: {{reason}}', { reason: item.reason })}
            </p>
          )}
          <p className="mt-0.5 text-xs text-muted-foreground">
            <span className={cn('font-medium', status.tone)}>
              {/* Пункт, закрытый данными, никто не «отмечал» — он заполнен. */}
              {item.auto && item.status === 'done'
                ? t('hr.personnelFile.status.filled', 'Заполнено')
                : t(`hr.personnelFile.status.${status.key}`, status.fallback)}
            </span>
            {[item.basis, item.storage && t('hr.personnelFile.storage', 'Хранение: {{v}}', { v: item.storage })]
              .filter(Boolean).map((part) => <span key={part}> · {part}</span>)}
            {item.hint && (
              <>
                {' · '}
                <button
                  type="button"
                  className="inline-flex items-center gap-0.5 rounded text-primary/80 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-expanded={hintOpen}
                  aria-controls={hintId}
                  onClick={() => setHintOpen((v) => !v)}
                >
                  {t('hr.personnelFile.hintToggle', 'Что подходит')}
                  <ChevronDown className={cn('h-3 w-3 transition-transform motion-reduce:transition-none', hintOpen && 'rotate-180')} aria-hidden />
                </button>
              </>
            )}
          </p>
          {item.hint && hintOpen && (
            <p id={hintId} className="mt-1.5 max-w-prose rounded-md border-l-2 border-primary/30 bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
              {item.hint}
            </p>
          )}
          {item.documents.length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {item.documents.map((doc) => (
                <DocumentRow key={doc.document_id} employeeId={employeeId} doc={doc} canEdit={canEdit} />
              ))}
            </ul>
          )}
          {item.auto && item.status === 'missing' && (
            <div className="mt-2 text-sm">
              {onOpenMilitary ? (
                <Button size="sm" variant="outline" onClick={onOpenMilitary}>
                  {t('hr.personnelFile.openMilitary', 'Открыть раздел «Воинский учёт»')}
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">
                  {t('hr.personnelFile.militaryByOthers', 'Раздел «Воинский учёт» заполняет кадровик с правом на него.')}
                </span>
              )}
            </div>
          )}
          {isMark && item.required && (
            <div className="mt-2 flex items-center gap-2 text-sm">
              {item.mark ? (
                <>
                  <span>{t('hr.personnelFile.markedOn', 'Отмечено {{date}}', { date: fromIsoDate(item.mark) })}</span>
                  {canEdit && (
                    <Button size="sm" variant="ghost" onClick={() => onMark(item.code, null)}>
                      {t('hr.personnelFile.unmark', 'Снять отметку')}
                    </Button>
                  )}
                </>
              ) : canEdit ? (
                <Button size="sm" variant="outline" onClick={() => onMark(item.code, today())}>
                  {t('hr.personnelFile.markToday', 'Отметить сегодня')}
                </Button>
              ) : null}
            </div>
          )}
        </div>
        {form && onDownload && (
          <Button type="button" size="sm" variant="outline" className="shrink-0 px-2.5 sm:px-3"
            onClick={() => onDownload(form, item.title)}>
            <Download className="h-3.5 w-3.5 sm:mr-1.5" aria-hidden />
            <span className="sr-only sm:not-sr-only">{t('hr.personnelFile.downloadForm', 'Скачать')}</span>
          </Button>
        )}
        {canUpload && (
          <div className="shrink-0">
            <input
              ref={inputRef}
              type="file"
              className="hidden"
              accept={rules.formats.join(',')}
              aria-label={t('hr.personnelFile.uploadTo', 'Загрузить: {{title}}', { title: item.title })}
              onChange={onFile}
            />
            {/* На телефоне — только значок (подпись остаётся для экранного
                чтеца): иначе кнопка отнимала у названия пункта треть строки. */}
            <Button type="button" size="sm" variant={item.status === 'missing' ? 'default' : 'outline'}
              className="px-2.5 sm:px-3"
              disabled={uploading} onClick={() => inputRef.current?.click()}>
              {uploading
                ? <Loader2 className="h-3.5 w-3.5 animate-spin sm:mr-1.5" aria-hidden />
                : <Paperclip className="h-3.5 w-3.5 sm:mr-1.5" aria-hidden />}
              <span className="sr-only sm:not-sr-only">{t('hr.personnelFile.upload', 'Загрузить')}</span>
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}

/* ─── Раздел «Документы» ─────────────────────────────────────────────── */

interface Props {
  data: PersonnelFile;
  employeeId: number;
  onPatch: (body: PersonnelFilePatch) => void;
  busy: boolean;
  rulesFor: (code: string) => UploadRules;
  uploadingCode: string | null;
  onUpload: (code: string, file: File) => void;
  /** Переход в раздел «Воинский учёт»; нет права — не передаётся. */
  onOpenMilitary?: () => void;
}

export function ChecklistView({
  data, employeeId, onPatch, busy, rulesFor, uploadingCode, onUpload, onOpenMilitary,
}: Props) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<ChecklistFilter>('file');
  const counts = filterCounts(data);
  const progress = new Map(blockProgress(data).map((p) => [p.block, p]));
  const onMark = (code: string, value: string | null) => onPatch({ marks: { [code]: value } });
  // Опись и лист-заверитель перечисляют все документы дела — выгружает
  // держатель права на паспортные данные (сервер остальным отвечает 403).
  const onDownload = data.sensitive_visible
    ? (form: PersonnelFileForm, label: string) => {
      downloadPersonnelFileForm(employeeId, form, `${label} — ${data.employee_name || employeeId}.xlsx`)
        .catch((err) => reportApiError(err, t('hr.common.unknownError')));
    }
    : undefined;

  const blocks = data.blocks
    .map((block) => ({ ...block, shown: visibleItems(block.items, filter) }))
    .filter((block) => block.shown.length > 0);

  return (
    <div className="grid gap-4">
      <ProfilePanel data={data} employeeId={employeeId} onPatch={onPatch} busy={busy}
        onOpenMilitary={onOpenMilitary} />

      <ToggleGroup
        type="single"
        value={filter}
        onValueChange={(v) => { if (v) setFilter(v as ChecklistFilter); }}
        className="justify-start"
        aria-label={t('hr.personnelFile.filter.label', 'Какие пункты показать')}
      >
        {([
          ['todo', 'hr.personnelFile.filter.todo', 'Не хватает'],
          ['file', 'hr.personnelFile.filter.file', 'Всё дело'],
          ['all', 'hr.personnelFile.filter.all', 'Весь перечень'],
        ] as const).map(([value, key, fallback]) => (
          <ToggleGroupItem key={value} value={value} size="sm" className="gap-1.5">
            {t(key, fallback)}
            <span className={cn('rounded-full px-1.5 text-[11px] tabular-nums',
              value === 'todo' && counts.todo > 0 ? 'bg-red-500/15 text-red-700 dark:text-red-300' : 'bg-muted')}>
              {counts[value]}
            </span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      {blocks.length === 0 && (
        <div className="rounded-2xl border border-dashed p-8 text-center text-sm text-muted-foreground">
          {filter === 'todo'
            ? t('hr.personnelFile.allInPlace', 'Все требуемые документы на месте.')
            : t('hr.personnelFile.nothingToShow', 'Пунктов нет.')}
        </div>
      )}

      {blocks.map((block) => {
        const p = progress.get(block.block);
        return (
          <section key={block.block} className="overflow-hidden rounded-2xl border bg-card"
            aria-labelledby={`pf-block-${block.block}`}>
            <header className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-4 py-2.5">
              <h4 id={`pf-block-${block.block}`} className="text-sm font-semibold">
                <span className="mr-2 font-mono text-muted-foreground">{block.block}</span>
                {block.title}
              </h4>
              {p && (
                <span className={cn('text-xs tabular-nums',
                  p.done === p.total ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground')}>
                  {t('hr.personnelFile.cover.doneOf', '{{done}} из {{total}}', { done: p.done, total: p.total })}
                </span>
              )}
            </header>
            <ul className="divide-y">
              {block.shown.map((item) => (
                <ItemRow
                  key={item.code}
                  employeeId={employeeId}
                  item={item}
                  canEdit={data.can_edit}
                  onMark={onMark}
                  rules={rulesFor(item.code)}
                  uploading={uploadingCode === item.code}
                  onUpload={(file) => onUpload(item.code, file)}
                  onOpenMilitary={onOpenMilitary}
                  onDownload={onDownload}
                />
              ))}
            </ul>
          </section>
        );
      })}

      <section className="rounded-2xl border border-dashed px-4 py-3">
        <h4 className="text-sm font-semibold">
          {t('hr.personnelFile.separateTitle', 'Ведётся отдельно — в дело не подшивается')}
        </h4>
        <ul className="mt-2 space-y-1.5 text-sm">
          {data.separate.map((row) => (
            <li key={row.title}>
              <span className="font-medium">{row.title}.</span>{' '}
              <span className="text-muted-foreground">{row.note}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export default ChecklistView;
