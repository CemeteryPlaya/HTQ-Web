/** Правка вакансии и настройки рекрутинга. */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { fetchDepartments } from '@/api/hr';
import {
  fetchRecruitmentSettings, patchVacancy, recruitmentKeys, saveRecruitmentSettings,
  type VacancyDetail,
} from '@/api/recruitment';
import { Button } from '@/components/ui/button';
import { DateInput } from '@/components/ui/date-input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { reportApiError } from '@/lib/apiError';

import { SiteField } from './SiteField';
import { usePeople } from './usePeople';

const NONE = '__none__';

export function VacancyEditDialog({ vacancy, open, onOpenChange }: {
  vacancy: VacancyDetail; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ title: '', headcount: '1', desired_start: '', requirements: '', site_id: '' });

  useEffect(() => {
    if (open) {
      setForm({ title: vacancy.title, headcount: String(vacancy.headcount),
        desired_start: vacancy.desired_start ?? '', requirements: vacancy.requirements,
        site_id: vacancy.site_id ? String(vacancy.site_id) : '' });
    }
  }, [open, vacancy]);

  const save = useMutation({
    mutationFn: () => patchVacancy(vacancy.id, {
      title: form.title.trim(), headcount: Number(form.headcount),
      desired_start: form.desired_start || null, requirements: form.requirements,
      site_id: form.site_id ? Number(form.site_id) : null,
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['recruitment'] });
      onOpenChange(false);
    },
    onError: (err) => reportApiError(err, t('hr.recruitment.vacancy.saveError', 'Не удалось сохранить вакансию')),
  });

  const headcount = Number(form.headcount);
  const valid = form.title.trim() && Number.isInteger(headcount) && headcount >= 1 && headcount <= 100;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('hr.recruitment.vacancy.edit', 'Изменить вакансию')}</DialogTitle>
          <DialogDescription>
            {t('hr.recruitment.vacancy.editHint', 'Дата выхода становится сроком задачи заявки.')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="vac-title">{t('hr.recruitment.vacancy.title', 'Название')}</Label>
            <Input id="vac-title" value={form.title} maxLength={255}
              onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="vac-headcount">{t('hr.recruitment.vacancy.headcount', 'Сколько человек')}</Label>
              <Input id="vac-headcount" type="number" min={1} max={100} value={form.headcount}
                onChange={(e) => setForm({ ...form, headcount: e.target.value })} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="vac-start">{t('hr.recruitment.vacancy.desiredStart', 'Выход к')}</Label>
              <DateInput id="vac-start" value={form.desired_start}
                onChange={(desired_start) => setForm({ ...form, desired_start })} />
            </div>
          </div>
          <SiteField id="vac-site" value={form.site_id} onChange={(site_id) => setForm({ ...form, site_id })} />
          <div className="grid gap-1.5">
            <Label htmlFor="vac-req">{t('hr.recruitment.vacancy.requirements', 'Требования')}</Label>
            <Textarea id="vac-req" rows={4} maxLength={5000} value={form.requirements}
              onChange={(e) => setForm({ ...form, requirements: e.target.value })} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t('hr.common.cancel', 'Отмена')}</Button>
          <Button onClick={() => save.mutate()} disabled={!valid || save.isPending}>
            {t('hr.common.save', 'Сохранить')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RecruitmentSettingsDialog({ open, onOpenChange }: {
  open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: recruitmentKeys.settings, queryFn: fetchRecruitmentSettings, enabled: open });
  const { data: departments = [] } = useQuery({ queryKey: ['hr-departments'], queryFn: fetchDepartments, enabled: open });
  const people = usePeople(open);
  const [department, setDepartment] = useState(NONE);
  const [onboarding, setOnboarding] = useState(NONE);

  useEffect(() => {
    if (open && settings.data) {
      setDepartment(settings.data.department_id ? String(settings.data.department_id) : NONE);
      setOnboarding(settings.data.onboarding_user_id ? String(settings.data.onboarding_user_id) : NONE);
    }
  }, [open, settings.data]);

  const save = useMutation({
    mutationFn: () => saveRecruitmentSettings({
      department_id: department === NONE ? null : Number(department),
      onboarding_user_id: onboarding === NONE ? null : Number(onboarding),
    }),
    onSuccess: (saved) => {
      queryClient.setQueryData(recruitmentKeys.settings, saved);
      queryClient.invalidateQueries({ queryKey: ['hr-task-types'] });
      toast.success(t('hr.recruitment.settings.saved', 'Настройки рекрутинга сохранены'));
      onOpenChange(false);
    },
    onError: (err) => reportApiError(err, t('hr.recruitment.settings.error', 'Не удалось сохранить настройки')),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('hr.recruitment.settings.title', 'Настройки рекрутинга')}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="rec-set-dept">{t('hr.recruitment.settings.department', 'Отдел подбора')}</Label>
            <Select value={department} onValueChange={setDepartment}>
              <SelectTrigger id="rec-set-dept"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{t('hr.recruitment.settings.notSet', 'Не задан')}</SelectItem>
                {departments.filter((d) => d.is_active !== false).map((d) => (
                  <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t('hr.recruitment.settings.departmentHint',
                'Сюда уходят задачи «Подбор сотрудника»: их видят и берут в работу рекрутеры этого отдела. Без отдела заявку не поставить.')}
            </p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="rec-set-onb">{t('hr.recruitment.settings.onboarding', 'Кто оформляет выход принятых')}</Label>
            <Select value={onboarding} onValueChange={setOnboarding}>
              <SelectTrigger id="rec-set-onb"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{t('hr.recruitment.settings.recruiter', 'Рекрутер заявки')}</SelectItem>
                {(people.data ?? []).map((p) => (
                  <SelectItem key={p.user_id} value={String(p.user_id)}>{p.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t('hr.recruitment.settings.onboardingHint',
                'Ему придёт задача «Выход сотрудника» с чек-листом, когда кандидата примут.')}
            </p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t('hr.common.cancel', 'Отмена')}</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !settings.data}>
            {t('hr.common.save', 'Сохранить')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
