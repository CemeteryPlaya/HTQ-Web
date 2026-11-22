/**
 * Полнота личного дела и фильтр пунктов — чистые функции над ответом
 * `GET /employees/<id>/personnel-file` (статусы пунктов считает сервер).
 *
 * В полноту идут только ТРЕБУЕМЫЕ пункты: «при наличии» не обязаны быть, а
 * документы, которые собирает система (опись, лист-заверитель), и скрытые
 * чувствительные пункты кадровик закрыть не может.
 */
import type { PersonnelFile, PersonnelFileItem } from '@/api/personnelFile';

export interface BlockProgress {
  block: number;
  title: string;
  done: number;
  total: number;
}

const counted = (item: PersonnelFileItem) =>
  item.required && !item.generated && item.status !== 'restricted';

const closed = (item: PersonnelFileItem) => item.status === 'present' || item.status === 'done';

/** Полнота каждого блока; блоки без требуемых пунктов не входят. */
export function blockProgress(data: PersonnelFile): BlockProgress[] {
  return data.blocks
    .map((block) => {
      const required = block.items.filter(counted);
      return {
        block: block.block,
        title: block.title,
        total: required.length,
        done: required.filter(closed).length,
      };
    })
    .filter((p) => p.total > 0);
}

export function totalProgress(data: PersonnelFile): { done: number; total: number } {
  return blockProgress(data).reduce(
    (acc, p) => ({ done: acc.done + p.done, total: acc.total + p.total }),
    { done: 0, total: 0 },
  );
}

/**
 * `todo` — только то, чего не хватает; `file` — всё, что относится к этому
 * сотруднику (без «не требуется»); `all` — весь перечень.
 */
export type ChecklistFilter = 'todo' | 'file' | 'all';

export function visibleItems(items: PersonnelFileItem[], filter: ChecklistFilter): PersonnelFileItem[] {
  if (filter === 'all') return items;
  if (filter === 'todo') return items.filter((i) => i.status === 'missing');
  return items.filter((i) => i.status !== 'not_required');
}

export function filterCounts(data: PersonnelFile): Record<ChecklistFilter, number> {
  const items = data.blocks.flatMap((b) => b.items);
  return {
    todo: visibleItems(items, 'todo').length,
    file: visibleItems(items, 'file').length,
    all: items.length,
  };
}
