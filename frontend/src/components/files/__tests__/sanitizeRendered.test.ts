/**
 * Чистка отрисованного DOCX (спека волны 2, §2.4 п.3, AC-9, AC-26, AC-30, AC-31).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  collectBlobUrls,
  sanitizeRendered,
  settleImages,
  watchRendered,
} from '@/components/files/preview/sanitizeRendered';

function detached(html: string): HTMLDivElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.useRealTimers();
});

describe('sanitizeRendered', () => {
  it('удаляет опасные элементы и атрибуты', () => {
    const root = detached(`
      <p onclick="x()" onmouseover="y()">абзац</p>
      <script>alert(1)</script>
      <iframe src="https://evil"></iframe>
      <object data="x"></object>
      <embed src="x">
      <link rel="stylesheet" href="https://evil/a.css">
      <base href="https://evil/">
      <form action="https://evil"><input name="a"><button>b</button></form>
      <video src="x"></video><audio src="y"></audio>
      <svg><foreignObject><div>ф</div></foreignObject></svg>
      <img src="blob:http://x/1" srcset="https://evil/a.png 2x">
      <div background="https://evil/b.png" style="color:red">t</div>
    `);
    sanitizeRendered(root);

    for (const tag of ['script', 'iframe', 'object', 'embed', 'link', 'base', 'form', 'video', 'audio', 'input']) {
      expect(root.querySelector(tag), tag).toBeNull();
    }
    expect(root.getElementsByTagName('foreignObject')).toHaveLength(0);
    const all = [root, ...Array.from(root.querySelectorAll('*'))];
    for (const el of all) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.startsWith('on'), `${el.tagName} ${attr.name}`).toBe(false);
      }
    }
    expect(root.querySelector('img')?.hasAttribute('srcset')).toBe(false);
    expect(root.querySelector('div[background]')).toBeNull();
    expect(root.textContent).toContain('абзац');
  });

  it('ссылки: схемы и target', () => {
    const root = detached(`
      <a id="js" href="javascript:alert(1)">1</a>
      <a id="data" href="data:text/html,<b>x</b>">2</a>
      <a id="spaced" href=" JavaScript:alert(1)">3</a>
      <a id="ext" href="https://x">4</a>
      <a id="anchor" href="#p2">5</a>
      <a id="mail" href="mailto:a@b.kz">6</a>
    `);
    sanitizeRendered(root);
    expect(root.querySelector('#js')?.hasAttribute('href')).toBe(false);
    expect(root.querySelector('#data')?.hasAttribute('href')).toBe(false);
    expect(root.querySelector('#spaced')?.hasAttribute('href')).toBe(false);
    const ext = root.querySelector('#ext')!;
    expect(ext.getAttribute('href')).toBe('https://x');
    expect(ext.getAttribute('target')).toBe('_blank');
    expect(ext.getAttribute('rel')).toBe('noopener noreferrer');
    const anchor = root.querySelector('#anchor')!;
    expect(anchor.getAttribute('href')).toBe('#p2');
    expect(anchor.hasAttribute('target')).toBe(false);
    expect(root.querySelector('#mail')?.getAttribute('href')).toBe('mailto:a@b.kz');
  });

  it('картинки: только blob: и data:image/', () => {
    const root = detached(`
      <img id="evil" src="https://evil/x.png">
      <img id="blob" src="blob:http://localhost/abc">
      <img id="data" src="data:image/png;base64,AAAA">
      <img id="nosrc">
      <img id="rel" src="x.png">
    `);
    sanitizeRendered(root);
    expect(root.querySelector('#evil')).toBeNull();
    expect(root.querySelector('#blob')).not.toBeNull();
    expect(root.querySelector('#data')).not.toBeNull();
    expect(root.querySelector('#nosrc')).toBeNull();
    expect(root.querySelector('#rel')).toBeNull();
  });

  it('CSS: @import, url(), image-set', () => {
    const root = detached('<style></style><p id="p" style="background-image:url(https://evil/p.png)">x</p>');
    const style = root.querySelector('style')!;
    style.textContent = [
      '@import url(https://evil/a.css);',
      '.a { background:url(https://evil/p.png) }',
      '.b { background: url( "HTTPS://evil/p.png" ) }',
      '.c { background: url(//evil/p.png) }',
      '.d { background-image: image-set("https://evil/p.png" 1x) }',
      '.e { background: url(blob:http://localhost/b) }',
      '.f { background: url(data:image/png;base64,AAAA) }',
      '@font-face { font-family: X; src: url(data:font/woff2;base64,BBBB) }',
      '.g { width: expression(alert(1)) }',
      '.h { background: u\\72 l(https://evil/esc.png) }',
    ].join('\n');

    sanitizeRendered(root);
    const css = style.textContent ?? '';
    expect(css).not.toMatch(/@import/i);
    expect(css).not.toMatch(/evil/i);
    expect(css).toContain('.a { background:none }');
    expect(css).toContain('.b { background: none }');
    expect(css).toContain('.c { background: none }');
    expect(css).toContain('.d { background-image: none }');
    expect(css).toContain('url(blob:http://localhost/b)');
    expect(css).toContain('url(data:image/png;base64,AAAA)');
    expect(css).toContain('url(data:font/woff2;base64,BBBB)');
    expect(css).not.toMatch(/expression/i);
    expect(root.querySelector('#p')!.getAttribute('style')).toBe('background-image:none');
  });

  it('повторная чистка ничего не меняет', () => {
    const root = detached('<a href="https://x">a</a><style>.a{background:url(https://evil)}</style>');
    sanitizeRendered(root);
    const once = root.innerHTML;
    sanitizeRendered(root);
    expect(root.innerHTML).toBe(once);
  });
});

describe('collectBlobUrls', () => {
  it('collectBlobUrls без дублей', () => {
    const root = detached(`
      <img src="blob:a"><img src="blob:a"><img src="https://x"><img src="data:image/png;base64,AA">
      <style>@font-face { src: url( "blob:b" ) } .x { background: url(blob:b) }</style>
      <p style="background-image: url('blob:c')">t</p>
      <p style="background: url(https://x)">u</p>
    `);
    expect(collectBlobUrls(root)).toEqual(['blob:a', 'blob:b', 'blob:c']);
  });
});

describe('settleImages', () => {
  it('settleImages без img разрешается сразу', async () => {
    vi.useFakeTimers();
    const root = detached('<p>без картинок</p>');
    let done = false;
    void settleImages(root, { timeoutMs: 3000 }).then(() => { done = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ждёт src картинки и разрешается, когда он поставлен', async () => {
    const root = detached('<img id="i">');
    let done = false;
    const pending = settleImages(root, { timeoutMs: 3000 }).then(() => { done = true; });
    await flush();
    expect(done).toBe(false);
    root.querySelector('img')!.setAttribute('src', 'blob:late');
    await pending;
    expect(done).toBe(true);
  });

  it('по сроку разрешается и без src', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const root = detached('<img>');
    let done = false;
    void settleImages(root, { timeoutMs: 3000 }).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(2999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(done).toBe(true);
  });

  it('отмена прерывает ожидание', async () => {
    const root = detached('<img>');
    const controller = new AbortController();
    const pending = settleImages(root, { timeoutMs: 60_000, signal: controller.signal });
    controller.abort();
    await expect(pending).resolves.toBeUndefined();
  });
});

describe('watchRendered', () => {
  it('watchRendered чистит поздние узлы и не зацикливается', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.append(detached('<p id="para">абзац</p>'));

    const seen: string[] = [];
    const onBlobUrl = vi.fn((url: string) => { seen.push(url); });
    const RealObserver = globalThis.MutationObserver;
    let callbacks = 0;
    class CountingObserver extends RealObserver {
      constructor(cb: MutationCallback) {
        super((records, observer) => { callbacks += 1; cb(records, observer); });
      }
    }
    globalThis.MutationObserver = CountingObserver;
    let disconnect: () => void;
    try {
      disconnect = watchRendered(shadow, onBlobUrl);
    } finally {
      globalThis.MutationObserver = RealObserver;
    }

    const late = document.createElement('img');
    late.setAttribute('src', 'https://evil/late.png');
    const late2 = document.createElement('img');
    late2.setAttribute('src', 'blob:late2');
    const para = shadow.querySelector('#para')!;
    para.append(late, late2);
    para.setAttribute('onclick', 'alert(1)');

    await flush();
    await flush();

    expect(shadow.querySelector('img[src="https://evil/late.png"]')).toBeNull();
    expect(shadow.querySelector('img[src="blob:late2"]')).not.toBeNull();
    expect(para.hasAttribute('onclick')).toBe(false);
    expect(seen).toEqual(['blob:late2']);
    expect(callbacks).toBeGreaterThan(0);
    expect(callbacks).toBeLessThanOrEqual(3);

    disconnect();
    para.append(Object.assign(document.createElement('img'), { src: 'https://evil/after.png' }));
    await flush();
    expect(shadow.querySelector('img[src="https://evil/after.png"]')).not.toBeNull();
    host.remove();
  });
});
