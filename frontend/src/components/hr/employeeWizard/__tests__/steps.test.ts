/**
 * Чистые помощники мастера создания сотрудника (волна 3, спека §2.5 п.2–4,
 * §2.6 п.2–3; план, отступления 2 и 7): видимые шаги, проверка шага, ФИО для
 * тела и поиска, тело черновика, признак «приказ не создаётся», подпись
 * приказа и дата по Алматы.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { emptyT2Form } from '@/components/hr/cardT2Fields';
import type { HireCandidate } from '@/types/hr';

import {
  CANONICAL_STEPS, almatyDate, blankForm, createsNoHireOrder, creationNames, draftData,
  editableT2Sections, formFromDraft, hireOrderTitle, nearestVisibleStep, t2FromDraft,
  validateStep, visibleSteps, type Translate,
} from '../steps';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(HERE, '../../../../..');

function loadKeys(lng: string): Set<string> {
  const data = JSON.parse(fs.readFileSync(path.join(FRONTEND, 'public', 'locales', lng, 'translation.json'), 'utf-8'));
  const out = new Set<string>();
  const walk = (obj: Record<string, unknown>, prefix: string) => {
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) walk(v as Record<string, unknown>, `${prefix}${k}.`);
      else out.add(prefix + k);
    }
  };
  walk(data, '');
  return out;
}

const interpolate = (text: string, values?: Record<string, unknown>) =>
  text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values?.[name] ?? ''));

/** Поддельный `t`: каждое значение, прошедшее через него, начинается с ⟦ключ⟧. */
const marked: Translate = (key, defaultValue, values) => `⟦${key}⟧${interpolate(defaultValue, values)}`;
const plain: Translate = (_key, defaultValue, values) => interpolate(defaultValue, values);

const keysOf = (texts: string[]) => texts.map((s) => /^⟦([^⟧]+)⟧/.exec(s)?.[1]);

const allow = (denied: string[] = []) => ({
  can: (node: string, flag: 'view' | 'edit') => !denied.includes(`${node}:${flag}`),
});

const filled = () => ({
  ...blankForm(),
  last_name: 'Иванов', first_name: 'Иван', email: 'ivanov@htq.test',
  department: '1', position: '2', date_hired: '2026-12-01',
});

const candidate = (over: Partial<HireCandidate> = {}): HireCandidate => ({
  id: 1, candidate_name: 'Иванов Иван', effective_date: '2026-12-01', created_at: '2026-11-15T10:00:00+05:00',
  approval_state: 'draft', registration: null, position_id: 2, position_name: 'Инженер',
  department_id: 1, department_title: 'ИТ', can_link: true, ...over,
});

