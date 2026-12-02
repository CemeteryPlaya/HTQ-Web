/**
 * Файлы отдела: папок в отделе может быть много.
 *
 * Регресс, ради которого написан тест: страница проваливалась внутрь только
 * что созданной папки и закрывала окно. Папки отдела ПЛОСКИЕ, а внутри папки
 * в пустом состоянии не было кнопки «Создать папку» — пользователь заводил
 * одну папку и упирался в тупик, считая, что больше и не бывает.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import DepartmentFiles from '@/pages/DepartmentFiles';
import { renderWithProviders } from '@/test/renderWithProviders';
import type { DepartmentFile, DepartmentFileFolder } from '@/types/fileManager';

const api = vi.hoisted(() => ({
    fetchMyFolders: vi.fn(),
    fetchDepartmentFileFolders: vi.fn(),
    fetchFolderFiles: vi.fn(),
    createDepartmentFileFolder: vi.fn(),
    uploadFile: vi.fn(),
    deleteFile: vi.fn(),
    downloadFileUrl: vi.fn(),
    fetchDepartmentFileLink: vi.fn(),
    fetchDepartmentFile: vi.fn(),
    updateDepartmentFile: vi.fn(),
    fetchSharedWithMe: vi.fn(),
    listFileShares: vi.fn(),
    shareFileWithUsers: vi.fn(),
    createFileShareLink: vi.fn(),
    revokeFileShare: vi.fn(),
    searchShareRecipients: vi.fn(),
}));
vi.mock('@/api/fileManager', () => api);

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast, dismiss: vi.fn(), toasts: [] }) }));

const DEPARTMENT = {
    id: 7,
    department: 7,
    department_name: 'ИТ',
    files_count: 0,
    created_at: '2026-08-01T10:00:00Z',
};

const folder = (id: number, name: string): DepartmentFileFolder => ({
    id,
    department: 7,
    name,
    files_count: 0,
    created_by: 1,
    created_by_name: 'Руслан Амиров',
    created_at: '2026-08-01T10:00:00Z',
});

/** Сервер хранит папки отдела — мок ведёт себя как он: создание добавляет
 *  строку, следующий список её возвращает. */
function serverWithFolders(initial: DepartmentFileFolder[] = []) {
    const stored = [...initial];
    api.fetchMyFolders.mockResolvedValue([DEPARTMENT]);
    api.fetchDepartmentFileFolders.mockImplementation(async () => [...stored]);
    api.fetchFolderFiles.mockResolvedValue([]);
    api.createDepartmentFileFolder.mockImplementation(async (_id: number, name: string) => {
        const created = folder(stored.length + 100, name);
        stored.push(created);
        return created;
    });
    return stored;
}

beforeEach(() => {
    Object.values(api).forEach((fn) => fn.mockReset());
    toast.mockReset();
});

