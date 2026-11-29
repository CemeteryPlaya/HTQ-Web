/**
 * «Анкета для подбора документов» — верх раздела «Документы» личного дела.
 *
 * Состав дела подбирает сервер (`backend/apps/hr/personnel_file/profile.py`)
 * по тому, что уже записано: дата рождения и приёма → «младше 18» (согласие
 * родителя, если принят до 16), гражданство → документы иностранца, пол и
 * возраст или раздел «Воинский учёт» → проверка воинского учёта, должность →
 * МОЛ, медосмотр, диспансеры. Где данные есть — категория заперта (`locked`) и
 * показывает причину; где данных нет — её можно отметить вручную.
 *
 * Пол, дата рождения и гражданство — те же поля, что в «Личных данных»
 * карточки (`PATCH employees/<id>/card/t2`, секция `personal`): заполнил здесь —
 * видно там, и наоборот. Правит их держатель `hr.employees.passport` (`edit`);
 * без `view` значений не видно вовсе — подбор при этом работает.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ChevronDown, FileSignature, Lock, ShieldCheck, Sparkles, UserRound } from 'lucide-react';

import { updateCardT2 } from '@/api/hr';
import {
  PERSONNEL_FILES_KEY, personnelFileKey,
  type CitizenshipKind, type Gender, type PersonnelFile, type PersonnelFileCategory,
  type PersonnelFilePatch,
} from '@/api/personnelFile';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { DateInput } from '@/components/ui/date-input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { usePermissions } from '@/hooks/usePermissions';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import { ageOn, todayIso } from './age';

const CITIZENSHIP_KINDS: CitizenshipKind[] = ['kz', 'foreign', 'stateless', 'kandas'];
const CITIZENSHIP_FALLBACK: Record<CitizenshipKind, string> = {
  kz: 'Гражданин РК',
  foreign: 'Иностранный гражданин',
  stateless: 'Лицо без гражданства',
  kandas: 'Кандас',
};

interface Form { gender: Gender | ''; birth_date: string; citizenship_kind: CitizenshipKind | '' }

/* ─── Личные данные ──────────────────────────────────────────────────── */

