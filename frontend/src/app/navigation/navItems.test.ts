/**
 * Охраняет то, ради чего заведён единый список навигации: шапка и мобильная
 * нижняя панель больше не могут разойтись по составу разделов, а выросшее
 * число вкладок гарантированно уезжает в меню «Ещё», а не переполняет ряд.
 */
import { describe, expect, it } from 'vitest';

import {
  NAV_ITEMS,
  bottomNavItems,
  splitForHeader,
  visibleNavItems,
  type NavAbilities,
} from './navItems';

const FULL: NavAbilities = {
  isEditor: true, isHr: true, hasTasks: true, hasDepartment: true,
  hasMessenger: true, hasMail: true, hasBpp: true,
};
const PLAIN: NavAbilities = {
  isEditor: false, isHr: false, hasTasks: false, hasDepartment: false,
  hasMessenger: true, hasMail: true, hasBpp: false,
};
const NO_COMMS: NavAbilities = { ...PLAIN, hasMessenger: false, hasMail: false };

describe('navItems', () => {
  it('идентификаторы уникальны', () => {
    const ids = NAV_ITEMS.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('пути уникальны', () => {
    const hrefs = NAV_ITEMS.map((i) => i.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it('рядовой сотрудник видит общие разделы и не видит ролевые', () => {
    const ids = visibleNavItems(PLAIN).map((i) => i.id);
    expect(ids).toContain('calendar');
    expect(ids).toContain('messenger');
    expect(ids).toContain('email');
    expect(ids).toContain('contracts');
    expect(ids).toContain('signoff');
    expect(ids).not.toContain('employees');    // требует hr
    expect(ids).not.toContain('manage-news');  // требует editor
    expect(ids).not.toContain('tasks');        // требует tasks
    expect(ids).not.toContain('files');        // требует отдела
    expect(ids).not.toContain('bpp');          // требует bpp:read
  });

  it('«Закупки и оплаты» видны при bpp:read и ведут в раздел /bpp', () => {
    const bpp = visibleNavItems({ ...PLAIN, hasBpp: true }).find((i) => i.id === 'bpp');
    expect(bpp?.href).toBe('/bpp');
    expect(bpp?.labelFallback).toBe('Закупки и оплаты');
    // Раздел со своим левым меню — в мобильную нижнюю панель не просится.
    expect(bottomNavItems({ ...PLAIN, hasBpp: true }).map((i) => i.id)).not.toContain('bpp');
  });

  it('«Тендеры» видны только при tender:read и ведут в раздел /tender (T0.4)', () => {
    expect(visibleNavItems(PLAIN).map((i) => i.id)).not.toContain('tender');
    const tender = visibleNavItems({ ...PLAIN, hasTender: true }).find((i) => i.id === 'tender');
    expect(tender?.href).toBe('/tender');
    expect(tender?.labelKey).toBe('tender.nav.title');
    expect(tender?.labelFallback).toBe('Тендеры');
    // Раздел со своим левым меню — в мобильную нижнюю панель не просится.
    expect(bottomNavItems({ ...PLAIN, hasTender: true }).map((i) => i.id)).not.toContain('tender');
  });

  it('«Начисления» видны только при payroll:read и ведут на /payroll', () => {
    expect(visibleNavItems(FULL).map((i) => i.id)).not.toContain('payroll');
    const payroll = visibleNavItems({ ...PLAIN, hasPayroll: true }).find((i) => i.id === 'payroll');
    expect(payroll?.href).toBe('/payroll');
    expect(payroll?.labelKey).toBe('payroll.nav.title');
    expect(payroll?.labelFallback).toBe('Начисления');
  });

  it('«Договоры» заморожены и есть bpp:read — пункт уходит из шапки в «Закупки и оплаты» (A6.2)', () => {
    const ids = visibleNavItems({ ...PLAIN, hasBpp: true, contractsFrozen: true }).map((i) => i.id);
    expect(ids).not.toContain('contracts');
    expect(ids).toContain('bpp');
  });

  it('«Договоры» заморожены без bpp:read — в шапке остаётся «Архив договоров»', () => {
    const item = visibleNavItems({ ...PLAIN, contractsFrozen: true }).find((i) => i.id === 'contracts');
    expect(item?.href).toBe('/contracts');
    expect(item?.labelFallback).toBe('Архив договоров');
    expect(item?.labelKey).toBe('contracts.nav.archive');
  });

  it('не заморожены — «Договоры» как раньше', () => {
    const item = visibleNavItems({ ...PLAIN, hasBpp: true }).find((i) => i.id === 'contracts');
    expect(item?.labelFallback).toBe('Договоры');
  });

  it('без доступа к мессенджеру и почте их пунктов нет (иначе клик — 403)', () => {
    const ids = visibleNavItems(NO_COMMS).map((i) => i.id);
    expect(ids).not.toContain('messenger');
    expect(ids).not.toContain('email');
  });

  it('мобильная панель — подмножество разделов шапки (наборы не расходятся)', () => {
    for (const abilities of [FULL, PLAIN]) {
      const headerIds = new Set(visibleNavItems(abilities).map((i) => i.id));
      for (const item of bottomNavItems(abilities)) {
        expect(headerIds.has(item.id)).toBe(true);
      }
    }
  });

  it('при полном наборе прав лишние вкладки уезжают в «Ещё»', () => {
    const items = visibleNavItems(FULL);
    expect(items.length).toBeGreaterThan(5);

    const { primary, overflow } = splitForHeader(items, 4);
    expect(primary).toHaveLength(4);
    expect(overflow.length).toBeGreaterThan(0);
    // Ничего не потеряли и не продублировали.
    expect([...primary, ...overflow].map((i) => i.id)).toEqual(items.map((i) => i.id));
  });

  it('ради одного лишнего пункта меню не заводится', () => {
    const five = NAV_ITEMS.slice(0, 5);
    expect(splitForHeader(five, 4)).toEqual({ primary: five, overflow: [] });

    const six = NAV_ITEMS.slice(0, 6);
    expect(splitForHeader(six, 4).overflow).toHaveLength(2);
  });

  it('каждый раздел ведёт на абсолютный внутренний путь', () => {
    for (const item of NAV_ITEMS) {
      expect(item.href.startsWith('/')).toBe(true);
    }
  });
});
