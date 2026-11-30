/**
 * Окно «Поделиться» (спека волны 2, §2.6 п.2, AC-1…AC-7).
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ShareFileDialog, { shareLinkUrl } from '@/pages/departmentFiles/ShareFileDialog';
import { renderWithProviders } from '@/test/renderWithProviders';
import type { FileShare } from '@/types/fileManager';

const api = vi.hoisted(() => ({
  listFileShares: vi.fn(),
  shareFileWithUsers: vi.fn(),
  createFileShareLink: vi.fn(),
  revokeFileShare: vi.fn(),
  searchShareRecipients: vi.fn(),
}));
vi.mock('@/api/fileManager', () => api);

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast, dismiss: vi.fn(), toasts: [] }) }));

const IVANOV = { user_id: 31, name: 'Иванов Иван', email: 'ivanov@htq.kz' };
const IVLEVA = { user_id: 32, name: 'Ивлева Анна', email: 'ivleva@htq.kz' };

function share(over: Partial<FileShare> = {}): FileShare {
  return {
    id: 501,
    kind: 'user',
    audience: null,
    user_id: 31,
    user_name: 'Иванов Иван',
    created_by_name: 'Руслан Амиров',
    created_at: '2026-11-30T09:00:00Z',
    expires_at: '2026-12-07T09:00:00Z',
    download_count: 2,
    can_revoke: true,
    ...over,
  };
}

function Harness() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>открыть снова</button>
      <ShareFileDialog fileId={12} fileName="отчёт.pdf" open={open} onOpenChange={setOpen} />
    </>
  );
}

function renderDialog() {
  return renderWithProviders(<Harness />);
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
  api.listFileShares.mockResolvedValue([]);
  api.searchShareRecipients.mockResolvedValue([IVANOV, IVLEVA]);
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});

describe('ShareFileDialog — сотрудникам', () => {
  it('поиск от 2 символов с задержкой 300 мс', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderDialog();
    const search = await screen.findByRole('searchbox', { name: 'Найти сотрудника' });

    await user.type(search, 'и');
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(api.searchShareRecipients).not.toHaveBeenCalled();

    await user.type(search, 'в');
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(api.searchShareRecipients).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    await waitFor(() => expect(api.searchShareRecipients).toHaveBeenCalledWith('ив'));
    expect(api.searchShareRecipients).toHaveBeenCalledTimes(1);
  });

  it('выдача двум на 30 дней, по умолчанию 7, 403 — тост, выбор цел', async () => {
    const user = userEvent.setup();
    api.shareFileWithUsers.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 403, data: { detail: 'Делиться файлами может только действующий сотрудник отдела' } },
    });
    api.shareFileWithUsers.mockResolvedValueOnce({ shares: [share(), share({ id: 502, user_id: 32 })], notified: [31, 32] });
    renderDialog();

    const term = screen.getByRole('combobox', { name: 'Срок доступа' }) as HTMLSelectElement;
    expect(term.value).toBe('7');
    expect(Array.from(term.options).map((o) => o.value)).toEqual(['1', '3', '7', '14', '30', '60', '90']);

    await user.type(screen.getByRole('searchbox', { name: 'Найти сотрудника' }), 'ив');
    await user.click(await screen.findByRole('button', { name: /Иванов Иван/ }));
    await user.click(await screen.findByRole('button', { name: /Ивлева Анна/ }));
    await user.selectOptions(term, '30');
    await user.click(screen.getByRole('button', { name: 'Открыть доступ' }));

    await waitFor(() => expect(api.shareFileWithUsers).toHaveBeenCalledWith(12, { user_ids: [31, 32], expires_in_days: 30 }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const payload = toast.mock.calls[0][0] as { description?: string; variant?: string };
    expect(payload.description).toBe('Делиться файлами может только действующий сотрудник отдела');
    expect(payload.variant).toBe('destructive');
    const chips = screen.getByRole('list', { name: 'Выбранные сотрудники' });
    expect(within(chips).getByText('Иванов Иван')).toBeInTheDocument();
    expect(within(chips).getByText('Ивлева Анна')).toBeInTheDocument();
    expect(term.value).toBe('30');

    await user.click(screen.getByRole('button', { name: 'Открыть доступ' }));
    await waitFor(() => expect(api.shareFileWithUsers).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
    expect(JSON.stringify(toast.mock.calls[1][0])).toContain('Доступ открыт: 2');
  });

  it('метку можно снять', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByRole('searchbox', { name: 'Найти сотрудника' }), 'ив');
    await user.click(await screen.findByRole('button', { name: /Иванов Иван/ }));
    const chips = screen.getByRole('list', { name: 'Выбранные сотрудники' });
    await user.click(within(chips).getByRole('button', { name: 'Убрать Иванов Иван' }));
    expect(screen.queryByRole('list', { name: 'Выбранные сотрудники' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Открыть доступ' })).toBeDisabled();
  });
});

describe('ShareFileDialog — по ссылке', () => {
  async function openLinkTab(user: ReturnType<typeof userEvent.setup>) {
    renderDialog();
    await user.click(screen.getByRole('tab', { name: 'По ссылке' }));
  }

  it('«любому» — только с галочкой, confirm_external: true', async () => {
    const user = userEvent.setup();
    api.createFileShareLink.mockResolvedValue({ ...share({ kind: 'link', audience: 'anyone', user_id: null, user_name: null }), token: 'abc', path: '/s/f/abc' });
    await openLinkTab(user);

    await user.click(screen.getByRole('radio', { name: 'Любому, у кого есть ссылка' }));
    expect(screen.getByText('Файл станет доступен вне компании')).toBeInTheDocument();
    const create = screen.getByRole('button', { name: 'Создать ссылку' });
    expect(create).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /Понимаю/ }));
    expect(create).toBeEnabled();
    await user.click(create);
    await waitFor(() => expect(api.createFileShareLink).toHaveBeenCalledWith(12, {
      audience: 'anyone', expires_in_days: 7, confirm_external: true,
    }));
  });

  it('«сотрудникам» — confirm_external: false, галочки нет', async () => {
    const user = userEvent.setup();
    api.createFileShareLink.mockResolvedValue({ ...share({ kind: 'link', audience: 'members' }), token: 'abc', path: '/s/f/abc' });
    await openLinkTab(user);

    expect(screen.getByRole('radio', { name: 'Только сотрудникам с входом' })).toBeChecked();
    expect(screen.queryByRole('checkbox')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Создать ссылку' }));
    await waitFor(() => expect(api.createFileShareLink).toHaveBeenCalledWith(12, {
      audience: 'members', expires_in_days: 7, confirm_external: false,
    }));
  });

  it('адрес из origin и path, копирование', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    api.createFileShareLink.mockResolvedValue({ ...share({ kind: 'link', audience: 'members' }), token: 'abc', path: '/s/f/abc' });
    await openLinkTab(user);
    await user.click(screen.getByRole('button', { name: 'Создать ссылку' }));

    const expected = `${window.location.origin}/s/f/abc`;
    const field = await screen.findByRole('textbox', { name: 'Адрес ссылки' });
    expect(field).toHaveValue(expected);
    expect(field).toHaveAttribute('readonly');
    expect(screen.getByText('Ссылка показывается один раз — скопируйте её сейчас')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Копировать' }));
    expect(writeText).toHaveBeenCalledWith(expected);

    expect(shareLinkUrl('/s/f/abc', 'https://htq.htq.group')).toBe('https://htq.htq.group/s/f/abc');
    expect(shareLinkUrl('/s/f/abc')).toBe(expected);
  });

  it('после закрытия адреса нет, в хранилищах — ни токена, ни адреса', async () => {
    const user = userEvent.setup();
    api.createFileShareLink.mockResolvedValue({ ...share({ kind: 'link', audience: 'members' }), token: 'secret-token-xyz', path: '/s/f/secret-token-xyz' });
    await openLinkTab(user);
    await user.click(screen.getByRole('button', { name: 'Создать ссылку' }));
    await screen.findByRole('textbox', { name: 'Адрес ссылки' });

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'открыть снова' }));
    await user.click(await screen.findByRole('tab', { name: 'По ссылке' }));
    expect(screen.queryByRole('textbox', { name: 'Адрес ссылки' })).toBeNull();
    expect(document.body.innerHTML).not.toContain('secret-token-xyz');

    const stored = [
      ...Object.keys(localStorage).map((k) => `${k}=${localStorage.getItem(k)}`),
      ...Object.keys(sessionStorage).map((k) => `${k}=${sessionStorage.getItem(k)}`),
    ].join('\n');
    expect(stored).not.toContain('secret-token-xyz');
  });
});

describe('ShareFileDialog — действующие доступы', () => {
  it('«Отозвать» только при can_revoke, затем перечитывание', async () => {
    const user = userEvent.setup();
    api.listFileShares.mockResolvedValueOnce([
      share({ id: 501, can_revoke: true, user_name: 'Иванов Иван' }),
      share({ id: 502, can_revoke: false, user_name: 'Ивлева Анна', user_id: 32 }),
    ]);
    api.listFileShares.mockResolvedValue([share({ id: 502, can_revoke: false, user_name: 'Ивлева Анна', user_id: 32 })]);
    api.revokeFileShare.mockResolvedValue(undefined);
    renderDialog();

    const list = await screen.findByRole('list', { name: 'Действующие доступы' });
    const rows = await within(list).findAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText(/открытий: 2/)).toBeInTheDocument();
    expect(within(rows[0]).getByText(/до 07\.12\.2026/)).toBeInTheDocument();
    expect(within(rows[0]).getByRole('button', { name: 'Отозвать' })).toBeInTheDocument();
    expect(within(rows[1]).queryByRole('button', { name: 'Отозвать' })).toBeNull();

    await user.click(within(rows[0]).getByRole('button', { name: 'Отозвать' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Да, отозвать' }));
    await waitFor(() => expect(api.revokeFileShare).toHaveBeenCalledWith(501));
    await waitFor(() => expect(api.listFileShares).toHaveBeenCalledTimes(2));
  });
});
