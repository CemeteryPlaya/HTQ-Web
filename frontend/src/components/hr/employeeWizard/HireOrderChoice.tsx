/**
 * Шаг «Проверка» мастера создания сотрудника: приказ о приёме (волна 3, п.17;
 * спека §2.6 п.2–3, п.6).
 *
 * Перед созданием карточки мастер ищет приказ о приёме, заведённый раньше на
 * кандидата без карточки, — по тем же ФИО, что уйдут в тело создания
 * (`creationNames`). Пока ответа нет, создавать нельзя: иначе ушло бы
 * «создать новый» и завёлся бы второй приказ на того же человека. Нашлись
 * приказы — выбор обязателен, предвыбора нет. Поиск упал — «Повторить» или
 * осознанное «Создать новый приказ без проверки».
 *
 * Наружу блок отдаёт `{ready, body}` через `onStateChange`: `ready` — можно
 * нажимать «Создать», `body` — значение `hire_order` тела создания.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { fetchHireCandidates } from '@/api/hr';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { HireCandidate } from '@/types/hr';

import { hireOrderTitle, type Translate } from './steps';

export type HireChoice = { link_id: number } | { create: true };

export interface HireOrderState {
  ready: boolean;
  body: HireChoice | null;
}

export const HIRE_CANDIDATES_KEY = 'hr-hire-candidates';

interface Props {
  /** Почему поиска может не быть: нет права на приказы или статус «уволен». */
  mode: 'search' | 'noRight' | 'terminated';
  names: { last_name: string; first_name: string; middle_name: string };
  /** Поля карточки, с которыми сверяется приказ. */
  form: { department: string; position: string; date_hired: string };
  /** Отказ сервера по выбранному приказу (409/403) — текст сервера. */
  serverError?: string | null;
  /** Меняется — выбор сбрасывается, кандидаты перезапрашиваются (п.6). */
  resetToken?: number;
  onStateChange: (state: HireOrderState) => void;
}

const dmy = (iso: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '');

