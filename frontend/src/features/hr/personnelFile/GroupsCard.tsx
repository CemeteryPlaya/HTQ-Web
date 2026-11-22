/**
 * Анкета личной карточки Т-2 на вкладке «Личное дело»: образование, трудовая
 * деятельность до приёма, состав семьи. Повышение квалификации и обучение —
 * своя карточка с деньгами (`TrainingsCard`, учёт по запросу ФД, этап C).
 *
 * Данные — повторяемые группы `/employees/<id>/card/groups` (право — узел
 * `hr.employees.family`: читать `view`, править `edit`). Сохраняется вся
 * анкета одним PUT: сервер заменяет присланные списки целиком. Неизвестные
 * форме ключи строки (старое `degree` у образования) сохраняются как были.
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { GraduationCap, Plus, Trash2 } from 'lucide-react';

import {
  fetchCardGroups, groupsKey, putCardGroups, type EmployeeGroups,
} from '@/api/personnelFile';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { fromIsoDate } from '@/components/ui/date-input';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { reportApiError } from '@/lib/apiError';

type ColumnKind = 'text' | 'year' | 'date';
interface Column { name: string; kind: ColumnKind; key: string; fallback: string }
type GroupName = keyof EmployeeGroups;
type Row = Record<string, string | number | null>;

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

const EMPTY: EmployeeGroups = { education: [], experience: [], relatives: [] };

/** Значение ячейки в форме — всегда строка. */
const cellText = (value: string | number | null | undefined): string =>
  value == null ? '' : String(value);

/** Строка формы → тело запроса: годы — числа, даты — ISO или null. */
function toPayloadRow(row: Row, columns: Column[]): Row {
  const out: Row = { ...row };
  for (const c of columns) {
    const raw = cellText(row[c.name]).trim();
    if (c.kind === 'year') out[c.name] = raw === '' ? null : Number(raw);
    else if (c.kind === 'date') out[c.name] = raw === '' ? null : raw;
    else out[c.name] = raw;
  }
  return out;
}

const isBlank = (row: Row, columns: Column[]) => columns.every((c) => cellText(row[c.name]).trim() === '');

export function GroupsCard({ employeeId, canEdit }: { employeeId: number; canEdit: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const query = useQuery({ queryKey: groupsKey(employeeId), queryFn: () => fetchCardGroups(employeeId) });
  const [form, setForm] = useState<EmployeeGroups>(EMPTY);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (query.data) {
      // Только свои списки: старый ответ с `trainings` (кэш) в форму не попадает,
      // иначе PUT вернул бы его и получил 409 «обучение ведётся в разделе…».
      setForm({
        education: query.data.education ?? [], experience: query.data.experience ?? [],
        relatives: query.data.relatives ?? [],
      });
      setDirty(false);
    }
  }, [query.data]);

  const save = useMutation({
    mutationFn: () => {
      const body = { ...EMPTY };
      for (const g of GROUPS) {
        body[g.name] = form[g.name]
          .filter((row) => !isBlank(row, g.columns))
          .map((row) => toPayloadRow(row, g.columns));
      }
      return putCardGroups(employeeId, body);
    },
    onSuccess: (data) => {
      qc.setQueryData(groupsKey(employeeId), data);
      toast.success(t('hr.personnelFile.groups.saved', 'Анкета сохранена'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  const edit = (group: GroupName, index: number, name: string, value: string) => {
    setForm((prev) => ({
      ...prev,
      [group]: prev[group].map((row, i) => (i === index ? { ...row, [name]: value } : row)),
    }));
    setDirty(true);
  };
  const addRow = (group: GroupName) => {
    setForm((prev) => ({ ...prev, [group]: [...prev[group], {}] }));
    setDirty(true);
  };
  const removeRow = (group: GroupName, index: number) => {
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
            'Сведения переносятся в личную карточку Т-2. Копии дипломов и сертификатов прикладывайте файлами в пунктах дела.')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {query.isLoading && <Skeleton className="h-24" />}
        {query.isError && (
          <p className="text-sm text-destructive">
            {t('hr.personnelFile.groups.loadError', 'Не удалось загрузить анкету')}
          </p>
        )}
        {query.data && GROUPS.map((group) => (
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
                      {canEdit && <th className="w-8" />}
                    </tr>
                  </thead>
                  <tbody>
                    {form[group.name].map((row, index) => (
                      // Строки без своего id: порядок и есть ключ, удаление — по индексу.
                      <tr key={`${group.name}-${index}`} className="align-top">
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
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ))}
        {canEdit && query.data && (
          <div className="flex justify-end">
            <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
              {save.isPending ? t('common.saving', 'Сохранение…') : t('hr.personnelFile.groups.save', 'Сохранить анкету')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default GroupsCard;
