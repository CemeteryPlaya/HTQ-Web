/**
 * Верхняя полоса прокрутки (ревью 30.11, п.8; спека волны 1 §2.4 AC-1…AC-8).
 *
 * jsdom раскладку не считает: `scrollWidth`/`clientWidth` цели и полосы
 * задаются `Object.defineProperty`, а `scrollLeft` — геттером и сеттером,
 * который считает записи и зажимает значение в предел, как браузер. Событие
 * `scroll` тест шлёт сам и только там, где его послал бы браузер: после
 * записи, изменившей значение. `ResizeObserver` — мок с ручным колбэком,
 * `MutationObserver` — настоящий из jsdom.
 */
import { createRef } from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TopScrollbar } from '../dual-scroll';
import { Table, TableBody, TableCell, TableRow } from '../table';

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly observe = vi.fn((el: Element) => { this.observed.add(el); });
  readonly unobserve = vi.fn((el: Element) => { this.observed.delete(el); });
  readonly disconnect = vi.fn(() => { this.observed.clear(); });
  readonly observed = new Set<Element>();
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  fire(targets: Element[]) {
    act(() => {
      this.callback(
        targets.map((target) => ({ target }) as ResizeObserverEntry),
        this as unknown as ResizeObserver,
      );
    });
  }
}

const latestObserver = () => FakeResizeObserver.instances[FakeResizeObserver.instances.length - 1];

interface Box { scrollWidth: number; clientWidth: number }

/** Размеры и прокрутка элемента; `writes` — число записей в `scrollLeft`. */
function layout(el: HTMLElement, box: Box) {
  let value = 0;
  const writes = { count: 0 };
  Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => box.scrollWidth });
  Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => box.clientWidth });
  Object.defineProperty(el, 'scrollLeft', {
    configurable: true,
    get: () => value,
    set: (next: number) => {
      writes.count += 1;
      value = Math.max(0, Math.min(next, box.scrollWidth - box.clientWidth));
    },
  });
  return writes;
}

/** Полоса: её `scrollWidth` — ширина распорки, `clientWidth` задаёт тест. */
function layoutBar(bar: HTMLElement, box: { clientWidth: number }) {
  let value = 0;
  const writes = { count: 0 };
  const spacerWidth = () => parseFloat((bar.firstElementChild as HTMLElement).style.width) || 0;
  Object.defineProperty(bar, 'scrollWidth', { configurable: true, get: spacerWidth });
  Object.defineProperty(bar, 'clientWidth', { configurable: true, get: () => box.clientWidth });
  Object.defineProperty(bar, 'scrollLeft', {
    configurable: true,
    get: () => value,
    set: (next: number) => {
      writes.count += 1;
      value = Math.max(0, Math.min(next, spacerWidth() - box.clientWidth));
    },
  });
  return writes;
}

function makeTarget(box: Box, children = 0) {
  const target = document.createElement('div');
  for (let i = 0; i < children; i += 1) target.appendChild(document.createElement('section'));
  document.body.appendChild(target);
  const writes = layout(target, box);
  return { target, writes };
}

const barOf = (container: HTMLElement) => container.querySelector<HTMLElement>('[aria-hidden="true"]');
const spacerOf = (container: HTMLElement) => barOf(container)?.firstElementChild as HTMLElement | null;

