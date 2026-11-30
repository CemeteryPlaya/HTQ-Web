/**
 * Общий предпросмотр файла (спека волны 2, §2.4, AC-2…AC-31).
 *
 * `docx-preview` замокан (`renderAsync` — шпион), `xlsx` — настоящий;
 * `fetch`, `URL.createObjectURL` и `URL.revokeObjectURL` — моки.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';

import { FilePreview, FilePreviewBody, PreviewLinkError } from '@/components/files/FilePreview';
import { MIB } from '@/components/files/previewKind';

const mocks = vi.hoisted(() => ({
  renderAsync: vi.fn(),
  reportApiError: vi.fn(),
  downloadFileUrl: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('docx-preview', () => ({ renderAsync: mocks.renderAsync }));
vi.mock('@/lib/apiError', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/apiError')>()),
  reportApiError: mocks.reportApiError,
}));
vi.mock('@/api/fileManager', () => ({ downloadFileUrl: mocks.downloadFileUrl }));
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mocks.toast, dismiss: vi.fn(), toasts: [] }),
  toast: mocks.toast,
}));

/* ---------- Окружение ---------- */

const fetchMock = vi.fn();
let blobCounter = 0;
const createObjectURL = vi.fn((_obj: Blob) => `blob:mock-${(blobCounter += 1)}`);
const revokeObjectURL = vi.fn();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILES_DIR = path.resolve(HERE, '..');

interface FakeResponseInit {
  status?: number;
  headers?: Record<string, string>;
}

function bytesOf(body: string | Uint8Array | ArrayBuffer): Uint8Array {
  if (typeof body === 'string') return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  return new Uint8Array(body);
}

function fakeResponse(body: string | Uint8Array | ArrayBuffer = '', init: FakeResponseInit = {}) {
  const status = init.status ?? 200;
  const bytes = bytesOf(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(init.headers ?? {}),
    arrayBuffer: vi.fn(async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
  };
}

/** Ответ, который не приходит: отдаёт сигнал запроса для проверки отмены. */
function hangingFetch() {
  const signals: AbortSignal[] = [];
  fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
    if (init?.signal) signals.push(init.signal);
    return new Promise(() => {});
  });
  return signals;
}

function linkMock(...urls: string[]) {
  let i = 0;
  return vi.fn(async (_mode: 'inline' | 'attachment') => {
    const url = urls[Math.min(i, urls.length - 1)] ?? `https://files/x${i}`;
    i += 1;
    return { url };
  });
}

interface HarnessProps {
  name: string;
  mime?: string;
  size?: number | null;
  loadLink: (mode: 'inline' | 'attachment') => Promise<{ url: string }>;
  onOpenChange?: (open: boolean) => void;
}

function Harness({ name, mime = '', size, loadLink, onOpenChange }: HarnessProps) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>reopen</button>
      <FilePreview
        open={open}
        onOpenChange={(next) => {
          onOpenChange?.(next);
          setOpen(next);
        }}
        name={name}
        mime={mime}
        size={size}
        loadLink={loadLink}
      />
    </>
  );
}

async function closeDialog() {
  const [close] = screen.getAllByRole('button', { name: /close|закрыть/i });
  await act(async () => {
    fireEvent.click(close);
  });
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  blobCounter = 0;
  fetchMock.mockReset();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  mocks.renderAsync.mockReset();
  mocks.reportApiError.mockReset();
  mocks.downloadFileUrl.mockReset();
  mocks.toast.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true, writable: true });
  Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true, writable: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (navigator as unknown as Record<string, unknown>).pdfViewerEnabled;
});

/* ---------- PDF ---------- */

