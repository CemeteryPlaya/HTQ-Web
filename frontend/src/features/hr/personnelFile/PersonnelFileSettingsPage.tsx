/**
 * Состав личного дела в компании (`/hr/personnel-file/settings`).
 *
 * ТК РК не задаёт ТОО обязательный перечень документов личного дела — его
 * утверждает локальный акт (Инструкция по кадровому делопроизводству). Здесь
 * компания включает пункты «по решению ТОО»: анкету, заявление о приёме,
 * листок сверки удостоверения, согласие на изображение. Обязательные по
 * закону пункты и документы по категориям сотрудника не настраиваются.
 *
 * Ниже — реквизиты для обложки и внутренней описи (этап 5): индекс дел
 * «Личные дела» по номенклатуре дел компании и подразделение, которое ведёт
 * личные дела (по умолчанию — «Отдел кадров»).
 *
 * Читает держатель `hr.personnel_file: view`, меняет — `edit`
 * (`backend/apps/hr/views.py::personnel_file_settings`).
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  PERSONNEL_FILE_SETTINGS_KEY,
  fetchPersonnelFileSettings,
  putPersonnelFileRequisites,
  putPersonnelFileSettings,
} from '@/api/personnelFile';
import HRLayout from '@/components/hr/HRLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermissions } from '@/hooks/usePermissions';
import { reportApiError } from '@/lib/apiError';

const PersonnelFileSettingsPage = () => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const permissions = usePermissions();
  const canEdit = permissions.can('hr.personnel_file', 'edit');
  const query = useQuery({ queryKey: PERSONNEL_FILE_SETTINGS_KEY, queryFn: fetchPersonnelFileSettings });
  const [enabled, setEnabled] = useState<Set<string>>(new Set());
  const [index, setIndex] = useState('');
  const [keeper, setKeeper] = useState('');

  useEffect(() => {
    if (query.data) {
      setEnabled(new Set(query.data.optional_items.filter((i) => i.enabled).map((i) => i.code)));
      setIndex(query.data.nomenclature_index);
      setKeeper(query.data.keeper_unit);
    }
  }, [query.data]);

  const saveRequisites = useMutation({
    mutationFn: () => putPersonnelFileRequisites({ nomenclature_index: index, keeper_unit: keeper }),
    onSuccess: (data) => {
      qc.setQueryData(PERSONNEL_FILE_SETTINGS_KEY, data);
      qc.invalidateQueries({ queryKey: ['hr-personnel-file'] });
      toast.success(t('hr.personnelFile.requisitesSaved', 'Реквизиты сохранены'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  const save = useMutation({
    mutationFn: () => putPersonnelFileSettings([...enabled]),
    onSuccess: (data) => {
      qc.setQueryData(PERSONNEL_FILE_SETTINGS_KEY, data);
      qc.invalidateQueries({ queryKey: ['hr-personnel-file'] });
      toast.success(t('hr.personnelFile.settingsSaved', 'Состав дела сохранён'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });

  const title = t('hr.personnelFile.settingsTitle', 'Состав личного дела');
  const subtitle = t('hr.personnelFile.settingsSubtitle',
    'Пункты, которые ТОО включает в личное дело по своему локальному акту');

  return (
    <HRLayout title={title} subtitle={subtitle}>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('hr.personnelFile.optionalTitle', 'По решению ТОО')}</CardTitle>
          <CardDescription>
            {t('hr.personnelFile.optionalHint',
              'Обязательные по закону документы и документы для отдельных категорий сотрудников (МОЛ, совместители, иностранцы и др.) настраивать не нужно — они входят в дело сами.')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {query.isLoading && <Skeleton className="h-24" />}
          {query.isError && (
            <p className="text-sm text-destructive">
              {t('hr.personnelFile.settingsLoadError', 'Не удалось загрузить настройки состава дела')}
            </p>
          )}
          {query.data?.optional_items.map((item) => (
            <label key={item.code} className="flex items-start gap-2 text-sm">
              <Checkbox
                checked={enabled.has(item.code)}
                disabled={!canEdit}
                onCheckedChange={(v) => {
                  const next = new Set(enabled);
                  if (v === true) next.add(item.code); else next.delete(item.code);
                  setEnabled(next);
                }}
              />
              <span>
                <span className="font-medium">{item.title}</span>
                {item.basis && <span className="text-muted-foreground"> · {item.basis}</span>}
                {item.hint && <span className="block text-xs text-muted-foreground">{item.hint}</span>}
              </span>
            </label>
          ))}
          {canEdit && query.data && (
            <div className="flex justify-end">
              <Button onClick={() => save.mutate()} disabled={save.isPending}>
                {save.isPending ? t('hr.common.saving') : t('hr.common.save')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {query.data && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {t('hr.personnelFile.requisitesTitle', 'Реквизиты для обложки и описи')}
            </CardTitle>
            <CardDescription>
              {t('hr.personnelFile.requisitesHint',
                'Печатаются на обложке дела и во внутренней описи (п. 186–187 Правил документирования № 236).')}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm">
              <span className="font-medium">{t('hr.personnelFile.nomenclatureIndex', 'Индекс дела по номенклатуре')}</span>
              <Input value={index} onChange={(e) => setIndex(e.target.value)} disabled={!canEdit}
                maxLength={32} className="font-mono" placeholder="05-12" />
              <span className="text-xs text-muted-foreground">
                {t('hr.personnelFile.nomenclatureIndexHint', 'Индекс дел «Личные дела» в номенклатуре дел ТОО.')}
              </span>
            </label>
            <label className="grid gap-1.5 text-sm">
              <span className="font-medium">{t('hr.personnelFile.keeperUnit', 'Подразделение')}</span>
              <Input value={keeper} onChange={(e) => setKeeper(e.target.value)} disabled={!canEdit}
                maxLength={255} />
              <span className="text-xs text-muted-foreground">
                {t('hr.personnelFile.keeperUnitHint', 'Кто ведёт личные дела. Пусто — «Отдел кадров».')}
              </span>
            </label>
            {canEdit && (
              <div className="flex justify-end sm:col-span-2">
                <Button onClick={() => saveRequisites.mutate()} disabled={saveRequisites.isPending}>
                  {saveRequisites.isPending ? t('hr.common.saving') : t('hr.common.save')}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </HRLayout>
  );
};

export default PersonnelFileSettingsPage;
