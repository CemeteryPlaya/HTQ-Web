/** Адрес окна карточки (волна 1 доработок, п.2): календарь и «Мои задачи»
 * профиля открывают карточку поверх личной доски. */
import { describe, expect, it } from 'vitest';

import { cardUrl } from '../boardRoutes';

describe('cardUrl', () => {
  it('ведёт на личную доску с окном карточки', () => {
    expect(cardUrl(42)).toBe('/tasks/board?card=42');
  });
});
