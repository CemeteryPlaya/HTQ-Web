/**
 * «Обзор» раздела «Тендеры» — `GET /api/tender/v1/overview`
 * (`apps/tender/services/overview.py`). Блок приходит, только если у
 * пользователя есть право просмотра его узла; числа посчитаны на выборках
 * реестров, поэтому совпадают с `total` реестра по ссылке карточки.
 */
import api from '@/api/client';
import { apiPath } from '@/api/endpoints';

import type { TenderQueue } from '../tenders/api';

export interface OverviewRequests {
  total: number;
  by_status: Record<string, number>;
  can_create: boolean;
}

export interface OverviewTenders {
  total: number;
  by_status: Record<string, number>;
  queues: Record<TenderQueue, number>;
  can_create: boolean;
}

export interface TenderOverview {
  requests?: OverviewRequests;
  tenders?: OverviewTenders;
  /** Задачи согласования выбора поставщиков, которые ждут пользователя. */
  approvals?: { pending: number };
}

export const overviewKeys = { all: ['tender', 'overview'] as const };

export const overviewApi = {
  get: () => api.get<TenderOverview>(apiPath('tender', 'overview')).then((r) => r.data),
};

/** Ссылка на реестр заявок со статусом. */
export const requestsHref = (status?: string) =>
  (status ? `/tender/requests?status=${status}` : '/tender/requests');

/** Ссылка на реестр тендеров со статусом или очередью. */
export const tendersHref = (filter?: { status?: string; queue?: TenderQueue }) => {
  if (filter?.queue) return `/tender/tenders?queue=${filter.queue}`;
  if (filter?.status) return `/tender/tenders?status=${filter.status}`;
  return '/tender/tenders';
};
