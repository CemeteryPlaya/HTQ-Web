/** Подписи и цвета рекрутинга — одно место для страницы, диалогов и карточек задач. */
import type { TFunction } from 'i18next';

import type { CandidateSource, CandidateStatus, VacancyStatus } from '@/api/recruitment';

export const stageLabel = (t: TFunction, status: CandidateStatus | string) => {
  const map: Record<string, string> = {
    new: t('hr.recruitment.stage.new', 'Новые'),
    reviewed: t('hr.recruitment.stage.reviewed', 'Рассмотрены'),
    interview: t('hr.recruitment.stage.interview', 'Собеседование'),
    offer: t('hr.recruitment.stage.offer', 'Оффер'),
    hired: t('hr.recruitment.stage.hired', 'Приняты'),
    rejected: t('hr.recruitment.stage.rejected', 'Отказ'),
  };
  return map[status] ?? status;
};

/** Этап одного кандидата (в единственном числе) — для бейджей и журнала. */
export const candidateStatusLabel = (t: TFunction, status: CandidateStatus | string) => {
  const map: Record<string, string> = {
    new: t('hr.recruitment.status.new', 'Новый'),
    reviewed: t('hr.recruitment.status.reviewed', 'Рассмотрен'),
    interview: t('hr.recruitment.status.interview', 'Собеседование'),
    offer: t('hr.recruitment.status.offer', 'Оффер'),
    hired: t('hr.recruitment.status.hired', 'Принят'),
    rejected: t('hr.recruitment.status.rejected', 'Отказ'),
  };
  return map[status] ?? status;
};

export const STAGE_TONE: Record<CandidateStatus, string> = {
  new: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  reviewed: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  interview: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  offer: 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200',
  hired: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  rejected: 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200',
};

export const sourceLabel = (t: TFunction, source: CandidateSource | string) => {
  const map: Record<string, string> = {
    hh: 'hh.kz',
    referral: t('hr.recruitment.source.referral', 'Рекомендация'),
    site: t('hr.recruitment.source.site', 'Сайт компании'),
    social: t('hr.recruitment.source.social', 'Соцсети'),
    agency: t('hr.recruitment.source.agency', 'Кадровое агентство'),
    other: t('hr.recruitment.source.other', 'Другое'),
  };
  return map[source] ?? '';
};

export const vacancyStatusLabel = (t: TFunction, status: VacancyStatus, reason = '') => {
  if (status === 'open') return t('hr.recruitment.vacancyStatus.open', 'Открыта');
  if (status === 'on_hold') return t('hr.recruitment.vacancyStatus.onHold', 'Приостановлена');
  if (reason === 'filled') return t('hr.recruitment.vacancyStatus.filled', 'Укомплектована');
  if (reason === 'cancelled') return t('hr.recruitment.vacancyStatus.cancelled', 'Отменена');
  return t('hr.recruitment.vacancyStatus.closed', 'Закрыта');
};

export const VACANCY_TONE: Record<string, string> = {
  open: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  on_hold: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  closed: 'bg-muted text-muted-foreground',
};

/** «12.03.2030» / «12.03.2030, 10:30» — без библиотек, в поясе браузера. */
export const formatDate = (iso: string | null | undefined) =>
  iso ? new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString('ru-RU') : '—';

export const formatDateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('ru-RU', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }) : '—';
