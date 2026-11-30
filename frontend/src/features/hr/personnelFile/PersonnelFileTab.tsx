/**
 * Вкладка «Личное дело» карточки сотрудника (`/hr/employees/:id?tab=personnel-file`).
 *
 * Сверху — «обложка» дела (`FileCover`): реквизиты обложки и полнота по
 * блокам. Ниже — разделы дела, а не одна длинная лента: «Документы» (чек-лист
 * перечня), «Анкета Т-2», «Воинский учёт», «Кадровая история» и «Все файлы»
 * (версии, скачивание, удаление). Раздел — в адресе (`?section=`), чтобы на
 * него можно было дать ссылку; разделы без права не показываются.
 *
 * Статусы пунктов считает сервер (`apps/hr/personnel_file/service.py`), вкладка
 * только показывает и правит. Файлы — платформенная папка `hr.employee`:
 * загрузка из пункта и панель «Все файлы» смотрят на одну папку, и смена папки
 * (её `dataUpdatedAt`) перечитывает дело.
 */
import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  PERSONNEL_FILE_OWNER,
  contractsKey,
  fetchContracts,
  fetchPersonnelFile,
  patchPersonnelFile,
  personnelFileKey,
  type PersonnelFile,
  type PersonnelFilePatch,
} from '@/api/personnelFile';
import { FilesPanel } from '@/components/files/FilesPanel';
import { fromIsoDate } from '@/components/ui/date-input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmployeeHrDocs } from '@/features/hr/hrDocs/EmployeeHrDocs';
import { GroupsCard } from '@/features/hr/personnelFile/GroupsCard';
import { MilitaryCard } from '@/features/hr/personnelFile/MilitaryCard';
import { TrainingsCard } from '@/features/hr/personnelFile/TrainingsCard';
import { useFileFolder, useUploadFile } from '@/hooks/useFiles';
import { usePermissions } from '@/hooks/usePermissions';
import { reportApiError } from '@/lib/apiError';

import { ChecklistView, type UploadRules } from './ChecklistView';
import { ContractSection } from './ContractSection';
import { FileCover } from './FileCover';

/** Форматы и размер пункта — из справочника папки; пока папка не пришла,
 *  те же, что сеет `files/0009` (сервер всё равно проверит сам). */
const DEFAULT_RULES: UploadRules = { formats: ['.pdf', '.jpg', '.jpeg', '.png'], max_mb: 20 };

type Section = 'documents' | 'contract' | 'hr-docs' | 'questionnaire' | 'trainings' | 'military'
  | 'history' | 'files';

function HistoryList({ data }: { data: PersonnelFile }) {
  const { t } = useTranslation();
  if (data.history.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed p-8 text-center text-sm text-muted-foreground">
        {t('hr.personnelFile.historyEmpty', 'Записей нет')}
      </div>
    );
  }
  return (
    <ol className="relative grid gap-4 rounded-2xl border bg-card p-5">
      {data.history.map((row) => (
        <li key={row.id} className="grid gap-0.5 border-l-2 border-primary/30 pl-4">
          <span className="font-mono text-xs text-muted-foreground">{fromIsoDate(row.event_date)}</span>
          <span className="text-sm font-semibold">
            {t(`hr.pages.history.eventTypes.${row.event_type}`, row.event_type)}
          </span>
          <span className="text-sm">
            {[row.to_position_title, row.to_department_name].filter(Boolean).join(' · ') || '—'}
          </span>
          {row.order_number && <span className="text-xs text-muted-foreground">{row.order_number}</span>}
        </li>
      ))}
    </ol>
  );
}

