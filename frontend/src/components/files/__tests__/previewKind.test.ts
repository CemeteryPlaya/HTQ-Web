/**
 * Вид предпросмотра: сначала расширение, потом mime (спека волны 2, §2.4 п.2, AC-1).
 */
import { describe, expect, it } from 'vitest';

import { exceedsLimit, MIB, previewKind } from '@/components/files/previewKind';

describe('previewKind', () => {
  it.each([
    ['application/octet-stream', 'отчёт.DOCX', 'docx'],
    ['application/vnd.ms-excel', 'a.csv', 'text'],
    ['application/vnd.ms-excel', 'a.xls', 'sheet'],
    ['image/png', 'x.svg', 'none'],
    ['image/svg+xml', 'x', 'none'],
    ['application/pdf; charset=binary', 'x', 'pdf'],
    ['', 'a.pptx', 'none'],
    ['', 'a.doc', 'none'],
    ['', 'a.zip', 'none'],
    ['text/html', 'a.html', 'none'],
    ['video/mp4', 'clip', 'video'],
    // Дополнительно к AC-1: регистр и параметры mime, виды по mime без расширения.
    ['APPLICATION/PDF', 'scan', 'pdf'],
    ['image/jpeg', 'photo', 'image'],
    ['audio/mpeg', 'voice', 'audio'],
    ['text/csv; charset=windows-1251', 'export', 'text'],
    ['application/octet-stream', 'README', 'none'],
    ['', 'Приказ.pdf', 'pdf'],
    ['', 'план.xlsx', 'sheet'],
    ['', 'clip.webm', 'video'],
    ['', 'note.md', 'text'],
  ] as const)('(%j, %j) → %s', (mime, name, kind) => {
    expect(previewKind(mime, name)).toBe(kind);
  });
});

describe('exceedsLimit', () => {
  it('известный размер сверх предела — да, ровно на пределе и неизвестный — нет', () => {
    expect(exceedsLimit('pdf', 50 * MIB + 1)).toBe(true);
    expect(exceedsLimit('pdf', 50 * MIB)).toBe(false);
    expect(exceedsLimit('docx', 20 * MIB + 1)).toBe(true);
    expect(exceedsLimit('sheet', 5 * MIB + 1)).toBe(true);
    expect(exceedsLimit('sheet', 5 * MIB)).toBe(false);
    expect(exceedsLimit('pdf', undefined)).toBe(false);
    expect(exceedsLimit('pdf', null)).toBe(false);
    expect(exceedsLimit('image', 10 ** 12)).toBe(false);
  });
});
