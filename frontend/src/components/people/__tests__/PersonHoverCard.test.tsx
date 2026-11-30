/**
 * Карточка человека при наведении (ревью 30.11, п.10; спека волны 1 §2.5
 * AC-8…AC-14а, AC-17).
 *
 * Открытая карточка проверяется в `renderWithProviders` (react-query и
 * роутер), закрытый триггер — ГОЛЫМ `render()`: хуки данных живут только во
 * внутреннем `PersonCardBody`, и триггер без провайдеров обязан работать
 * (`BoardCard.test.tsx` рендерит карточку доски именно так).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { cardKeys } from '@/features/tasks/board/card/api';
import type { PersonCard } from '@/features/tasks/board/card/types';
import { renderWithProviders } from '@/test/renderWithProviders';

import { PersonHoverCard } from '../PersonHoverCard';

const mocks = vi.hoisted(() => ({
  card: vi.fn(),
  createRoom: vi.fn(),
  profile: { activeProfile: { id: 1 } as { id: number } | null },
  canWrite: true,
  useActiveProfile: vi.fn(),
  usePermissions: vi.fn(),
  avatar: vi.fn(),
}));

vi.mock('@/features/tasks/board/card/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/tasks/board/card/api')>()),
  peopleApi: { card: mocks.card, search: vi.fn() },
}));
vi.mock('@/features/messenger/api/messengerApi', () => ({ messengerApi: { createRoom: mocks.createRoom } }));
vi.mock('@/hooks/useActiveProfile', () => ({
  useActiveProfile: (...args: unknown[]) => { mocks.useActiveProfile(...args); return mocks.profile; },
}));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => {
    mocks.usePermissions();
    return { atLeast: (module: string, level: string) => module === 'messenger' && level === 'write' && mocks.canWrite };
  },
}));
vi.mock('@/components/ui/UserAvatar', () => ({
  UserAvatar: (props: { url?: string | null; name?: string | null; size?: number }) => {
    mocks.avatar(props);
    return <span data-testid="user-avatar" />;
  },
}));

const AVATAR = '/api/media/v1/files/0f8fad5b-d9cb-469f-a165-70867728950e';

const person = (over: Partial<PersonCard> = {}): PersonCard => ({
  id: 7, full_name: 'Иванов Иван', email: 'i@x.kz', username: 'ivanov',
  avatar_url: AVATAR, position: 'Инженер', department: 'ИТ', ...over,
});

let location: ReturnType<typeof useLocation>;
function LocationProbe() {
  location = useLocation();
  return null;
}

let user: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  mocks.card.mockReset().mockResolvedValue(person());
  mocks.createRoom.mockReset().mockResolvedValue({ id: 42 });
  mocks.useActiveProfile.mockClear();
  mocks.usePermissions.mockClear();
  mocks.avatar.mockClear();
  mocks.profile = { activeProfile: { id: 1 } };
  mocks.canWrite = true;
});

afterEach(() => {
  vi.useRealTimers();
});

const trigger = (name = 'ИИ') => (
  <PersonHoverCard userId={7} name="Иванов Иван"><span>{name}</span></PersonHoverCard>
);

async function hoverOpen(target: HTMLElement) {
  await user.hover(target);
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
}

describe('PersonHoverCard', () => {
  it('через 300 мс после наведения один запрос и данные человека', async () => {
    // Часы — только фейковые: с `shouldAdvanceTime` реальное время теста
    // двигало бы их, и граница «до 300 мс» плавала бы.
    vi.useRealTimers();
    vi.useFakeTimers();
    const { queryClient } = renderWithProviders(trigger());
    // React собирает onPointerEnter из `pointerover` — наведение без userEvent,
    // которому нужны настоящие часы.
    fireEvent.pointerOver(screen.getByText('ИИ'), { pointerType: 'mouse' });
    expect(mocks.card).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(299); });
    expect(mocks.card).not.toHaveBeenCalled();
    expect(screen.queryByText('Инженер')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });

    expect(screen.getByText('Инженер')).toBeInTheDocument();
    expect(screen.getByText('ИТ')).toBeInTheDocument();
    const mail = screen.getByRole('link', { name: 'i@x.kz' });
    expect(mail).toHaveAttribute('href', 'mailto:i@x.kz');
    expect(mocks.card).toHaveBeenCalledTimes(1);
    expect(mocks.card).toHaveBeenCalledWith(7);
    // Ключ — карточки человека, не поиска (AC-17).
    expect(queryClient.getQueryData(cardKeys.personCard(7))).toEqual(person());
  });

  it('закрытый триггер рендерится без провайдеров и ничего не зовёт', () => {
    render(
      <div>
        {trigger()}
        {Array.from({ length: 20 }, (_, i) => (
          <PersonHoverCard key={i} userId={100 + i} name={`Сотрудник ${i}`}><span>{`T${i}`}</span></PersonHoverCard>
        ))}
      </div>,
    );
    expect(screen.getByText('ИИ')).toBeInTheDocument();
    expect(screen.getByText('T19')).toBeInTheDocument();
    expect(mocks.useActiveProfile).not.toHaveBeenCalled();
    expect(mocks.usePermissions).not.toHaveBeenCalled();
    expect(mocks.card).not.toHaveBeenCalled();
  });

  it('без должности и отдела нет текста null', async () => {
    mocks.card.mockResolvedValue(person({ position: null, department: null }));
    renderWithProviders(trigger());
    await hoverOpen(screen.getByText('ИИ'));
    expect(await screen.findByText('Иванов Иван')).toBeInTheDocument();
    expect(screen.queryByText(/null/)).toBeNull();
    expect(document.body.textContent).not.toContain('null');
  });

  it('ушедший человек — ФИО из name, без «Написать»', async () => {
    mocks.card.mockResolvedValue(null);
    renderWithProviders(trigger());
    await hoverOpen(screen.getByText('ИИ'));
    expect(await screen.findByText('Иванов Иван')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(mocks.card).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Написать/ })).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('«Написать» открывает direct-комнату', async () => {
    renderWithProviders(<>{trigger()}<LocationProbe /></>, { route: '/tasks/list' });
    await hoverOpen(screen.getByText('ИИ'));
    await user.click(await screen.findByRole('button', { name: /Написать/ }));
    expect(mocks.createRoom).toHaveBeenCalledWith({ room_type: 'direct', participant_ids: [7] });
    await vi.waitFor(() => expect(location.pathname).toBe('/messenger'));
    expect(location.search).toBe('?room=42');
  });

  it('нет «Написать» себе и без messenger:write', async () => {
    mocks.profile = { activeProfile: { id: 7 } };
    const self = renderWithProviders(trigger());
    await hoverOpen(screen.getByText('ИИ'));
    expect(await screen.findByText('Инженер')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Написать/ })).toBeNull();
    self.unmount();

    mocks.profile = { activeProfile: { id: 1 } };
    mocks.canWrite = false;
    renderWithProviders(trigger());
    await hoverOpen(screen.getByText('ИИ'));
    expect(await screen.findByText('Инженер')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Написать/ })).toBeNull();
  });

  it('нажатия и клики внутри карточки не доходят до родителя', async () => {
    const parent = { onClick: vi.fn(), onPointerDown: vi.fn(), onMouseDown: vi.fn(), onKeyDown: vi.fn() };
    renderWithProviders(<div data-testid="parent" {...parent}>{trigger()}</div>);
    await hoverOpen(screen.getByText('ИИ'));
    const write = await screen.findByRole('button', { name: /Написать/ });
    const mail = screen.getByRole('link', { name: 'i@x.kz' });
    // Клик по ссылке почты не уводит jsdom «на mailto:» — переход отменяем
    // слушателем на документе, ПОСЛЕ всплытия React (он его не видит).
    const cancelNavigation = (event: Event) => event.preventDefault();
    document.addEventListener('click', cancelNavigation);
    try {
      await user.click(mail);
      await user.click(write);
    } finally {
      document.removeEventListener('click', cancelNavigation);
    }
    fireEvent.keyDown(write, { key: 'Enter' });
    fireEvent.keyDown(mail, { key: 'Enter' });

    const wrapper = document.querySelector('[data-radix-popper-content-wrapper]');
    const content = wrapper?.firstElementChild as HTMLElement;
    expect(content).toBeTruthy();
    fireEvent.pointerDown(content);
    fireEvent.mouseDown(content);

    expect(parent.onClick).not.toHaveBeenCalled();
    expect(parent.onPointerDown).not.toHaveBeenCalled();
    expect(parent.onMouseDown).not.toHaveBeenCalled();
    expect(parent.onKeyDown).not.toHaveBeenCalled();
  });

  it('карточка в портале, не внутри строки', async () => {
    renderWithProviders(
      <div style={{ overflow: 'auto' }}>
        <table>
          <tbody>
            <tr data-testid="row"><td>{trigger()}</td></tr>
          </tbody>
        </table>
      </div>,
    );
    await hoverOpen(screen.getByText('ИИ'));
    const position = await screen.findByText('Инженер');
    expect(screen.getByTestId('row').contains(position)).toBe(false);
    expect(document.body.contains(position)).toBe(true);
  });

  it('клик по почте не закрывает окно Dialog', async () => {
    // Шпион, а не `onOpenChange={() => undefined}`: окно с `open` в DOM есть
    // всегда, и проверка «диалог на месте» прошла бы и при регрессии. Сторожим
    // сам запрос закрытия: нажатие внутри портала карточки — React-потомок
    // DialogContent, и слой окна не должен счесть его нажатием снаружи.
    const onDialogOpenChange = vi.fn();
    renderWithProviders(
      <Dialog open onOpenChange={onDialogOpenChange}>
        <DialogContent>
          <DialogTitle>Задача</DialogTitle>
          <DialogDescription>Окно задачи</DialogDescription>
          {trigger()}
        </DialogContent>
      </Dialog>,
    );
    await hoverOpen(screen.getByText('ИИ'));
    const mail = await screen.findByRole('link', { name: 'i@x.kz' });
    const cancelNavigation = (event: Event) => event.preventDefault();
    document.addEventListener('click', cancelNavigation);
    try {
      await user.click(mail);
    } finally {
      document.removeEventListener('click', cancelNavigation);
    }
    expect(onDialogOpenChange).not.toHaveBeenCalledWith(false);

    // Контроль живости: настоящее нажатие снаружи окно закрыть просит —
    // значит, слушатель слоя подключён и молчание выше что-то значит.
    fireEvent.pointerDown(document.body);
    expect(onDialogOpenChange).toHaveBeenCalledWith(false);
  });

  it('аватар карточки — url из ответа и size 48', async () => {
    renderWithProviders(trigger());
    await hoverOpen(screen.getByText('ИИ'));
    expect(await screen.findByText('Инженер')).toBeInTheDocument();
    expect(mocks.avatar).toHaveBeenCalledWith(expect.objectContaining({ url: AVATAR, size: 48 }));
  });

  it('disabled: не открывается и закрывает открытую', async () => {
    const view = renderWithProviders(
      <PersonHoverCard userId={7} name="Иванов Иван" disabled><span>ИИ</span></PersonHoverCard>,
    );
    await hoverOpen(screen.getByText('ИИ'));
    expect(screen.queryByText('Иванов Иван')).toBeNull();
    expect(mocks.card).not.toHaveBeenCalled();
    view.unmount();

    const open = renderWithProviders(trigger());
    await hoverOpen(screen.getByText('ИИ'));
    expect(await screen.findByText('Инженер')).toBeInTheDocument();
    open.rerender(<PersonHoverCard userId={7} name="Иванов Иван" disabled><span>ИИ</span></PersonHoverCard>);
    expect(screen.queryByText('Инженер')).toBeNull();
  });

  it('перетаскивание в первые 300 мс: после отпускания карточка сама не открывается', async () => {
    // Таймер openDelay Radix заведён наведением и срабатывает уже во время
    // перетаскивания: его `onOpenChange(true)` не должен «запомниться» и
    // открыть карточку, когда `disabled` снимется без нового наведения.
    vi.useRealTimers();
    vi.useFakeTimers();
    const card = (disabled: boolean) => (
      <PersonHoverCard userId={7} name="Иванов Иван" disabled={disabled}><span>ИИ</span></PersonHoverCard>
    );
    const view = renderWithProviders(card(false));
    fireEvent.pointerOver(screen.getByText('ИИ'), { pointerType: 'mouse' });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    view.rerender(card(true));
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    view.rerender(card(false));
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });

    expect(screen.queryByText('Иванов Иван')).toBeNull();
    expect(mocks.card).not.toHaveBeenCalled();
  });
});
