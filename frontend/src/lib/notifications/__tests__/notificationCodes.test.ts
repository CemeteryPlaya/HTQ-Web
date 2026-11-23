/**
 * Коды уведомлений задач → человеческий текст (H-15): «Аскар Тулегенов
 * status_changed:TASK-47» в колокольчике. Перевод терпимый: что не похоже на
 * известный код — показывается как есть.
 */
import { describe, expect, it } from 'vitest';

import { formatNotificationText } from '@/api/tasks';

import { humanizeNotificationCode } from '../notificationCodes';

describe('humanizeNotificationCode', () => {
  it.each([
    ['status_changed:TASK-47', 'изменил(а) статус задачи TASK-47'],
    ['task_transferred:TASK-36', 'передал(а) задачу TASK-36 в ваш отдел'],
    ['task_assigned:HTQ-12', 'назначил(а) вам задачу HTQ-12'],
    ['task_supervisor_set:HTQ-3', 'назначил(а) вас супервизором задачи HTQ-3'],
    ['task_delegated:HTQ-4', 'делегировал(а) вам задачу HTQ-4'],
  ])('%s с автором → «%s»', (verb, text) => {
    expect(humanizeNotificationCode(verb, true)).toBe(text);
  });

  it('без автора — безличная фраза с заглавной', () => {
    expect(humanizeNotificationCode('status_changed:TASK-47', false)).toBe('Изменён статус задачи TASK-47');
    expect(humanizeNotificationCode('task_assigned:HTQ-12', false)).toBe('Вам назначена задача HTQ-12');
  });

  it.each([
    'назначил(а) вас исполнителем',
    'Комментарий: проверьте смету',
    'unknown_code:TASK-1',
    'status_changed:',
    'status_changed:TASK 47',
    '',
  ])('не код — null: %j', (verb) => {
    expect(humanizeNotificationCode(verb, true)).toBeNull();
  });
});

describe('formatNotificationText — коды задач', () => {
  it('переводит код с учётом автора', () => {
    expect(formatNotificationText({ verb: 'status_changed:TASK-47', actor_name: 'Аскар Тулегенов' }))
      .toBe('изменил(а) статус задачи TASK-47');
    expect(formatNotificationText({ verb: 'task_transferred:TASK-36', actor_name: null }))
      .toBe('Задача TASK-36 передана в ваш отдел');
  });

  it('готовую фразу и неизвестный код отдаёт как есть', () => {
    expect(formatNotificationText({ verb: 'назначил(а) вас исполнителем' })).toBe('назначил(а) вас исполнителем');
    expect(formatNotificationText({ verb: 'brand_new_code:X-1' })).toBe('brand_new_code:X-1');
  });

  it('готовые заголовки напоминаний отдаёт как есть, старые коды сроков переводит', () => {
    for (const verb of [
      'Срок задачи «Смета» — завтра',
      'Задача «Смета» просрочена на 3 дн.',
      'Событие «Планёрка» начнётся через 15 мин.',
    ]) expect(formatNotificationText({ verb })).toBe(verb);
    expect(formatNotificationText({ verb: 'task_due_0d' })).not.toBe('task_due_0d');
  });

  it('прежние разборы календаря не сломаны', () => {
    expect(formatNotificationText({ verb: 'calendar_invited:event:42:Совещание' }))
      .toBe('пригласил(а) на событие «Совещание»');
  });
});