describe('DepartmentFiles — папки отдела', () => {
    it('позволяет создать несколько папок подряд, не закрывая окно', async () => {
        const user = userEvent.setup();
        serverWithFolders();
        renderWithProviders(<DepartmentFiles />);

        await user.click(await screen.findByRole('button', { name: /Создать папку/ }));
        const dialog = await screen.findByRole('dialog');

        await user.type(within(dialog).getByPlaceholderText(/Например/), 'Регламенты');
        await user.click(within(dialog).getByRole('button', { name: 'Создать' }));

        // Окно осталось открытым и поле пустое — вторая папка набирается сразу.
        await waitFor(() => expect(within(dialog).getByPlaceholderText(/Например/)).toHaveValue(''));
        expect(screen.getByRole('dialog')).toBeInTheDocument();

        await user.type(within(dialog).getByPlaceholderText(/Например/), 'Договоры');
        await user.click(within(dialog).getByRole('button', { name: 'Создать' }));

        await waitFor(() => expect(api.createDepartmentFileFolder).toHaveBeenCalledTimes(2));
        expect(api.createDepartmentFileFolder.mock.calls.map((call) => call[1]))
            .toEqual(['Регламенты', 'Договоры']);
    }, 15000);   // сценарий из двух диалогов подряд: в одиночку ~1,3 с, но под
    // полной нагрузкой набора упирался в дефолтные 5 с vitest.

    it('после создания остаётся в корне отдела, а не проваливается в новую папку', async () => {
        const user = userEvent.setup();
        serverWithFolders();
        renderWithProviders(<DepartmentFiles />);

        await user.click(await screen.findByRole('button', { name: /Создать папку/ }));
        const dialog = await screen.findByRole('dialog');
        await user.type(within(dialog).getByPlaceholderText(/Например/), 'Регламенты');
        await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
        await waitFor(() => expect(api.createDepartmentFileFolder).toHaveBeenCalled());

        await user.click(within(dialog).getByRole('button', { name: 'Готово' }));

        // Обе папки видны в сетке корня отдела: значит, страница не ушла внутрь.
        expect(await screen.findByText('Регламенты')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'ИТ' })).toBeInTheDocument();
    });

    it('не даёт создать папку с уже занятым названием', async () => {
        const user = userEvent.setup();
        serverWithFolders([folder(1, 'Регламенты')]);
        renderWithProviders(<DepartmentFiles />);

        await user.click(await screen.findByRole('button', { name: /Создать папку/ }));
        const dialog = await screen.findByRole('dialog');
        await user.type(within(dialog).getByPlaceholderText(/Например/), 'регламенты');

        expect(await within(dialog).findByText(/уже есть/)).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: 'Создать' })).toBeDisabled();
        await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
        expect(api.createDepartmentFileFolder).not.toHaveBeenCalled();
    });

    it('предлагает создать папку и из пустой папки — там пользователь и застревал', async () => {
        const user = userEvent.setup();
        serverWithFolders([folder(1, '123')]);
        renderWithProviders(<DepartmentFiles />);

        await user.click(await screen.findByText('123'));

        // Внутри пустой папки: раньше оставалась только загрузка файла.
        const emptyState = await screen.findByText('Папка пуста');
        expect(emptyState).toBeInTheDocument();
        const createButtons = await screen.findAllByRole('button', { name: /Создать папку/ });
        expect(createButtons.length).toBeGreaterThan(1);

        // И диалог честно говорит, что папка ляжет в отдел, а не внутрь «123».
        await user.click(createButtons[createButtons.length - 1]);
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByText(/появится в отделе «ИТ»/)).toBeInTheDocument();
    });
});

// Волна 1 доработок, п.6: страница — на подложке спокойного вида `bg-page`,
// а не на прежнем градиенте, во всех трёх состояниях корня.
describe('DepartmentFiles — подложка страницы', () => {
    // Состояние → как его получить и какой текст говорит, что оно наступило.
    const states: Record<string, { arrange: () => void; marker: string }> = {
        'загрузка': {
            arrange: () => { api.fetchMyFolders.mockImplementation(() => new Promise(() => {})); },
            marker: 'Загрузка папок...',
        },
        'нет папок': {
            arrange: () => { api.fetchMyFolders.mockResolvedValue([]); },
            marker: 'Нет доступных папок',
        },
        'есть папки': {
            arrange: () => { serverWithFolders([folder(1, 'Регламенты')]); },
            marker: 'Регламенты',
        },
    };

    it.each(Object.keys(states))('корень страницы в состоянии «%s» — на bg-page', async (state) => {
        states[state].arrange();
        const { container } = renderWithProviders(<DepartmentFiles />);
        expect(await screen.findByText(states[state].marker)).toBeInTheDocument();
        const root = container.firstElementChild as HTMLElement;
        expect(root).toHaveClass('bg-page');
        expect(root).not.toHaveClass('bg-gradient-to-br');
    });
});

// Волна 5, п.1 (AC-14): пока папки грузятся, «Назад в профиль» видна и на
// телефоне — шапки, где бы ещё была дорога назад, на этом экране нет.
describe('DepartmentFiles — загрузка папок', () => {
    it('пока папки грузятся — ссылка в профиль без calm:max-md:hidden', async () => {
        api.fetchMyFolders.mockImplementation(() => new Promise(() => {}));
        renderWithProviders(<DepartmentFiles />);
        expect(await screen.findByText('Загрузка папок...')).toBeInTheDocument();
        const link = screen.getByRole('link', { name: 'Назад в профиль' });
        expect(link).toHaveAttribute('href', '/myprofile');
        expect(link.className).not.toContain('calm:max-md:hidden');
    });
});

