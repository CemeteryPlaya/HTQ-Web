/**
 * «Воинский учёт» — раздел личной карточки Т-2 на вкладке «Личное дело».
 *
 * Свой узел прав `hr.employees.military` (бэкенд, `access/0031`): ведут
 * учёт senior и lead; без `view` карточки нет вовсе. До первой записи сервер
 * отдаёт умолчания («не состоит на воинском учёте»).
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Pencil, Shield } from 'lucide-react';

import {
  PERSONNEL_FILES_KEY, fetchMilitary, militaryKey, personnelFileKey, putMilitary,
  type MilitaryRecord, type MilitaryRecordInput,
} from '@/api/personnelFile';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { DateInput, fromIsoDate } from '@/components/ui/date-input';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { reportApiError } from '@/lib/apiError';

type TextField = Exclude<keyof MilitaryRecordInput, 'status' | 'removed_at'>;

const TEXT_FIELDS: { name: TextField; key: string; fallback: string }[] = [
  { name: 'reserve_category', key: 'hr.personnelFile.military.reserveCategory', fallback: 'Категория запаса' },
  { name: 'rank', key: 'hr.personnelFile.military.rank', fallback: 'Воинское звание' },
  { name: 'composition', key: 'hr.personnelFile.military.composition', fallback: 'Состав (профиль)' },
  { name: 'specialty_code', key: 'hr.personnelFile.military.specialtyCode', fallback: 'ВУС' },
  { name: 'fitness', key: 'hr.personnelFile.military.fitness', fallback: 'Категория годности' },
  { name: 'commissariat', key: 'hr.personnelFile.military.commissariat', fallback: 'Местный орган военного управления' },
  { name: 'special_registration', key: 'hr.personnelFile.military.specialRegistration', fallback: 'Специальный учёт' },
  { name: 'document', key: 'hr.personnelFile.military.document', fallback: 'Военный билет / удостоверение' },
  { name: 'removal_reason', key: 'hr.personnelFile.military.removalReason', fallback: 'Причина снятия с учёта' },
];

const STATUSES: { value: MilitaryRecordInput['status']; key: string; fallback: string }[] = [
  { value: 'not_liable', key: 'hr.personnelFile.military.notLiable', fallback: 'Не состоит на воинском учёте' },
  { value: 'liable', key: 'hr.personnelFile.military.liable', fallback: 'Военнообязанный' },
  { value: 'conscript', key: 'hr.personnelFile.military.conscript', fallback: 'Призывник' },
];

function toInput(record: MilitaryRecord): MilitaryRecordInput {
  const input: MilitaryRecordInput = { status: record.status, removed_at: record.removed_at } as MilitaryRecordInput;
  for (const f of TEXT_FIELDS) input[f.name] = record[f.name] ?? '';
  return input;
}

function MilitaryDialog({
  employeeId, record, open, onClose,
}: { employeeId: number; record: MilitaryRecord; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [form, setForm] = useState<MilitaryRecordInput>(toInput(record));
  useEffect(() => { if (open) setForm(toInput(record)); }, [open, record]);

  const save = useMutation({
    mutationFn: () => putMilitary(employeeId, { ...form, removed_at: form.removed_at || null }),
    onSuccess: (data) => {
      qc.setQueryData(militaryKey(employeeId), data);
      // Статус и документ воинского учёта решают, нужен ли пункт дела
      // «Сведения о воинском учёте внесены» (personnel_file/profile.py).
      qc.invalidateQueries({ queryKey: personnelFileKey(employeeId) });
      qc.invalidateQueries({ queryKey: PERSONNEL_FILES_KEY });
      toast.success(t('hr.personnelFile.military.saved', 'Воинский учёт сохранён'));
      onClose();
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('hr.personnelFile.military.title', 'Воинский учёт')}</DialogTitle>
        </DialogHeader>
        <div className="grid max-h-[65vh] gap-3 overflow-y-auto pr-1">
          <div className="grid gap-1.5">
            <Label htmlFor="mil-status">
              {t('hr.personnelFile.military.status', 'Отношение к воинской обязанности')}
            </Label>
            <select
              id="mil-status"
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value as MilitaryRecordInput['status'] })}
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              {STATUSES.map((s) => <option key={s.value} value={s.value}>{t(s.key, s.fallback)}</option>)}
            </select>
          </div>
          {TEXT_FIELDS.map((f) => (
            <div key={f.name} className="grid gap-1.5">
              <Label htmlFor={`mil-${f.name}`}>{t(f.key, f.fallback)}</Label>
              <Input
                id={`mil-${f.name}`}
                value={form[f.name]}
                onChange={(e) => setForm({ ...form, [f.name]: e.target.value })}
              />
            </div>
          ))}
          <div className="grid gap-1.5">
            <Label htmlFor="mil-removed_at">
              {t('hr.personnelFile.military.removedAt', 'Снят с учёта')}
            </Label>
            <DateInput
              id="mil-removed_at"
              value={form.removed_at ?? ''}
              onChange={(value) => setForm({ ...form, removed_at: value || null })}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>
            {t('common.cancel', 'Отмена')}
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            {save.isPending ? t('common.saving', 'Сохранение…') : t('common.save', 'Сохранить')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function MilitaryCard({ employeeId, canEdit }: { employeeId: number; canEdit: boolean }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const query = useQuery({ queryKey: militaryKey(employeeId), queryFn: () => fetchMilitary(employeeId) });
  const record = query.data;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Shield className="h-4 w-4 text-primary" />
            {t('hr.personnelFile.military.title', 'Воинский учёт')}
          </CardTitle>
          {canEdit && record && (
            <Button size="sm" variant="ghost" className="gap-1.5" onClick={() => setEditing(true)}>
              <Pencil className="h-3.5 w-3.5" />
              {t('common.edit', 'Изменить')}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="grid gap-1 text-sm">
        {query.isLoading && <Skeleton className="h-16" />}
        {query.isError && (
          <p className="text-destructive">{t('hr.personnelFile.military.loadError', 'Не удалось загрузить воинский учёт')}</p>
        )}
        {record && (
          <>
            <div>
              <span className="text-muted-foreground">
                {t('hr.personnelFile.military.status', 'Отношение к воинской обязанности')}:
              </span>{' '}
              {record.status_label}
            </div>
            {TEXT_FIELDS.filter((f) => record[f.name]).map((f) => (
              <div key={f.name}>
                <span className="text-muted-foreground">{t(f.key, f.fallback)}:</span> {record[f.name]}
              </div>
            ))}
            {record.removed_at && (
              <div>
                <span className="text-muted-foreground">
                  {t('hr.personnelFile.military.removedAt', 'Снят с учёта')}:
                </span>{' '}
                {fromIsoDate(record.removed_at)}
              </div>
            )}
          </>
        )}
      </CardContent>
      {record && (
        <MilitaryDialog employeeId={employeeId} record={record} open={editing}
          onClose={() => setEditing(false)} />
      )}
    </Card>
  );
}

export default MilitaryCard;
