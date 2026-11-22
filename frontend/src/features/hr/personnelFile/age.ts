/**
 * Полных лет на дату — для подсказки рядом с датой рождения в анкете личного
 * дела, пока данные ещё не сохранены; итог подбора считает сервер
 * (`backend/apps/hr/personnel_file/profile.py::age_on`, то же правило).
 *
 * Даты — ISO `ГГГГ-ММ-ДД`; дата рождения позже второй даты — `null`.
 */
export function ageOn(birthIso: string, onIso: string): number | null {
  const birth = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthIso);
  const on = /^(\d{4})-(\d{2})-(\d{2})$/.exec(onIso);
  if (!birth || !on || birthIso > onIso) return null;
  const [by, bm, bd] = birth.slice(1).map(Number);
  const [oy, om, od] = on.slice(1).map(Number);
  return oy - by - ((om < bm || (om === bm && od < bd)) ? 1 : 0);
}

export function todayIso(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
