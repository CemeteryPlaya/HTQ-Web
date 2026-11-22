/**
 * «Начисления» — `/api/payroll/v1` (`backend/apps/payroll`): кадровые
 * документы с деньгами (премии, командировки), переданные кадрами в
 * бухгалтерию. Бухгалтер отмечает «начислено», снимает отметку с
 * комментарием и вносит авансовый отчёт по командировке.
 *
 * Позиция несёт снимок документа на день передачи: сотрудник, заголовок,
 * регистрационный номер, сумма. Деньги — строкой (Decimal с бэкенда).
 */
import api from '@/api/client';
import { API_ENDPOINTS } from '@/api/endpoints';
import { saveBlob } from '@/lib/download';

const PAYROLL = `${API_ENDPOINTS.payroll}/`;

export type PayrollStatus = 'handed' | 'accrued';
export type PayrollPurpose = 'bonus' | 'trip_advance' | 'training_reimbursement' | 'training_refund';

export interface PayrollItem {
  id: number;
  source_app: string;
  source_doc: string;
  source_id: number;
  /** Экран документа у кадров — бухгалтеру он может быть закрыт. */
  source_url: string;
  purpose: PayrollPurpose;
  purpose_label: string;
  direction: 'accrual' | 'deduction';
  direction_label: string;
  employee_id: number | null;
  employee_name: string;
  personnel_number: string | null;
  department_id: number | null;
  department_name: string;
  title: string;
  reg_number: string;
  /** `null` — сумму считает бухгалтерия. */
  amount: string | null;
  /** Первое число месяца начисления. */
  month: string;
  month_label: string;
  status: PayrollStatus;
  comment: string;
  handed_over_at: string | null;
  handed_over_by: number | null;
  handed_over_by_name: string;
  accrued_at: string | null;
  accrued_by: number | null;
  accrued_by_name: string;
  actual_amount: string | null;
  report_date: string | null;
  /** Авансовый отчёт вносится только по командировке. */
  settlable: boolean;
}

export interface PayrollEvent {
  id: number;
  kind: 'handed_over' | 'withdrawn' | 'accrued' | 'unaccrued' | 'settled';
  kind_label: string;
  at: string;
  actor_id: number | null;
  actor_name: string;
  comment: string;
  data: Record<string, unknown>;
}

export interface PayrollItemDetail extends PayrollItem {
  events: PayrollEvent[];
  can_edit: boolean;
}

export interface PayrollTotals {
  count: number;
  accruals: string;
  deductions: string;
  without_amount: number;
  actual: string | null;
}

export interface PayrollMonth {
  month: string;
  label: string;
  handed: number;
  accrued: number;
  handed_amount: string;
  accrued_amount: string;
}

export interface PayrollList {
  items: PayrollItem[];
  total: number;
  truncated: boolean;
  totals: PayrollTotals;
  months: PayrollMonth[];
  can_edit: boolean;
}

export interface PayrollFilters {
  /** `handed` — ждут начисления (по умолчанию), `accrued`, `all`. */
  status?: PayrollStatus | 'all';
  /** `ГГГГ-ММ`. */
  month?: string;
  purpose?: PayrollPurpose;
  q?: string;
}

export const PAYROLL_KEY = ['payroll'] as const;
export const payrollListKey = (filters: PayrollFilters) => ['payroll', 'list', filters] as const;
export const payrollItemKey = (id: number) => ['payroll', 'item', id] as const;

function params(filters: PayrollFilters): Record<string, string> {
  return Object.fromEntries(Object.entries(filters)
    .filter(([, value]) => value !== undefined && value !== '')) as Record<string, string>;
}

export const fetchPayrollItems = async (filters: PayrollFilters = {}): Promise<PayrollList> =>
  (await api.get<PayrollList>(`${PAYROLL}items`, { params: params(filters) })).data;

export const fetchPayrollItem = async (id: number): Promise<PayrollItemDetail> =>
  (await api.get<PayrollItemDetail>(`${PAYROLL}items/${id}`)).data;

export const accruePayrollItems = async (ids: number[]): Promise<{ items: PayrollItem[] }> =>
  (await api.post<{ items: PayrollItem[] }>(`${PAYROLL}items/accrue`, { ids })).data;

export const unaccruePayrollItem = async (id: number, comment: string): Promise<PayrollItemDetail> =>
  (await api.post<PayrollItemDetail>(`${PAYROLL}items/${id}/unaccrue`, { comment })).data;

export const settlePayrollItem = async (
  id: number, body: { actual_amount: string; report_date: string },
): Promise<PayrollItemDetail> =>
  (await api.post<PayrollItemDetail>(`${PAYROLL}items/${id}/settle`, body)).data;

/** Реестр в xlsx по тому же отбору — со строкой итогов. */
export async function downloadPayrollItems(filters: PayrollFilters, fileName: string): Promise<void> {
  const res = await api.get(`${PAYROLL}items.xlsx`, { params: params(filters), responseType: 'blob' });
  saveBlob(res.data as Blob, fileName);
}
