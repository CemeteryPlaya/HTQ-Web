/**
 * Блок «Приказ о приёме» шага «Проверка» (волна 3, п.17; спека §2.6 п.2–3,
 * AC-4…AC-7, AC-14…AC-16): пока ответа нет — не готов; нашлись приказы —
 * выбор обязателен; неподходящий пункт выключен; поиск упал — «Повторить»
 * или «без проверки».
 */
import React from 'react';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HireCandidate } from '@/types/hr';

const api = vi.hoisted(() => ({ candidates: vi.fn() }));
vi.mock('@/api/hr', () => ({ fetchHireCandidates: api.candidates }));

import { HireOrderChoice, type HireOrderState } from '../HireOrderChoice';

const NAMES = { last_name: 'Иванов', first_name: 'Иван', middle_name: '' };
const FORM = { department: '1', position: '2', date_hired: '2026-12-01' };

const order = (over: Partial<HireCandidate> = {}): HireCandidate => ({
  id: 11, candidate_name: 'Иванов Иван', effective_date: '2026-12-01', created_at: '2026-11-15T10:00:00+05:00',
  approval_state: 'draft', registration: null, position_id: 2, position_name: 'Инженер',
  department_id: 1, department_title: 'ИТ', can_link: true, ...over,
});
const REGISTERED = order({
  id: 12, approval_state: 'approved', registration: { label: '№ 12-к от 20.11.2026' },
});

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

type Props = Partial<React.ComponentProps<typeof HireOrderChoice>>;

function renderBlock(props: Props = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const states: HireOrderState[] = [];
  const onStateChange = vi.fn((s: HireOrderState) => { states.push(s); });
  const ui = (p: Props) => (
    <QueryClientProvider client={client}>
      <HireOrderChoice mode="search" names={NAMES} form={FORM} onStateChange={onStateChange} {...props} {...p} />
    </QueryClientProvider>
  );
  const view = render(ui({}));
  const last = () => states[states.length - 1];
  return { ...view, last, onStateChange, rerenderWith: (p: Props) => view.rerender(ui(p)) };
}

beforeEach(() => {
  api.candidates.mockReset();
  api.candidates.mockResolvedValue([]);
});

afterEach(() => {
  focusManager.setFocused(undefined);
});

