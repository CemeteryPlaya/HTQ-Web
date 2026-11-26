/**
 * «Кадровые документы» в профиле (24.11): работник видит изданные документы о
 * себе, неознакомленные — с пометкой; открывает документ (и по ссылке из
 * уведомления `?hr-doc=<тип>:<id>`), смотрит PDF и отмечает «Ознакомлен(а)».
 */
import { Route, Routes } from 'react-router-dom';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MyHrDoc, MyHrDocs } from '@/api/hrDocs';
import { MyHrDocsWidget } from '@/features/hr/myDocs/MyHrDocsWidget';
import { renderWithProviders } from '@/test/renderWithProviders';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const api = vi.hoisted(() => ({ list: vi.fn(), ack: vi.fn(), pdf: vi.fn() }));
vi.mock('@/api/hrDocs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hrDocs')>()),
  fetchMyHrDocs: api.list,
  acknowledgeMyHrDoc: api.ack,
  openMyHrDocPdf: api.pdf,
}));

const reprimand = (over: Partial<MyHrDoc> = {}): MyHrDoc => ({
  doc: 'reprimands', id: 5, caption: 'приказ № 2-в «О дисциплинарном взыскании»',
  date: '2026-11-02', number: '2-в', reg_date: '2026-11-20',
  form: {
    title: 'Приказ', subject: 'О дисциплинарном взыскании',
    order_text: 'Применить к работнику дисциплинарное взыскание:',
    rows: [['Работник', 'Сейтов Айдар'], ['Взыскание', 'Замечание'], ['Проступок', 'Опоздание на 2 часа']],
    table: null, basis: 'Служебная записка',
  },
  acknowledged: null, hr_mark: null, pending: true, ...over,
});

const bonus = (over: Partial<MyHrDoc> = {}): MyHrDoc => reprimand({
  doc: 'bonuses', id: 7, caption: 'приказ «О премировании»', number: null, reg_date: null,
  date: '2026-10-01', pending: false,
  acknowledged: { method: 'electronic', label: 'Ознакомлен(а) в системе', on: '2026-10-02', note: '' },
  ...over,
});

const docs = (items: MyHrDoc[], over: Partial<MyHrDocs> = {}): MyHrDocs => ({
  linked: true, pending: items.filter((i) => i.pending).length, items, ...over,
});

function renderAt(route = '/myprofile') {
  return renderWithProviders(
    <Routes><Route path="/myprofile" element={<MyHrDocsWidget />} /></Routes>,
    { route },
  );
}

describe('MyHrDocsWidget', () => {
  beforeEach(() => {
    api.list.mockReset().mockResolvedValue(docs([reprimand(), bonus()]));
    api.ack.mockReset();
    api.pdf.mockReset().mockResolvedValue(undefined);
  });

  it('без карточки сотрудника или документов блока нет', async () => {
    api.list.mockResolvedValue({ linked: false, pending: 0, items: [] });
    const { container } = renderAt();
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('список: неознакомленный — с пометкой, счётчик в шапке', async () => {
    renderAt();
    const block = await screen.findByRole('region', { name: 'Кадровые документы' });
    expect(within(block).getByText('Ждут ознакомления: 1')).toBeInTheDocument();
    const first = within(block).getByRole('button', { name: /О дисциплинарном взыскании/ });
    expect(first).toHaveTextContent('Приказ № 2-в «О дисциплинарном взыскании»от 20.11.2026');
    expect(first).toHaveTextContent('Ознакомьтесь');
    expect(within(block).getByRole('button', { name: /О премировании/ }))
      .toHaveTextContent('Ознакомлен(а) 02.10.2026');
  });

  it('документ: реквизиты, PDF и «Ознакомлен(а)»', async () => {
    const user = userEvent.setup();
    api.ack.mockResolvedValue(reprimand({
      pending: false,
      acknowledged: { method: 'electronic', label: 'Ознакомлен(а) в системе', on: '2026-11-25', note: '' },
    }));
    renderAt();
    await user.click(await screen.findByRole('button', { name: /О дисциплинарном взыскании/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Опоздание на 2 часа')).toBeInTheDocument();
    expect(within(dialog).getByText('Служебная записка')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Открыть PDF' }));
    await waitFor(() => expect(api.pdf).toHaveBeenCalledWith('reprimands', 5));

    await user.click(within(dialog).getByRole('button', { name: 'Ознакомлен(а)' }));
    await waitFor(() => expect(api.ack).toHaveBeenCalledWith('reprimands', 5));
    expect(await within(dialog).findByText('Вы ознакомились 25.11.2026')).toBeInTheDocument();
    expect(screen.queryByText('Ждут ознакомления: 1')).not.toBeInTheDocument();
  });

  it('ссылка из уведомления открывает документ сразу', async () => {
    renderAt('/myprofile?hr-doc=reprimands:5');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Приказ № 2-в «О дисциплинарном взыскании»')).toBeInTheDocument();
  });
});