describe('FilePreview — PDF', () => {
  it('PDF — одна выдача inline, fetch и iframe с blob:', async () => {
    const loadLink = linkMock('https://files/report.pdf?sig=1');
    fetchMock.mockResolvedValue(fakeResponse('%PDF-1.4'));
    render(<Harness name="отчёт.pdf" mime="application/pdf" size={8} loadLink={loadLink} />);

    const frame = await screen.findByTitle('отчёт.pdf');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame.getAttribute('src')).toMatch(/^blob:/);
    expect(loadLink).toHaveBeenCalledTimes(1);
    expect(loadLink).toHaveBeenCalledWith('inline');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://files/report.pdf?sig=1');
    const blob = createObjectURL.mock.calls[0][0];
    expect(blob.type).toBe('application/pdf');
  });

  it('PDF больше 50 МиБ — без fetch', async () => {
    const loadLink = linkMock('https://files/big.pdf');
    render(<Harness name="big.pdf" mime="application/pdf" size={50 * MIB + 1} loadLink={loadLink} />);
    expect(await screen.findByText('Файл слишком большой для предпросмотра')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getAllByRole('button', { name: 'Скачать' }).length).toBeGreaterThan(0);
  });

  it('закрытие — revokeObjectURL, во время fetch — abort', async () => {
    fetchMock.mockResolvedValue(fakeResponse('%PDF'));
    render(<Harness name="a.pdf" size={4} loadLink={linkMock('https://files/a.pdf')} />);
    const frame = await screen.findByTitle('a.pdf');
    const blobUrl = frame.getAttribute('src');
    await closeDialog();
    expect(revokeObjectURL).toHaveBeenCalledWith(blobUrl);

    const signals = hangingFetch();
    fireEvent.click(screen.getByRole('button', { name: 'reopen' }));
    await waitFor(() => expect(signals).toHaveLength(1));
    await closeDialog();
    expect(signals[0].aborted).toBe(true);
  });

  it('ошибка fetch PDF — «Повторить» выдаёт заново', async () => {
    const loadLink = linkMock('https://files/a.pdf?s=1', 'https://files/a.pdf?s=2');
    fetchMock.mockResolvedValueOnce(fakeResponse('', { status: 401 }));
    fetchMock.mockResolvedValueOnce(fakeResponse('%PDF'));
    render(<Harness name="a.pdf" size={4} loadLink={loadLink} />);

    expect(await screen.findByText('Не удалось открыть файл')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    await screen.findByTitle('a.pdf');
    expect(loadLink).toHaveBeenCalledTimes(2);
    expect(loadLink.mock.calls.map((c) => c[0])).toEqual(['inline', 'inline']);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['https://files/a.pdf?s=1', 'https://files/a.pdf?s=2']);
  });

  it('pdfViewerEnabled=false — карточка «Открыть / Скачать»', async () => {
    Object.defineProperty(navigator, 'pdfViewerEnabled', { value: false, configurable: true });
    const loadLink = linkMock('https://files/a.pdf?inline', 'https://files/a.pdf?dl=1');
    render(<Harness name="a.pdf" size={4} loadLink={loadLink} />);

    expect(await screen.findByText('Браузер не показывает PDF внутри страницы')).toBeInTheDocument();
    const open = screen.getByRole('link', { name: 'Открыть' });
    expect(open).toHaveAttribute('href', 'https://files/a.pdf?inline');
    expect(open).toHaveAttribute('target', '_blank');
    expect(open).toHaveAttribute('rel', 'noopener noreferrer');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')).toBeNull();

    const card = screen.getByText('Браузер не показывает PDF внутри страницы').closest('[data-preview-card]') as HTMLElement;
    await userEvent.click(within(card).getByRole('button', { name: 'Скачать' }));
    await waitFor(() => expect(mocks.downloadFileUrl).toHaveBeenCalledWith('https://files/a.pdf?dl=1'));
    expect(loadLink).toHaveBeenLastCalledWith('attachment');
  });

  it.each([true, undefined])('pdfViewerEnabled=%s — iframe с blob:', async (value) => {
    if (value !== undefined) Object.defineProperty(navigator, 'pdfViewerEnabled', { value, configurable: true });
    fetchMock.mockResolvedValue(fakeResponse('%PDF'));
    render(<Harness name="a.pdf" size={4} loadLink={linkMock('https://files/a.pdf')} />);
    const frame = await screen.findByTitle('a.pdf');
    expect(frame.getAttribute('src')).toMatch(/^blob:/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

/* ---------- Картинка, видео ---------- */

describe('FilePreview — картинка и плеер', () => {
  it('картинка — зум 25…400 %', async () => {
    const user = userEvent.setup();
    render(<Harness name="photo.png" mime="image/png" loadLink={linkMock('https://files/p.png')} />);
    const img = await screen.findByRole('img', { name: 'photo.png' });
    expect(img).toHaveAttribute('src', 'https://files/p.png');

    const plus = screen.getByRole('button', { name: 'Увеличить' });
    const minus = screen.getByRole('button', { name: 'Уменьшить' });
    for (let i = 0; i < 12; i += 1) await user.click(plus);
    expect(screen.getByTestId('preview-zoom')).toHaveTextContent('400 %');
    expect(plus).toBeDisabled();
    await user.click(plus);
    expect(img).toHaveAttribute('data-zoom', '4');

    for (let i = 0; i < 20; i += 1) if (!(minus as HTMLButtonElement).disabled) await user.click(minus);
    expect(screen.getByTestId('preview-zoom')).toHaveTextContent('25 %');
    expect(minus).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Исходный масштаб' }));
    expect(img).toHaveAttribute('data-zoom', '1');
  });

  it('видео — повтор ссылки на первый error, карточка на второй', async () => {
    const loadLink = linkMock('https://files/v.mp4?s=1', 'https://files/v.mp4?s=2', 'https://files/v.mp4?dl');
    render(<Harness name="clip.mp4" mime="video/mp4" loadLink={loadLink} />);
    const video = (await waitFor(() => {
      const el = document.querySelector('video');
      expect(el).not.toBeNull();
      return el!;
    })) as HTMLVideoElement;
    expect(video.getAttribute('src')).toBe('https://files/v.mp4?s=1');
    expect(video).toHaveAttribute('controls');

    video.currentTime = 42;
    fireEvent.error(video);
    await waitFor(() => expect(video.getAttribute('src')).toBe('https://files/v.mp4?s=2'));
    expect(loadLink).toHaveBeenCalledTimes(2);
    expect(loadLink.mock.calls[1][0]).toBe('inline');
    expect(video.currentTime).toBe(42);

    fireEvent.error(video);
    expect(await screen.findByText('Не удалось воспроизвести')).toBeInTheDocument();
    const card = screen.getByText('Не удалось воспроизвести').closest('[data-preview-card]') as HTMLElement;
    expect(within(card).getByRole('button', { name: 'Скачать' })).toBeInTheDocument();
    expect(loadLink).toHaveBeenCalledTimes(2);
  });
});

/* ---------- Текст ---------- */

describe('FilePreview — текст', () => {
  it('текст до 1 МиБ без Range, script — текстом', async () => {
    fetchMock.mockResolvedValue(fakeResponse('<script>alert(1)</script>'));
    render(<Harness name="a.txt" mime="text/plain" size={25} loadLink={linkMock('https://files/a.txt')} />);
    expect(await screen.findByText('<script>alert(1)</script>')).toBeInTheDocument();
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string> | undefined)?.Range).toBeUndefined();
    expect(screen.getByRole('dialog').querySelector('script')).toBeNull();
    expect(screen.queryByText('Показан первый 1 МБ')).toBeNull();
  });

  it('текст больше 1 МиБ — Range и пометка', async () => {
    fetchMock.mockResolvedValue(fakeResponse('начало', { status: 206, headers: { 'Content-Range': 'bytes 0-1048575/3000000' } }));
    render(<Harness name="big.log" size={3_000_000} loadLink={linkMock('https://files/big.log')} />);
    expect(await screen.findByText('Показан первый 1 МБ')).toBeInTheDocument();
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).Range).toBe('bytes=0-1048575');
  });

  it('CSV в windows-1251 — русские буквы и подпись кодировки', async () => {
    fetchMock.mockResolvedValue(fakeResponse(new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])));
    render(<Harness name="a.csv" mime="application/vnd.ms-excel" size={6} loadLink={linkMock('https://files/a.csv')} />);
    expect(await screen.findByText('Привет')).toBeInTheDocument();
    expect(screen.getByText('Кодировка: Windows-1251')).toBeInTheDocument();
  });

  it('закрытие во время fetch — abort без предупреждений React', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const signals = hangingFetch();
      render(<Harness name="a.txt" size={10} loadLink={linkMock('https://files/a.txt')} />);
      await waitFor(() => expect(signals).toHaveLength(1));
      await closeDialog();
      await flush();
      expect(signals[0].aborted).toBe(true);
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});