export function PersonnelFileTab({ employeeId }: { employeeId: number }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const permissions = usePermissions();
  const [searchParams, setSearchParams] = useSearchParams();
  const query = useQuery({
    queryKey: personnelFileKey(employeeId),
    queryFn: () => fetchPersonnelFile(employeeId),
  });

  // Папка файлов и чек-лист — одна папка: загрузка или удаление меняют
  // статусы пунктов, поэтому каждое обновление папки перечитывает дело.
  const folder = useFileFolder(PERSONNEL_FILE_OWNER, query.data ? employeeId : null);
  const seenFolderAt = useRef(0);
  useEffect(() => {
    const at = folder.dataUpdatedAt;
    if (!at) return;
    if (seenFolderAt.current && at !== seenFolderAt.current) {
      qc.invalidateQueries({ queryKey: personnelFileKey(employeeId) });
    }
    seenFolderAt.current = at;
  }, [folder.dataUpdatedAt, employeeId, qc]);

  const patch = useMutation({
    mutationFn: (body: PersonnelFilePatch) => patchPersonnelFile(employeeId, body),
    onSuccess: (data) => qc.setQueryData(personnelFileKey(employeeId), data),
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  // Загрузка из пункта перечня — тот же путь и та же папка, что у панели
  // «Все файлы» (`useUploadFile` перечитывает папку, а смена папки — дело).
  const upload = useUploadFile(PERSONNEL_FILE_OWNER, employeeId);
  const rulesFor = (code: string): UploadRules => {
    const type = folder.data?.types?.find((x) => x.code === code);
    return type ? { formats: type.formats, max_mb: type.max_mb } : DEFAULT_RULES;
  };
  const uploadTo = (code: string, file: File) => upload.mutate({ file, fileType: code }, {
    onSuccess: () => {
      toast.success(t('attachments.uploaded'));
      qc.invalidateQueries({ queryKey: personnelFileKey(employeeId) });
    },
    onError: (err) => reportApiError(err, t('attachments.uploadError')),
  });

  const canQuestionnaire = permissions.can('hr.employees.family', 'view');
  const canMilitary = permissions.can('hr.employees.military', 'view');
  // Счётчик невнесённого в ЕСУТД на ярлыке раздела — тот же запрос, что у раздела.
  const contracts = useQuery({
    queryKey: contractsKey(employeeId),
    queryFn: () => fetchContracts(employeeId),
    enabled: Boolean(query.data),
  });
  const esutdPending = contracts.data?.esutd_pending ?? 0;

  // Кадровые документы — если открыт хоть один их узел (access/0032).
  const canHrDocs = ['hr.orders', 'hr.incentives', 'hr.absences']
    .some((node) => permissions.can(node, 'view'));
  const available: Section[] = [
    'documents',
    'contract',
    ...(canHrDocs ? ['hr-docs' as const] : []),
    ...(canQuestionnaire ? ['questionnaire' as const, 'trainings' as const] : []),
    ...(canMilitary ? ['military' as const] : []),
    'history',
    'files',
  ];
  const wanted = searchParams.get('section') as Section | null;
  const section: Section = wanted && available.includes(wanted) ? wanted : 'documents';
  const setSection = (value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value === 'documents') next.delete('section'); else next.set('section', value);
    setSearchParams(next, { replace: true });
  };

  if (query.isLoading) return <Skeleton className="h-64 rounded-3xl" />;
  if (query.isError || !query.data) {
    return (
      <div className="rounded-2xl border bg-card/70 p-6 text-center text-sm text-destructive">
        {t('hr.personnelFile.loadError', 'Не удалось загрузить личное дело (нет права «Личное дело» или сотрудник вне вашей области).')}
      </div>
    );
  }
  const data = query.data;
  const missing = data.summary.missing;
  // Дело в архиве только читается (сервер отвечает 409 на любую правку):
  // разделам с документами — вид без кнопок. Обложке — настоящие права: на
  // ней «Отменить передачу».
  const archived = data.archive.state === 'archived';
  const fileView = archived ? { ...data, can_edit: false } : data;

  return (
    <div className="grid gap-5">
      <FileCover data={data} onPatch={(body) => patch.mutate(body)} busy={patch.isPending} />

      <Tabs value={section} onValueChange={setSection}>
        {/* Пять разделов в ряд шире телефона: ряд переносится, иначе он
            растягивал всю страницу вбок. */}
        {/* Во всю ширину и с переносом: у базового TabsList на sm+ высота
            `sm:h-10` и `sm:justify-center` — ряд из семи разделов не
            переносился, а резался по краям. Перебиваем оба с тем же префиксом. */}
        <TabsList className="h-auto w-full flex-wrap justify-start sm:h-auto sm:justify-start">
          <TabsTrigger value="documents" className="gap-1.5">
            {t('hr.personnelFile.sections.documents', 'Документы')}
            {missing > 0 && (
              <span className="rounded-full bg-red-500/15 px-1.5 text-[11px] tabular-nums text-red-700 dark:text-red-300">
                {missing}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="contract" className="gap-1.5">
            {t('hr.personnelFile.sections.contract', 'Трудовой договор')}
            {esutdPending > 0 && (
              <span
                className="rounded-full bg-amber-500/20 px-1.5 text-[11px] tabular-nums text-amber-800 dark:text-amber-300"
                title={t('hr.esutd.pendingTitle', 'Не внесено в ЕСУТД: {{n}}', { n: esutdPending })}
              >
                {esutdPending}
              </span>
            )}
          </TabsTrigger>
          {canHrDocs && (
            <TabsTrigger value="hr-docs">
              {t('hr.personnelFile.sections.hrDocs', 'Приказы и поощрения')}
            </TabsTrigger>
          )}
          {canQuestionnaire && (
            <TabsTrigger value="questionnaire">
              {t('hr.personnelFile.sections.questionnaire', 'Анкета Т-2')}
            </TabsTrigger>
          )}
          {canQuestionnaire && (
            <TabsTrigger value="trainings">
              {t('hr.personnelFile.sections.trainings', 'Обучение')}
            </TabsTrigger>
          )}
          {canMilitary && (
            <TabsTrigger value="military">
              {t('hr.personnelFile.sections.military', 'Воинский учёт')}
            </TabsTrigger>
          )}
          <TabsTrigger value="history">
            {t('hr.personnelFile.sections.history', 'Кадровая история')}
          </TabsTrigger>
          <TabsTrigger value="files">
            {t('hr.personnelFile.sections.files', 'Все файлы')}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="documents" className="mt-4">
          <ChecklistView
            data={fileView}
            employeeId={employeeId}
            onPatch={(body) => patch.mutate(body)}
            busy={patch.isPending}
            rulesFor={rulesFor}
            uploadingCode={upload.isPending ? upload.variables?.fileType ?? null : null}
            onUpload={uploadTo}
            onOpenMilitary={canMilitary ? () => setSection('military') : undefined}
          />
        </TabsContent>
        <TabsContent value="contract" className="mt-4">
          <ContractSection data={data} employeeId={employeeId} />
        </TabsContent>
        {canHrDocs && (
          <TabsContent value="hr-docs" className="mt-4">
            <EmployeeHrDocs employeeId={employeeId} />
          </TabsContent>
        )}
        {canQuestionnaire && (
          <TabsContent value="questionnaire" className="mt-4">
            <GroupsCard employeeId={employeeId} canEdit={permissions.can('hr.employees.family', 'edit')} />
          </TabsContent>
        )}
        {canQuestionnaire && (
          <TabsContent value="trainings" className="mt-4">
            <TrainingsCard employeeId={employeeId} canEdit={permissions.can('hr.employees.family', 'edit')} />
          </TabsContent>
        )}
        {canMilitary && (
          <TabsContent value="military" className="mt-4">
            <MilitaryCard employeeId={employeeId} canEdit={permissions.can('hr.employees.military', 'edit')} />
          </TabsContent>
        )}
        <TabsContent value="history" className="mt-4">
          <HistoryList data={data} />
        </TabsContent>
        <TabsContent value="files" className="mt-4">
          <FilesPanel
            ownerType={PERSONNEL_FILE_OWNER}
            ownerId={employeeId}
            title={t('hr.personnelFile.filesTitle', 'Все файлы дела: версии, скачивание, удаление')}
            readOnly={!fileView.can_edit}
            preview
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}

export default PersonnelFileTab;
