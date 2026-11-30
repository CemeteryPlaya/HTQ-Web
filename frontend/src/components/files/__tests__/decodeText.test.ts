/**
 * Декодирование текста предпросмотра: строгий UTF-8, иначе windows-1251
 * (спека волны 2, §2.4 п.3, AC-29).
 */
import { describe, expect, it } from 'vitest';

import { decodeText } from '@/components/files/preview/decodeText';

const utf8 = (s: string) => new TextEncoder().encode(s);
const CP1251_PRIVET = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);

describe('decodeText', () => {
  it('UTF-8', () => {
    expect(decodeText(utf8('Привет'), false)).toEqual({ text: 'Привет', encoding: 'utf-8' });
  });

  it('windows-1251', () => {
    expect(decodeText(CP1251_PRIVET, false)).toEqual({ text: 'Привет', encoding: 'windows-1251' });
  });

  it('BOM снимается', () => {
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8('Привет')]);
    const result = decodeText(withBom, false);
    expect(result.encoding).toBe('utf-8');
    expect(result.text).toBe('Привет');
    expect(result.text).not.toContain('﻿');
  });

  it('обрезанный кусок без хвоста', () => {
    const bytes = utf8('Привет');
    const cut = bytes.slice(0, bytes.length - 1); // посреди двухбайтной «т»
    const result = decodeText(cut, true);
    expect(result).toEqual({ text: 'Приве', encoding: 'utf-8' });
    expect(result.text).not.toContain('�');
  });

  it('целый файл с битым хвостом — windows-1251', () => {
    const bytes = utf8('Привет');
    const cut = bytes.slice(0, bytes.length - 1);
    expect(decodeText(cut, false).encoding).toBe('windows-1251');
  });
});