beforeEach(() => {
  FakeResizeObserver.instances = [];
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('TopScrollbar', () => {
  it('ничего не рисует без переполнения и без цели', () => {
    const { target } = makeTarget({ scrollWidth: 500, clientWidth: 500 });
    const first = render(<TopScrollbar target={target} />);
    expect(first.container).toBeEmptyDOMElement();
    first.unmount();

    const second = render(<TopScrollbar target={null} />);
    expect(second.container).toBeEmptyDOMElement();
  });

  it('распорка равняет пределы двух полос', () => {
    const box = { scrollWidth: 1500, clientWidth: 500 };
    const { target } = makeTarget(box);
    const { container } = render(<TopScrollbar target={target} />);
    const bar = barOf(container)!;
    expect(bar).toHaveAttribute('aria-hidden', 'true');
    // Chrome/Edge 130+ ставят прокручиваемый контейнер в порядок Tab; скрытая от чтеца полоса фокус брать не должна.
    expect(bar).toHaveAttribute('tabindex', '-1');
    expect(bar).toHaveClass('overflow-x-auto', 'overflow-y-hidden');

    const barBox = { clientWidth: 500 };
    layoutBar(bar, barBox);
    latestObserver().fire([bar]);
    expect(spacerOf(container)!.style.width).toBe('1500px');

    // У цели появилась вертикальная полоса: clientWidth меньше на её толщину.
    box.clientWidth = 485;
    latestObserver().fire([target]);
    const spacer = parseFloat(spacerOf(container)!.style.width);
    expect(spacer).toBe(1515);
    expect(spacer - barBox.clientWidth).toBe(box.scrollWidth - box.clientWidth);
  });

  it('прокрутка синхронизируется в обе стороны', () => {
    const { target } = makeTarget({ scrollWidth: 1500, clientWidth: 500 });
    const { container } = render(<TopScrollbar target={target} />);
    const bar = barOf(container)!;
    layoutBar(bar, { clientWidth: 500 });
    latestObserver().fire([bar]);

    bar.scrollLeft = 300;
    fireEvent.scroll(bar);
    expect(target.scrollLeft).toBe(300);

    target.scrollLeft = 200;
    fireEvent.scroll(target);
    expect(bar.scrollLeft).toBe(200);
  });

  it('нет петли и нет залипания на упоре', () => {
    const { target, writes: targetWrites } = makeTarget({ scrollWidth: 1500, clientWidth: 500 });
    const { container } = render(<TopScrollbar target={target} />);
    const bar = barOf(container)!;
    const barWrites = layoutBar(bar, { clientWidth: 500 });
    latestObserver().fire([bar]);

    // Одна прокрутка цели — одна запись в полосу.
    target.scrollLeft = 400;
    targetWrites.count = 0;
    fireEvent.scroll(target);
    expect(barWrites.count).toBe(1);
    expect(bar.scrollLeft).toBe(400);

    // «Эхо» на полосе: значения уже равны, в цель не пишется ничего.
    fireEvent.scroll(bar);
    expect(targetWrites.count).toBe(0);

    // Упор: полоса до 1500 → обе зажаты до 1000 (равные пределы).
    bar.scrollLeft = 1500;
    expect(bar.scrollLeft).toBe(1000);
    fireEvent.scroll(bar);
    expect(target.scrollLeft).toBe(1000);
    barWrites.count = 0;
    fireEvent.scroll(target);
    expect(barWrites.count).toBe(0);

    // После упора прокрутка цели снова доходит до полосы.
    target.scrollLeft = 0;
    fireEvent.scroll(target);
    expect(bar.scrollLeft).toBe(0);

    // Запись того же значения (браузер scroll не шлёт) не мешает следующей прокрутке.
    bar.scrollLeft = 0;
    target.scrollLeft = 100;
    fireEvent.scroll(target);
    expect(bar.scrollLeft).toBe(100);
  });

  it('исчезает при пропаже переполнения и отключает наблюдателей', () => {
    const disconnectMutation = vi.spyOn(MutationObserver.prototype, 'disconnect');
    const box = { scrollWidth: 1500, clientWidth: 500 };
    const { target } = makeTarget(box);
    const view = render(<TopScrollbar target={target} />);
    expect(barOf(view.container)).not.toBeNull();

    box.scrollWidth = 500;
    latestObserver().fire([target]);
    expect(barOf(view.container)).toBeNull();

    const observer = latestObserver();
    view.unmount();
    expect(observer.disconnect).toHaveBeenCalled();
    expect(disconnectMutation).toHaveBeenCalled();
  });

  it('наблюдает всех детей и их состав', async () => {
    const box = { scrollWidth: 1500, clientWidth: 500 };
    const { target } = makeTarget(box, 3);
    const [first, second, third] = Array.from(target.children);
    const { container } = render(<TopScrollbar target={target} />);
    const bar = barOf(container)!;
    const observer = latestObserver();
    for (const el of [target, first, second, third, bar]) expect(observer.observe).toHaveBeenCalledWith(el);

    // Ширина полосы входит в формулу распорки.
    const barBox = { clientWidth: 500 };
    layoutBar(bar, barBox);
    observer.fire([bar]);
    expect(spacerOf(container)!.style.width).toBe('1500px');
    barBox.clientWidth = 600;
    observer.fire([bar]);
    expect(spacerOf(container)!.style.width).toBe('1600px');

    // Новый потомок — наблюдается, распорка по новому scrollWidth.
    const fourth = document.createElement('section');
    box.scrollWidth = 2000;
    target.appendChild(fourth);
    await waitFor(() => expect(observer.observe).toHaveBeenCalledWith(fourth));
    await waitFor(() => expect(spacerOf(container)!.style.width).toBe('2100px'));

    // Ушедший потомок — больше не наблюдается.
    target.removeChild(second);
    await waitFor(() => expect(observer.unobserve).toHaveBeenCalledWith(second));

    // Ширина не первого потомка меняет переполнение.
    box.scrollWidth = 2200;
    observer.fire([third]);
    expect(spacerOf(container)!.style.width).toBe('2300px');
  });

  it('переезжает на новую цель', () => {
    const { target: oldTarget } = makeTarget({ scrollWidth: 1500, clientWidth: 500 });
    const view = render(<TopScrollbar target={oldTarget} />);
    const oldObserver = latestObserver();

    const { target: newTarget } = makeTarget({ scrollWidth: 1500, clientWidth: 500 });
    view.rerender(<TopScrollbar target={newTarget} />);
    const newObserver = latestObserver();
    expect(newObserver).not.toBe(oldObserver);
    expect(oldObserver.disconnect).toHaveBeenCalled();
    expect(newObserver.observe).toHaveBeenCalledWith(newTarget);

    const bar = barOf(view.container)!;
    layoutBar(bar, { clientWidth: 500 });
    newObserver.fire([bar]);

    oldTarget.scrollLeft = 300;
    fireEvent.scroll(oldTarget);
    expect(bar.scrollLeft).toBe(0);

    newTarget.scrollLeft = 250;
    fireEvent.scroll(newTarget);
    expect(bar.scrollLeft).toBe(250);
  });
});

describe('Table containerRef', () => {
  const rows = (
    <TableBody>
      <TableRow><TableCell>x</TableCell></TableRow>
    </TableBody>
  );

  it('без containerRef разметка прежняя', () => {
    const { container } = render(<Table>{rows}</Table>);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.tagName).toBe('DIV');
    expect(wrapper.className).toBe('relative w-full overflow-auto');
    expect(wrapper.firstElementChild?.tagName).toBe('TABLE');
  });

  it('containerRef получает обёртку', () => {
    const objectRef = createRef<HTMLDivElement>();
    const first = render(<Table containerRef={objectRef}>{rows}</Table>);
    expect(objectRef.current).toBe(first.container.firstElementChild);
    first.unmount();

    const callback = vi.fn();
    const second = render(<Table containerRef={callback}>{rows}</Table>);
    expect(callback).toHaveBeenCalledWith(second.container.firstElementChild);
  });
});
