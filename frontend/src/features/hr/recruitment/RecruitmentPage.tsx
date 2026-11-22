/**
 * «Рекрутинг» (/hr/recruitment, рекрутинг от задачи 22.11).
 *
 * Вакансии рождаются из задач «Подбор сотрудника», которые ставят
 * руководители; здесь рекрутер видит реестр вакансий и кандидатов. Кнопка
 * «Заявка на подбор» открывает то же окно «Создать задачу» с выбранным
 * типом. Права — узел `hr.recruitment`: смотрит junior, ведут middle и
 * senior, удаляет анкеты и задаёт настройки lead.
 */
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Plus, Search, Settings2 } from 'lucide-react';

import {
  CANDIDATE_STAGES, fetchCandidates, fetchVacancies, recruitmentKeys, type VacancyFilter,
} from '@/api/recruitment';
import HRLayout from '@/components/hr/HRLayout';
import { CreateTaskModal } from '@/components/tasks/CreateTaskModal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { usePermissions } from '@/hooks/usePermissions';
import { cn } from '@/lib/utils';

import { CandidateDialog } from './CandidateDialog';
import {
  STAGE_TONE, VACANCY_TONE, candidateStatusLabel, formatDate, sourceLabel, vacancyStatusLabel,
} from './labels';
import { RecruitmentSettingsDialog } from './VacancyDialogs';

function useDebounced(value: string, ms = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

function SearchBox({ value, onChange, placeholder }: {
  value: string; onChange: (v: string) => void; placeholder: string;
}) {
  return (
    <div className="relative flex-1">
      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input className="pl-9" value={value} onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder} aria-label={placeholder} />
    </div>
  );
}

const VACANCY_FILTERS: { value: VacancyFilter; key: string; fallback: string }[] = [
  { value: 'active', key: 'hr.recruitment.filter.active', fallback: 'В работе' },
  { value: 'closed', key: 'hr.recruitment.filter.closed', fallback: 'Закрытые' },
  { value: 'all', key: 'hr.recruitment.filter.all', fallback: 'Все' },
];