/* ---------- DOCX ---------- */

function docxHost(): HTMLElement {
  const host = document.querySelector('[data-testid="docx-host"]') as HTMLElement | null;
  expect(host).not.toBeNull();
  return host!;
}

/** Элемент теневого корня хоста DOCX; корня ещё нет — тоже провал. */
function inShadow(selector: string): Element | null {
  const shadow = docxHost().shadowRoot;
  expect(shadow).toBeInstanceOf(ShadowRoot);
  return shadow!.querySelector(selector);
}

describe('FilePreview — DOCX', () => {
  it('DOCX — отсоединённый узел, опции, теневой корень, внешняя картинка вычищена', async () => {
    let connectedAtCall: boolean | null = null;
    let container: HTMLElement | null = null;
    mocks.renderAsync.mockImplementation(async (_buf: ArrayBuffer, body: HTMLElement) => {
      connectedAtCall = body.isConnected;
      container = body;
      const style = document.createElement('style');
      style.textContent = '.docx { color: red } @import url(https://evil/a.css);';
      const p = document.createElement('p');
      p.textContent = 'Текст документа';
      const evil = document.createElement('img');
      evil.setAttribute('src', 'https://evil/x.png');
      body.append(style, p, evil);
    });
    fetchMock.mockResolvedValue(fakeResponse(new Uint8Array([1, 2, 3])));
    render(<Harness name="договор.docx" size={3} loadLink={linkMock('https://files/d.docx')} />);

    await waitFor(() => expect(inShadow('p')?.textContent).toContain('Текст документа'));
    const [buf, body, styleContainer, options] = mocks.renderAsync.mock.calls[0];
    expect(buf).toBeInstanceOf(ArrayBuffer);
    expect(connectedAtCall).toBe(false);
    expect(styleContainer).toBe(body);
    expect(options).toMatchObject({ className: 'docx-preview', inWrapper: true, renderAltChunks: false, useBase64URL: false });

    const shadow = docxHost().shadowRoot!;
    expect(shadow.contains(container)).toBe(true);
    expect(Array.from(document.querySelectorAll('style')).some((s) => s.textContent?.includes('.docx'))).toBe(false);
    expect(shadow.querySelector('img[src="https://evil/x.png"]')).toBeNull();
    expect(shadow.querySelector('style')?.textContent).not.toMatch(/@import/);
  });

  it('DOCX — blob: освобождаются при закрытии', async () => {
    mocks.renderAsync.mockImplementation(async (_buf: ArrayBuffer, body: HTMLElement) => {
      const img = document.createElement('img');
      img.setAttribute('src', 'blob:a');
      const style = document.createElement('style');
      style.textContent = '@font-face { font-family: F; src: url(blob:b) }';
      body.append(style, img);
    });
    fetchMock.mockResolvedValue(fakeResponse(new Uint8Array([1])));
    render(<Harness name="a.docx" size={1} loadLink={linkMock('https://files/a.docx')} />);
    await waitFor(() => expect(inShadow('img[src="blob:a"]')).toBeInstanceOf(HTMLImageElement));
    const shadow = docxHost().shadowRoot!;

    await closeDialog();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:a');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:b');
    expect(shadow.childNodes.length).toBe(0);
  });

  it('DOCX — поздние картинки и наблюдатель', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.renderAsync.mockImplementation(async (_buf: ArrayBuffer, body: HTMLElement) => {
      const p = document.createElement('p');
      p.textContent = 'Документ';
      const img = document.createElement('img');
      body.append(p, img);
      setTimeout(() => img.setAttribute('src', 'blob:late'), 50);
    });
    fetchMock.mockResolvedValue(fakeResponse(new Uint8Array([1])));
    render(<Harness name="a.docx" size={1} loadLink={linkMock('https://files/a.docx')} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(60); });
    await waitFor(() => expect(inShadow('img[src="blob:late"]')).toBeInstanceOf(HTMLImageElement));

    const shadow = docxHost().shadowRoot!;
    const para = shadow.querySelector('p')!;
    const evil = document.createElement('img');
    evil.setAttribute('src', 'https://evil/late.png');
    const late2 = document.createElement('img');
    late2.setAttribute('src', 'blob:late2');
    await act(async () => {
      para.append(evil, late2);
      para.setAttribute('onclick', 'alert(1)');
      await Promise.resolve();
    });
    await act(async () => { await Promise.resolve(); });
    expect(shadow.querySelector('img[src="https://evil/late.png"]')).toBeNull();
    expect(para.hasAttribute('onclick')).toBe(false);
    expect(shadow.querySelector('img[src="blob:late2"]')).not.toBeNull();

    await closeDialog();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:late');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:late2');
  });

  it('DOCX — картинка без src по сроку убрана, документ показан', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.renderAsync.mockImplementation(async (_buf: ArrayBuffer, body: HTMLElement) => {
      const p = document.createElement('p');
      p.textContent = 'Документ без картинки';
      body.append(p, document.createElement('img'));
    });
    fetchMock.mockResolvedValue(fakeResponse(new Uint8Array([1])));
    render(<Harness name="a.docx" size={1} loadLink={linkMock('https://files/a.docx')} />);
    await waitFor(() => expect(mocks.renderAsync).toHaveBeenCalled());
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    await waitFor(() => expect(inShadow('p')?.textContent).toContain('Документ без картинки'));
    expect(docxHost().shadowRoot!.querySelector('img')).toBeNull();
  });

  it('DOCX — disconnect раньше revokeObjectURL', async () => {
    const disconnectSpy = vi.spyOn(MutationObserver.prototype, 'disconnect');
    try {
      mocks.renderAsync.mockImplementation(async (_buf: ArrayBuffer, body: HTMLElement) => {
        const img = document.createElement('img');
        img.setAttribute('src', 'blob:a');
        body.append(img);
      });
      fetchMock.mockResolvedValue(fakeResponse(new Uint8Array([1])));
      render(<Harness name="a.docx" size={1} loadLink={linkMock('https://files/a.docx')} />);
      await waitFor(() => expect(inShadow('img')).toBeInstanceOf(HTMLImageElement));
      const before = disconnectSpy.mock.calls.length;

      await closeDialog();
      const disconnects = disconnectSpy.mock.invocationCallOrder.slice(before);
      expect(disconnects.length).toBeGreaterThan(0);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:a');
      expect(disconnects[0]).toBeLessThan(Math.min(...revokeObjectURL.mock.invocationCallOrder));
    } finally {
      disconnectSpy.mockRestore();
    }
  });
});

