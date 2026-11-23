/**
 * Контакты поставщика в диалоге участника (ревью 22.11, M-19): добавить и
 * поправить контакт можно здесь же, по признакам узла `tender.prospects`;
 * отказ сервера по полю — под полем.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ContactsEditor } from './ContactsEditor';
import type { SupplierContact } from './api';

const post = vi.hoisted(() => vi.fn());
const patch = vi.hoisted(() => vi.fn());
vi.mock('@/api/client', () => ({ default: { get: vi.fn(), post, patch } }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const CONTACT: SupplierContact = {
  id: 'c1', counterparty_id: 'cp-1', email: 'sales@alfa.kz', name: 'Анна', phone: '',
  is_primary: true, is_active: true,
};

describe('ContactsEditor', () => {
  it('«Добавить контакт» — POST contacts с контрагентом, новый контакт передаётся наверх', async () => {
    const saved = { ...CONTACT, id: 'c2', email: 'tender@alfa.kz', is_primary: false };
    post.mockResolvedValue({ data: saved });
    const onChanged = vi.fn();
    render(<ContactsEditor counterpartyId="cp-1" contacts={[]} canCreate canEdit={false} onChanged={onChanged} />);

    await userEvent.click(screen.getByRole('button', { name: /Добавить контакт/ }));
    await userEvent.type(screen.getByLabelText('E-mail'), 'tender@alfa.kz');
    await userEvent.type(screen.getByLabelText('Контактное лицо'), 'Пётр');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить контакт' }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(saved));
    expect(post.mock.calls[0][0]).toContain('tender/v1/contacts');
    expect(post.mock.calls[0][1]).toEqual({
      email: 'tender@alfa.kz', name: 'Пётр', phone: '', is_primary: false, counterparty_id: 'cp-1',
    });
  });

  it('отказ по полю email — текст сервера под полем', async () => {
    post.mockRejectedValue({
      response: { status: 422, data: { detail: 'Такой адрес у этого контрагента уже есть.', code: 'E-VAL-01',
        fields: [{ field: 'email', message: 'такой адрес у этого контрагента уже есть' }] } },
    });
    render(<ContactsEditor counterpartyId="cp-1" contacts={[]} canCreate canEdit={false} onChanged={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: /Добавить контакт/ }));
    await userEvent.type(screen.getByLabelText('E-mail'), 'sales@alfa.kz');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить контакт' }));
    expect(await screen.findByText('такой адрес у этого контрагента уже есть')).toBeInTheDocument();
  });

  it('правка и «Скрыть» — PATCH contacts/<id>', async () => {
    patch.mockResolvedValue({ data: { ...CONTACT, is_active: false } });
    const onChanged = vi.fn();
    render(<ContactsEditor counterpartyId="cp-1" contacts={[CONTACT]} canCreate={false} canEdit onChanged={onChanged} />);

    await userEvent.click(screen.getByRole('button', { name: 'Скрыть' }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith(
      expect.stringContaining('tender/v1/contacts/c1'), { is_active: false },
    ));
    expect(screen.queryByRole('button', { name: /Добавить контакт/ })).toBeNull();
  });

  it('без признаков узла — ничего не рисует', () => {
    const { container } = render(
      <ContactsEditor counterpartyId="cp-1" contacts={[CONTACT]} canCreate={false} canEdit={false} onChanged={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