export function VacanciesTab() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [status, setStatus] = useState<VacancyFilter>('active');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const list = useQuery({
    queryKey: recruitmentKeys.vacancies({ status, q }),
    queryFn: () => fetchVacancies({ status, q }),
    placeholderData: keepPreviousData,
  });
  const data = list.data;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <ToggleGroup type="single" value={status} className="flex-wrap justify-start"
          onValueChange={(v) => { if (v) setStatus(v as VacancyFilter); }}
          aria-label={t('hr.recruitment.filter.label', 'Вакансии')}>
          {VACANCY_FILTERS.map((f) => (
            <ToggleGroupItem key={f.value} value={f.value} size="sm" className="gap-1.5">
              {t(f.key, f.fallback)}
              <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">
                {data?.counts?.[f.value as 'active' | 'closed' | 'all'] ?? 0}
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <SearchBox value={search} onChange={setSearch}
          placeholder={t('hr.recruitment.searchVacancies', 'Поиск по вакансии или должности')} />
      </div>

      <div className="overflow-x-auto rounded-2xl border bg-card">
        {list.isLoading && <Skeleton className="m-4 h-24" />}
        {list.isError && (
          <p className="p-6 text-center text-sm text-destructive">
            {t('hr.recruitment.loadError', 'Не удалось загрузить вакансии')}
          </p>
        )}
        {data && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('hr.recruitment.col.vacancy', 'Вакансия')}</TableHead>
                <TableHead className="whitespace-nowrap">{t('hr.recruitment.col.hired', 'Принято')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('hr.recruitment.col.candidates', 'Кандидаты')}</TableHead>
                <TableHead className="hidden lg:table-cell">{t('hr.recruitment.col.people', 'Заказчик / рекрутер')}</TableHead>
                <TableHead className="hidden sm:table-cell whitespace-nowrap">{t('hr.recruitment.col.start', 'Выход к')}</TableHead>
                <TableHead>{t('hr.recruitment.col.status', 'Статус')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                    {status === 'active'
                      ? t('hr.recruitment.emptyActive', 'Открытых вакансий нет. Вакансия появляется, когда руководитель ставит задачу «Подбор сотрудника».')
                      : t('hr.recruitment.empty', 'Вакансий нет.')}
                  </TableCell>
                </TableRow>
              )}
              {data.items.map((v) => (
                <TableRow key={v.id} className="cursor-pointer"
                  onClick={() => navigate(`/hr/recruitment/vacancies/${v.id}`)}>
                  <TableCell>
                    <div className="font-medium">{v.title}</div>
                    <div className="text-xs text-muted-foreground">{v.department_name}</div>
                  </TableCell>
                  <TableCell className="tabular-nums whitespace-nowrap">{v.hired} / {v.headcount}</TableCell>
                  <TableCell className="hidden md:table-cell">
                    <div className="flex flex-wrap gap-1">
                      {CANDIDATE_STAGES.filter((s) => v.stages[s] > 0).map((s) => (
                        <span key={s} className={cn('rounded px-1.5 py-0.5 text-[11px]', STAGE_TONE[s])}>
                          {candidateStatusLabel(t, s)} {v.stages[s]}
                        </span>
                      ))}
                      {v.candidates === 0 && <span className="text-xs text-muted-foreground">—</span>}
                    </div>
                  </TableCell>
                  <TableCell className="hidden lg:table-cell text-sm">
                    <div>{v.requested_by_name ?? '—'}</div>
                    <div className="text-xs text-muted-foreground">
                      {v.recruiter_name ?? t('hr.recruitment.noRecruiter', 'рекрутер не назначен')}
                    </div>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell whitespace-nowrap">{formatDate(v.desired_start)}</TableCell>
                  <TableCell>
                    <span className={cn('whitespace-nowrap rounded-full px-2 py-0.5 text-xs', VACANCY_TONE[v.status])}>
                      {vacancyStatusLabel(t, v.status, v.close_reason)}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      {data?.truncated && (
        <p className="text-xs text-muted-foreground">
          {t('hr.recruitment.truncated', 'Показаны первые 500 — уточните поиск.')}
        </p>
      )}
    </div>
  );
}

const ALL = '__all__';

export function CandidatesTab({ onOpen }: { onOpen: (id: number) => void }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState('active');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const list = useQuery({
    queryKey: recruitmentKeys.candidates({ status, q }),
    queryFn: () => fetchCandidates({ status: status === ALL ? undefined : status, q }),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="sm:w-56" aria-label={t('hr.recruitment.stageFilter', 'Этап')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="active">{t('hr.recruitment.filter.inPipeline', 'В воронке')}</SelectItem>
            {CANDIDATE_STAGES.map((stage) => (
              <SelectItem key={stage} value={stage}>{candidateStatusLabel(t, stage)}</SelectItem>
            ))}
            <SelectItem value={ALL}>{t('hr.recruitment.filter.all', 'Все')}</SelectItem>
          </SelectContent>
        </Select>
        <SearchBox value={search} onChange={setSearch}
          placeholder={t('hr.recruitment.searchCandidates', 'Поиск по ФИО, телефону или почте')} />
      </div>
      <div className="overflow-x-auto rounded-2xl border bg-card">
        {list.isLoading && <Skeleton className="m-4 h-24" />}
        {list.data && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('hr.recruitment.col.candidate', 'Кандидат')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('hr.recruitment.col.vacancy', 'Вакансия')}</TableHead>
                <TableHead>{t('hr.recruitment.col.stage', 'Этап')}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('hr.recruitment.col.phone', 'Телефон')}</TableHead>
                <TableHead className="hidden lg:table-cell">{t('hr.recruitment.col.source', 'Источник')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.items.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                    {t('hr.recruitment.noCandidates', 'Кандидатов в этом отборе нет.')}
                  </TableCell>
                </TableRow>
              )}
              {list.data.items.map((c) => (
                <TableRow key={c.id} className="cursor-pointer" onClick={() => onOpen(c.id)}>
                  <TableCell>
                    <div className="font-medium">{c.full_name}</div>
                    <div className="text-xs text-muted-foreground md:hidden">{c.vacancy_title}</div>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">{c.vacancy_title}</TableCell>
                  <TableCell>
                    <span className={cn('whitespace-nowrap rounded-full px-2 py-0.5 text-xs', STAGE_TONE[c.status])}>
                      {candidateStatusLabel(t, c.status)}
                    </span>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell whitespace-nowrap">{c.phone || '—'}</TableCell>
                  <TableCell className="hidden lg:table-cell">{sourceLabel(t, c.source) || '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </div>
  );
}

export default function RecruitmentPage() {
  const { t } = useTranslation();
  const permissions = usePermissions();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'candidates' ? 'candidates' : 'vacancies';
  const candidateParam = Number(params.get('candidate')) || null;
  const [requestOpen, setRequestOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const canSettings = permissions.can('hr.recruitment', 'delete');

  const setTab = (next: string) => {
    const copy = new URLSearchParams(params);
    if (next === 'candidates') copy.set('tab', 'candidates'); else copy.delete('tab');
    setParams(copy, { replace: true });
  };
  const openCandidate = (id: number | null) => {
    const copy = new URLSearchParams(params);
    if (id) copy.set('candidate', String(id)); else copy.delete('candidate');
    setParams(copy, { replace: true });
  };

  return (
    <HRLayout
      title={t('hr.recruitment.title', 'Рекрутинг')}
      subtitle={t('hr.recruitment.subtitle', 'Заявки на подбор приходят задачами «Подбор сотрудника» от руководителей. Собеседования и выход принятых система ставит задачами сама.')}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <nav className="flex gap-1 rounded-2xl border bg-card p-1.5" aria-label={t('hr.recruitment.tabs', 'Разделы рекрутинга')}>
          {(['vacancies', 'candidates'] as const).map((key) => (
            <button key={key} type="button" onClick={() => setTab(key)}
              aria-current={tab === key ? 'page' : undefined}
              className={cn('rounded-xl px-3 py-1.5 text-sm transition-colors',
                tab === key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}>
              {key === 'vacancies'
                ? t('hr.recruitment.tab.vacancies', 'Вакансии')
                : t('hr.recruitment.tab.candidates', 'Кандидаты')}
            </button>
          ))}
        </nav>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          {canSettings && (
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setSettingsOpen(true)}>
              <Settings2 className="h-4 w-4" />{t('hr.recruitment.settings.button', 'Настройки')}
            </Button>
          )}
          <Button size="sm" className="gap-1.5" onClick={() => setRequestOpen(true)}>
            <Plus className="h-4 w-4" />{t('hr.recruitment.newRequest', 'Заявка на подбор')}
          </Button>
        </div>
      </div>

      {tab === 'vacancies' ? <VacanciesTab /> : <CandidatesTab onOpen={openCandidate} />}

      <CandidateDialog open={candidateParam != null} candidateId={candidateParam}
        onOpenChange={(open) => { if (!open) openCandidate(null); }} />
      <CreateTaskModal open={requestOpen} onOpenChange={setRequestOpen} defaultType="recruitment" />
      {canSettings && <RecruitmentSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />}
    </HRLayout>
  );
}
