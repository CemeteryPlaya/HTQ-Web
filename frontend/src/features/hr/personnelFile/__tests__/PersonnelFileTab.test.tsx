/**
 * Вкладка «Личное дело»: статусы пунктов считает сервер, вкладка их только
 * показывает; категории сотрудника правятся галочками (PATCH целым списком),
 * отметка без файла — кнопкой; без права правки ни того ни другого нет.
 * Панель файлов и папка — заглушки: их правила проверяет FilesPanel.test.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PersonnelFile, PersonnelFileCategory, PersonnelFileItem } from '@/api/personnelFile';
import { PersonnelFileTab } from '@/features/hr/personnelFile/PersonnelFileTab';
import { renderWithProviders } from '@/test/renderWithProviders';

const api = vi.hoisted(() => ({
  fetch: vi.fn(),
  patch: vi.fn(),
  patchEntry: vi.fn(),
  contracts: vi.fn(),
  action: vi.fn(),
}));
vi.mock('@/api/personnelFile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/personnelFile')>()),
  fetchPersonnelFile: api.fetch,
  patchPersonnelFile: api.patch,
  patchPersonnelFileEntry: api.patchEntry,
  personnelFileAction: api.action,
  // Ярлык раздела «Трудовой договор» несёт счётчик невнесённого в ЕСУТД.
  fetchContracts: api.contracts,
}));
vi.mock('@/components/files/FilesPanel', () => ({
  FilesPanel: ({ title, readOnly, preview }: { title: string; readOnly: boolean; preview?: boolean }) => (
    <div data-testid="files-panel" data-readonly={String(readOnly)} data-preview={String(preview)}>
      {title}
    </div>
  ),
}));
const upload = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock('@/hooks/useFiles', () => ({
  useFileFolder: () => ({ dataUpdatedAt: 0, data: undefined }),
  useUploadFile: () => ({ mutate: upload.mutate, isPending: false, variables: undefined }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// Анкета и воинский учёт — свои узлы прав; здесь их нет, карточки скрыты
// (у них свои тесты), и вкладка не ходит за /access/v1/me.
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: () => false }) }));

const item = (over: Partial<PersonnelFileItem>): PersonnelFileItem => ({
  code: 'pf_contract', title: 'Трудовой договор', basis: 'ст. 28 ТК РК', hint: '',
  rule: 'always', category: null, storage: '75 лет', archive_extract: false,
  generated: false, has_file: true, in_file: true, auto: null, reason: null,
  sensitive: false, required: true, status: 'missing', mark: null, documents: [], ...over,
});

const category = (over: Partial<PersonnelFileCategory>): PersonnelFileCategory => ({
  code: 'mol', title: 'Материально ответственное лицо', hint: 'Кассир', selected: false,
  source: null, reason: '', locked: false, personal: false, position_allowed: true, ...over,
});

function file(over: Partial<PersonnelFile> = {}): PersonnelFile {
  return {
    employee_id: 5,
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
      exists: false, number: null, opened_at: null, closed_at: null,
      handed_to_archive_at: null, categories: [], marks: {}, note: '',
    },
    categories: [
      category({}),
      category({ code: 'medical', title: 'Обязательный предварительный медосмотр', hint: '' }),
      category({
        code: 'underage', title: 'Работник младше 18 лет', personal: true, position_allowed: false,
        selected: true, source: 'card', reason: 'по дате рождения', locked: true,
      }),
    ],
    profile: {
      visible: false, gender: null, birth_date: null, age: null, age_at_hire: null,
      citizenship_kind: null, citizenship_text: null, citizenship_recognized: null,
      military_known: false, contract_known: false, position_title: 'Инженер',
      position_categories: [],
    },
    blocks: [
      {
        block: 1, title: 'Документы при приёме на работу', items: [
          item({}),
          item({ code: 'pf_resume', title: 'Резюме', rule: 'if_any', required: false, status: 'none' }),
        ],
      },
      {
        block: 2, title: 'Специальные документы', items: [
          item({
            code: 'pf_medical_checked', title: 'Предварительный медосмотр проверен',
            rule: 'category', category: 'medical', has_file: false, required: true, status: 'missing',
          }),
          item({
            code: 'pf_minor_consent', title: 'Согласие родителя', rule: 'category',
            category: 'underage', status: 'missing',
            reason: 'Работник младше 18 лет — по дате рождения',
          }),
          item({
            code: 'pf_military_registered', title: 'Сведения о воинском учёте внесены',
            rule: 'category', category: 'military', has_file: false, auto: 'military_record',
            status: 'missing',
          }),
        ],
      },
    ],
    separate: [{ title: 'Личная карточка формы Т-2', note: 'Отдельная картотека' }],
    summary: { missing: 2, present: 0, done: 0 },
    history: [],
    owner_type: 'hr.employee',
    can_edit: true,
    sensitive_visible: true,
    ...over,
  };
}

describe('PersonnelFileTab', () => {
  beforeEach(() => {
    api.fetch.mockReset();
    api.patch.mockReset();
    api.contracts.mockReset().mockResolvedValue({ personnel_number: '00123', contracts: [], esutd_pending: 2 });
  });

  it('обложка, пункты со статусами сервера и отдельно хранимое', async () => {
    api.fetch.mockResolvedValue(file());
    renderWithProviders(<PersonnelFileTab employeeId={5} />);

    // Название пункта — span; «Трудовой договор» есть ещё и ярлыком раздела.
    expect(await screen.findByText('Трудовой договор', { selector: 'span' })).toBeInTheDocument();
    // Обложка: ФИО, табельный номер, «без номера», полнота — 0 из 2 требуемых.
    expect(screen.getByRole('heading', { name: 'Сейтов Айдар' })).toBeInTheDocument();
    expect(screen.getByText(/таб\. № 00123/)).toBeInTheDocument();
    expect(screen.getByText('без номера')).toBeInTheDocument();
    // Ярлык «Трудовой договор» — со счётчиком невнесённого в ЕСУТД.
    expect(await screen.findByRole('tab', { name: /Трудовой договор\s*2/ })).toBeInTheDocument();
    expect(screen.getByText('Не хватает 2')).toBeInTheDocument();
    expect(screen.getByText('При наличии')).toBeInTheDocument();
    expect(screen.getByText('Личная карточка формы Т-2.')).toBeInTheDocument();

    // Панель всех файлов — в своём разделе.
    await userEvent.click(screen.getByRole('tab', { name: 'Все файлы' }));
    expect(await screen.findByTestId('files-panel')).toHaveAttribute('data-readonly', 'false');
  });

  it('фильтр «Не хватает» оставляет только недостающее', async () => {
    api.fetch.mockResolvedValue(file());
    renderWithProviders(<PersonnelFileTab employeeId={5} />);

    await screen.findByText('Резюме');
    await userEvent.click(screen.getByRole('radio', { name: /Не хватает/ }));
    expect(screen.queryByText('Резюме')).not.toBeInTheDocument();
    expect(screen.getByText('Трудовой договор', { selector: 'span' })).toBeInTheDocument();
  });

  it('категория уходит целым списком, отметка — датой', async () => {
    api.fetch.mockResolvedValue(file());
    api.patch.mockResolvedValue(file({ file: { ...file().file, categories: ['mol'] } }));
    renderWithProviders(<PersonnelFileTab employeeId={5} />);

    await userEvent.click(await screen.findByRole('button', { name: /^Изменить/ }));
    await userEvent.click(await screen.findByRole('checkbox', { name: /Материально ответственное/ }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith(5, { categories: ['mol'] }));

    await userEvent.click(screen.getByRole('button', { name: 'Отметить сегодня' }));
    await waitFor(() => expect(api.patch).toHaveBeenLastCalledWith(
      5, { marks: { pf_medical_checked: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) } },
    ));
  });

  it('файл грузится прямо в пункт — с его типом', async () => {
    api.fetch.mockResolvedValue(file());
    upload.mutate.mockReset();
    renderWithProviders(<PersonnelFileTab employeeId={5} />);

    const input = await screen.findByLabelText('Загрузить: Трудовой договор');
    const scan = new File(['%PDF-1.4'], 'td.pdf', { type: 'application/pdf' });
    await userEvent.upload(input, scan);
    expect(upload.mutate).toHaveBeenCalledWith(
      { file: scan, fileType: 'pf_contract' }, expect.anything(),
    );
    // У пункта-отметки без файла кнопки загрузки нет.
    expect(screen.queryByLabelText('Загрузить: Предварительный медосмотр проверен'))
      .not.toBeInTheDocument();
  });

  it('подобранная категория заперта и объясняет себя, пункт говорит, почему нужен', async () => {
    api.fetch.mockResolvedValue(file());
    renderWithProviders(<PersonnelFileTab employeeId={5} />);

    expect(await screen.findByText('Нужен: Работник младше 18 лет — по дате рождения'))
      .toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Изменить/ }));
    const underage = await screen.findByRole('checkbox', { name: 'Работник младше 18 лет' });
    expect(underage).toBeChecked();
    expect(underage).toBeDisabled();
    expect(screen.getByText('подобрано по дате рождения')).toBeInTheDocument();
    // Без права на паспортные данные значений не видно — только пояснение.
    expect(screen.getByText(/видит кадровик с правом «Паспорт, ИИН, дата рождения»/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Дата рождения')).not.toBeInTheDocument();
  });

  it('пункт воинского учёта не отмечается вручную', async () => {
    api.fetch.mockResolvedValue(file());
    renderWithProviders(<PersonnelFileTab employeeId={5} />);

    await screen.findByText('Сведения о воинском учёте внесены');
    // Отметка есть только у пункта медосмотра; у воинского — подсказка, куда идти
    // (раздела «Воинский учёт» без права нет — и кнопки перехода тоже).
    expect(screen.getAllByRole('button', { name: 'Отметить сегодня' })).toHaveLength(1);
    expect(screen.getByText(/заполняет кадровик с правом на него/)).toBeInTheDocument();
  });

  it('без права правки — только просмотр', async () => {
    api.fetch.mockResolvedValue(file({ can_edit: false }));
    renderWithProviders(<PersonnelFileTab employeeId={5} />);

    await screen.findByText('Трудовой договор', { selector: 'span' });
    expect(screen.queryByRole('button', { name: /^Изменить/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Присвоить номер/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Отметить сегодня' })).not.toBeInTheDocument();
    expect(screen.queryByText('Состав дела в компании')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Загрузить' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Все файлы' }));
    expect(await screen.findByTestId('files-panel')).toHaveAttribute('data-readonly', 'true');
  });

  it('вкладка «Файлы» включает предпросмотр', async () => {
    api.fetch.mockResolvedValue(file());
    renderWithProviders(<PersonnelFileTab employeeId={5} />);

    await screen.findByText('Трудовой договор', { selector: 'span' });
    await userEvent.click(screen.getByRole('tab', { name: 'Все файлы' }));
    expect(await screen.findByTestId('files-panel')).toHaveAttribute('data-preview', 'true');
  });

  /* ── этап 5: закрытие и архив ──────────────────────────────────────── */

  const dismissed = (archive: Partial<PersonnelFile['archive']>, over: Partial<PersonnelFile> = {}) => file({
    dismissed: true, termination_date: '2025-10-01', employee_status: 'terminated',
    archive: { ...file().archive, ...archive },
    ...over,
  });

  it('уволенному — «Закрыть дело» с датой увольнения и предупреждениями', async () => {
    api.fetch.mockResolvedValue(dismissed({ state: 'to_close', sheets_missing: 1 }));
    api.action.mockReset().mockResolvedValue(dismissed({ state: 'closed', due_at: '2026-10-01' }, {
      file: { ...file().file, closed_at: '2025-10-01' },
    }));
    renderWithProviders(<PersonnelFileTab employeeId={5} />);

    expect(await screen.findByText(/Сотрудник уволен 01\.10\.2025/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Закрыть дело' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('В деле не хватает требуемых документов: 2.')).toBeInTheDocument();
    expect(within(dialog).getByText(/Не указано число листов у документов: 1/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Закрыть дело' }));
    await waitFor(() => expect(api.action).toHaveBeenCalledWith(5, 'close', '2025-10-01'));
    expect(await screen.findByText('Дело закрыто 01.10.2025.')).toBeInTheDocument();
  });

  it('передача в архив раньше года и без изъятия — с предупреждениями', async () => {
    api.fetch.mockResolvedValue(dismissed(
      { state: 'closed', due: false, due_at: '2027-10-01', to_extract: 1 },
      { file: { ...file().file, closed_at: '2026-10-01' } },
    ));
    renderWithProviders(<PersonnelFileTab employeeId={5} />);

    expect(await screen.findByText(/В архив организации — с 01\.10\.2027/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Изъять временные документы' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Передать в архив/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Не изъяты документы временного хранения: 1/)).toBeInTheDocument();
    expect(within(dialog).getByText(/С закрытия не прошёл год/)).toBeInTheDocument();
  });

  it('дело в архиве — только чтение, на обложке «Отменить передачу»', async () => {
    api.fetch.mockResolvedValue(dismissed({ state: 'archived' }, {
      file: { ...file().file, closed_at: '2025-10-01', handed_to_archive_at: '2026-11-02' },
    }));
    renderWithProviders(<PersonnelFileTab employeeId={5} />);

    expect(await screen.findByText(/Передано в архив организации 02\.11\.2026/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Отменить передачу' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Загрузить: Трудовой договор')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Отметить сегодня' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Присвоить номер/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Все файлы' }));
    expect(await screen.findByTestId('files-panel')).toHaveAttribute('data-readonly', 'true');
  });

  it('пока сотрудник работает, полосы архива нет', async () => {
    api.fetch.mockResolvedValue(file());
    renderWithProviders(<PersonnelFileTab employeeId={5} />);

    await screen.findByText('Трудовой договор', { selector: 'span' });
    expect(screen.queryByRole('status', { name: 'Закрытие и архив' })).not.toBeInTheDocument();
  });

  it('опись и лист-заверитель в «Печати» — только с правом на паспортные данные', async () => {
    api.fetch.mockResolvedValue(file({ sensitive_visible: false }));
    renderWithProviders(<PersonnelFileTab employeeId={5} />);

    await userEvent.click(await screen.findByRole('button', { name: /Печать/ }));
    const inventory = await screen.findByRole('menuitem', { name: /Внутренняя опись/ });
    expect(inventory).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: /Обложка дела/ })).not.toHaveAttribute('aria-disabled');
  });
});
