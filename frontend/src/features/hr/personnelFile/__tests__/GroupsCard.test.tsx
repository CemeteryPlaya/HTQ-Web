/**
 * Анкета Т-2 (группы `card/groups`): сохраняется одним PUT всех списков,
 * пустая строка не уходит, годы — числами, даты — ISO или null, а ключи,
 * которых форма не знает (старое `degree`), сохраняются как были.
 *
 * Вложения записи (24.11): скрепка у строки грузит файл документом личного
 * дела в пункт раздела и сразу сохраняет связь записи с ним (`files`, по
 * постоянному `id` строки). «Открепить» файл из дела не удаляет. У «Состава
 * семьи» скрепки нет — выключено решением пользователя.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GroupsCard } from '@/features/hr/personnelFile/GroupsCard';
import { renderWithProviders } from '@/test/renderWithProviders';
import type { FileDocument, FileFolder, FileTypeInfo } from '@/types/files';

const api = vi.hoisted(() => ({ fetch: vi.fn(), put: vi.fn() }));
vi.mock('@/api/personnelFile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/personnelFile')>()),
  fetchCardGroups: api.fetch,
  putCardGroups: api.put,
}));
const files = vi.hoisted(() => ({ list: vi.fn(), upload: vi.fn(), link: vi.fn(), remove: vi.fn() }));
vi.mock('@/api/files', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/api/files')>();
  return { ...real, filesApi: { ...real.filesApi, ...files } };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const GROUPS = {
  education: [{ id: 'row-1', institution: 'ЕНУ', degree: 'бакалавр', year_from: 2010, year_to: 2014 }],
  experience: [],
  relatives: [],
};

const type = (code: string, name: string): FileTypeInfo => ({
  code, name, formats: ['.pdf', '.jpg', '.png'], max_mb: 10, cardinality: 'multi',
  required: false, quota_group: null, can_add: true, reason: null,
});

const doc = (documentId: string, name: string, deleted = false): FileDocument => ({
  document_id: documentId, file_type: 'pf_education', file_type_name: 'Документы об образовании',
  deleted_at: deleted ? '2026-11-20T10:00:00' : null,
  current: {
    id: 11, document_id: documentId, file_type: 'pf_education', version_no: 1, is_replaced: false,
    replaced_by_id: null, name, mime: 'application/pdf', size: 1000, sha256: '', storage_key: '',
    uploaded_by_id: 1, uploaded_by_name: '', uploaded_by_department_id: null,
    uploaded_by_department_name: '', uploaded_at: '2026-11-20T10:00:00', deleted_at: null,
  },
  versions: [],
});

const folder = (over: Partial<FileFolder> = {}): FileFolder => ({
  owner_type: 'hr.employee', owner_id: '7', storage_prefix: '', can_modify: true,
  modify_reason: null, delete_is_physical: false, quotas: [],
  types: [
    type('pf_education', 'Документы об образовании и квалификации'),
    type('pf_work_record', 'Документы, подтверждающие трудовой стаж'),
  ],
  documents: [],
  ...over,
});

describe('GroupsCard', () => {
  beforeEach(() => {
    api.fetch.mockReset().mockResolvedValue(GROUPS);
    api.put.mockReset().mockImplementation(async (_id: number, body: unknown) => body);
    files.list.mockReset().mockResolvedValue(folder());
    files.upload.mockReset();
    files.link.mockReset();
    files.remove.mockReset();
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
    // У новой строки — свой постоянный ключ (к нему привязываются вложения).
    expect(body.relatives).toEqual([{
      id: expect.any(String), relation: 'супруга', full_name: '', birth_date: null, note: '', files: [],
    }]);
    // Обучение — своя карточка (этап C): анкета его не шлёт.
    expect(body).not.toHaveProperty('trainings');
    // Годы — числами, неизвестный форме ключ — как был, ключ строки — прежний.
    expect(body.education[0]).toMatchObject({ id: 'row-1', institution: 'ЕНУ', degree: 'бакалавр', year_from: 2010 });
  });

  it('без права правки — только просмотр', async () => {
    renderWithProviders(<GroupsCard employeeId={7} canEdit={false} />);
    expect(await screen.findByText('ЕНУ')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сохранить анкету' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Добавить' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Приложить файл/ })).not.toBeInTheDocument();
  });

  it('скрепка грузит файл в пункт дела и сразу сохраняет его у записи', async () => {
    files.upload.mockResolvedValue({ ...doc('doc-9', 'diplom.pdf').current });
    const { container } = renderWithProviders(<GroupsCard employeeId={7} canEdit />);
    expect(await screen.findByRole('button', { name: 'Приложить файл к записи 1' })).toBeInTheDocument();

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['%PDF'], 'diplom.pdf', { type: 'application/pdf' });
    await userEvent.upload(input, file);

    await waitFor(() => expect(files.upload).toHaveBeenCalledTimes(1));
    const [owner, employee, sent, fileType] = files.upload.mock.calls[0]!;
    expect([owner, employee, sent, fileType]).toEqual(['hr.employee', 7, file, 'pf_education']);
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(api.put.mock.calls[0]![1].education[0]).toMatchObject({ id: 'row-1', files: ['doc-9'] });
  });

  it('приложенный файл виден в строке; «открепить» не удаляет его из дела', async () => {
    api.fetch.mockResolvedValue({ ...GROUPS, education: [{ ...GROUPS.education[0], files: ['doc-1'] }] });
    files.list.mockResolvedValue(folder({ documents: [doc('doc-1', 'diplom.pdf')] }));
    renderWithProviders(<GroupsCard employeeId={7} canEdit />);

    expect(await screen.findByRole('button', { name: 'diplom.pdf' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Открепить «diplom.pdf» от записи' }));

    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(api.put.mock.calls[0]![1].education[0]).toMatchObject({ id: 'row-1', files: [] });
    expect(files.remove).not.toHaveBeenCalled();
  });

  it('удалённый из дела документ не хранится в записи', async () => {
    api.fetch.mockResolvedValue({ ...GROUPS, education: [{ ...GROUPS.education[0], files: ['doc-gone'] }] });
    files.list.mockResolvedValue(folder({ documents: [doc('doc-gone', 'old.pdf', true)] }));
    renderWithProviders(<GroupsCard employeeId={7} canEdit />);
    expect(await screen.findByRole('button', { name: 'Приложить файл к записи 1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'old.pdf' })).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Образование: Специальность 1'), 'Инженер');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить анкету' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(api.put.mock.calls[0]![1].education[0].files).toEqual([]);
  });

  it('у «Состава семьи» вложения есть (включено 26.11), как у образования и стажа', async () => {
    api.fetch.mockResolvedValue({
      education: GROUPS.education,
      experience: [{ id: 'row-2', org: 'HTQ' }],
      relatives: [{ id: 'row-3', relation: 'супруга' }],
    });
    // Тип «Документы о составе семьи» — в папке дела (files/0015).
    files.list.mockResolvedValue(folder({
      types: [...folder().types, type('pf_family', 'Документы о составе семьи')],
    }));
    renderWithProviders(<GroupsCard employeeId={7} canEdit />);
    await screen.findByDisplayValue('супруга');
    await waitFor(() => expect(screen.getAllByRole('columnheader', { name: 'Вложения' })).toHaveLength(3));
    const family = screen.getByRole('heading', { name: 'Состав семьи' }).closest('section')!;
    expect(await within(family).findByRole('button', { name: /Приложить файл/ })).toBeInTheDocument();
  });

  it('без права менять файлы дела скрепки нет, но приложенное видно', async () => {
    api.fetch.mockResolvedValue({ ...GROUPS, education: [{ ...GROUPS.education[0], files: ['doc-1'] }] });
    files.list.mockResolvedValue(folder({ can_modify: false, documents: [doc('doc-1', 'diplom.pdf')] }));
    renderWithProviders(<GroupsCard employeeId={7} canEdit />);
    expect(await screen.findByRole('button', { name: 'diplom.pdf' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Приложить файл/ })).not.toBeInTheDocument();
  });
});
