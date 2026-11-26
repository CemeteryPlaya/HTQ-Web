/**
 * Анкета личной карточки Т-2 на вкладке «Личное дело»: образование, трудовая
 * деятельность до приёма, состав семьи. Повышение квалификации и обучение —
 * своя карточка с деньгами (`TrainingsCard`, учёт по запросу ФД, этап C).
 *
 * Данные — повторяемые группы `/employees/<id>/card/groups` (право — узел
 * `hr.employees.family`: читать `view`, править `edit`). Сохраняется вся
 * анкета одним PUT: сервер заменяет присланные списки целиком. Неизвестные
 * форме ключи строки (старое `degree` у образования) сохраняются как были.
 *
 * Вложения записи (24.11, решение пользователя — «к каждой записи»): скрепка у
 * строки грузит файл обычным документом личного дела в пункт раздела
 * (`ATTACH_TYPE`), а запись хранит лишь его `document_id` в `files` и
 * привязана к нему своим постоянным `id`, а не порядком. Файл поэтому один:
 * он же закрывает пункт перечня и идёт в опись. Приложить и открепить — сразу
 * сохраняют анкету: иначе файл лёг бы в дело, а связь с записью потерялась бы
 * при уходе со страницы. «Открепить» из дела файл не удаляет — документы дела
 * хранятся 75 лет, удаляют их в «Все файлы» по своим правам. Запись можно
 * завести и одним файлом, без колонок.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { GraduationCap, Loader2, Paperclip, Plus, Trash2, X } from 'lucide-react';

import { downloadFileUrl } from '@/api/fileManager';
import { filesApi, newIdempotencyKey } from '@/api/files';
import {
  PERSONNEL_FILE_OWNER, fetchCardGroups, groupsKey, personnelFileKey, putCardGroups,
  type EmployeeGroups, type GroupRow,
} from '@/api/personnelFile';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { fromIsoDate } from '@/components/ui/date-input';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useFileFolder, useUploadFile } from '@/hooks/useFiles';
import { reportApiError } from '@/lib/apiError';
import type { FileDocument, FileTypeInfo } from '@/types/files';

type ColumnKind = 'text' | 'year' | 'date';
interface Column { name: string; kind: ColumnKind; key: string; fallback: string }
type GroupName = keyof EmployeeGroups;
type Row = GroupRow;

const col = (name: string, kind: ColumnKind, fallback: string): Column => ({
  name, kind, key: `hr.personnelFile.groups.columns.${name}`, fallback,
});

const GROUPS: { name: GroupName; key: string; fallback: string; columns: Column[] }[] = [
  {
    name: 'education', key: 'hr.personnelFile.groups.education', fallback: 'Образование',
    columns: [
      col('kind', 'text', 'Уровень'), col('institution', 'text', 'Учебное заведение'),
      col('field', 'text', 'Специальность'), col('qualification', 'text', 'Квалификация'),
      col('year_from', 'year', 'С (год)'), col('year_to', 'year', 'По (год)'),
      col('document', 'text', 'Документ'),
    ],
  },
  {
    name: 'experience', key: 'hr.personnelFile.groups.experience', fallback: 'Трудовая деятельность до приёма',
    columns: [
      col('org', 'text', 'Организация'), col('position', 'text', 'Должность'),
      col('date_from', 'date', 'С'), col('date_to', 'date', 'По'), col('note', 'text', 'Примечание'),
    ],
  },
  {
    name: 'relatives', key: 'hr.personnelFile.groups.relatives', fallback: 'Состав семьи',
    columns: [
      col('relation', 'text', 'Степень родства'), col('full_name', 'text', 'ФИО'),
      col('birth_date', 'date', 'Дата рождения'), col('note', 'text', 'Примечание'),
    ],
  },
];

/** Раздел анкеты → пункт личного дела, куда ложатся вложения его записей. */
const ATTACH_TYPE: Partial<Record<GroupName, string>> = {
  education: 'pf_education',
  experience: 'pf_work_record',
  // «Состав семьи» → «Документы о составе семьи» (`pf_family`, включено 26.11;
  // пункт — apps/hr/personnel_file/catalog.py, тип файла — files/0015).
  relatives: 'pf_family',
};

/** Что браузер показывает сам — во вкладке, остальное скачивается (как в
 *  `components/files/FilesPanel`). */
const VIEWABLE_MIME = new Set(['application/pdf', 'image/png', 'image/jpeg']);