describe('видимые шаги', () => {
  it('видимые шаги по секциям: 7/6/5', () => {
    expect(CANONICAL_STEPS.map((s) => s.step)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(visibleSteps(['financial', 'personal'])).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(visibleSteps(['financial'])).toEqual([1, 2, 3, 4, 5, 7]);
    expect(visibleSteps(['personal'])).toEqual([1, 2, 3, 4, 6, 7]);
    expect(visibleSteps([])).toEqual([1, 2, 3, 4, 7]);
    // Ближайший предыдущий видимый.
    expect(nearestVisibleStep(6, [1, 2, 3, 4, 5, 7])).toBe(5);
    expect(nearestVisibleStep(6, [1, 2, 3, 4, 7])).toBe(4);
    expect(nearestVisibleStep(3, [1, 2, 3, 4, 7])).toBe(3);
  });

  it('editableT2Sections — то же условие, что форма', () => {
    expect(editableT2Sections(allow())).toEqual(['financial', 'personal']);
    expect(editableT2Sections(allow(['hr.employees.passport:view']))).toEqual(['financial']);
    expect(editableT2Sections(allow(['hr.employees.passport:edit']))).toEqual(['financial']);
    expect(editableT2Sections(allow(['hr.employees.salary:edit']))).toEqual(['personal']);
    expect(editableT2Sections(allow(['hr.employees.salary:view', 'hr.employees.passport:edit']))).toEqual([]);
  });
});

describe('validateStep', () => {
  it('validateStep: фамилия, имя, почта на шаге 2; отдел и должность на 3; дата приёма на 4; деньги на 5; 1, 6, 7 без ошибок', () => {
    const empty = blankForm();
    const t2 = emptyT2Form();
    expect(Object.keys(validateStep(2, empty, t2, null, plain)).sort()).toEqual(['email', 'first_name', 'last_name']);
    expect(validateStep(2, { ...empty, last_name: 'Иванов', first_name: 'Иван' }, t2, null, plain))
      .toEqual({ email: 'Укажите email' });
    expect(Object.keys(validateStep(2, { ...empty, email: 'a@b.kz' }, t2, null, plain)).sort())
      .toEqual(['first_name', 'last_name']);
    expect(validateStep(2, { ...empty, first_name: 'Иван', email: 'a@b.kz' }, t2, null, plain))
      .toEqual({ last_name: 'Укажите фамилию' });
    expect(validateStep(2, { ...empty, last_name: 'Иванов', email: 'a@b.kz' }, t2, null, plain))
      .toEqual({ first_name: 'Укажите имя' });
    expect(Object.keys(validateStep(3, empty, t2, null, plain)).sort()).toEqual(['department', 'position']);
    expect(Object.keys(validateStep(4, empty, t2, null, plain))).toEqual(['date_hired']);
    const bad = emptyT2Form();
    bad.financial.salary = '12abc';
    expect(Object.keys(validateStep(5, empty, bad, null, plain))).toEqual(['financial.salary']);
    expect(validateStep(5, empty, t2, null, plain)).toEqual({});
    for (const step of [1, 6, 7]) expect(validateStep(step, empty, bad, null, plain)).toEqual({});
    expect(validateStep(2, filled(), t2, null, plain)).toEqual({});
  });

  it('validateStep: каждый текст ошибки прошёл через t, ключи есть в ru и en', () => {
    const bad = emptyT2Form();
    bad.financial.salary = '12abc';
    const texts = [2, 3, 4, 5].flatMap((step) => Object.values(validateStep(step, blankForm(), bad, null, marked)));
    expect(texts.length).toBe(7);
    for (const text of texts) expect(text.startsWith('⟦')).toBe(true);
    const ru = loadKeys('ru');
    const en = loadKeys('en');
    for (const key of keysOf(texts)) {
      expect(key && ru.has(key), `ru: ${key}`).toBe(true);
      expect(key && en.has(key), `en: ${key}`).toBe(true);
    }
  });
});

describe('creationNames', () => {
  it('creationNames: обрезка, имя из учётки, отчество только из формы', () => {
    const user = { first_name: 'Пётр', last_name: 'Петров', patronymic: 'Петрович' };
    expect(creationNames({ ...blankForm(), last_name: ' Иванов ', first_name: ' Иван ', middle_name: ' Иванович ' }, null))
      .toEqual({ last_name: 'Иванов', first_name: 'Иван', middle_name: 'Иванович' });
    expect(creationNames({ ...blankForm(), last_name: 'Иванов' }, user))
      .toEqual({ last_name: 'Иванов', first_name: 'Пётр', middle_name: '' });
    expect(creationNames(blankForm(), { first_name: ' Пётр ', last_name: ' Петров ' }))
      .toEqual({ last_name: 'Петров', first_name: 'Пётр', middle_name: '' });
    // Имя из учётки засчитывается на шаге 2.
    expect(validateStep(2, { ...blankForm(), last_name: 'Иванов', email: 'a@b.kz' }, emptyT2Form(), user, plain)).toEqual({});
  });
});

describe('тело черновика', () => {
  it('только белый список и редактируемые секции, пустое — null; обратно — та же форма', () => {
    const form = { ...filled(), date_dismissed: '2027-01-01', user: 'none', notes: '' };
    const t2 = emptyT2Form();
    t2.financial.salary = '600000';
    t2.personal.inn = '900101300123';
    const data = draftData(form, t2, ['financial']);
    expect(Object.keys(data.form).sort()).toEqual([
      'avatar_url', 'date_hired', 'department', 'email', 'first_name', 'last_name', 'middle_name',
      'notes', 'personnel_number', 'phone', 'position', 'status', 'user',
    ]);
    expect(data.form).toMatchObject({ user: null, notes: null, middle_name: null, last_name: 'Иванов', department: '1' });
    expect(data.form).not.toHaveProperty('date_dismissed');
    expect(data.card_t2).toEqual({ financial: { salary: '600000', bonus: null, bank_account: null } });
    expect(draftData(form, t2, []).card_t2).toBeUndefined();

    const back = formFromDraft(data);
    expect(back).toMatchObject({ user: 'none', notes: '', last_name: 'Иванов', department: '1', status: 'active' });
    expect(t2FromDraft(data).financial.salary).toBe('600000');
    expect(t2FromDraft(data).personal.inn).toBe('');
  });
});

describe('приказ о приёме', () => {
  it('createsNoHireOrder: true для dismissed и terminated; false для active, inactive, on_leave, неизвестного', () => {
    expect(createsNoHireOrder('dismissed')).toBe(true);
    expect(createsNoHireOrder('terminated')).toBe(true);
    for (const status of ['active', 'inactive', 'on_leave', 'что-то']) expect(createsNoHireOrder(status)).toBe(false);
  });

  it('hireOrderTitle: «Приказ № 12-к от 20.11.2026» и «Приказ без номера от 15.11.2026», без двух «от»', () => {
    const numbered = hireOrderTitle(candidate({ registration: { label: '№ 12-к от 20.11.2026' } }), plain);
    const unnumbered = hireOrderTitle(candidate(), plain);
    expect(numbered).toBe('Приказ № 12-к от 20.11.2026');
    expect(unnumbered).toBe('Приказ без номера от 15.11.2026');
    for (const title of [numbered, unnumbered]) expect(title).not.toMatch(/ от .* от /);

    const viaT = [
      hireOrderTitle(candidate({ registration: { label: '№ 12-к от 20.11.2026' } }), marked),
      hireOrderTitle(candidate(), marked),
    ];
    for (const title of viaT) expect(title.startsWith('⟦hr.pages.employees.wizard.orderTitle.')).toBe(true);
    const ru = loadKeys('ru');
    const en = loadKeys('en');
    for (const key of keysOf(viaT)) {
      expect(key && ru.has(key), `ru: ${key}`).toBe(true);
      expect(key && en.has(key), `en: ${key}`).toBe(true);
    }
  });

  it('almatyDate: календарная дата в Asia/Almaty, а не в зоне браузера', () => {
    expect(almatyDate('2026-11-14T18:59:00Z')).toBe('14.11.2026');
    expect(almatyDate('2026-11-14T19:00:00Z')).toBe('15.11.2026');
    expect(almatyDate('2026-11-15T10:00:00+05:00')).toBe('15.11.2026');
  });
});