export function HireOrderChoice({ mode, names, form, serverError, resetToken = 0, onStateChange }: Props) {
  const { t } = useTranslation();
  const tr: Translate = (key, defaultValue, values) => String(t(key, { defaultValue, ...(values ?? {}) }));
  const enabled = mode === 'search';
  const query = useQuery({
    queryKey: [HIRE_CANDIDATES_KEY, names.last_name, names.first_name, names.middle_name],
    queryFn: () => fetchHireCandidates(names),
    enabled,
    retry: false,
    staleTime: 0,
    refetchOnMount: 'always',
    // Перезапрос по возврату фокуса снял бы готовность посреди «Создать»
    // (пока мастер дописывает черновик): список свежий на каждое открытие
    // шага, по отказу сервера и по «Повторить» — этого достаточно.
    refetchOnWindowFocus: false,
  });
  const [choice, setChoice] = useState<HireChoice | null>(null);
  const [skipCheck, setSkipCheck] = useState(false);

  // Новое ФИО — выбранный ранее приказ к нему не относится.
  const namesKey = `${names.last_name}\u0000${names.first_name}\u0000${names.middle_name}`;
  useEffect(() => {
    setChoice(null);
    setSkipCheck(false);
  }, [namesKey]);

  // Отказ сервера по приказу: выбор снова обязателен, список — заново.
  // Срабатывает только на смену сигнала у смонтированного блока: новое
  // монтирование и так начинается без выбора и с запросом (`refetchOnMount`),
  // второй `refetch()` лишь отменил бы первый.
  const { refetch } = query;
  const seenReset = useRef(resetToken);
  useEffect(() => {
    if (resetToken === seenReset.current) return;
    seenReset.current = resetToken;
    setChoice(null);
    setSkipCheck(false);
    if (enabled) void refetch();
  }, [resetToken]); // eslint-disable-line react-hooks/exhaustive-deps -- только по сигналу сброса

  // Удачный повтор снимает пункт «без проверки».
  useEffect(() => {
    if (query.isSuccess) setSkipCheck(false);
  }, [query.isSuccess, query.dataUpdatedAt]);

  const items = useMemo<HireCandidate[]>(() => (enabled ? (query.data ?? []) : []), [enabled, query.data]);
  const fetching = enabled && query.isFetching;
  const failed = enabled && !fetching && query.isError;

  const state = useMemo<HireOrderState>(() => {
    if (!enabled) return { ready: true, body: { create: true } };
    if (fetching) return { ready: false, body: null };
    if (failed) return skipCheck ? { ready: true, body: { create: true } } : { ready: false, body: null };
    if (items.length === 0) return { ready: true, body: { create: true } };
    const linkable = choice && 'link_id' in choice ? items.some((c) => c.id === choice.link_id) : true;
    return choice && linkable ? { ready: true, body: choice } : { ready: false, body: null };
  }, [enabled, fetching, failed, skipCheck, items, choice]);

  useEffect(() => {
    onStateChange(state);
  }, [state.ready, JSON.stringify(state.body)]); // eslint-disable-line react-hooks/exhaustive-deps -- по значению

  const stateLabel = (c: HireCandidate) => {
    switch (c.approval_state) {
      case 'pending': return t('hr.pages.employees.hireOrder.state.pending', 'на согласовании');
      case 'approved': return t('hr.pages.employees.hireOrder.state.approved', 'утверждён');
      case 'rework': return t('hr.pages.employees.hireOrder.state.rework', 'на доработке — после связи его нужно исправить и отправить');
      default: return t('hr.pages.employees.hireOrder.state.draft', 'черновик');
    }
  };
  const blockedReason = (c: HireCandidate): string | null => {
    if (String(c.department_id) !== form.department || String(c.position_id) !== form.position) {
      return t('hr.pages.employees.hireOrder.mismatch', 'Другая должность или отдел — сервер не свяжет');
    }
    if (!c.can_link) return t('hr.pages.employees.hireOrder.cannotLink', 'Связать может тот, кто ведёт кадровые приказы');
    return null;
  };
  const selected = choice && 'link_id' in choice ? items.find((c) => c.id === choice.link_id) ?? null : null;

  const heading = (
    <h3 className="text-sm font-medium">{t('hr.pages.employees.hireOrder.title', 'Приказ о приёме')}</h3>
  );
  const serverNote = serverError && (
    <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {serverError}
    </p>
  );

  if (mode === 'terminated') {
    return (
      <section className="grid gap-2 rounded-lg border p-3" aria-label={t('hr.pages.employees.hireOrder.title', 'Приказ о приёме')}>
        {heading}
        <p className="text-sm text-muted-foreground">
          {t('hr.pages.employees.hireOrder.notCreated', 'Приказ о приёме не создаётся')}
        </p>
      </section>
    );
  }

  const willCreate = (
    <p className="text-sm text-muted-foreground">
      {t('hr.pages.employees.hireOrder.willCreate', 'Приказ о приёме будет создан и отправлен на согласование')}
    </p>
  );

  let content: ReactNode;
  if (!enabled) {
    content = willCreate;
  } else if (failed) {
    content = (
      <div className="grid gap-2">
        <p className="text-sm text-destructive">
          {t('hr.pages.employees.hireOrder.checkFailed', 'Не удалось проверить, есть ли уже приказ о приёме')}
        </p>
        <div>
          <Button type="button" size="sm" variant="outline" onClick={() => { void query.refetch(); }}>
            {t('hr.pages.employees.hireOrder.retry', 'Повторить')}
          </Button>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" name="hire-order" className="mt-1" checked={skipCheck}
            onChange={() => setSkipCheck(true)} />
          {t('hr.pages.employees.hireOrder.createUnchecked', 'Создать новый приказ без проверки')}
        </label>
        {skipCheck && (
          <p role="note" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
            {t('hr.pages.employees.hireOrder.uncheckedWarning',
              'Если приказ на этого человека уже заведён, получится второй — проверьте реестр приказов')}
          </p>
        )}
      </div>
    );
  } else if (items.length === 0) {
    content = fetching ? null : willCreate;
  } else {
    content = (
      <fieldset className="grid gap-2" disabled={fetching}>
        <legend className="mb-1 text-sm text-muted-foreground">
          {t('hr.pages.employees.hireOrder.found', 'На этого человека уже заведён приказ о приёме:')}
        </legend>
        {items.map((c) => {
          const reason = blockedReason(c);
          const checked = Boolean(choice && 'link_id' in choice && choice.link_id === c.id);
          const line = [
            `${hireOrderTitle(c, tr)} — ${[c.position_name, c.department_title].filter(Boolean).join(', ')}`,
            stateLabel(c),
            c.effective_date
              ? t('hr.pages.employees.hireOrder.effective', 'вступает {{date}}', { date: dmy(c.effective_date) })
              : null,
          ].filter(Boolean).join(', ');
          return (
            <label key={c.id} className={cn('grid gap-0.5 rounded-md border px-3 py-2 text-sm', reason && 'opacity-70')}>
              <span className="flex items-start gap-2">
                <input type="radio" name="hire-order" className="mt-1" checked={checked}
                  disabled={fetching || reason !== null}
                  aria-label={`${t('hr.pages.employees.hireOrder.link', 'Связать с этим приказом')}: ${line}`}
                  onChange={() => setChoice({ link_id: c.id })} />
                <span>
                  <span className="block">{line}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t('hr.pages.employees.hireOrder.link', 'Связать с этим приказом')}
                  </span>
                </span>
              </span>
              {reason && <span className="pl-6 text-xs text-muted-foreground">{reason}</span>}
            </label>
          );
        })}
        <label className="flex items-start gap-2 rounded-md border px-3 py-2 text-sm">
          <input type="radio" name="hire-order" className="mt-1" disabled={fetching}
            checked={Boolean(choice && 'create' in choice)}
            onChange={() => setChoice({ create: true })} />
          {t('hr.pages.employees.hireOrder.createNew', 'Создать новый приказ')}
        </label>
        {!choice && !fetching && (
          <p className="text-sm text-amber-700 dark:text-amber-400">
            {t('hr.pages.employees.hireOrder.chooseHint',
              'Выберите: связать карточку с найденным приказом или создать новый')}
          </p>
        )}
        {selected && selected.effective_date && form.date_hired && selected.effective_date !== form.date_hired && (
          <p role="note" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
            {t('hr.pages.employees.hireOrder.dateDiffers',
              'Дата вступления приказа ({{order}}) не совпадает с датой приёма ({{hired}})',
              { order: dmy(selected.effective_date), hired: dmy(form.date_hired) })}
          </p>
        )}
      </fieldset>
    );
  }

  return (
    <section className="grid gap-2 rounded-lg border p-3" aria-label={t('hr.pages.employees.hireOrder.title', 'Приказ о приёме')}>
      {heading}
      {fetching && (
        <p className="text-sm text-muted-foreground" role="status">
          {t('hr.pages.employees.hireOrder.checking', 'Проверяем, нет ли уже приказа о приёме на этого человека…')}
        </p>
      )}
      {serverNote}
      {content}
    </section>
  );
}

export default HireOrderChoice;