const EMPTY: EmployeeGroups = { education: [], experience: [], relatives: [] };

/** Ключ новой строки — UUID v4 тем же генератором, что у ключей повтора
 *  загрузки (`crypto.randomUUID` есть не везде). */
const newRowId = () => newIdempotencyKey();

/** Каждой строке — свой ключ: к нему привязаны вложения записи. */
const withIds = (rows: Row[] | undefined): Row[] =>
  (rows ?? []).map((row) => (row.id ? row : { ...row, id: newRowId() }));

const rowFiles = (row: Row): string[] => (Array.isArray(row.files) ? row.files : []);

/** Значение ячейки в форме — всегда строка. */
const cellText = (value: Row[string]): string =>
  value == null || Array.isArray(value) ? '' : String(value);

/** Строка формы → тело запроса: годы — числа, даты — ISO или null; ссылки на
 *  удалённые из дела документы отбрасываются. Неизвестные ещё папке ссылки
 *  (файл только что загружен) остаются. */
function toPayloadRow(row: Row, columns: Column[], deletedDocs: Set<string>): Row {
  const out: Row = { ...row };
  for (const c of columns) {
    const raw = cellText(row[c.name]).trim();
    if (c.kind === 'year') out[c.name] = raw === '' ? null : Number(raw);
    else if (c.kind === 'date') out[c.name] = raw === '' ? null : raw;
    else out[c.name] = raw;
  }
  out.files = rowFiles(row).filter((id) => !deletedDocs.has(id));
  return out;
}

const isBlank = (row: Row, columns: Column[]) =>
  columns.every((c) => cellText(row[c.name]).trim() === '') && rowFiles(row).length === 0;

/** Скрепка строки: своё скрытое поле выбора файла. */
function AttachButton({ type, busy, label, onFile }: {
  type: FileTypeInfo; busy: boolean; label: string; onFile: (file: File) => void;
}) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        className="hidden"
        accept={type.formats.join(',')}
        aria-hidden
        tabIndex={-1}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onFile(file);
        }}
      />
      <Button
        size="icon"
        variant="ghost"
        className="h-8 w-8"
        aria-label={label}
        title={t('hr.personnelFile.groups.attachHint', 'Файл ляжет в пункт дела «{{item}}»', { item: type.name })}
        disabled={busy}
        onClick={() => inputRef.current?.click()}
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Paperclip className="h-3.5 w-3.5" />}
      </Button>
    </>
  );
}

