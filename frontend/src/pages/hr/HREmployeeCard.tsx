/**
 * HREmployeeCard — полная карточка сотрудника (/hr/employees/:id).
 *
 * Открывается из таблицы /hr/employees или из любого места, где есть
 * employee.id. Содержит контакты, должность, отдел, PMO, руководителя и
 * подчинённых. Кнопка «Поделиться» открывает ShareEmployeeDialog для
 * создания одноразовой/временной публичной ссылки на этого сотрудника.
 *
 * Тот же layout переиспользуется в EmployeeCardView (без кнопок share/edit)
 * для публичной /public/employee/:token и блока «Моя HR-карточка» на
 * /myprofile.
 */
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Palmtree, Pencil, Plane, Share2 } from 'lucide-react';

import { fetchEmployeeCard, fetchCardT2, type CardT2Section } from '@/api/hr';
import HRLayout from '@/components/hr/HRLayout';
import { EmployeeCardView } from '@/components/hr/EmployeeCardView';
import { ShareEmployeeDialog } from '@/components/hr/ShareEmployeeDialog';
import { CardT2SectionDialog } from '@/components/hr/CardT2SectionDialog';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PersonnelFileTab } from '@/features/hr/personnelFile/PersonnelFileTab';
import { usePermissions } from '@/hooks/usePermissions';
import { SECTION_FIELDS, SECTION_NODE, fieldValueLabel } from '@/components/hr/cardT2Fields';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

/** Строка «подпись — значение» внутри секции Т-2. */
const Row = ({ label, value }: { label: string; value?: string | null }) => (
  <div className="flex gap-2 text-sm">
    <span className="text-muted-foreground">{label}:</span>
    <span>{value ?? '—'}</span>
  </div>
);

/** Секция Т-2 с кнопкой правки. Кнопка появляется только по edit-ключу —
 *  без него секция остаётся read-only, как и была. */
const T2Section = ({
  title, canEdit, onEdit, children,
}: {
  title: string;
  canEdit: boolean;
  onEdit: () => void;
  children: ReactNode;
}) => (
  <section className="rounded-lg border p-4">
    <div className="mb-2 flex items-center justify-between gap-2">
      <h3 className="font-semibold">{title}</h3>
      {canEdit && (
        <Button variant="ghost" size="sm" onClick={onEdit} className="gap-1.5">
          <Pencil className="h-3.5 w-3.5" />
          Изменить
        </Button>
      )}
    </div>
    <div className="grid gap-1">{children}</div>
  </section>
);

