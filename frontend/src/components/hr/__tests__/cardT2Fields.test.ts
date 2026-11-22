import { describe, expect, it } from 'vitest';

import {
  buildCardT2Payload,
  emptyT2Form,
  isT2SectionDirty,
  t2FormFromServer,
  validateT2Money,
} from '@/components/hr/cardT2Fields';

describe('emptyT2Form', () => {
  it('заводит все поля обеих секций пустыми строками', () => {
    // Секции «СРО и охрана труда» больше нет: колонки сняты hr/0016.
    const form = emptyT2Form();
    expect(Object.keys(form).sort()).toEqual(['financial', 'personal']);
    expect(form.financial).toEqual({ salary: '', bonus: '', bank_account: '' });
    expect(form.personal.id_doc_kind).toBe('');
  });
});

describe('t2FormFromServer', () => {
  it('подставляет пришедшие значения, null превращает в пустую строку', () => {
    const form = t2FormFromServer({
      financial: { salary: '450000.00', bonus: null, bank_account: 'KZ42' },
    });
    expect(form.financial.salary).toBe('450000.00');
    expect(form.financial.bonus).toBe('');
    expect(form.financial.bank_account).toBe('KZ42');
  });

  it('секция, которой нет в ответе (нет права view), остаётся пустой', () => {
    const form = t2FormFromServer({
      personal: {
        passport_data: null, inn: '900101300123', birth_date: null, birth_place: null,
        citizenship: null, gender: 'female',
      },
    });
    expect(form.financial.salary).toBe('');
    expect(form.personal.inn).toBe('900101300123');
    expect(form.personal.gender).toBe('female');
  });

  it('undefined даёт пустую форму', () => {
    expect(t2FormFromServer(undefined)).toEqual(emptyT2Form());
  });
});

describe('isT2SectionDirty', () => {
  it('false, когда ничего не трогали', () => {
    const initial = t2FormFromServer({ financial: { salary: '100', bonus: null, bank_account: null } });
    expect(isT2SectionDirty(structuredClone(initial), initial, 'financial')).toBe(false);
  });

  it('true при изменении любого поля секции', () => {
    const initial = emptyT2Form();
    const form = structuredClone(initial);
    form.personal.citizenship = 'KZ';
    expect(isT2SectionDirty(form, initial, 'personal')).toBe(true);
    expect(isT2SectionDirty(form, initial, 'financial')).toBe(false);
  });
});

describe('buildCardT2Payload', () => {
  it('отдаёт только изменённые секции из разрешённых', () => {
    const initial = emptyT2Form();
    const form = structuredClone(initial);
    form.financial.salary = '450000';

    const payload = buildCardT2Payload(form, initial, ['financial', 'personal']);

    expect(Object.keys(payload!).sort()).toEqual(['financial']);
  });

  it('не отдаёт секцию, которой нет в списке разрешённых, даже если она изменена', () => {
    const initial = emptyT2Form();
    const form = structuredClone(initial);
    form.financial.salary = '450000';

    expect(buildCardT2Payload(form, initial, ['personal'])).toBeUndefined();
  });

  it('выбор из списка уходит кодом, «не указано» — null', () => {
    const initial = emptyT2Form();
    const form = structuredClone(initial);
    form.personal.gender = 'male';

    const payload = buildCardT2Payload(form, initial, ['personal'])!;
    expect(payload.personal!.gender).toBe('male');
    expect(payload.personal!.marital_status).toBeNull();
  });

  it('пустое поле уходит null, а не пустой строкой', () => {
    const initial = emptyT2Form();
    const form = structuredClone(initial);
    form.financial.salary = '450000';

    const payload = buildCardT2Payload(form, initial, ['financial'])!;
    expect(payload.financial).toEqual({ salary: '450000', bonus: null, bank_account: null });
  });

  it('нормализует запятую в сумме к точке', () => {
    const initial = emptyT2Form();
    const form = structuredClone(initial);
    form.financial.bonus = '1000,50';

    expect(buildCardT2Payload(form, initial, ['financial'])!.financial!.bonus).toBe('1000.50');
  });

  it('undefined, когда не изменено ничего — запрос не должен нести card_t2', () => {
    const initial = t2FormFromServer({ financial: { salary: '1', bonus: null, bank_account: null } });
    expect(buildCardT2Payload(structuredClone(initial), initial, ['financial'])).toBeUndefined();
  });
});

describe('validateT2Money', () => {
  it('ловит нечисловую сумму и возвращает i18n-ключ (не готовое сообщение) под ключом вида section.field', () => {
    // Значение — КЛЮЧ hr.pages.employees.cardT2.badNumber, а не русский
    // текст: cardT2Fields.ts обязан оставаться чистым (без t()), перевод —
    // забота вызывающего. Тот же ключ использует CardT2SectionDialog — один
    // текст на обоих языках в обоих местах, а не осиротевший русский здесь.
    const form = emptyT2Form();
    form.financial.salary = 'много';
    expect(validateT2Money(form, ['financial'])).toEqual({
      'financial.salary': 'hr.pages.employees.cardT2.badNumber',
    });
  });

  it('пропускает пустое и валидное', () => {
    const form = emptyT2Form();
    form.financial.salary = '450000,50';
    expect(validateT2Money(form, ['financial'])).toEqual({});
  });

  it('не смотрит на секции вне списка разрешённых', () => {
    const form = emptyT2Form();
    form.financial.salary = 'много';
    expect(validateT2Money(form, ['personal'])).toEqual({});
  });
});
