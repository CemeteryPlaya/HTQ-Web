/**
 * Фразы автоматизации (этап S5): у каждого типа реестра — шаблон в ru и en со
 * всеми местами, у каждого варианта — подпись; текст фразы и предложения
 * собирается по-русски без висящих предлогов и запятых. Ключи динамические,
 * поэтому общий тест словарей (`translationKeys.test.ts`) их не видит —
 * проверка здесь.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import i18n from 'i18next';
import { describe, expect, it } from 'vitest';

import en from '../../../../../../public/locales/en/translation.json';
import ru from '../../../../../../public/locales/ru/translation.json';
import { CONDITION_GROUPS, PHRASES, phrasesOf, triggerRole, type Role } from '../phrases';
import { RECIPES } from '../recipes';
import type { AutomationRefs } from '../refs';
import { choiceKey, incomplete, phraseKey, sentence, stepText, suggestedName } from '../render';
import type { Step } from '../types';

type Dict = Record<string, unknown>;

function lookup(dict: Dict, key: string): unknown {
  return key.split('.').reduce<unknown>((node, part) => (node as Dict | undefined)?.[part], dict);
}

/** Операции своего поля — `FIELD_OPS` каталога сервера. */
const FIELD_OPS: Record<string, string[]> = {
  'trigger.field_changed': ['set', 'cleared', 'equals', 'checked', 'unchecked', 'gt', 'lt'],
  'condition.field': ['set', 'empty', 'equals', 'checked', 'unchecked', 'gt', 'lt'],
};

