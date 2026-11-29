/**
 * Пустой список новостей — на сайте и в редакторе.
 *
 * Без поиска и фильтра пустой ответ значит «новостей пока нет»: просить
 * сбросить фильтры или говорить о «вашем запросе» там нечего. «Ничего не
 * найдено» остаётся только для заданного поиска.
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

import News from '../News';
import AdminNews from '../AdminNews';

const listNews = vi.fn();
vi.mock('@/api/cms', () => ({
  cmsApi: {
    listNews: (params: unknown) => listNews(params),
    listCategories: () => Promise.resolve({ data: [] }),
    listTags: () => Promise.resolve({ data: [] }),
  },
}));
vi.mock('@/components/Header', () => ({ Header: () => null }));
vi.mock('@/components/Footer', () => ({ Footer: () => null }));
vi.mock('@/components/BackToProfile', () => ({ BackToProfile: () => null }));
vi.mock('@/components/news/NewsEditor', () => ({ NewsEditor: () => null }));
vi.mock('@/components/news/TagsMultiSelect', () => ({ TagsMultiSelect: () => null }));

const EMPTY_PAGE = { items: [], page: 1, page_size: 12, total: 0, has_next: false };

beforeEach(() => {
  listNews.mockReset();
  listNews.mockResolvedValue({ data: EMPTY_PAGE });
});

describe('News — пустой список', () => {
  it('без поиска: «Новостей пока нет», без подсказки и кнопки сброса', async () => {
    renderWithProviders(<News />);

    expect(await screen.findByText('Новостей пока нет')).toBeInTheDocument();
    expect(screen.queryByText('Ничего не найдено')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сбросить фильтры' })).not.toBeInTheDocument();
  });

  it('с поиском: «Ничего не найдено» и сброс фильтров', async () => {
    renderWithProviders(<News />);
    await screen.findByText('Новостей пока нет');

    await userEvent.type(screen.getByPlaceholderText('Поиск по новостям…'), 'солнце');

    expect(await screen.findByText('Ничего не найдено', {}, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Сбросить фильтры' })).toBeInTheDocument();
    expect(screen.queryByText('Новостей пока нет')).not.toBeInTheDocument();
  });
});

describe('AdminNews — пустой список', () => {
  it('без поиска: «Новостей пока нет», без текста о запросе', async () => {
    renderWithProviders(<AdminNews />);

    const title = await screen.findByText('Новостей пока нет');
    const box = title.parentElement as HTMLElement;
    expect(within(box).queryByText('По вашему запросу не найдено ни одной новости.')).not.toBeInTheDocument();
    expect(within(box).getByRole('button', { name: /Создать первую новость/ })).toBeInTheDocument();
  });

  it('с поиском: «Ничего не найдено» и текст о запросе', async () => {
    renderWithProviders(<AdminNews />);
    await screen.findByText('Новостей пока нет');

    await userEvent.type(screen.getByPlaceholderText('Поиск по заголовку или анонсу'), 'x');

    expect(await screen.findByText('По вашему запросу не найдено ни одной новости.')).toBeInTheDocument();
    expect(screen.queryByText('Новостей пока нет')).not.toBeInTheDocument();
  });
});
