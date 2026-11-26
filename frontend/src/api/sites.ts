/**
 * Модуль «Объекты» (25.11): объекты, где работают люди вне центрального
 * офиса, — `/api/hr/v1/sites` (`backend/apps/hr/services/sites_registry.py`).
 * Справочник объектов один на компанию (по нему же планируют задачи), люди и
 * численность — из кадров, в области кадровика. Права — узел `hr.sites`.
 */
import api from '@/api/client';
import { API_ENDPOINTS } from '@/api/endpoints';
import type { EmployeeAbsence } from '@/types/hr';

const HR = `${API_ENDPOINTS.hr}/`;

export type SiteStatus = 'active' | 'suspended' | 'closed';

/** «Проект», которому принадлежит объект (26.11). `ref` — id «Проекта»
 *  модуля БЗО (`null` — доска задач без «Проекта», наследие). */
export interface SiteProject {
  ref: string | null;
  board_id: number;
  code: string | null;
  name: string;
  /** «П-015 ЖК Нурлы Жол». */
  label: string;
}

export interface SiteCard {
  id: number;
  name: string;
  code: string | null;
  region: string | null;
  address: string | null;
  description: string;
  status: SiteStatus;
  /** Действующие сотрудники объекта в области вызывающего. */
  headcount: number;
  /** Сейчас на объекте в командировке (из ЦО и с других объектов); `null` —
   *  вызывающий не видит отсутствий. */
  on_trip?: number | null;
  /** «Проекты» объекта (26.11). */
  projects?: SiteProject[];
}

export interface SiteFlags {
  can_create: boolean;
  can_edit: boolean;
  /** Заводит командировки — кнопка «Отправить в командировку». */
  can_send_trip?: boolean;
}

export interface SitesOverview extends SiteFlags {
  /** `false` — модуль «Задачи» у компании выключен, объектов нет. */
  available: boolean;
  items: SiteCard[];
  /** ЦО — без объекта, `sites` — на объектах, `on_trips` — в командировках
   *  на объектах сейчас (`null` — не видно). */
  totals: { office: number; sites: number; total: number; on_trips?: number | null };
}

/** Командировка на объект: идёт, утверждена на будущее или на согласовании. */
export interface SiteTrip {
  id: number;
  url: string;
  employee_id: number;
  full_name: string;
  position_title: string | null;
  department_name: string | null;
  /** Откуда едет: объект, где человек работает (`null` — ЦО). */
  home_site_id: number | null;
  home_site_name: string | null;
  /** Коды «Проектов» объекта, откуда и куда (26.11): «П-012 → П-015». */
  home_projects?: string[];
  to_projects?: string[];
  /** Куда: объект компании (`null` — не на объект) и подпись места. */
  to_site_id: number | null;
  destination: string;
  date_from: string;
  date_to: string;
  days: number;
  purpose: string;
  state: 'now' | 'planned' | 'pending';
}

export interface SiteEmployee {
  id: number;
  first_name: string;
  last_name: string;
  middle_name: string | null;
  email: string;
  phone: string | null;
  status: string;
  position: { id: number; title: string } | null;
  department: { id: number; name: string } | null;
  absence?: EmployeeAbsence | null;
}

export interface SiteDetail extends SiteCard, SiteFlags {
  employees: SiteEmployee[];
  /** Командировки с проекта на проект: кто приехал на объект и кто из его
   *  людей уехал; `null` — вызывающий не видит отсутствий. */
  trips?: SiteTrip[] | null;
  outgoing?: SiteTrip[] | null;
}

export type SiteBody = Partial<Pick<SiteCard, 'name' | 'code' | 'region' | 'address' | 'description' | 'status'>> & {
  /** Набор «Проектов» целиком (id «Проектов» модуля БЗО). */
  project_refs?: string[];
};

/** «Проекты» для выбора в форме объекта. */
export interface SiteProjectOptions {
  available: boolean;
  reason: string | null;
  items: { ref: string; code: string; name: string; status: string }[];
}

export const SITES_KEY = ['hr-sites'] as const;
export const siteKey = (id: number) => ['hr-sites', id] as const;

export const fetchSites = async (): Promise<SitesOverview> =>
  (await api.get<SitesOverview>(`${HR}sites`, { keepEnvelope: true })).data;

export const fetchSite = async (id: number): Promise<SiteDetail> =>
  (await api.get<SiteDetail>(`${HR}sites/${id}`, { keepEnvelope: true })).data;

export const createSite = async (body: SiteBody): Promise<SiteCard> =>
  (await api.post<SiteCard>(`${HR}sites`, body)).data;

export const patchSite = async (id: number, body: SiteBody): Promise<SiteCard> =>
  (await api.patch<SiteCard>(`${HR}sites/${id}`, body)).data;

export const SITE_PROJECT_OPTIONS_KEY = ['hr-sites', 'project-options'] as const;

export const fetchSiteProjectOptions = async (): Promise<SiteProjectOptions> =>
  (await api.get<SiteProjectOptions>(`${HR}sites/project-options`, { keepEnvelope: true })).data;

/** Объекты «Проекта» и численность (карточка «Проекта», 26.11). */
export interface ProjectSites {
  available: boolean;
  items: { id: number; name: string; region: string | null; status: SiteStatus;
    is_primary: boolean; headcount: number | null }[];
}

export const projectSitesKey = (projectId: string) => ['project', projectId, 'sites'] as const;

export const fetchProjectSites = async (projectId: string): Promise<ProjectSites> =>
  (await api.get<ProjectSites>(`${API_ENDPOINTS.project}/projects/${projectId}/sites`,
    { keepEnvelope: true })).data;
