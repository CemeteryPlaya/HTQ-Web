/** Черновик блока «Подбор сотрудника»: проверки до отправки и форма блока. */
import { describe, expect, it } from 'vitest';

import { emptyRecruitmentDraft, recruitmentPayload } from '../recruitmentDraft';

const t = (_key: string, fallback: string) => fallback;

describe('recruitmentPayload', () => {
  it('требует отдел, должность и число людей от 1 до 100', () => {
    const draft = emptyRecruitmentDraft();
    expect(recruitmentPayload(draft, t)).toBe('Выберите отдел');
    expect(recruitmentPayload({ ...draft, department_id: '3' }, t)).toBe('Выберите должность');
    for (const headcount of ['0', '101', '1.5', '']) {
      expect(recruitmentPayload({ ...draft, department_id: '3', position_id: '9', headcount }, t))
        .toBe('Сколько человек нужно: от 1 до 100');
    }
  });

  it('собирает блок для сервера', () => {
    expect(recruitmentPayload({
      department_id: '3', position_id: '9', headcount: '2', desired_start: '',
      requirements: '  Опыт от 3 лет  ', site_id: '',
    }, t)).toEqual({
      department_id: 3, position_id: 9, headcount: 2, desired_start: null,
      requirements: 'Опыт от 3 лет', site_id: null,
    });
  });

  it('объект (26.11): пусто — ЦО, выбранный — числом', () => {
    const draft = { ...emptyRecruitmentDraft(), department_id: '3', position_id: '9', site_id: '4' };
    expect(recruitmentPayload(draft, t)).toMatchObject({ site_id: 4 });
  });
});
