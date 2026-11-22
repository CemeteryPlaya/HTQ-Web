/** Форматы экрана «Начислений»: деньги приходят строкой (Decimal с бэкенда). */
import { fromIsoDate } from '@/components/ui/date-input';

export const money = (value: string | null | undefined): string =>
  value == null || value === '' ? '' : `${Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₸`;

/** Дата и время события («21.11.2026 19:43») — в поясе браузера. */
export const moment = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return iso;
  return `${value.toLocaleDateString('ru-RU')} ${value.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
};

/** День события без времени. */
export const day = (iso: string | null | undefined): string => {
  if (!iso) return '';
  return iso.length === 10 ? fromIsoDate(iso) : new Date(iso).toLocaleDateString('ru-RU');
};
