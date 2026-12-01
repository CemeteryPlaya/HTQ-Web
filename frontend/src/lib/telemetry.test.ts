/**
 * Телеметрия не уносит секрет из адреса страницы: токен ссылки портала
 * поставщика (`/supplier/<token>`) и токен ссылки на файл отдела (`/s/f/<token>`,
 * ручки `shared-files/<token>` и `public/files/<token>`) уходят в логи как `***`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { maskSecretUrl, reportClientError } from './telemetry';

const TOKEN = 'k3J9-token_value_0123456789abcdef0123456789';

describe('maskSecretUrl', () => {
  it('токен ссылки поставщика — ***, остальное как было', () => {
    expect(maskSecretUrl(`https://htq.group.kz/supplier/${TOKEN}`)).toBe('https://htq.group.kz/supplier/***');
    expect(maskSecretUrl(`http://group.localhost:3000/supplier/${TOKEN}?x=1#a`))
      .toBe('http://group.localhost:3000/supplier/***?x=1#a');
    expect(maskSecretUrl('https://htq.group/tender/tenders/12')).toBe('https://htq.group/tender/tenders/12');
  });

  it.each([
    [`https://htq.group/s/f/${TOKEN}`, 'https://htq.group/s/f/***'],
    [`https://htq.group/s/f/${TOKEN}?x=1#a`, 'https://htq.group/s/f/***?x=1#a'],
    [`/api/hr/v1/shared-files/${TOKEN}`, '/api/hr/v1/shared-files/***'],
    [`/api/hr/v1/shared-files/${TOKEN}?mode=inline`, '/api/hr/v1/shared-files/***?mode=inline'],
    [`https://htq.group/api/hr/v1/public/files/${TOKEN}`, 'https://htq.group/api/hr/v1/public/files/***'],
    [`/supplier/${TOKEN}`, '/supplier/***'],
    ['https://htq.group/files?tab=shared', 'https://htq.group/files?tab=shared'],
    ['/api/hr/v1/department-files/12/shares', '/api/hr/v1/department-files/12/shares'],
    ['https://htq.group/files?tab=shared&file=12', 'https://htq.group/files?tab=shared&file=12'],
  ])('%s → %s', (input, expected) => {
    expect(maskSecretUrl(input)).toBe(expected);
  });

  // Ссылка на шаблон автоматизации (волна 4, п.12; спека §2.6 п.6, AC-17).
  it('маскирует токен шаблона в адресе страницы и API, хвост /copy и query остаются; адрес раздела «Мои шаблоны» не меняется', () => {
    expect(maskSecretUrl('https://htq.group/tasks/automation/shared/AbC?x=1'))
      .toBe('https://htq.group/tasks/automation/shared/***?x=1');
    expect(maskSecretUrl('https://htq.group/api/tasks/v1/automation-templates/shared/AbC/copy'))
      .toBe('https://htq.group/api/tasks/v1/automation-templates/shared/***/copy');
    expect(maskSecretUrl('/tasks/board/department/3/automation/templates'))
      .toBe('/tasks/board/department/3/automation/templates');
    expect(maskSecretUrl('/api/tasks/v1/automation-templates/5/share'))
      .toBe('/api/tasks/v1/automation-templates/5/share');
  });
});

describe('reportClientError', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('в тело отчёта адрес уходит без токена', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    reportClientError({ message: 'boom', url: `https://htq.group/supplier/${TOKEN}` });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = String(fetchMock.mock.calls[0][1].body);
    expect(body).not.toContain(TOKEN);
    expect(JSON.parse(body).url).toBe('https://htq.group/supplier/***');
  });

  it('reportClientError маскирует url, message и stack', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    reportClientError({
      message: `Failed GET /api/hr/v1/shared-files/${TOKEN}`,
      stack: `Error: boom\n    at load (https://htq.group/s/f/${TOKEN}:1:2)`,
      url: `https://htq.group/s/f/${TOKEN}`,
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = String(fetchMock.mock.calls[0][1].body);
    expect(body).not.toContain(TOKEN);
    const parsed = JSON.parse(body);
    expect(parsed.url).toBe('https://htq.group/s/f/***');
    expect(parsed.message).toBe('Failed GET /api/hr/v1/shared-files/***');
    expect(parsed.stack).toContain('/s/f/***');
  });
});
