/**
 * Фразы автоматизации (этап S5): у каждого типа реестра — шаблон в ru и en со
 * всеми местами, у каждого варианта — подпись; текст фразы и предложения
 * собирается по-русски без висящих предлогов и запятых. Ключи динамические,
 * поэтому общий тест словарей (`translationKeys.test.ts`) их не видит —
 * проверка здесь.
 */
import i18n from 'i18next';
import { describe, expect, it } from 'vitest';

import en from '../../../../../../public/locales/en/translation.json';
import ru from '../../../../../../public/locales/ru/translation.json';
import { PHRASES } from '../phrases';
import type { AutomationRefs } from '../refs';
import { choiceKey, phraseKey, sentence, stepText, suggestedName } from '../render';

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
        for (const key of [slot.any, slot.fmt]) {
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
