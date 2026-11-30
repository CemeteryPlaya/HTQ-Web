/**
 * Чистка документа, отрисованного `docx-preview` (спека волны 2, §2.4 п.3).
 *
 * Документ рисуется в отсоединённый узел, потом — `settleImages` (картинки
 * получают `src` отложенной задачей библиотеки), `sanitizeRendered`,
 * `collectBlobUrls` и вставка в теневой корень, где второй рубеж —
 * `watchRendered`. Правила одинаковые на обоих рубежах и идемпотентны:
 * повторный проход по чистому узлу ничего не меняет и не порождает мутаций,
 * поэтому наблюдатель не зацикливается.
 *
 * Основная защита от внешних запросов — то, что библиотека сама ставит
 * встроенным картинкам и шрифтам адреса `blob:` (`useBase64URL: false`), а
 * всё прочее удаляется до вставки в документ страницы.
 */

const DROP_TAGS = new Set([
  'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'link', 'meta', 'base',
  'form', 'input', 'button', 'textarea', 'select', 'video', 'audio', 'source', 'track', 'portal',
  'foreignobject',
]);

const DROP_ATTRS = new Set(['srcset', 'formaction', 'action', 'ping', 'background', 'poster']);

/** Ссылки, которые можно оставить у `<a>`/`<area>`. У прочих элементов (SVG
 *  `image`, `use`) внешний `href` — это загрузка, поэтому там только `#`. */
const SAFE_LINK = /^(https?:|mailto:|#)/;

/** Функции CSS, которые грузят ресурс без `url()` или выполняют код. */
const BLOCKED_CSS_FUNCTIONS = new Set([
  'image-set', '-webkit-image-set', 'expression', 'image', 'cross-fade', '-webkit-cross-fade',
  'element', '-moz-element', 'paint',
]);

/** Функции CSS с адресом внутри. */
const URL_CSS_FUNCTIONS = new Set(['url', 'src']);

const SAFE_CSS_ADDRESS = /^(blob:|data:image\/|data:font\/)/;

/* ---------- CSS ---------- */

/** Имя CSS-идентификатора без экранирования: `u\72 l` → `url`. */
function unescapeIdent(raw: string): string {
  return raw.replace(/\\([0-9a-fA-F]{1,6})\s?|\\([\s\S])/g, (_m, hex: string | undefined, ch: string | undefined) => {
    if (hex) {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�';
    }
    return ch ?? '';
  });
}

/** Адрес из тела `url(…)`: без кавычек, пробелов и `\` (§2.4 п.3). */
function cssAddress(body: string): string {
  return body.replace(/["'\s\\]/g, '');
}

/** Индекс закрывающей скобки вызова, открытого перед `start`. */
function closingParen(css: string, start: number): number {
  let depth = 1;
  let quote: string | null = null;
  for (let i = start; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return css.length - 1;
}

/** Конец at-правила `@import`: до `;` вне строк и скобок или до конца. */
function atRuleEnd(css: string, start: number): number {
  let quote: string | null = null;
  let depth = 0;
  for (let i = start; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) return i + 1;
  }
  return css.length;
}

const IDENT = String.raw`(?:[-\w]|\\[0-9a-fA-F]{1,6}\s?|\\[^\n0-9a-fA-F])+`;
const FUNCTION_OR_AT = new RegExp(String.raw`(@?)(${IDENT})(\()?`, 'g');

/** Обход CSS: вызовы функций и at-правила решаются по имени без экранирования. */
function walkCss(css: string, onUrl: (address: string) => void): string {
  let out = '';
  let last = 0;
  FUNCTION_OR_AT.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FUNCTION_OR_AT.exec(css)) !== null) {
    const [whole, at, rawName, paren] = match;
    const name = unescapeIdent(rawName).toLowerCase();
    const begin = match.index;

    if (at && name === 'import') {
      const end = atRuleEnd(css, begin + whole.length);
      out += css.slice(last, begin);
      last = end;
      FUNCTION_OR_AT.lastIndex = end;
      continue;
    }
    if (!paren || at) continue;

    const close = closingParen(css, begin + whole.length);
    if (URL_CSS_FUNCTIONS.has(name)) {
      const address = cssAddress(css.slice(begin + whole.length, close));
      if (SAFE_CSS_ADDRESS.test(address.toLowerCase())) {
        onUrl(address);
        FUNCTION_OR_AT.lastIndex = close + 1;
        continue;
      }
    } else if (!BLOCKED_CSS_FUNCTIONS.has(name)) {
      // Обычная функция (`rgb(`, `calc(`): внутри могут быть `url(` —
      // обход идёт дальше от её открывающей скобки.
      continue;
    }
    out += css.slice(last, begin) + 'none';
    last = close + 1;
    FUNCTION_OR_AT.lastIndex = close + 1;
  }
  return out + css.slice(last);
}

/** CSS без внешних адресов, `@import`, `image-set(` и `expression(`. */
export function sanitizeCss(css: string): string {
  return walkCss(css, () => {});
}

function cssBlobUrls(css: string, into: string[]): void {
  walkCss(css, (address) => {
    if (address.toLowerCase().startsWith('blob:')) into.push(address);
  });
}

/* ---------- Элементы ---------- */

function isSafeImageSrc(src: string | null): boolean {
  if (src === null) return false;
  const value = src.trim().toLowerCase();
  return value.startsWith('blob:') || value.startsWith('data:image/');
}

/** Чистит один элемент. `true` — элемент удалён. */
function cleanElement(el: Element): boolean {
  const tag = el.localName.toLowerCase();
  if (DROP_TAGS.has(tag)) {
    el.remove();
    return true;
  }
  if (tag === 'img' && !isSafeImageSrc(el.getAttribute('src'))) {
    el.remove();
    return true;
  }

  const isLink = tag === 'a' || tag === 'area';
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    if (name.startsWith('on') || DROP_ATTRS.has(name)) {
      el.removeAttribute(attr.name);
      continue;
    }
    if (name === 'href' || name === 'xlink:href') {
      const value = attr.value.trim().toLowerCase();
      const safe = isLink ? SAFE_LINK.test(value) : value.startsWith('#');
      if (!safe) {
        el.removeAttribute(attr.name);
      } else if (isLink && /^https?:/.test(value)) {
        if (el.getAttribute('target') !== '_blank') el.setAttribute('target', '_blank');
        if (el.getAttribute('rel') !== 'noopener noreferrer') el.setAttribute('rel', 'noopener noreferrer');
      }
      continue;
    }
    if (name === 'style') {
      const cleaned = sanitizeCss(attr.value);
      if (cleaned !== attr.value) el.setAttribute(attr.name, cleaned);
    }
  }

  if (tag === 'style') {
    const css = el.textContent ?? '';
    const cleaned = sanitizeCss(css);
    if (cleaned !== css) el.textContent = cleaned;
  }
  return false;
}

