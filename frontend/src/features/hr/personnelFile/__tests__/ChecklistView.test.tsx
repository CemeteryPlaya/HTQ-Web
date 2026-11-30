/**
 * Раздел «Документы» личного дела — предпросмотр документа пункта (волна 2,
 * R2.7, спека §2.7 п.5).
 *
 * Строка документа несёт `document_id` и `file_id` текущей версии, mime и
 * размера в ней нет: вид решает расширение имени. Ссылку на байты выдаёт
 * файловая подсистема на каждое открытие (`filesApi.link` пишет
 * `file_downloaded`), поэтому повторное открытие — новая выдача.
 * `fetch` и `URL.createObjectURL` — моки.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  PersonnelFile, PersonnelFileDocument, PersonnelFileItem,
} from '@/api/personnelFile';
import { ChecklistView } from '@/features/hr/personnelFile/ChecklistView';
import { renderWithProviders } from '@/test/renderWithProviders';

const files = vi.hoisted(() => ({ link: vi.fn() }));
vi.mock('@/api/files', () => ({ filesApi: files }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// Анкета подбора — свой узел прав; здесь он не нужен и не ходит за /access/v1/me.
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: () => false }) }));

const EMPLOYEE = 5;

const fetchMock = vi.fn();
let blobs = 0;
const createObjectURL = vi.fn(() => `blob:mock-${(blobs += 1)}`);
const revokeObjectURL = vi.fn();

function pdfResponse() {
  const bytes = new TextEncoder().encode('%PDF-1.4');
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    arrayBuffer: async () => bytes.buffer.slice(0),
  };
}

const doc = (over: Partial<PersonnelFileDocument> = {}): PersonnelFileDocument => ({
  document_id: 'd1', file_id: 7, name: 'Приказ.pdf', version_no: 1,
  uploaded_at: '2026-11-20T10:00:00+00:00', uploaded_by_name: 'Кадровик', entry: null, ...over,
});

const item = (documents: PersonnelFileDocument[]): PersonnelFileItem => ({
  code: 'pf_order', title: 'Приказ о приёме', basis: 'ст. 33 ТК РК', hint: '',
  rule: 'always', category: null, storage: '75 лет', archive_extract: false,
  generated: false, has_file: true, in_file: true, auto: null, reason: null,
  sensitive: false, required: true, status: 'present', mark: null, documents,
});

function personnelFile(documents: PersonnelFileDocument[], over: Partial<PersonnelFile> = {}): PersonnelFile {
  return {
    employee_id: EMPLOYEE,
    employee_name: 'Сейтов Айдар',
    company_name: 'ТОО «Тест»',
    personnel_number: '00123',
    position_title: 'Инженер',
    department_name: 'Технический отдел',
    hire_date: '2024-03-01',
    termination_date: null,
    employee_status: 'active',
    dismissed: false,
    requisites: { nomenclature_index: '', keeper_unit: 'Отдел кадров' },
    storage: { permanent: false, label: '75 лет', basis: 'п. 462 Перечня № 279-НҚ', reason: '' },
    archive: {
      state: 'open', due_at: null, due: false, documents: 0, sheets_total: 0,
      sheets_missing: 0, to_extract: 0, extracted: 0,
      rule: 'п. 200 Правил документирования № 236',
    },
    file: {
      exists: true, number: null, opened_at: null, closed_at: null,
      handed_to_archive_at: null, categories: [], marks: {}, note: '',
    },
    categories: [],
    profile: {
      visible: false, gender: null, birth_date: null, age: null, age_at_hire: null,
      citizenship_kind: null, citizenship_text: null, citizenship_recognized: null,
      military_known: false, contract_known: false, position_title: 'Инженер',
      position_categories: [],
    },
    blocks: [{ block: 1, title: 'Документы при приёме на работу', items: [item(documents)] }],
    separate: [],
    summary: { missing: 0, present: 1, done: 0 },
    history: [],
    owner_type: 'hr.employee',
    can_edit: true,
    sensitive_visible: false,
    ...over,
  };
}

const renderView = (data: PersonnelFile) => renderWithProviders(
  <ChecklistView
    data={data}
    employeeId={EMPLOYEE}
    onPatch={vi.fn()}
    busy={false}
    rulesFor={() => ({ formats: ['.pdf', '.jpg', '.jpeg', '.png'], max_mb: 10 })}
    uploadingCode={null}
    onUpload={vi.fn()}
  />,
);

const docRow = async (name = 'Приказ.pdf') => (await screen.findByText(name)).closest('li') as HTMLElement;

beforeEach(() => {
  blobs = 0;
  files.link.mockReset();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => pdfResponse());
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true, writable: true });
  Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true, writable: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ChecklistView — предпросмотр документа', () => {
  it('документ пункта открывается в предпросмотре', async () => {
    const user = userEvent.setup();
    files.link.mockResolvedValue({ url: 'https://files/order.pdf?sig=1', expires_at: '' });
    renderView(personnelFile([doc()]));

    await user.click(within(await docRow()).getByRole('button', { name: 'Просмотр' }));

    const frame = await screen.findByTitle('Приказ.pdf');
    expect(frame.tagName).toBe('IFRAME');
    await waitFor(() => expect(frame.getAttribute('src')).toMatch(/^blob:/));
    expect(files.link).toHaveBeenCalledTimes(1);
    expect(files.link).toHaveBeenCalledWith('hr.employee', EMPLOYEE, 'd1', 7);
    expect(fetchMock.mock.calls[0][0]).toBe('https://files/order.pdf?sig=1');
  });

  it('кнопка есть без права правки и у изъятого документа', async () => {
    const extracted = doc({
      document_id: 'd2', file_id: 8, name: 'Справка.pdf',
      entry: {
        id: 3, title: '', doc_date: null, doc_number: '', sheets: null,
        extracted_at: '2026-11-25',
      },
    });
    renderView(personnelFile([doc(), extracted], { can_edit: false }));

    expect(within(await docRow()).getByRole('button', { name: 'Просмотр' })).toBeInTheDocument();
    const row = await docRow('Справка.pdf');
    expect(within(row).getByText(/изъят/)).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Просмотр' })).toBeInTheDocument();
    // Без права правки — ни «Реквизитов», ни «Вернуть в дело».
    expect(screen.queryByRole('button', { name: 'Реквизиты' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Вернуть в дело' })).not.toBeInTheDocument();
  });

  it('повторное открытие — второй filesApi.link', async () => {
    const user = userEvent.setup();
    files.link
      .mockResolvedValueOnce({ url: 'https://files/order.pdf?sig=1', expires_at: '' })
      .mockResolvedValueOnce({ url: 'https://files/order.pdf?sig=2', expires_at: '' });
    renderView(personnelFile([doc()]));

    await user.click(within(await docRow()).getByRole('button', { name: 'Просмотр' }));
    await screen.findByTitle('Приказ.pdf');
    expect(files.link).toHaveBeenCalledTimes(1);

    const [close] = within(screen.getByRole('dialog')).getAllByRole('button', { name: /close|закрыть/i });
    await act(async () => {
      fireEvent.click(close);
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(within(await docRow()).getByRole('button', { name: 'Просмотр' }));
    await screen.findByTitle('Приказ.pdf');
    await waitFor(() => expect(files.link).toHaveBeenCalledTimes(2));
    expect(files.link.mock.calls[1]).toEqual(['hr.employee', EMPLOYEE, 'd1', 7]);
  });

  it('ленивый импорт по исходнику', () => {
    const source = readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'ChecklistView.tsx'), 'utf-8',
    );
    expect(source).not.toMatch(/from\s+['"]@\/components\/files\/FilePreview['"]/);
    expect(source).not.toMatch(/from\s+['"][./]+[^'"]*\/FilePreview['"]/);
    expect(source).toMatch(
      /lazy\(\s*\(\)\s*=>\s*import\(\s*['"](?:@\/components\/files|[./]+[^'"]*)\/FilePreview['"]\s*\)/,
    );
  });
});