/* ---------- Пределы и неизвестный размер ---------- */

describe('FilePreview — пределы', () => {
  it('пределы DOCX и таблицы — без fetch и import, ровно на пределе — fetch', async () => {
    const first = render(<Harness name="big.docx" size={20 * MIB + 1} loadLink={linkMock('https://files/a')} />);
    expect(await screen.findByText('Файл слишком большой для предпросмотра')).toBeInTheDocument();
    first.unmount();
    const second = render(<Harness name="big.xlsx" size={5 * MIB + 1} loadLink={linkMock('https://files/b')} />);
    expect(await screen.findByText('Файл слишком большой для предпросмотра')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.renderAsync).not.toHaveBeenCalled();
    second.unmount();

    fetchMock.mockImplementation(() => new Promise(() => {}));
    const third = render(<Harness name="ok.xlsx" size={5 * MIB} loadLink={linkMock('https://files/c')} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    third.unmount();
    render(<Harness name="ok.docx" size={20 * MIB} loadLink={linkMock('https://files/d')} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it('неизвестный size: Content-Length, длина тела, 416, 206, пустой файл', async () => {
    // PDF без size, Content-Length сверх предела — запрос отменён, тело не читается.
    let pdfSignal: AbortSignal | undefined;
    const pdfResponse = fakeResponse('', { headers: { 'Content-Length': String(50 * MIB + 1) } });
    fetchMock.mockImplementationOnce(async (_u: string, init?: RequestInit) => {
      pdfSignal = init?.signal ?? undefined;
      return pdfResponse;
    });
    const pdf = render(<Harness name="a.pdf" loadLink={linkMock('https://files/a.pdf')} />);
    expect(await screen.findByText('Файл слишком большой для предпросмотра')).toBeInTheDocument();
    expect(pdfSignal?.aborted).toBe(true);
    expect(pdfResponse.arrayBuffer).not.toHaveBeenCalled();
    pdf.unmount();

    // DOCX без size и без Content-Length: длина тела сверх предела.
    fetchMock.mockResolvedValueOnce(fakeResponse(new Uint8Array(20 * MIB + 1)));
    const docx = render(<Harness name="a.docx" loadLink={linkMock('https://files/a.docx')} />);
    expect(await screen.findByText('Файл слишком большой для предпросмотра')).toBeInTheDocument();
    expect(mocks.renderAsync).not.toHaveBeenCalled();
    docx.unmount();

    // Текст без size: 416 → повтор без Range, показан целиком.
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(fakeResponse('', { status: 416 }));
    fetchMock.mockResolvedValueOnce(fakeResponse('короткий'));
    const t416 = render(<Harness name="a.txt" loadLink={linkMock('https://files/a.txt')} />);
    expect(await screen.findByText('короткий')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(((fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>).Range).toBe('bytes=0-1048575');
    expect(((fetchMock.mock.calls[1][1] as RequestInit).headers as Record<string, string> | undefined)?.Range).toBeUndefined();
    expect(screen.queryByText('Показан первый 1 МБ')).toBeNull();
    t416.unmount();

    // 206 с итогом больше 1 МиБ — пометка; ровно 1 МиБ — без пометки.
    fetchMock.mockResolvedValueOnce(fakeResponse('голова', { status: 206, headers: { 'Content-Range': 'bytes 0-1048575/5000000' } }));
    const t206 = render(<Harness name="a.txt" loadLink={linkMock('https://files/a.txt')} />);
    expect(await screen.findByText('голова')).toBeInTheDocument();
    expect(screen.getByText('Показан первый 1 МБ')).toBeInTheDocument();
    t206.unmount();

    fetchMock.mockResolvedValueOnce(fakeResponse('ровно', { status: 206, headers: { 'Content-Range': 'bytes 0-1048575/1048576' } }));
    const tExact = render(<Harness name="a.txt" loadLink={linkMock('https://files/a.txt')} />);
    expect(await screen.findByText('ровно')).toBeInTheDocument();
    expect(screen.queryByText('Показан первый 1 МБ')).toBeNull();
    tExact.unmount();

    // Пустой файл — без запроса.
    fetchMock.mockReset();
    render(<Harness name="a.txt" size={0} loadLink={linkMock('https://files/a.txt')} />);
    expect(await screen.findByText('Файл пуст')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/* ---------- Таблица ---------- */

describe('FilePreview — таблица', () => {
  it('ячейка таблицы с HTML — текстом', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Имя', 'Значение'], ['<img src=x onerror=alert(1)>', '2']]), 'Лист1');
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    fetchMock.mockResolvedValue(fakeResponse(buf));
    render(<Harness name="t.xlsx" size={buf.byteLength} loadLink={linkMock('https://files/t.xlsx')} />);

    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(table.querySelector('img')).toBeNull();
    expect(within(table).getByText('Значение')).toBeInTheDocument();
  });
});

/* ---------- Прочее, скачивание, жизненный цикл ---------- */

describe('FilePreview — действия и жизненный цикл', () => {
  it('zip — «Предпросмотр недоступен», Скачать', async () => {
    const loadLink = linkMock('https://files/a.zip?dl=1');
    render(<Harness name="a.zip" mime="application/zip" size={10} loadLink={loadLink} />);
    expect(await screen.findByText('Предпросмотр недоступен для этого типа файла')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    const card = screen.getByText('Предпросмотр недоступен для этого типа файла').closest('[data-preview-card]') as HTMLElement;
    await userEvent.click(within(card).getByRole('button', { name: 'Скачать' }));
    await waitFor(() => expect(mocks.downloadFileUrl).toHaveBeenCalledWith('https://files/a.zip?dl=1'));
    expect(loadLink).toHaveBeenCalledWith('attachment');
  });

  it('Скачать в шапке — attachment и downloadFileUrl', async () => {
    const loadLink = linkMock('https://files/p.png', 'https://files/p.png?dl=1');
    render(<Harness name="p.png" loadLink={loadLink} />);
    await screen.findByRole('img', { name: 'p.png' });
    await userEvent.click(screen.getByRole('button', { name: 'Скачать файл' }));
    await waitFor(() => expect(mocks.downloadFileUrl).toHaveBeenCalledWith('https://files/p.png?dl=1'));
    expect(loadLink.mock.calls.map((c) => c[0])).toEqual(['inline', 'attachment']);
  });

  it('повторное открытие — новая выдача', async () => {
    const loadLink = linkMock('https://files/p.png?1', 'https://files/p.png?2');
    render(<Harness name="p.png" loadLink={loadLink} />);
    await screen.findByRole('img', { name: 'p.png' });
    await closeDialog();
    fireEvent.click(screen.getByRole('button', { name: 'reopen' }));
    const img = await screen.findByRole('img', { name: 'p.png' });
    expect(img).toHaveAttribute('src', 'https://files/p.png?2');
    expect(loadLink).toHaveBeenCalledTimes(2);
  });

  it('ошибка loadLink — reportApiError и «Повторить»', async () => {
    const loadLink = vi.fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ url: 'https://files/p.png' });
    render(<Harness name="p.png" loadLink={loadLink} />);
    expect(await screen.findByText('Не удалось открыть файл')).toBeInTheDocument();
    expect(mocks.reportApiError).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(await screen.findByRole('img', { name: 'p.png' })).toBeInTheDocument();
    expect(loadLink).toHaveBeenCalledTimes(2);
  });

  it('PreviewLinkError — текст без reportApiError, retryable решает «Повторить»', async () => {
    // «Скачать» отвергнуто — тост с текстом.
    const loadDownload = vi.fn(async (mode: 'inline' | 'attachment') => {
      if (mode === 'attachment') throw new PreviewLinkError('Ссылка не работает', false);
      return { url: 'https://files/p.png' };
    });
    const first = render(<Harness name="p.png" loadLink={loadDownload} />);
    await screen.findByRole('img', { name: 'p.png' });
    await userEvent.click(screen.getByRole('button', { name: 'Скачать файл' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(JSON.stringify(mocks.toast.mock.calls[0][0])).toContain('Ссылка не работает');
    expect(mocks.reportApiError).not.toHaveBeenCalled();
    expect(mocks.downloadFileUrl).not.toHaveBeenCalled();
    first.unmount();

    // Повтор плеера отвергнут с retryable: true — карточка с текстом и «Повторить».
    const retryable = vi.fn()
      .mockResolvedValueOnce({ url: 'https://files/v.mp4?1' })
      .mockRejectedValueOnce(new PreviewLinkError('Повторите через 30 с.', true));
    const second = render(<Harness name="v.mp4" loadLink={retryable} />);
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    fireEvent.error(document.querySelector('video')!);
    expect(await screen.findByText('Повторите через 30 с.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(mocks.reportApiError).not.toHaveBeenCalled();
    second.unmount();

    // retryable: false — без «Повторить».
    const final = vi.fn()
      .mockResolvedValueOnce({ url: 'https://files/v.mp4?1' })
      .mockRejectedValueOnce(new PreviewLinkError('Ссылка не работает', false));
    render(<Harness name="v.mp4" loadLink={final} />);
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    fireEvent.error(document.querySelector('video')!);
    expect(await screen.findByText('Ссылка не работает')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull();
  });

  it('FilePreviewBody с initialUrl — без loadLink при монтировании', async () => {
    const loadLink = vi.fn();
    const img = render(<FilePreviewBody name="p.png" mime="image/png" loadLink={loadLink} initialUrl="https://files/first.png" />);
    expect(await screen.findByRole('img', { name: 'p.png' })).toHaveAttribute('src', 'https://files/first.png');
    expect(loadLink).not.toHaveBeenCalled();
    img.unmount();

    fetchMock.mockResolvedValue(fakeResponse('%PDF'));
    render(<FilePreviewBody name="a.pdf" mime="application/pdf" size={4} loadLink={loadLink} initialUrl="https://files/first.pdf" />);
    const frame = await screen.findByTitle('a.pdf');
    expect(frame.getAttribute('src')).toMatch(/^blob:/);
    expect(fetchMock).toHaveBeenCalledWith('https://files/first.pdf', expect.anything());
    expect(loadLink).not.toHaveBeenCalled();
  });

  it('Esc, доступные имена, одна кнопка закрытия', async () => {
    const onOpenChange = vi.fn();
    const view = render(<Harness name="p.png" loadLink={linkMock('https://files/p.png')} onOpenChange={onOpenChange} />);
    await screen.findByRole('img', { name: 'p.png' });
    for (const name of ['Увеличить', 'Уменьшить', 'Исходный масштаб', 'Скачать файл']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    const closes = screen.getAllByRole('button', { name: /close|закрыть/i });
    expect(closes).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    view.unmount();

    onOpenChange.mockClear();
    const again = render(<Harness name="p.png" loadLink={linkMock('https://files/p.png')} onOpenChange={onOpenChange} />);
    await screen.findByRole('img', { name: 'p.png' });
    fireEvent.click(screen.getAllByRole('button', { name: /close|закрыть/i })[0]);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    again.unmount();

    render(<FilePreviewBody name="p.png" mime="image/png" loadLink={vi.fn()} initialUrl="https://files/p.png" />);
    await screen.findByRole('img', { name: 'p.png' });
    expect(screen.queryAllByRole('button', { name: /close|закрыть/i })).toHaveLength(0);
  });

  it('во весь экран в спокойном виде', async () => {
    render(<Harness name="p.png" loadLink={linkMock('https://files/p.png')} />);
    const dialog = await screen.findByRole('dialog');
    const classes = dialog.className.split(/\s+/);
    for (const cls of ['calm:max-sm:top-0', 'calm:max-sm:h-[100dvh]', 'calm:max-sm:max-h-none', 'calm:max-sm:before:hidden', 'max-h-none']) {
      expect(classes, cls).toContain(cls);
    }
    for (const cls of ['calm:max-sm:top-auto', 'calm:max-sm:max-h-[92dvh]', 'calm:max-sm:rounded-t-[20px]', 'max-h-[90vh]', 'max-w-lg']) {
      expect(classes, cls).not.toContain(cls);
    }
  });
});

/* ---------- Ленивость по исходникам ---------- */

describe('ленивость по исходникам', () => {
  const sources = [
    'FilePreview.tsx',
    'previewKind.ts',
    ...fs.readdirSync(path.join(FILES_DIR, 'preview')).map((f) => `preview/${f}`),
  ];
  const read = (rel: string) => fs.readFileSync(path.join(FILES_DIR, rel), 'utf-8');

  it('нет статического импорта xlsx и docx-preview', () => {
    for (const rel of sources) {
      const text = read(rel);
      expect(text, rel).not.toMatch(/from\s+['"]xlsx['"]/);
      expect(text, rel).not.toMatch(/from\s+['"]docx-preview['"]/);
    }
  });

  it("import('xlsx') — только в sheetData.ts, import('docx-preview') — только в DocxView.tsx", () => {
    const withXlsx = sources.filter((rel) => /import\(\s*['"]xlsx['"]\s*\)/.test(read(rel)));
    const withDocx = sources.filter((rel) => /import\(\s*['"]docx-preview['"]\s*\)/.test(read(rel)));
    expect(withXlsx).toEqual(['preview/sheetData.ts']);
    expect(withDocx).toEqual(['preview/DocxView.tsx']);
  });
});