function cleanSubtree(node: Node): void {
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as Element;
  if (cleanElement(el)) return;
  for (const child of Array.from(el.querySelectorAll('*'))) cleanElement(child);
}

/** Чистка всех потомков `root` по правилам §2.4 п.3. Сам `root` не трогается. */
export function sanitizeRendered(root: ParentNode): void {
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (el.isConnected || root.contains(el)) cleanElement(el);
  }
}

/** Адреса `blob:` картинок, `<style>` и атрибутов `style`, без дублей. */
export function collectBlobUrls(root: ParentNode): string[] {
  const found: string[] = [];
  const nodes: Element[] = root instanceof Element ? [root] : [];
  nodes.push(...Array.from(root.querySelectorAll('*')));
  for (const el of nodes) {
    if (el.localName.toLowerCase() === 'img') {
      const src = el.getAttribute('src');
      if (src && src.trim().toLowerCase().startsWith('blob:')) found.push(src.trim());
    }
    const style = el.getAttribute('style');
    if (style) cssBlobUrls(style, found);
    if (el.localName.toLowerCase() === 'style') cssBlobUrls(el.textContent ?? '', found);
  }
  return Array.from(new Set(found));
}

/**
 * Ждёт, пока у всех `img` в `root` появится `src`, но не дольше `timeoutMs`.
 * Наблюдатель работает и на отсоединённом узле. Нет таких `img` — сразу.
 */
export function settleImages(
  root: ParentNode,
  opts: { timeoutMs: number; signal?: AbortSignal },
): Promise<void> {
  const pending = () => Array.from(root.querySelectorAll('img')).some((img) => !img.hasAttribute('src'));
  if (!pending() || opts.signal?.aborted) return Promise.resolve();

  return new Promise<void>((resolve) => {
    let settled = false;
    const observer = new MutationObserver(() => {
      if (!pending()) done();
    });
    const timer = setTimeout(done, opts.timeoutMs);
    const onAbort = () => done();
    function done() {
      if (settled) return;
      settled = true;
      observer.disconnect();
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve();
    }
    observer.observe(root as Node, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['src'],
    });
    opts.signal?.addEventListener('abort', onAbort);
  });
}

/**
 * Второй рубеж: чистит узлы, добавленные или изменённые уже в теневом корне,
 * и сообщает новые адреса `blob:` для освобождения. Возвращает `disconnect`.
 */
export function watchRendered(root: ShadowRoot, onBlobUrl: (url: string) => void): () => void {
  const reported = new Set(collectBlobUrls(root));
  const report = (node: ParentNode) => {
    for (const url of collectBlobUrls(node)) {
      if (!reported.has(url)) {
        reported.add(url);
        onBlobUrl(url);
      }
    }
  };

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'childList') {
        for (const node of Array.from(record.addedNodes)) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            cleanSubtree(node);
            if ((node as Element).isConnected) report(node as Element);
          } else if (node.parentElement?.localName.toLowerCase() === 'style') {
            cleanElement(node.parentElement);
            report(node.parentElement);
          }
        }
      } else if (record.type === 'attributes') {
        const el = record.target as Element;
        if (!cleanElement(el)) report(el);
      } else if (record.type === 'characterData') {
        const parent = (record.target as CharacterData).parentElement;
        if (parent && parent.localName.toLowerCase() === 'style') {
          cleanElement(parent);
          report(parent);
        }
      }
    }
  });
  observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  return () => observer.disconnect();
}
