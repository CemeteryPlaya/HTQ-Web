/**
 * Карточка человека (волна 1, п.10): `peopleApi.card` берёт одного человека
 * из `GET people?ids=`, ключ его запроса не лежит под ключом поиска людей.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api }));

import { cardKeys, peopleApi } from '../api';

const person = {
  id: 7, full_name: 'Иванов Иван', email: 'i@x.kz', username: 'ivanov',
  avatar_url: '/api/media/v1/files/11111111-2222-3333-4444-555555555555',
  position: 'Инженер', department: 'ИТ',
};

beforeEach(() => {
  api.get.mockReset();
});

describe('peopleApi.card', () => {
  it('card(7) спрашивает people с ids=7', async () => {
    api.get.mockResolvedValue({ data: [person] });
    await peopleApi.card(7);
    expect(api.get).toHaveBeenCalledTimes(1);
    const [url, config] = api.get.mock.calls[0];
    expect(String(url).endsWith('people')).toBe(true);
    expect(config).toEqual({ params: { ids: '7' } });
  });

  it('пустой ответ → null', async () => {
    api.get.mockResolvedValue({ data: [] });
    await expect(peopleApi.card(7)).resolves.toBeNull();
  });

  it('один человек → он', async () => {
    api.get.mockResolvedValue({ data: [person] });
    await expect(peopleApi.card(7)).resolves.toEqual(person);
  });

  it('ключ карточки человека не под ключом поиска', () => {
    expect(cardKeys.personCard(7)).toEqual(['tasks', 'person-card', 7]);
    expect(cardKeys.people('x')[1]).toBe('people');
    expect(cardKeys.personCard(7)[1]).not.toBe(cardKeys.people('x')[1]);
  });
});