describe('HireOrderChoice', () => {
  it('пока ответа нет — «Проверяем…», пункты и готовность выключены', async () => {
    const pending = deferred<HireCandidate[]>();
    api.candidates.mockImplementation(() => pending.promise);
    const view = renderBlock();
    expect(screen.getByText(/Проверяем, нет ли уже приказа о приёме/)).toBeInTheDocument();
    expect(view.last()).toEqual({ ready: false, body: null });
    expect(api.candidates).toHaveBeenCalledWith(NAMES);
    await act(async () => { pending.resolve([]); });
    await waitFor(() => expect(view.last()).toEqual({ ready: true, body: { create: true } }));
    expect(screen.getByText('Приказ о приёме будет создан и отправлен на согласование')).toBeInTheDocument();
  });

  it('два приказа: подписи, состояние, дата; ничего не выбрано; не готов', async () => {
    api.candidates.mockResolvedValue([REGISTERED, order()]);
    const view = renderBlock();
    const radios = await screen.findAllByRole('radio', { name: /^Связать с этим приказом/ });
    expect(radios).toHaveLength(2);
    expect(screen.getByText(/^Приказ № 12-к от 20\.11\.2026 — Инженер, ИТ, утверждён, вступает 01\.12\.2026$/)).toBeInTheDocument();
    expect(screen.getByText(/^Приказ без номера от 15\.11\.2026 — Инженер, ИТ, черновик, вступает 01\.12\.2026$/)).toBeInTheDocument();
    for (const el of screen.getAllByText(/^Приказ /)) expect(el.textContent).not.toMatch(/ от .* от /);
    for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked();
    expect(screen.getByText(/Выберите: связать карточку с найденным приказом или создать новый/)).toBeInTheDocument();
    expect(view.last()).toEqual({ ready: false, body: null });
  });

  it('выбор приказа → {link_id}; «Создать новый» → {create: true}', async () => {
    api.candidates.mockResolvedValue([REGISTERED, order()]);
    const view = renderBlock();
    const [first] = await screen.findAllByRole('radio', { name: /^Связать с этим приказом/ });
    fireEvent.click(first!);
    await waitFor(() => expect(view.last()).toEqual({ ready: true, body: { link_id: 12 } }));
    fireEvent.click(screen.getByRole('radio', { name: 'Создать новый приказ' }));
    await waitFor(() => expect(view.last()).toEqual({ ready: true, body: { create: true } }));
  });

  it('другая должность и can_link=false — пункт выключен с пояснением', async () => {
    api.candidates.mockResolvedValue([order({ id: 21, position_id: 9 }), order({ id: 22, can_link: false })]);
    renderBlock();
    const radios = await screen.findAllByRole('radio', { name: /^Связать с этим приказом/ });
    expect(radios[0]).toBeDisabled();
    expect(radios[1]).toBeDisabled();
    expect(screen.getByText('Другая должность или отдел — сервер не свяжет')).toBeInTheDocument();
    expect(screen.getByText('Связать может тот, кто ведёт кадровые приказы')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Создать новый приказ' })).toBeEnabled();
  });

  it('дата вступления ≠ дате приёма — предупреждение', async () => {
    api.candidates.mockResolvedValue([order({ effective_date: '2026-11-25' })]);
    renderBlock();
    fireEvent.click(await screen.findByRole('radio', { name: /^Связать с этим приказом/ }));
    expect(await screen.findByText(/Дата вступления приказа \(25\.11\.2026\) не совпадает с датой приёма \(01\.12\.2026\)/))
      .toBeInTheDocument();
  });

  it('оклада нет', async () => {
    api.candidates.mockResolvedValue([{ ...order(), salary: '450000.00' } as HireCandidate]);
    const view = renderBlock();
    await screen.findByRole('radio', { name: /^Связать с этим приказом/ });
    expect(view.container.textContent).not.toMatch(/450\s?000/);
    expect(view.container.textContent).not.toMatch(/[Оо]клад/);
  });

  it('ошибка: «Повторить», «без проверки» с предупреждением; удачный повтор снимает пункт', async () => {
    api.candidates.mockRejectedValueOnce(new Error('500'));
    const view = renderBlock();
    expect(await screen.findByText('Не удалось проверить, есть ли уже приказ о приёме')).toBeInTheDocument();
    expect(view.last()).toEqual({ ready: false, body: null });
    fireEvent.click(screen.getByRole('radio', { name: 'Создать новый приказ без проверки' }));
    expect(screen.getByText(/получится второй — проверьте реестр приказов/)).toBeInTheDocument();
    await waitFor(() => expect(view.last()).toEqual({ ready: true, body: { create: true } }));

    api.candidates.mockResolvedValueOnce([order()]);
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    await screen.findByRole('radio', { name: /^Связать с этим приказом/ });
    expect(screen.queryByRole('radio', { name: 'Создать новый приказ без проверки' })).toBeNull();
    await waitFor(() => expect(view.last()).toEqual({ ready: false, body: null }));
    expect(api.candidates).toHaveBeenCalledTimes(2);
  });

  it('смена ФИО — новый запрос и сброс выбора', async () => {
    api.candidates.mockResolvedValue([order()]);
    const view = renderBlock();
    fireEvent.click(await screen.findByRole('radio', { name: /^Связать с этим приказом/ }));
    await waitFor(() => expect(view.last()).toEqual({ ready: true, body: { link_id: 11 } }));

    const pending = deferred<HireCandidate[]>();
    api.candidates.mockImplementation(() => pending.promise);
    view.rerenderWith({ names: { ...NAMES, middle_name: 'Петрович' } });
    expect(api.candidates).toHaveBeenLastCalledWith({ ...NAMES, middle_name: 'Петрович' });
    await waitFor(() => expect(view.last()).toEqual({ ready: false, body: null }));
    await act(async () => { pending.resolve([order()]); });
    const radio = await screen.findByRole('radio', { name: /^Связать с этим приказом/ });
    expect(radio).not.toBeChecked();
    expect(view.last()).toEqual({ ready: false, body: null });
  });

  it('rework подписан «на доработке…»', async () => {
    api.candidates.mockResolvedValue([order({ approval_state: 'rework' })]);
    renderBlock();
    expect(await screen.findByText(/на доработке — после связи его нужно исправить и отправить/)).toBeInTheDocument();
  });

  it('без права на приказы и при «Уволен» — запроса нет', () => {
    const noRight = renderBlock({ mode: 'noRight' });
    expect(screen.getByText('Приказ о приёме будет создан и отправлен на согласование')).toBeInTheDocument();
    expect(noRight.last()).toEqual({ ready: true, body: { create: true } });
    noRight.unmount();
    renderBlock({ mode: 'terminated' });
    expect(screen.getByText('Приказ о приёме не создаётся')).toBeInTheDocument();
    expect(api.candidates).not.toHaveBeenCalled();
  });
  it('возврат фокуса в окно не перезапрашивает список: выбор не сбрасывается до «Создать»', async () => {
    api.candidates.mockResolvedValue([order()]);
    const view = renderBlock();
    fireEvent.click(await screen.findByRole('radio', { name: /^Связать с этим приказом/ }));
    await waitFor(() => expect(view.last()).toEqual({ ready: true, body: { link_id: 11 } }));
    act(() => { focusManager.setFocused(false); });
    act(() => { focusManager.setFocused(true); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(api.candidates).toHaveBeenCalledTimes(1);
    expect(view.last()).toEqual({ ready: true, body: { link_id: 11 } });
  });

  it('новое монтирование после отказа (resetToken > 0, список в кэше) — один запрос, а не два', async () => {
    api.candidates.mockResolvedValue([order()]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ui = (show: boolean, resetToken: number) => (
      <QueryClientProvider client={client}>
        {show && <HireOrderChoice mode="search" names={NAMES} form={FORM} resetToken={resetToken} onStateChange={() => {}} />}
      </QueryClientProvider>
    );
    const view = render(ui(true, 0));
    await screen.findByRole('radio', { name: /^Связать с этим приказом/ });
    view.rerender(ui(false, 2));
    api.candidates.mockClear();
    view.rerender(ui(true, 2));
    await waitFor(() => expect(screen.getByRole('radio', { name: /^Связать с этим приказом/ })).toBeEnabled());
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(api.candidates).toHaveBeenCalledTimes(1);
  });

  it('смена resetToken на смонтированном блоке — перезапрос и сброс выбора', async () => {
    api.candidates.mockResolvedValue([order()]);
    const view = renderBlock({ resetToken: 1 });
    fireEvent.click(await screen.findByRole('radio', { name: /^Связать с этим приказом/ }));
    await waitFor(() => expect(view.last()).toEqual({ ready: true, body: { link_id: 11 } }));
    view.rerenderWith({ resetToken: 2 });
    await waitFor(() => expect(api.candidates).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(view.last()).toEqual({ ready: false, body: null }));
    expect(await screen.findByRole('radio', { name: /^Связать с этим приказом/ })).not.toBeChecked();
  });
});
