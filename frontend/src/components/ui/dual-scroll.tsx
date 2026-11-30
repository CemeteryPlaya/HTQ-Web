import * as React from "react";

/** Верхняя полоса горизонтальной прокрутки над широким контейнером (ревью 30.11, п.8).
 *
 * Полоса — СОСЕДНИЙ элемент над целью, а не обёртка: контейнер не меняет
 * вложенность (у доски это важно — `@hello-pangea/dnd` не терпит вложенных
 * прокруток). Цель приходит элементом, а не ref-объектом: вызывающий держит её
 * в состоянии через callback-ref, поэтому перемонтированный контейнер приходит
 * новым значением пропа, и наблюдатели переезжают на него.
 *
 * Ширина распорки — `scrollWidth - clientWidth` цели плюс ширина самой полосы:
 * тогда предел прокрутки полосы равен пределу цели, даже когда у цели есть
 * вертикальная полоса (холст доски). Синхронизация `scrollLeft` — сравнением
 * значений, без флага «программная прокрутка»: запись, не изменившая значение,
 * события `scroll` не порождает, и флаг съел бы следующую настоящую прокрутку.
 */
interface Metrics {
  overflow: boolean;
  spacer: number;
}

const NONE: Metrics = { overflow: false, spacer: 0 };

export function TopScrollbar({ target }: { target: HTMLElement | null }): React.JSX.Element | null {
  const [metrics, setMetrics] = React.useState<Metrics>(NONE);
  const [bar, setBar] = React.useState<HTMLDivElement | null>(null);
  const barNode = React.useRef<HTMLDivElement | null>(null);
  const attachBar = React.useCallback((node: HTMLDivElement | null) => {
    barNode.current = node;
    setBar(node);
  }, []);
  const observerRef = React.useRef<ResizeObserver | null>(null);

  const measure = React.useCallback(() => {
    if (!target) {
      setMetrics(NONE);
      return;
    }
    const overflow = target.scrollWidth > target.clientWidth;
    const barWidth = barNode.current?.clientWidth ?? 0;
    const spacer = overflow ? target.scrollWidth - target.clientWidth + barWidth : 0;
    setMetrics((prev) => (prev.overflow === overflow && prev.spacer === spacer ? prev : { overflow, spacer }));
  }, [target]);

  // Цель и каждый её прямой потомок (колонки доски, таблица, полотно Ганта):
  // ширина любого из них меняет переполнение. Состав потомков — MutationObserver.
  React.useLayoutEffect(() => {
    if (!target) {
      setMetrics(NONE);
      return undefined;
    }
    const resize = new ResizeObserver(() => measure());
    observerRef.current = resize;
    resize.observe(target);
    for (const child of Array.from(target.children)) resize.observe(child);
    const mutation = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of Array.from(record.removedNodes)) {
          if (node instanceof Element) resize.unobserve(node);
        }
        for (const node of Array.from(record.addedNodes)) {
          if (node instanceof Element && node.parentNode === target) resize.observe(node);
        }
      }
      measure();
    });
    mutation.observe(target, { childList: true });
    measure();
    return () => {
      resize.disconnect();
      mutation.disconnect();
      if (observerRef.current === resize) observerRef.current = null;
    };
  }, [target, measure]);

  // Сама полоса: её ширина входит в формулу распорки. Замер — сразу после
  // появления (первый кадр) и на каждое изменение размера.
  React.useLayoutEffect(() => {
    const resize = observerRef.current;
    if (!bar || !resize) return undefined;
    resize.observe(bar);
    measure();
    return () => resize.unobserve(bar);
  }, [bar, target, measure]);

  // Прокрутка цели → полоса.
  React.useEffect(() => {
    if (!target) return undefined;
    const onScroll = () => {
      const strip = barNode.current;
      if (strip && Math.abs(strip.scrollLeft - target.scrollLeft) >= 1) strip.scrollLeft = target.scrollLeft;
    };
    target.addEventListener("scroll", onScroll, { passive: true });
    return () => target.removeEventListener("scroll", onScroll);
  }, [target]);

  // Прокрутка полосы → цель.
  const onBarScroll = React.useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      const strip = event.currentTarget;
      if (target && Math.abs(target.scrollLeft - strip.scrollLeft) >= 1) target.scrollLeft = strip.scrollLeft;
    },
    [target],
  );

  if (!target || !metrics.overflow) return null;

  return (
    <div ref={attachBar} aria-hidden="true" tabIndex={-1} className="overflow-x-auto overflow-y-hidden" onScroll={onBarScroll}>
      <div className="h-px" style={{ width: metrics.spacer }} />
    </div>
  );
}
