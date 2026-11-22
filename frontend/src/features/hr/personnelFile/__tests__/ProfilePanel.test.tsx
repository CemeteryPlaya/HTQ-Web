/**
 * «Анкета для подбора документов»: пол, дата рождения и гражданство пишутся в
 * секцию `personal` карточки (`updateCardT2`), подбор считает сервер; рядом с
 * датой — возраст сейчас и на дату приёма. Правка — только с `edit` на
 * `hr.employees.passport`.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PersonnelFile, PersonnelFileCategory } from '@/api/personnelFile';
import { ProfilePanel } from '@/features/hr/personnelFile/ProfilePanel';
import { ageOn } from '@/features/hr/personnelFile/age';
import { renderWithProviders } from '@/test/renderWithProviders';

const hr = vi.hoisted(() => ({ updateCardT2: vi.fn() }));
vi.mock('@/api/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hr')>()),
  updateCardT2: hr.updateCardT2,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const perms = vi.hoisted(() => ({ passportEdit: true }));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    can: (node: string) => node === 'hr.employees.passport' && perms.passportEdit,
  }),
}));

const category = (over: Partial<PersonnelFileCategory>): PersonnelFileCategory => ({
  code: 'mol', title: 'Материально ответственное лицо', hint: '', selected: false,
  source: null, reason: '', locked: false, personal: false, position_allowed: true, ...over,
});

function file(profile: Partial<PersonnelFile['profile']> = {}): PersonnelFile {
  return {
    employee_id: 5, employee_name: 'Сейтов Айдар', company_name: null, personnel_number: null,
    position_title: null,
    department_name: null, hire_date: '2024-03-01', termination_date: null,
    employee_status: 'active', dismissed: false,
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
      category({ code: 'military', title: 'Военнообязанный или призывник', personal: true, position_allowed: false }),
    ],
    profile: {
      visible: true, gender: null, birth_date: null, age: null, age_at_hire: null,
      citizenship_kind: null, citizenship_text: null, citizenship_recognized: null,
      military_known: false, contract_known: false, position_title: null,
      position_categories: [], ...profile,
    },
    blocks: [], separate: [], summary: { missing: 0, present: 0, done: 0 }, history: [],
    owner_type: 'hr.employee', can_edit: true, sensitive_visible: true,
  };
}

describe('ProfilePanel', () => {
  beforeEach(() => {
    hr.updateCardT2.mockReset().mockResolvedValue({});
    perms.passportEdit = true;
  });

  it('пол, дата рождения и гражданство уходят в карточку одной секцией', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <ProfilePanel data={file()} employeeId={5} onPatch={vi.fn()} busy={false} />,
    );

    // Данных нет, а правящий может их внести — анкета раскрыта сама.
    await user.click(await screen.findByRole('radio', { name: 'Мужчина' }));
    await user.type(screen.getByLabelText('Дата рождения'), '01.02.2008');
    expect(await screen.findByText(/при приёме — 16/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Гражданство'), 'foreign');
    await user.click(screen.getByRole('button', { name: 'Сохранить и подобрать документы' }));

    await waitFor(() => expect(hr.updateCardT2).toHaveBeenCalledWith(5, 'personal', {
      gender: 'male', birth_date: '2008-02-01', citizenship_kind: 'foreign',
    }));
  });

  it('текст «Казахстан» без выбранного вида распознан как гражданин РК', async () => {
    renderWithProviders(
      <ProfilePanel
        data={file({ gender: 'female', birth_date: '1990-01-01', citizenship_text: 'Казахстан', citizenship_recognized: true })}
        employeeId={5} onPatch={vi.fn()} busy={false}
      />,
    );
    // Данные полные — анкета свёрнута; раскрываем.
    await userEvent.click(screen.getByRole('button', { name: /^Изменить/ }));
    expect(await screen.findByText(/«Казахстан» — распознано как гражданин РК/)).toBeInTheDocument();
  });

  it('без права правки поля только для чтения', async () => {
    perms.passportEdit = false;
    renderWithProviders(
      <ProfilePanel data={file({ gender: 'male' })} employeeId={5} onPatch={vi.fn()} busy={false} />,
    );
    await userEvent.click(screen.getByRole('button', { name: /^Изменить/ }));
    expect(await screen.findByRole('radio', { name: 'Мужчина' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Сохранить и подобрать документы' })).not.toBeInTheDocument();
  });

  it('из категории воинского учёта можно перейти в его раздел', async () => {
    const onOpenMilitary = vi.fn();
    renderWithProviders(
      <ProfilePanel data={file()} employeeId={5} onPatch={vi.fn()} busy={false}
        onOpenMilitary={onOpenMilitary} />,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Открыть раздел «Воинский учёт»' }));
    expect(onOpenMilitary).toHaveBeenCalled();
  });

  it('ручная категория уходит списком', async () => {
    const onPatch = vi.fn();
    renderWithProviders(
      <ProfilePanel data={file()} employeeId={5} onPatch={onPatch} busy={false} />,
    );
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Материально ответственное лицо' }));
    expect(onPatch).toHaveBeenCalledWith({ categories: ['mol'] });
  });

  it('возраст считается по полным годам', () => {
    expect(ageOn('2008-02-01', '2024-03-01')).toBe(16);
    expect(ageOn('2008-03-02', '2024-03-01')).toBe(15);
    expect(ageOn('2030-01-01', '2024-03-01')).toBeNull();
  });
});
