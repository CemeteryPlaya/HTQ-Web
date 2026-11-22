/**
 * Анкета Т-2 (группы `card/groups`): сохраняется одним PUT всех списков,
 * пустая строка не уходит, годы — числами, даты — ISO или null, а ключи,
 * которых форма не знает (старое `degree`), сохраняются как были.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GroupsCard } from '@/features/hr/personnelFile/GroupsCard';
import { renderWithProviders } from '@/test/renderWithProviders';

const api = vi.hoisted(() => ({ fetch: vi.fn(), put: vi.fn() }));
vi.mock('@/api/personnelFile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/personnelFile')>()),
  fetchCardGroups: api.fetch,
  putCardGroups: api.put,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const GROUPS = {
  education: [{ institution: 'ЕНУ', degree: 'бакалавр', year_from: 2010, year_to: 2014 }],
  experience: [],
  relatives: [],
};

describe('GroupsCard', () => {
  beforeEach(() => {
    api.fetch.mockReset().mockResolvedValue(GROUPS);
    api.put.mockReset().mockResolvedValue(GROUPS);
  });

  it('сохраняет все списки одним PUT, пустые строки отбрасывает', async () => {
    renderWithProviders(<GroupsCard employeeId={7} canEdit />);
    expect(await screen.findByDisplayValue('ЕНУ')).toBeInTheDocument();

    // Новая строка семьи: степень родства; ещё одна — пустая, она не уйдёт.
    const addButtons = screen.getAllByRole('button', { name: 'Добавить' });
    await userEvent.click(addButtons[2]!); // «Состав семьи»
    await userEvent.click(addButtons[2]!);
    await userEvent.type(screen.getByLabelText('Состав семьи: Степень родства 1'), 'супруга');

    await userEvent.click(screen.getByRole('button', { name: 'Сохранить анкету' }));

    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    const [id, body] = api.put.mock.calls[0]!;
    expect(id).toBe(7);
    expect(body.relatives).toEqual([{ relation: 'супруга', full_name: '', birth_date: null, note: '' }]);
    // Обучение — своя карточка (этап C): анкета его не шлёт.
    expect(body).not.toHaveProperty('trainings');
    // Годы — числами, неизвестный форме ключ — как был.
    expect(body.education[0]).toMatchObject({ institution: 'ЕНУ', degree: 'бакалавр', year_from: 2010 });
  });

  it('без права правки — только просмотр', async () => {
    renderWithProviders(<GroupsCard employeeId={7} canEdit={false} />);
    expect(await screen.findByText('ЕНУ')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сохранить анкету' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Добавить' })).not.toBeInTheDocument();
  });
});
