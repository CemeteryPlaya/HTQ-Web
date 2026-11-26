/**
 * Блок «Подбор сотрудника» окна «Создать задачу» (рекрутинг, 22.11).
 *
 * Руководитель выбирает отдел (по умолчанию свой), должность из должностей
 * этого отдела, число мест, желаемую дату выхода, где работать (ЦО или объект
 * проекта, 26.11) и требования. Задача уходит
 * в отдел подбора — его называет подсказка сервера (`hint` типа задачи); сам
 * отдел задачи и проверки ставит сервер (`apps/hr/recruitment/task_bridge.py`).
 */
import { useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';

import api from '@/api/client';
import { fetchDepartments, fetchPositions } from '@/api/hr';
import { DateInput } from '@/components/ui/date-input';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';

import type { RecruitmentDraft } from './recruitmentDraft';
import { SiteField } from './SiteField';

interface Props {
  value: RecruitmentDraft;
  /** Обновление функцией: отдел по умолчанию приходит запросом, и правка
   *  поля, начатая до ответа, не должна его затирать (и наоборот). */
  onChange: (update: (prev: RecruitmentDraft) => RecruitmentDraft) => void;
  hint?: string | null;
}

export function RecruitmentTaskFields({ value, onChange, hint }: Props) {
  const { t } = useTranslation();
  const { data: departments = [] } = useQuery({ queryKey: ['hr-departments'], queryFn: fetchDepartments });
  const { data: positions = [] } = useQuery({ queryKey: ['hr-positions'], queryFn: fetchPositions });
  const { data: me } = useQuery({
    queryKey: ['hr', 'employee', 'me'],
    queryFn: async () => (await api.get<{ department_id?: number | null }>('hr/v1/employees/me/')).data,
    retry: false,
  });

  // Отдел по умолчанию — свой: заявку обычно ставят в свой же отдел.
  const ownDepartment = me?.department_id;
  useEffect(() => {
    if (ownDepartment) {
      onChange((prev) => (prev.department_id ? prev
        : { ...prev, department_id: String(ownDepartment) }));
    }
  }, [ownDepartment, onChange]);

  const activeDepartments = departments.filter((d) => d.is_active !== false);
  const departmentPositions = useMemo(() => positions.filter((p) =>
    p.is_active !== false
    && String(p.department_id ?? p.department ?? '') === value.department_id), [positions, value.department_id]);

  const set = (patch: Partial<RecruitmentDraft>) => onChange((prev) => ({ ...prev, ...patch }));

  return (
    <fieldset className="grid gap-3 rounded-xl border bg-muted/30 p-3">
      <legend className="px-1 text-sm font-semibold">
        {t('hr.recruitment.request.title', 'Подбор сотрудника')}
      </legend>
      {hint && (
        <p className="flex gap-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />{hint}
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="rec-department">{t('hr.recruitment.request.department', 'Отдел, куда нужен сотрудник')}</Label>
          <Select value={value.department_id}
            onValueChange={(department_id) => set({ department_id, position_id: '' })}>
            <SelectTrigger id="rec-department">
              <SelectValue placeholder={t('hr.recruitment.request.pickDepartment', 'Выберите отдел')} />
            </SelectTrigger>
            <SelectContent>
              {activeDepartments.map((d) => (
                <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="rec-position">{t('hr.recruitment.request.position', 'Должность')}</Label>
          <Select value={value.position_id} disabled={!value.department_id}
            onValueChange={(position_id) => set({ position_id })}>
            <SelectTrigger id="rec-position">
              <SelectValue placeholder={value.department_id && departmentPositions.length === 0
                ? t('hr.recruitment.request.noPositions', 'В отделе нет должностей')
                : t('hr.recruitment.request.pickPosition', 'Выберите должность')} />
            </SelectTrigger>
            <SelectContent>
              {departmentPositions.map((p) => (
                <SelectItem key={p.id} value={String(p.id)}>{p.title}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="rec-headcount">{t('hr.recruitment.request.headcount', 'Сколько человек')}</Label>
          <Input id="rec-headcount" type="number" min={1} max={100} inputMode="numeric"
            value={value.headcount} onChange={(e) => set({ headcount: e.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="rec-start">{t('hr.recruitment.request.desiredStart', 'Желаемая дата выхода')}</Label>
          <DateInput id="rec-start" value={value.desired_start}
            onChange={(desired_start) => set({ desired_start })} />
        </div>
        <SiteField id="rec-site" value={value.site_id} onChange={(site_id) => set({ site_id })} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="rec-requirements">{t('hr.recruitment.request.requirements', 'Требования к кандидату')}</Label>
        <Textarea id="rec-requirements" rows={3} maxLength={5000} value={value.requirements}
          placeholder={t('hr.recruitment.request.requirementsPlaceholder',
            'Опыт, допуски, график, где работать…')}
          onChange={(e) => set({ requirements: e.target.value })} />
      </div>
    </fieldset>
  );
}