describe.each([['ru', ru], ['en', en]] as const)('словарь %s', (_lng, dict) => {
  it('у каждой фразы есть шаблон со всеми местами', () => {
    const problems: string[] = [];
    for (const spec of PHRASES) {
      const template = lookup(dict as Dict, phraseKey(spec));
      if (typeof template !== 'string' || !template) {
        problems.push(`${phraseKey(spec)}: нет шаблона`);
        continue;
      }
      for (const slot of spec.slots) {
        if (!template.includes(`[${slot.name}]`)) problems.push(`${phraseKey(spec)}: нет [${slot.name}]`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('у каждого варианта есть подпись', () => {
    const missing: string[] = [];
    for (const spec of PHRASES) {
      for (const slot of spec.slots) {
        for (const choice of slot.choices ?? []) {
          const key = choiceKey(spec, slot, choice);
          if (typeof lookup(dict as Dict, key) !== 'string') missing.push(key);
        }
        const source = spec.slots.find((item) => item.name === slot.labelBy);
        for (const by of source?.choices ?? []) {
          for (const choice of slot.choices ?? []) {
            const key = `tasks.automation.choice.${spec.role}.${spec.type}.${slot.name}_by.${String(by)}.${String(choice)}`;
            if (typeof lookup(dict as Dict, key) !== 'string') missing.push(key);
          }
        }
        for (const key of [slot.any, slot.fmt, slot.prefix]) {
          if (key && typeof lookup(dict as Dict, `tasks.automation.${key}`) !== 'string') {
            missing.push(`tasks.automation.${key}`);
          }
        }
      }
      for (const op of FIELD_OPS[`${spec.role}.${spec.type}`] ?? []) {
        const key = `tasks.automation.choice.${spec.role}.${spec.type}.op.${op}`;
        if (typeof lookup(dict as Dict, key) !== 'string') missing.push(key);
      }
    }
    for (const priority of ['critical', 'high', 'medium', 'low', 'trivial']) {
      const key = `tasks.automation.priority.${priority}`;
      if (typeof lookup(dict as Dict, key) !== 'string') missing.push(key);
    }
    expect(missing).toEqual([]);
  });
});

/** Ключи компонентов собираются шаблоном `${K}.…` — общий тест словарей их не
 * видит. Ключ, ставший объектом (подраздел с тем же именем), i18next
 * показывает сообщением об ошибке прямо в интерфейсе. */
describe('статические ключи компонентов автоматизации', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dir = path.resolve(here, '..');
  const files = fs.readdirSync(dir).filter((name) => /\.(ts|tsx)$/.test(name))
    .map((name) => path.join(dir, name))
    .concat([path.resolve(dir, '../card/CardButtonsBlock.tsx')]);

  it('каждый — строка в ru и en', () => {
    const missing: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf-8');
      const base = /const K = '([^']+)'/.exec(text)?.[1];
      if (!base) continue;
      for (const match of text.matchAll(/`\$\{K\}\.([A-Za-z_.]+)`/g)) {
        const key = `${base}.${match[1]}`;
        for (const [lng, dict] of [['ru', ru], ['en', en]] as const) {
          if (typeof lookup(dict as Dict, key) !== 'string') missing.push(`${lng}: ${key} (${path.basename(file)})`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});

const refs: AutomationRefs = {
  columns: [
    { status: 'todo', title: 'Ожидающие исполнения', hidden: false },
    { status: 'in_progress', title: 'Исполнение', hidden: false },
    { status: 'done', title: 'Готово', hidden: false },
  ],
  labels: [{ id: 4, name: 'Просрочено', color: '#e00' } as AutomationRefs['labels'][number]],
  fields: [{
    id: 7, board_kind: 'department', board_id: 2, name: 'Причина ожидания', type: 'list',
    options: [{ id: 'a1', name: 'Ждём поставщика', color: null }], show_on_card: true, position: 'a',
  }],
  templates: [{ id: 't1', title: 'Чек-лист', items: ['Пункт'] }],
  people: new Map([[12, 'Сапаров Ерлан']]),
  fieldOps: {},
  variables: ['cardname'],
  catalog: undefined,
  ready: true,
  rememberPerson: () => undefined,
};
const t = i18n.t.bind(i18n);

describe('текст фраз', () => {
  it('пустая колонка — «любая», выбранная — в «ёлочках»', () => {
    expect(stepText(t, refs, 'trigger', { type: 'moved', from_status: null, to_status: 'done' }))
      .toBe('когда карточку переносят из любой колонки в «Готово»');
  });

  it('скрытое место пропадает вместе с пробелами', () => {
    expect(stepText(t, refs, 'trigger', { type: 'comment_added', match: 'any', text: '' }))
      .toBe('когда к карточке пишут комментарий');
    expect(stepText(t, refs, 'trigger', { type: 'comment_added', match: 'contains', text: 'срочно' }))
      .toBe('когда к карточке пишут комментарий, содержащий «срочно»');
  });

  it('условия: «с / без», поле со значением варианта, человек по имени', () => {
    expect(stepText(t, refs, 'condition', { type: 'has_label', label_id: 4, negate: true }))
      .toBe('карточка без метки «Просрочено»');
    expect(stepText(t, refs, 'condition', { type: 'field', field_id: 7, op: 'equals', value: 'a1' }))
      .toBe('поле «Причина ожидания» равно «Ждём поставщика»');
    expect(stepText(t, refs, 'condition', { type: 'actor', op: 'is', user_id: 12 }))
      .toBe('это сделано пользователем «Сапаров Ерлан»');
    expect(stepText(t, refs, 'condition', { type: 'title', match: 'contains', text: 'акт', negate: false }))
      .toBe('название карточки содержит «акт»');
  });

  it('действия: срок через рабочие дни, чек-лист по шаблону', () => {
    expect(stepText(t, refs, 'action', { type: 'set_due', mode: 'in_days', days: 3, working: true, field_id: null }))
      .toBe('поставить срок через 3 раб. дн.');
    expect(stepText(t, refs, 'action', { type: 'add_checklist', title: 'Проверка', template_id: 't1' }))
      .toBe('добавить чек-лист «Проверка» по шаблону «Чек-лист»');
    expect(stepText(t, refs, 'action', { type: 'move', status: 'in_progress', position: 'top' }))
      .toBe('перенести карточку в «Исполнение», в начало');
  });

  it('«создать задачу»: пустые необязательные части не видны, заполненные — с подписью (S4c)', () => {
    const base = {
      type: 'create_task', summary: 'Отчёт', status: 'todo', assignee_ids: [], due_in_days: null,
      due_working: false, label_ids: [], priority: null, template_id: null, description: '',
      unique: false,
    };
    expect(stepText(t, refs, 'action', base))
      .toBe('создать задачу «Отчёт» в колонке «Ожидающие исполнения»');
    expect(stepText(t, refs, 'action', {
      ...base, assignee_ids: [12], due_in_days: 3, due_working: true, label_ids: [4],
      priority: 'high', template_id: 't1', unique: true,
    })).toBe('создать задачу «Отчёт» в колонке «Ожидающие исполнения», исполнители: «Сапаров Ерлан», '
      + 'срок через 3 раб. дн., метки: «Просрочено», приоритет высокий, чек-лист «Чек-лист», '
      + 'только если такой ещё нет');
  });

  it('новые блоки S4c: роли, «застряла», приоритет, подзадача, удаление', () => {
    expect(stepText(t, refs, 'action', { type: 'notify_roles', roles: ['supervisor', 'board_admins'],
      text: 'Срочно' })).toBe('уведомить руководителя задачи, главу отдела (владельца проекта): «Срочно»');
    expect(stepText(t, refs, 'condition', { type: 'in_column_for', days: 5, working: true, negate: false }))
      .toBe('карточка находится в своей колонке дольше 5 раб. дн.');
    expect(stepText(t, refs, 'condition', { type: 'priority', op: 'at_least', value: 'high' }))
      .toBe('приоритет карточки не ниже, чем высокий');
    expect(stepText(t, refs, 'condition', { type: 'actor_role', role: 'supervisor', negate: true }))
      .toBe('это сделано не руководителем задачи');
    expect(stepText(t, refs, 'action', { type: 'create_subtask', summary: 'Часть', status: 'todo',
      assign: 'same', due_in_days: null, due_working: false, template_id: null }))
      .toBe('создать подзадачу «Часть» в колонке «Ожидающие исполнения», исполнители: как у карточки');
    expect(stepText(t, refs, 'action', { type: 'remove_checklist', title: null }))
      .toBe('удалить все чек-листы');
    expect(stepText(t, refs, 'trigger', { type: 'priority_changed', to: null }))
      .toBe('когда приоритет карточки меняют на любой');
  });

  it('направление сортировки — словами того, по чему сортируют (S5c)', () => {
    const sort = { type: 'sort_column', status: 'todo', field_id: null };
    expect(stepText(t, refs, 'action', { ...sort, by: 'priority', direction: 'asc' }))
      .toBe('отсортировать колонку «Ожидающие исполнения» по приоритету, сначала важные');
    expect(stepText(t, refs, 'action', { ...sort, by: 'due', direction: 'desc' }))
      .toBe('отсортировать колонку «Ожидающие исполнения» по сроку, сначала поздние сроки');
  });

  it('предложение правила и название по умолчанию', () => {
    const rule = {
      kind: 'rule' as const,
      trigger: { type: 'completed' },
      conditions: [{ type: 'has_label', label_id: 4, negate: false }, { type: 'has_due', negate: false }],
      actions: [{ type: 'remove_label', label_id: 4 }, { type: 'clear_due' }],
    };
    expect(sentence(t, refs, rule)).toBe('Когда карточку отмечают выполненной, если карточка с меткой '
      + '«Просрочено» и карточка со сроком: снять метку «Просрочено»; снять срок');
    expect(suggestedName(t, refs, { ...rule, kind: 'card_button' })).toBe('Снять метку «Просрочено»');
  });
});

describe('поиск шага и готовые сценарии (S5c)', () => {
  it('у каждого условия есть группа списка, у группы — подпись в ru и en', () => {
    const missing: string[] = [];
    for (const spec of phrasesOf('condition')) {
      const group = CONDITION_GROUPS[spec.type];
      if (!group) {
        missing.push(`нет группы: ${spec.type}`);
        continue;
      }
      for (const [lng, dict] of [['ru', ru], ['en', en]] as const) {
        const key = `tasks.automation.group.condition.${group}`;
        if (typeof lookup(dict as Dict, key) !== 'string') missing.push(`${lng}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('сценарий собирается из реестра фраз дописанным, его подписи и тексты есть в ru и en', () => {
    const problems: string[] = [];
    for (const recipe of RECIPES) {
      const draft = recipe.build(refs, t);
      const steps: Array<[Role, Step]> = [
        [triggerRole(recipe.kind), draft.trigger],
        ...draft.conditions.map((step): [Role, Step] => ['condition', step]),
        ...draft.actions.map((step): [Role, Step] => ['action', step]),
      ];
      if (draft.actions.length === 0) problems.push(`${recipe.id}: нет действий`);
      for (const [role, step] of steps) {
        if (incomplete(role, step)) problems.push(`${recipe.id}: ${role}.${step.type} не дописан`);
        // Ключ текста без перевода i18next вернул бы самим ключом.
        if (JSON.stringify(step).includes('tasks.automation')) problems.push(`${recipe.id}: нет текста`);
      }
      for (const [lng, dict] of [['ru', ru], ['en', en]] as const) {
        for (const part of ['name', 'about']) {
          const key = `tasks.automation.recipes.${recipe.id}.${part}`;
          if (typeof lookup(dict as Dict, key) !== 'string') problems.push(`${lng}: ${key}`);
        }
      }
    }
    expect(Object.keys(lookup(en as Dict, 'tasks.automation.recipes.texts') as Dict).sort())
      .toEqual(Object.keys(lookup(ru as Dict, 'tasks.automation.recipes.texts') as Dict).sort());
    expect(problems).toEqual([]);
  });

  it('сценарий без метки на доске оставляет её пустой — конструктор подсветит место', () => {
    const recipe = RECIPES.find((item) => item.id === 'done_unmark_overdue');
    const draft = recipe!.build({ ...refs, labels: [] }, t);
    expect(draft.actions).toEqual([{ type: 'remove_label', label_id: null }]);
    expect(incomplete('action', draft.actions[0])).toBe(true);
  });
});
