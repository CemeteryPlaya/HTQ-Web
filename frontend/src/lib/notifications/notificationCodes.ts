/**
 * Перевод машинных кодов уведомлений задач в текст (H-15).
 *
 * Сервис задач пишет в ленту колокольчика строку вида `<код>:<номер>` —
 * `status_changed:TASK-47`, `task_transferred:TASK-36`, `task_assigned:HTQ-12`
 * (`apps/tasks/services/task_service.py::_notify`, `services/transfer.py`), и
 * колокольчик показывал её как есть: «Аскар Тулегенов status_changed:TASK-47».
 * Бэкенд переходит на готовые фразы, но строки, уже лежащие в ленте, так и
 * останутся кодами — эта карта их переводит.
 *
 * Перевод терпимый: строка, не похожая на `<код>:<номер>`, и неизвестный код
 * возвращаются как `null` — вызывающий показывает исходный текст. Готовые
 * фразы с двоеточием («Комментарий: …») сюда не попадают: код — только
 * латиница в нижнем регистре с подчёркиваниями, номер — без пробелов.
 *
 * Два варианта фразы: с автором («Аскар Тулегенов изменил(а) статус задачи
 * TASK-47» — имя рисует колокольчик перед текстом) и без него («Изменён статус
 * задачи TASK-47»).
 */
// Тот же глобальный экземпляр, что настраивает `src/i18n.js`, — но без его
// побочных эффектов при импорте (HTTP-загрузчик переводов).
import i18next from 'i18next';

const CODE_PATTERN = /^([a-z][a-z_]*):(\S+)$/;

/** Код → [фраза с автором, фраза без автора]. Ключи — `notifications.code.*`. */
const CODES: Record<string, [withActor: string, plain: string]> = {
  task_assigned: ['назначил(а) вам задачу {{ref}}', 'Вам назначена задача {{ref}}'],
  status_changed: ['изменил(а) статус задачи {{ref}}', 'Изменён статус задачи {{ref}}'],
  task_transferred: ['передал(а) задачу {{ref}} в ваш отдел', 'Задача {{ref}} передана в ваш отдел'],
  task_supervisor_set: ['назначил(а) вас супервизором задачи {{ref}}', 'Вы назначены супервизором задачи {{ref}}'],
  task_delegated: ['делегировал(а) вам задачу {{ref}}', 'Вам делегирована задача {{ref}}'],
  task_claimed: ['взял(а) в работу задачу {{ref}}', 'Задача {{ref}} взята в работу'],
  task_commented: ['прокомментировал(а) задачу {{ref}}', 'Новый комментарий к задаче {{ref}}'],
};

/**
 * Текст для кода уведомления или `null`, если строка — не известный код.
 *
 * @param verb     текст уведомления как пришёл с сервера
 * @param hasActor рисует ли интерфейс имя автора перед текстом
 */
export function humanizeNotificationCode(verb: string, hasActor: boolean): string | null {
  const match = CODE_PATTERN.exec(verb.trim());
  if (!match) return null;
  const [, code, ref] = match;
  const phrases = CODES[code];
  if (!phrases) return null;
  const [withActor, plain] = phrases;
  return hasActor
    ? i18next.t(`notifications.code.${code}`, { ref, defaultValue: withActor })
    : i18next.t(`notifications.code.${code}_plain`, { ref, defaultValue: plain });
}