export function GroupsCard({ employeeId, canEdit }: { employeeId: number; canEdit: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const query = useQuery({ queryKey: groupsKey(employeeId), queryFn: () => fetchCardGroups(employeeId) });
  const [form, setForm] = useState<EmployeeGroups>(EMPTY);
  const [dirty, setDirty] = useState(false);
  // Последняя анкета для обработчиков, которые завершаются позже (загрузка
  // файла): замыкание на `form` отдало бы устаревшее состояние.
  const formRef = useRef(form);
  useEffect(() => { formRef.current = form; }, [form]);

  useEffect(() => {
    if (query.data) {
      // Только свои списки: старый ответ с `trainings` (кэш) в форму не попадает,
      // иначе PUT вернул бы его и получил 409 «обучение ведётся в разделе…».
      setForm({
        education: withIds(query.data.education), experience: withIds(query.data.experience),
        relatives: withIds(query.data.relatives),
      });
      setDirty(false);
    }
  }, [query.data]);

  // Папка личного дела — та же, что у перечня пунктов (общий кэш).
  const folder = useFileFolder(PERSONNEL_FILE_OWNER, employeeId);
  const docs = useMemo(() => new Map<string, FileDocument>(
    (folder.data?.documents ?? []).filter((d) => !d.deleted_at).map((d) => [d.document_id, d]),
  ), [folder.data]);
  const deletedDocs = useMemo(() => new Set(
    (folder.data?.documents ?? []).filter((d) => d.deleted_at).map((d) => d.document_id),
  ), [folder.data]);

  /** Тип файла раздела, если к его записям сейчас можно приложить файл. */
  const attachType = (group: GroupName): FileTypeInfo | null => {
    const code = ATTACH_TYPE[group];
    if (!code || !canEdit || !folder.data?.can_modify) return null;
    const type = folder.data.types.find((x) => x.code === code);
    return type?.can_add ? type : null;
  };

  const save = useMutation({
    mutationFn: (snapshot: EmployeeGroups) => {
      const body = { ...EMPTY };
      for (const g of GROUPS) {
        body[g.name] = snapshot[g.name]
          .map((row) => toPayloadRow(row, g.columns, deletedDocs))
          .filter((row) => !isBlank(row, g.columns));
      }
      return putCardGroups(employeeId, body);
    },
    onSuccess: (data) => qc.setQueryData(groupsKey(employeeId), data),
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  const upload = useUploadFile(PERSONNEL_FILE_OWNER, employeeId);
  const [attachingRow, setAttachingRow] = useState<string | null>(null);

  /** Анкета, где у одной записи поменялись вложения. */
  const relink = (group: GroupName, rowId: string, change: (files: string[]) => string[]): EmployeeGroups => {
    const current = formRef.current;
    return {
      ...current,
      [group]: current[group].map((row) => (row.id === rowId ? { ...row, files: change(rowFiles(row)) } : row)),
    };
  };

  /** Связь файла с записью сохраняется сразу — вместе со всей анкетой. */
  const persist = (next: EmployeeGroups, message: string) => {
    setForm(next);
    save.mutate(next, {
      onSuccess: () => {
        toast.success(message);
        // Файл закрыл пункт перечня — дело перечитывается.
        qc.invalidateQueries({ queryKey: personnelFileKey(employeeId) });
      },
    });
  };

  const attach = (group: GroupName, rowId: string, file: File) => {
    const code = ATTACH_TYPE[group];
    if (!code) return;
    setAttachingRow(rowId);
    upload.mutate({ file, fileType: code }, {
      onSuccess: (version) => persist(
        relink(group, rowId, (files) => [...files, version.document_id]),
        t('hr.personnelFile.groups.attached', 'Файл приложен к записи'),
      ),
      onError: (err) => reportApiError(err, t('attachments.uploadError')),
      onSettled: () => setAttachingRow(null),
    });
  };

  const detach = (group: GroupName, rowId: string, documentId: string) => persist(
    relink(group, rowId, (files) => files.filter((id) => id !== documentId)),
    t('hr.personnelFile.groups.detached', 'Файл откреплён от записи'),
  );

  const openDoc = async (doc: FileDocument) => {
    const version = doc.current;
    // Вкладка — синхронно в обработчике клика: открытую после await
    // блокировщик окон счёл бы непрошеной.
    const tab = VIEWABLE_MIME.has(version.mime) ? window.open('', '_blank') : null;
    try {
      const { url } = await filesApi.link(PERSONNEL_FILE_OWNER, employeeId, doc.document_id, version.id);
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else {
        downloadFileUrl(url);
      }
    } catch (err) {
      tab?.close();
      reportApiError(err, t('attachments.downloadError'));
    }
  };

  const edit = (group: GroupName, index: number, name: string, value: string) => {
    setForm((prev) => ({
      ...prev,
      [group]: prev[group].map((row, i) => (i === index ? { ...row, [name]: value } : row)),
    }));
    setDirty(true);
  };
  const addRow = (group: GroupName) => {
    setForm((prev) => ({ ...prev, [group]: [...prev[group], { id: newRowId() }] }));
    setDirty(true);
  };
  const removeRow = (group: GroupName, index: number) => {
    // Файлы записи остаются в деле: удаляется только сама запись анкеты.
    setForm((prev) => ({ ...prev, [group]: prev[group].filter((_, i) => i !== index) }));
    setDirty(true);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <GraduationCap className="h-4 w-4 text-primary" />
          {t('hr.personnelFile.groups.title', 'Анкета Т-2: образование, стаж, семья')}
        </CardTitle>
        <CardDescription>
          {t('hr.personnelFile.groups.hint',
            'Сведения переносятся в личную карточку Т-2. Диплом, сертификат или документ о стаже прикладывайте скрепкой у записи — файл ляжет в пункт дела.')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {query.isLoading && <Skeleton className="h-24" />}
        {query.isError && (
          <p className="text-sm text-destructive">
            {t('hr.personnelFile.groups.loadError', 'Не удалось загрузить анкету')}
          </p>
        )}
        {query.data && GROUPS.map((group) => {
          const withFiles = Boolean(ATTACH_TYPE[group.name]);
          const type = attachType(group.name);
          return (
            <section key={group.name} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold">{t(group.key, group.fallback)}</h4>
                {canEdit && (
                  <Button size="sm" variant="ghost" className="gap-1" onClick={() => addRow(group.name)}>
                    <Plus className="h-3.5 w-3.5" />
                    {t('hr.personnelFile.groups.addRow', 'Добавить')}
                  </Button>
                )}
              </div>
              {form[group.name].length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t('hr.personnelFile.groups.empty', 'Сведений нет')}
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs text-muted-foreground">
                        {group.columns.map((c) => (
                          <th key={c.name} className="px-1 pb-1 font-medium">{t(c.key, c.fallback)}</th>
                        ))}
                        {withFiles && (
                          <th className="px-1 pb-1 font-medium">
                            {t('hr.personnelFile.groups.columns.files', 'Вложения')}
                          </th>
                        )}
                        {canEdit && <th className="w-8" />}
                      </tr>
                    </thead>
                    <tbody>
                      {form[group.name].map((row, index) => {
                        const rowId = row.id ?? `${group.name}-${index}`;
                        const attached = rowFiles(row)
                          .map((id) => docs.get(id))
                          .filter((doc): doc is FileDocument => Boolean(doc));
                        return (
                          <tr key={rowId} className="align-top">
                            {group.columns.map((c) => (
                              <td key={c.name} className="px-1 py-0.5">
                                {canEdit ? (
                                  <Input
                                    className="h-8 min-h-8 min-w-24 sm:min-h-8"
                                    type={c.kind === 'date' ? 'date' : 'text'}
                                    inputMode={c.kind === 'year' ? 'numeric' : undefined}
                                    aria-label={`${t(group.key, group.fallback)}: ${t(c.key, c.fallback)} ${index + 1}`}
                                    value={cellText(row[c.name])}
                                    onChange={(e) => edit(group.name, index, c.name,
                                      c.kind === 'year' ? e.target.value.replace(/\D/g, '').slice(0, 4) : e.target.value)}
                                  />
                                ) : (
                                  <span>
                                    {c.kind === 'date'
                                      ? fromIsoDate(cellText(row[c.name])) || '—'
                                      : cellText(row[c.name]) || '—'}
                                  </span>
                                )}
                              </td>
                            ))}
                            {withFiles && (
                              <td className="px-1 py-0.5">
                                <div className="flex min-h-8 flex-wrap items-center gap-1">
                                  {attached.map((doc) => (
                                    <span
                                      key={doc.document_id}
                                      className="inline-flex max-w-[14rem] items-center gap-1 rounded-full border bg-muted/40 py-0.5 pl-2 pr-1 text-xs"
                                    >
                                      <button
                                        type="button"
                                        className="truncate hover:underline"
                                        title={doc.current.name}
                                        onClick={() => openDoc(doc)}
                                      >
                                        {doc.current.name}
                                      </button>
                                      {canEdit && (
                                        <button
                                          type="button"
                                          className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                                          aria-label={t('hr.personnelFile.groups.detach', 'Открепить «{{name}}» от записи', { name: doc.current.name })}
                                          title={t('hr.personnelFile.groups.detachHint', 'Файл останется в пункте дела — удалить его можно в «Все файлы»')}
                                          disabled={save.isPending}
                                          onClick={() => detach(group.name, rowId, doc.document_id)}
                                        >
                                          <X className="h-3 w-3" />
                                        </button>
                                      )}
                                    </span>
                                  ))}
                                  {type && (
                                    <AttachButton
                                      type={type}
                                      busy={attachingRow === rowId || save.isPending}
                                      label={`${t('hr.personnelFile.groups.attach', 'Приложить файл к записи')} ${index + 1}`}
                                      onFile={(file) => attach(group.name, rowId, file)}
                                    />
                                  )}
                                  {!type && attached.length === 0 && (
                                    <span className="text-xs text-muted-foreground">—</span>
                                  )}
                                </div>
                              </td>
                            )}
                            {canEdit && (
                              <td className="py-0.5">
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="h-8 w-8"
                                  aria-label={t('hr.personnelFile.groups.removeRow', 'Удалить строку')}
                                  onClick={() => removeRow(group.name, index)}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          );
        })}
        {canEdit && query.data && (
          <div className="flex justify-end">
            <Button onClick={() => save.mutate(form, {
              onSuccess: () => toast.success(t('hr.personnelFile.groups.saved', 'Анкета сохранена')),
            })} disabled={!dirty || save.isPending}>
              {save.isPending ? t('common.saving', 'Сохранение…') : t('hr.personnelFile.groups.save', 'Сохранить анкету')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default GroupsCard;