// Волна 2, п.7а: файл открывается в предпросмотре и скачивается только по
// подписанной ссылке `department-files/<id>/link` (спека §2.5, AC-2…AC-5).
describe('DepartmentFiles — просмотр и скачивание', () => {
    const HERE = path.dirname(fileURLToPath(import.meta.url));
    const fetchMock = vi.fn();
    const createObjectURL = vi.fn(() => 'blob:preview-1');
    const revokeObjectURL = vi.fn();

    const pdf: DepartmentFile = {
        id: 41,
        folder: 7,
        file_folder: null,
        name: 'отчёт.pdf',
        file: '3f0c1a7e-0000-0000-0000-000000000041',
        file_url: '/api/media/v1/files/3f0c1a7e-0000-0000-0000-000000000041',
        file_size: 8,
        mime_type: 'application/pdf',
        uploaded_by: 1,
        uploaded_by_name: 'Руслан Амиров',
        description: '',
        created_at: '2026-08-01T10:00:00Z',
        updated_at: '2026-08-01T10:00:00Z',
    };

    function serverWithFile(file: DepartmentFile = pdf) {
        api.fetchMyFolders.mockResolvedValue([{ ...DEPARTMENT, files_count: 1 }]);
        api.fetchDepartmentFileFolders.mockResolvedValue([]);
        api.fetchFolderFiles.mockResolvedValue([file]);
    }

    beforeEach(() => {
        fetchMock.mockReset();
        createObjectURL.mockClear();
        revokeObjectURL.mockClear();
        vi.stubGlobal('fetch', fetchMock);
        Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true, writable: true });
        Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true, writable: true });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('клик по имени PDF — один fetchDepartmentFileLink inline, iframe с blob:', async () => {
        const user = userEvent.setup();
        serverWithFile();
        api.fetchDepartmentFileLink.mockResolvedValue({ url: 'https://files/41?sig=1', expires_at: '2026-11-30T10:05:00Z' });
        fetchMock.mockResolvedValue({
            ok: true,
            status: 200,
            headers: new Headers(),
            arrayBuffer: async () => new TextEncoder().encode('%PDF-1.4').buffer,
        });
        renderWithProviders(<DepartmentFiles />);

        await user.click(await screen.findByRole('button', { name: 'отчёт.pdf' }));
        const frame = await within(await screen.findByRole('dialog')).findByTitle('отчёт.pdf');
        expect(frame.tagName).toBe('IFRAME');
        expect(frame.getAttribute('src')).toBe('blob:preview-1');
        expect(api.fetchDepartmentFileLink).toHaveBeenCalledTimes(1);
        expect(api.fetchDepartmentFileLink).toHaveBeenCalledWith(41, 'inline');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe('https://files/41?sig=1');
    });

    it('«Скачать» — attachment и downloadFileUrl с выданным url', async () => {
        const user = userEvent.setup();
        serverWithFile();
        api.fetchDepartmentFileLink.mockResolvedValue({ url: 'https://files/41?sig=2&dl=1', expires_at: '2026-11-30T10:05:00Z' });
        renderWithProviders(<DepartmentFiles />);

        await user.click(await screen.findByRole('button', { name: 'Скачать' }));
        await waitFor(() => expect(api.downloadFileUrl).toHaveBeenCalledWith('https://files/41?sig=2&dl=1'));
        expect(api.fetchDepartmentFileLink).toHaveBeenCalledWith(41, 'attachment');
        expect(api.downloadFileUrl).toHaveBeenCalledTimes(1);
        expect(api.downloadFileUrl).not.toHaveBeenCalledWith(pdf.file_url);

        const source = fs.readFileSync(path.resolve(HERE, '../DepartmentFiles.tsx'), 'utf-8');
        expect(source).not.toContain('file_url');
    });

    it('ошибка ссылки 403 — тост, без скачивания', async () => {
        const user = userEvent.setup();
        serverWithFile();
        api.fetchDepartmentFileLink.mockRejectedValue({
            isAxiosError: true,
            response: { status: 403, data: { detail: 'Файлы отдела доступны только на адресе компании', code: 'company_required' } },
        });
        renderWithProviders(<DepartmentFiles />);

        await user.click(await screen.findByRole('button', { name: 'Скачать' }));
        await waitFor(() => expect(toast).toHaveBeenCalled());
        const payload = toast.mock.calls[0][0] as { description?: string; variant?: string };
        expect(payload.description).toBe('Файлы отдела доступны только на адресе компании');
        expect(payload.variant).toBe('destructive');
        expect(api.downloadFileUrl).not.toHaveBeenCalled();
    });

    it('действия видны без наведения и названы', async () => {
        serverWithFile();
        renderWithProviders(<DepartmentFiles />);

        const view = await screen.findByRole('button', { name: 'Просмотр' });
        for (const name of ['Скачать', 'Свойства', 'Удалить']) {
            expect(screen.getByRole('button', { name })).toBeInTheDocument();
        }
        const actions = view.parentElement as HTMLElement;
        expect(actions).toHaveClass('focus-within:opacity-100');
        expect(actions).toHaveClass('[@media(hover:none)]:opacity-100');
        expect(within(actions).getByRole('button', { name: 'Свойства' })).toBeInTheDocument();
    });

    it('«Свойства» открывают окно карточки файла', async () => {
        const user = userEvent.setup();
        serverWithFile();
        api.fetchDepartmentFile.mockResolvedValue({
            ...pdf,
            extension: 'pdf',
            department_name: 'ИТ',
            file_folder_name: null,
            can_edit: true,
            can_share: false,
            shares: [],
        });
        renderWithProviders(<DepartmentFiles />);

        await user.click(await screen.findByRole('button', { name: 'Свойства' }));
        const dialog = await screen.findByRole('dialog');
        expect(await within(dialog).findByText('Корень отдела')).toBeInTheDocument();
        expect(api.fetchDepartmentFile).toHaveBeenCalledWith(41);
    });
});