const HREmployeeCard = () => {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const employeeId = Number(id);
  // Права — по узлам реестра через `usePermissions` (задача 10 блока I):
  // вход на карточку — любой кадровый доступ, кнопка правки —
  // `hr.employees: edit` (EMPLOYEES_EDIT), секции Т-2 — `view`/`edit` на
  // узле секции (`SECTION_NODE`: финансы → `hr.employees.salary`, личные
  // данные → `hr.employees.passport`) — то же, что проверяет
  // `employee_card_t2_service._SECTIONS` на бэкенде.
  const permissions = usePermissions();
  const hasHrAccess = permissions.atLeast('hr', 'read');
  const canWriteBasic = permissions.can('hr.employees', 'edit');
  const levelLoading = permissions.isLoading;
  const sectionAllows = (section: CardT2Section, flag: 'view' | 'edit'): boolean => {
    const node = SECTION_NODE[section];
    return node !== undefined && permissions.can(node, flag);
  };
  const [shareOpen, setShareOpen] = useState(false);
  // Какую секцию Т-2 сейчас правим; null — диалог закрыт.
  const [editingSection, setEditingSection] = useState<CardT2Section | null>(null);
  // Вкладка — в адресе (`?tab=personnel-file`), чтобы на личное дело можно
  // было дать ссылку. Вкладка дела — по узлу `hr.personnel_file` (тот же,
  // что проверяет бэкенд): кадровый доступ к сотрудникам дела не открывает.
  const [searchParams, setSearchParams] = useSearchParams();
  const canSeePersonnelFile = permissions.can('hr.personnel_file', 'view');
  const tab = canSeePersonnelFile && searchParams.get('tab') === 'personnel-file'
    ? 'personnel-file' : 'card';
  const setTab = (value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value === 'card') next.delete('tab'); else next.set('tab', value);
    setSearchParams(next, { replace: true });
  };

  const { data, isLoading, error } = useQuery({
    queryKey: ['hr-employee-card', employeeId],
    queryFn: () => fetchEmployeeCard(employeeId),
    enabled: Number.isFinite(employeeId) && hasHrAccess,
  });

  const { data: cardT2 } = useQuery({
    queryKey: ['hr-card-t2', employeeId],
    queryFn: () => fetchCardT2(Number(employeeId)),
    enabled: !!employeeId && (sectionAllows('financial', 'view') || sectionAllows('personal', 'view')),
  });

  const title = data?.full_name || t('share.employee.title');
  // Объект — где человек работает, если не в центральном офисе (24.11).
  const siteLabel = data?.site
    ? (data.site.region ? `${data.site.name} (${data.site.region})` : data.site.name)
    : null;
  const subtitle = [data?.position?.title, data?.department?.name, siteLabel]
    .filter(Boolean)
    .join(' · ');

  if (levelLoading || isLoading) {
    return (
      <HRLayout title={t('share.employee.title')} subtitle="">
        <div className="rounded-2xl border bg-card/70 p-8 text-center">
          {t('common.loading')}
        </div>
      </HRLayout>
    );
  }

  if (!hasHrAccess) {
    return (
      <HRLayout title={t('share.employee.title')} subtitle="">
        <div className="rounded-2xl border bg-card/70 p-8 text-center text-muted-foreground">
          {t('hr.employeeCard.noRights')}
        </div>
      </HRLayout>
    );
  }

  if (error || !data) {
    return (
      <HRLayout title={t('share.employee.title')} subtitle="">
        <div className="rounded-2xl border bg-card/70 p-8 text-center text-destructive">
          {t('hr.employeeCard.loadError')}{' '}
          <Link className="underline" to="/hr/employees">
            {t('hr.employeeCard.backToList')}
          </Link>
        </div>
      </HRLayout>
    );
  }

  return (
    <>
      <HRLayout title={title} subtitle={subtitle}>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate('/hr/employees')}
            className="gap-1.5"
          >
            <ArrowLeft className="h-4 w-4" />
            {t('common.back')}
          </Button>
          <div className="ml-auto flex flex-wrap gap-2">
            {canWriteBasic && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => navigate(`/hr/employees?edit=${data.id}`)}
                className="gap-1.5"
              >
                <Pencil className="h-4 w-4" />
                {t('common.edit')}
              </Button>
            )}
            <Button size="sm" onClick={() => setShareOpen(true)} className="gap-1.5">
              <Share2 className="h-4 w-4" />
              {t('common.share')}
            </Button>
          </div>
        </div>

        {/* Отпуск или командировка по утверждённому документу (24.11) —
            сейчас и ближайшие; ключей нет без права на документы отсутствий. */}
        {(data.absence || data.next_absence) && (
          <div className="flex flex-wrap gap-2" aria-label={t('hr.employeeCard.absence', 'Отсутствие')}>
            {[data.absence, data.next_absence].filter(Boolean).map((item) => (
              <span
                key={item!.date_from + item!.kind}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium',
                  item!.kind === 'trip'
                    ? 'border-sky-300 bg-sky-500/10 text-sky-700'
                    : 'border-amber-300 bg-amber-500/10 text-amber-700',
                )}
              >
                {item!.kind === 'trip' ? <Plane className="h-3.5 w-3.5" /> : <Palmtree className="h-3.5 w-3.5" />}
                {item!.label}
              </span>
            ))}
          </div>
        )}

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="card">{t('hr.personnelFile.cardTab', 'Карточка')}</TabsTrigger>
            {canSeePersonnelFile && (
              <TabsTrigger value="personnel-file">
                {t('hr.personnelFile.title', 'Личное дело')}
              </TabsTrigger>
            )}
          </TabsList>
          <TabsContent value="card" className="grid gap-6">
            <EmployeeCardView card={data} mode="auth" />

            {/* Секции Т-2. Условие — ПРАВО, а не наличие данных: у сотрудника,
                заведённого без карточки, бэкенд возвращает секцию со всеми null,
                и проверка на данные прятала бы саму возможность их завести
                (строку `EmployeeCard` создаёт upsert при первом сохранении).

                Подписи строк берём из `hr.pages.employees.fields.*` — тех же
                ключей, что и форма редактирования (`cardT2Fields.ts`): иначе
                карточка и форма назвали бы одно поле по-разному.

                Секции «Сертификаты / СРО» больше нет нигде: миграция
                hr/0016_remove_employeecard_certs сняла её колонки, а с
                личным делом (этап 2) — и фронт; допуски и сертификаты теперь
                файлы личного дела. */}
            {/* Строки — из той же спецификации полей, что и формы правки
                (`cardT2Fields.SECTION_FIELDS`): новое поле секции появляется
                здесь само, а у выбора из списка видно название, а не код. */}
            {(['financial', 'personal'] as const).map((section) => sectionAllows(section, 'view') && (
              <T2Section
                key={section}
                title={section === 'financial' ? t('hr.employeeCard.finance') : t('hr.employeeCard.personal')}
                canEdit={sectionAllows(section, 'edit')}
                onEdit={() => setEditingSection(section)}
              >
                {SECTION_FIELDS[section].map((field) => (
                  <Row
                    key={field.name}
                    label={t(field.labelKey, field.labelFallback)}
                    value={fieldValueLabel(t, field,
                      (cardT2?.[section] as Record<string, string | null> | undefined)?.[field.name])}
                  />
                ))}
              </T2Section>
            ))}
          </TabsContent>
          {canSeePersonnelFile && (
            <TabsContent value="personnel-file">
              <PersonnelFileTab employeeId={employeeId} />
            </TabsContent>
          )}
        </Tabs>
      </HRLayout>

      <ShareEmployeeDialog
        open={shareOpen}
        employee={data}
        onClose={() => setShareOpen(false)}
      />

      {editingSection && (
        <CardT2SectionDialog
          employeeId={employeeId}
          section={editingSection}
          values={cardT2?.[editingSection] as Record<string, string | null> | undefined}
          open
          onClose={() => setEditingSection(null)}
        />
      )}
    </>
  );
};

export default HREmployeeCard;
