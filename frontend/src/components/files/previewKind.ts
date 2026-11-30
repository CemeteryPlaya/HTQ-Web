/**
 * Вид файла для предпросмотра и пределы загрузки (спека волны 2, §2.4 п.2, п.3, п.3а).
 *
 * **Сначала расширение, потом mime.** mime файлов отдела приходит от браузера
 * как есть (сервер его не проверяет), а Windows шлёт CSV как
 * `application/vnd.ms-excel` — по одному mime CSV ушёл бы в разбор книги.
 * `svg` — всегда `none`: картинка-документ с разметкой внутри приложения не
 * показывается (как `AgreementDocumentViewer` и сервер).
 */

export type PreviewKind = 'pdf' | 'image' | 'video' | 'audio' | 'text' | 'docx' | 'sheet' | 'none';

const BY_EXTENSION: Record<string, PreviewKind> = {
  pdf: 'pdf',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  bmp: 'image',
  mp4: 'video',
  webm: 'video',
  ogv: 'video',
  mp3: 'audio',
  wav: 'audio',
  ogg: 'audio',
  oga: 'audio',
  m4a: 'audio',
  aac: 'audio',
  txt: 'text',
  csv: 'text',
  tsv: 'text',
  json: 'text',
  md: 'text',
  log: 'text',
  docx: 'docx',
  xlsx: 'sheet',
  xls: 'sheet',
  // Известные, но не показываемые: без них mime решил бы за расширение
  // (`image/svg+xml` → картинка, `text/html` → текст).
  svg: 'none',
  doc: 'none',
  ppt: 'none',
  pptx: 'none',
  zip: 'none',
  rar: 'none',
  '7z': 'none',
  html: 'none',
  htm: 'none',
};

const BY_MIME: Record<string, PreviewKind> = {
  'application/pdf': 'pdf',
  'text/plain': 'text',
  'text/csv': 'text',
  'text/markdown': 'text',
  'application/json': 'text',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'sheet',
  'application/vnd.ms-excel': 'sheet',
};

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

export function previewKind(mime: string, name: string): PreviewKind {
  const ext = extensionOf(name || '');
  if (ext && ext in BY_EXTENSION) return BY_EXTENSION[ext];

  const type = (mime || '').split(';')[0].trim().toLowerCase();
  if (!type) return 'none';
  if (type in BY_MIME) return BY_MIME[type];
  if (type.startsWith('image/')) return type.startsWith('image/svg') ? 'none' : 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  return 'none';
}

/* ---------- Пределы загрузки (§2.4 п.3, п.3а) ---------- */

export const MIB = 1024 * 1024;

/** Байт сверх предела — карточка «слишком большой», без загрузки и разбора. */
export const PREVIEW_LIMITS: Partial<Record<PreviewKind, number>> = {
  pdf: 50 * MIB, // потолок scope `hr_department`
  docx: 20 * MIB,
  sheet: 5 * MIB, // разбор книги идёт на главном потоке
};

/** Текст показывается первым мебибайтом: `Range: bytes=0-1048575`. */
export const TEXT_HEAD_BYTES = MIB;

export function isKnownSize(size: number | null | undefined): size is number {
  return typeof size === 'number' && Number.isFinite(size) && size >= 0;
}

/** Известный размер больше предела вида. Неизвестный размер решает ответ. */
export function exceedsLimit(kind: PreviewKind, size: number | null | undefined): boolean {
  const limit = PREVIEW_LIMITS[kind];
  return limit !== undefined && isKnownSize(size) && size > limit;
}

/** Ответ больше предела: показывается карточка «слишком большой». */
export class PreviewTooLargeError extends Error {
  constructor() {
    super('preview: file is larger than the preview limit');
    this.name = 'PreviewTooLargeError';
  }
}

/** Ответ не 2xx. Адреса в тексте нет: в нём подпись ссылки. */
export class PreviewHttpError extends Error {
  constructor(readonly status: number) {
    super(`preview: HTTP ${status}`);
    this.name = 'PreviewHttpError';
  }
}

/**
 * Байты файла целиком, но не больше предела.
 *
 * Неизвестный размер (§2.4 п.3а): числовой `Content-Length` сверх предела
 * отменяет запрос (`controller.abort()`) до чтения тела; без него тело
 * читается, и длина сверх предела всё равно даёт `PreviewTooLargeError`.
 */
export async function fetchBytesWithinLimit(
  url: string,
  limit: number,
  controller: AbortController,
): Promise<ArrayBuffer> {
  const res = await fetch(url, { signal: controller.signal });
  if (!res.ok) throw new PreviewHttpError(res.status);
  const header = res.headers?.get?.('Content-Length');
  const declared = header === null || header === undefined || header === '' ? NaN : Number(header);
  if (Number.isFinite(declared) && declared > limit) {
    controller.abort();
    throw new PreviewTooLargeError();
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > limit) throw new PreviewTooLargeError();
  return buf;
}