// Волна 2, п.7б: вкладки «Файлы отдела» | «Мне поделились» и «Поделиться»
// на каждой карточке (спека §2.6 п.2, п.4; AC-8…AC-10).
describe('DepartmentFiles — вкладки и «Поделиться»', () => {
    const file = (id: number, name: string): DepartmentFile => ({
        id,
        folder: 7,
        file_folder: null,
        name,
        file: `uuid-${id}`,
        file_url: `/api/media/v1/files/uuid-${id}`,
        file_size: 100,
        mime_type: 'image/png',
        uploaded_by: 1,
        uploaded_by_name: 'Руслан Амиров',
        description: '',
        created_at: '2026-08-01T10:00:00Z',
        updated_at: '2026-08-01T10:00:00Z',
    });

    const sharedItem = {
        share_id: 901,
        file: { ...file(77, 'Чужой отчёт.png'), extension: 'png' },
        department_name: 'Снабжение',
        shared_by_name: 'Асель Нурланова',
        expires_at: '2026-12-07T10:00:00Z',
    };

    function Location() {
        const location = useLocation();
        return <output data-testid="location">{location.pathname + location.search}</output>;
    }

    function renderAt(route: string) {
        return renderWithProviders(
            <>
                <DepartmentFiles />
                <Location />
            </>,
            { route },
        );
    }

    it('«Поделиться» на каждой карточке «Файлов отдела»', async () => {
        api.fetchMyFolders.mockResolvedValue([{ ...DEPARTMENT, files_count: 2 }]);
        api.fetchDepartmentFileFolders.mockResolvedValue([]);
        api.fetchFolderFiles.mockResolvedValue([file(1, 'a.png'), file(2, 'b.png')]);
        api.listFileShares.mockResolvedValue([]);
        renderAt('/files');

        await screen.findByRole('button', { name: 'a.png' });
        const shareButtons = screen.getAllByRole('button', { name: 'Поделиться' });
        expect(shareButtons).toHaveLength(2);

        await userEvent.click(shareButtons[1]);
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByText(/b\.png/)).toBeInTheDocument();
    });

    it('?tab=shared открывает «Мне поделились», клик — ?tab=files с прочими параметрами', async () => {
        const user = userEvent.setup();
        api.fetchMyFolders.mockResolvedValue([{ ...DEPARTMENT, files_count: 0 }]);
        api.fetchDepartmentFileFolders.mockResolvedValue([]);
        api.fetchFolderFiles.mockResolvedValue([]);
        api.fetchSharedWithMe.mockResolvedValue([sharedItem]);
        renderAt('/files?tab=shared&x=1');

        expect(await screen.findByText('Чужой отчёт.png')).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'Мне поделились' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.queryByRole('button', { name: 'Поделиться' })).toBeNull();

        await user.click(screen.getByRole('tab', { name: 'Файлы отдела' }));
        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/files?tab=files&x=1'));
        expect(await screen.findByRole('heading', { name: 'ИТ' })).toBeInTheDocument();
    });

    it('сотрудник без отдела — вкладки, общие файлы, «нет папок»', async () => {
        const user = userEvent.setup();
        api.fetchMyFolders.mockResolvedValue([]);
        api.fetchSharedWithMe.mockResolvedValue([sharedItem]);
        const { container } = renderAt('/files');

        expect(await screen.findByText('Нет доступных папок')).toBeInTheDocument();
        expect(container.firstElementChild).toHaveClass('bg-page');
        await user.click(screen.getByRole('tab', { name: 'Мне поделились' }));
        expect(await screen.findByText('Чужой отчёт.png')).toBeInTheDocument();
        expect(screen.getByTestId('location')).toHaveTextContent('/files?tab=shared');
    });
});