function PersonalData({ data, employeeId }: { data: PersonnelFile; employeeId: number }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const permissions = usePermissions();
  const canEdit = permissions.can('hr.employees.passport', 'edit');
  const profile = data.profile;

  const saved: Form = useMemo(() => ({
    gender: profile.gender ?? '',
    birth_date: profile.birth_date ?? '',
    citizenship_kind: profile.citizenship_kind ?? '',
  }), [profile.gender, profile.birth_date, profile.citizenship_kind]);
  const [form, setForm] = useState<Form>(saved);
  useEffect(() => setForm(saved), [saved]);
  const dirty = form.gender !== saved.gender || form.birth_date !== saved.birth_date
    || form.citizenship_kind !== saved.citizenship_kind;

  const save = useMutation({
    mutationFn: () => updateCardT2(employeeId, 'personal', {
      gender: form.gender || null,
      birth_date: form.birth_date || null,
      citizenship_kind: form.citizenship_kind || null,
    }),
    onSuccess: () => {
      toast.success(t('hr.personnelFile.profile.saved', 'Данные карточки сохранены — состав дела пересчитан'));
      qc.invalidateQueries({ queryKey: personnelFileKey(employeeId) });
      qc.invalidateQueries({ queryKey: PERSONNEL_FILES_KEY });
      qc.invalidateQueries({ queryKey: ['hr-card-t2'] });
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  if (!profile.visible) {
    return (
      <p className="rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground">
        {t('hr.personnelFile.profile.hiddenValues',
          'Пол, дату рождения и гражданство видит кадровик с правом «Паспорт, ИИН, дата рождения». Подбор документов по ним работает и без этого.')}
      </p>
    );
  }

  const ageNow = form.birth_date ? ageOn(form.birth_date, todayIso()) : null;
  const ageAtHire = form.birth_date && data.hire_date ? ageOn(form.birth_date, data.hire_date) : null;
  const kindLabel = (kind: CitizenshipKind) =>
    t(`hr.personnelFile.profile.citizenshipKinds.${kind}`, CITIZENSHIP_FALLBACK[kind]);

  return (
    <div className="grid gap-4">
      <fieldset className="grid gap-2" disabled={!canEdit || save.isPending}>
        <legend className="mb-1 text-sm font-medium">{t('hr.personnelFile.profile.gender', 'Пол')}</legend>
        <RadioGroup
          className="flex flex-wrap gap-4"
          value={form.gender}
          onValueChange={(value) => setForm({ ...form, gender: value as Gender })}
          aria-label={t('hr.personnelFile.profile.gender', 'Пол')}
        >
          {(['male', 'female'] as const).map((value) => (
            <label key={value} className="flex cursor-pointer items-center gap-2 text-sm">
              <RadioGroupItem value={value} disabled={!canEdit} />
              {value === 'male'
                ? t('hr.personnelFile.profile.male', 'Мужчина')
                : t('hr.personnelFile.profile.female', 'Женщина')}
            </label>
          ))}
        </RadioGroup>
      </fieldset>

      <div className="grid gap-1.5">
        <Label htmlFor="pf-birth-date">{t('hr.personnelFile.profile.birthDate', 'Дата рождения')}</Label>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <DateInput
            id="pf-birth-date"
            className="w-40"
            value={form.birth_date}
            onChange={(value) => setForm({ ...form, birth_date: value })}
            disabled={!canEdit || save.isPending}
          />
          {ageNow != null && (
            <span className="text-sm text-muted-foreground">
              {t('hr.personnelFile.profile.ages', 'возраст — {{now}}, при приёме — {{atHire}}', {
                now: ageNow, atHire: ageAtHire ?? '—',
              })}
            </span>
          )}
        </div>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="pf-citizenship">{t('hr.personnelFile.profile.citizenship', 'Гражданство')}</Label>
        <select
          id="pf-citizenship"
          className="flex h-10 w-full max-w-xs rounded-md border border-input bg-background px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
          value={form.citizenship_kind}
          disabled={!canEdit || save.isPending}
          onChange={(e) => setForm({ ...form, citizenship_kind: e.target.value as CitizenshipKind | '' })}
        >
          <option value="">{t('hr.personnelFile.profile.notChosen', 'не выбрано')}</option>
          {CITIZENSHIP_KINDS.map((kind) => <option key={kind} value={kind}>{kindLabel(kind)}</option>)}
        </select>
        {!form.citizenship_kind && profile.citizenship_text && (
          <p className="text-xs text-muted-foreground">
            {profile.citizenship_recognized
              ? t('hr.personnelFile.profile.recognized', 'В карточке: «{{text}}» — распознано как гражданин РК.', { text: profile.citizenship_text })
              : t('hr.personnelFile.profile.unrecognized', 'В карточке: «{{text}}» — выберите вид гражданства, чтобы подобрать документы.', { text: profile.citizenship_text })}
          </p>
        )}
      </div>

      {canEdit ? (
        <div>
          <Button size="sm" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? t('common.saving', 'Сохранение…') : t('hr.personnelFile.profile.save', 'Сохранить и подобрать документы')}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t('hr.personnelFile.profile.readOnly', 'Изменить эти данные может кадровик с правом «Паспорт, ИИН, дата рождения».')}
        </p>
      )}
    </div>
  );
}

/* ─── Категория ──────────────────────────────────────────────────────── */

const SOURCE_ICON = {
  card: UserRound, military: ShieldCheck, position: Sparkles, contract: FileSignature,
} as const;

function CategoryRow({
  category, manual, canEdit, busy, onToggle, action,
}: {
  category: PersonnelFileCategory;
  manual: boolean;
  canEdit: boolean;
  busy: boolean;
  onToggle: (on: boolean) => void;
  action?: ReactNode;
}) {
  const { t } = useTranslation();
  const id = `pf-cat-${category.code}`;
  const Icon = category.locked && category.source && category.source !== 'manual'
    ? SOURCE_ICON[category.source] : null;
  return (
    <li className="flex items-start gap-2.5 rounded-lg p-1.5 hover:bg-muted/40">
      <Checkbox
        id={id}
        className="mt-0.5"
        checked={category.locked ? category.selected : manual}
        disabled={category.locked || !canEdit || busy}
        onCheckedChange={(v) => onToggle(v === true)}
        aria-describedby={`${id}-why`}
      />
      <div className="min-w-0 flex-1 text-sm">
        <label htmlFor={id} className={cn(category.locked && 'cursor-default')}>{category.title}</label>
        <p id={`${id}-why`} className="text-xs text-muted-foreground">
          {category.locked ? (
            <span className="inline-flex items-center gap-1 text-primary/90">
              {Icon ? <Icon className="h-3 w-3" aria-hidden /> : <Lock className="h-3 w-3" aria-hidden />}
              {category.selected
                ? t('hr.personnelFile.profile.pickedBy', 'подобрано {{reason}}', { reason: category.reason })
                : t('hr.personnelFile.profile.notNeededBy', 'не требуется {{reason}}', { reason: category.reason })}
            </span>
          ) : category.personal ? (
            t('hr.personnelFile.profile.noData', 'данных нет — отметьте вручную')
          ) : category.hint}
        </p>
        {action}
      </div>
    </li>
  );
}

/* ─── Панель ─────────────────────────────────────────────────────────── */

interface Props {
  data: PersonnelFile;
  employeeId: number;
  onPatch: (body: PersonnelFilePatch) => void;
  busy: boolean;
  /** Переход в раздел дела (`?section=military`); нет — кнопки нет. */
  onOpenMilitary?: () => void;
}

export function ProfilePanel({ data, employeeId, onPatch, busy, onOpenMilitary }: Props) {
  const { t } = useTranslation();
  const permissions = usePermissions();
  const profile = data.profile;
  const canFillPersonal = profile.visible && permissions.can('hr.employees.passport', 'edit');
  // Раскрыта сама, если правящий может дозаполнить недостающие данные.
  const [open, setOpen] = useState(() => canFillPersonal
    && (!profile.gender || !profile.birth_date || (!profile.citizenship_kind && !profile.citizenship_recognized)));

  const manual = new Set(data.file.categories);
  const toggle = (code: string, on: boolean) => {
    const next = new Set(manual);
    if (on) next.add(code); else next.delete(code);
    onPatch({ categories: data.categories.filter((c) => next.has(c.code)).map((c) => c.code) });
  };
  const picked = data.categories.filter((c) => c.selected);
  const personal = data.categories.filter((c) => c.personal);
  const work = data.categories.filter((c) => !c.personal);

  const row = (category: PersonnelFileCategory) => (
    <CategoryRow
      key={category.code}
      category={category}
      manual={manual.has(category.code)}
      canEdit={data.can_edit}
      busy={busy}
      onToggle={(on) => toggle(category.code, on)}
      action={category.code === 'military' && onOpenMilitary ? (
        <Button type="button" size="sm" variant="link" className="h-auto px-0 text-xs" onClick={onOpenMilitary}>
          {t('hr.personnelFile.openMilitary', 'Открыть раздел «Воинский учёт»')}
        </Button>
      ) : undefined}
    />
  );

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-2xl border bg-card px-4 py-3">
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 py-1">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {t('hr.personnelFile.profile.title', 'Анкета для подбора документов')}
          </span>
          {picked.length > 0
            ? picked.map((c) => (
              <Badge key={c.code} variant="outline" className="bg-background font-normal">{c.title}</Badge>
            ))
            : (
              <span className="text-sm text-muted-foreground">
                {t('hr.personnelFile.profile.nothingPicked', 'особых категорий нет — нужны только общие документы')}
              </span>
            )}
        </div>
        <CollapsibleTrigger asChild>
          <Button size="sm" variant="ghost" className="h-8 shrink-0 gap-1">
            {data.can_edit || canFillPersonal
              ? t('hr.personnelFile.editCategories', 'Изменить')
              : t('hr.personnelFile.profile.details', 'Подробнее')}
            <ChevronDown className={cn('h-3.5 w-3.5 transition-transform motion-reduce:transition-none', open && 'rotate-180')} aria-hidden />
          </Button>
        </CollapsibleTrigger>
      </div>

      <CollapsibleContent>
        <div className="mt-3 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
          <section aria-labelledby="pf-profile-personal">
            <h4 id="pf-profile-personal" className="mb-3 text-sm font-semibold">
              {t('hr.personnelFile.profile.personalTitle', 'Личные данные (из карточки сотрудника)')}
            </h4>
            <PersonalData data={data} employeeId={employeeId} />
          </section>

          <div className="grid content-start gap-4">
            <section aria-labelledby="pf-profile-auto">
              <h4 id="pf-profile-auto" className="text-sm font-semibold">
                {t('hr.personnelFile.profile.byData', 'По личным данным')}
              </h4>
              <ul className="mt-1.5 grid gap-1">{personal.map(row)}</ul>
            </section>
            <section aria-labelledby="pf-profile-work">
              <h4 id="pf-profile-work" className="text-sm font-semibold">
                {t('hr.personnelFile.profile.workTitle', 'Должность и условия работы')}
              </h4>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t('hr.personnelFile.categoriesHint', 'Категория добавляет в дело свои документы. Отмечайте только то, что относится к должности: требовать лишнее запрещено (п. 6 ст. 32 ТК РК).')}
                {' '}
                {t('hr.personnelFile.profile.positionHint', 'МОЛ, медосмотр и справки диспансеров можно отметить у должности — тогда они подбираются всем, кто на ней работает.')}
              </p>
              <ul className="mt-1.5 grid grid-cols-1 gap-1 sm:grid-cols-2">{work.map(row)}</ul>
            </section>
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export default ProfilePanel;
