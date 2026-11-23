/**
 * Файлы КП на портале (ревью 22.11, M-21; T-24): без антивируса сервер
 * загрузку не принимает — форма говорит об этом сразу, кнопки «Добавить
 * файл» нет; со сканером — обычная загрузка.
 */
import { render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '@/test/renderWithProviders';

import { FilesSection } from './FilesSection';

vi.mock('./client', async (original) => ({
  ...(await original<typeof import('./client')>()),
  portalApi: { files: vi.fn(() => Promise.resolve([])) },
}));

function renderSection(uploadsAvailable: boolean | undefined) {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <FilesSection token="tok" readOnly={false} uploadsAvailable={uploadsAvailable} onFailure={() => false} />
    </QueryClientProvider>,
  );
}

describe('FilesSection', () => {
  it('антивирус выключен — объяснение сразу, загрузки нет', async () => {
    renderSection(false);
    expect(await screen.findByText(/Приложить файлы сейчас нельзя/)).toBeInTheDocument();
    expect(screen.queryByText('Добавить файл КП')).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it('антивирус включён — кнопка загрузки и подсказка форматов', async () => {
    renderSection(true);
    expect(await screen.findByText('Добавить файл КП')).toBeInTheDocument();
    expect(screen.queryByText(/Приложить файлы сейчас нельзя/)).toBeNull();
  });
});
