/**
 * Автосохранение черновика нового сотрудника (волна 3, п.16; спека §2.5 п.5).
 *
 * Сессия черновика — снимок на момент открытия: `session` читается, когда
 * `open` становится `true` (или при монтировании открытым), дальнейшие
 * изменения пропа ничего не меняют до закрытия. `kind: 'ready'` — запись
 * разрешена; `unavailable` или нет сессии — хук не пишет никогда.
 *
 * Когда уходит PUT — только если есть что записать:
 *  (а) через 1 с после последней правки (`markDirty`, задержка сбрасывается);
 *  (б) сразу при смене шага (`flushNow(step)`), если есть правки или черновик
 *      уже на сервере — у заведённого черновика запоминается и шаг;
 *  (в) сразу при закрытии пользователем (`flushDirty`), если есть правки.
 * (б) и (в) гасят таймер (а). В полёте не больше одного PUT: запрос во время
 * другого ставится следующим, и его тело снимается в момент постановки —
 * поэтому правка, сохранённая «Свернуть» посреди PUT, уходит и после
 * закрытия окна (форма к тому времени уже сброшена), и после нового
 * открытия (тогда её заменит тело новой сессии). `settle()` гасит таймер,
 * дожидается PUT в полёте и замораживает запись (перед созданием и удалением
 * черновика), очередь при этом сбрасывается:
 * правки за время заморозки помечаются, но не пишутся; `resume()` снимает
 * заморозку и заводит задержку (а), если есть незаписанное. Содержимое
 * черновика никуда не печатается.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { saveEmployeeDraft } from '@/api/hr';
import type { EmployeeDraftData, EmployeeDraftOut } from '@/types/hr';

export type DraftSession =
  | { kind: 'ready'; initial: EmployeeDraftOut | null }
  | { kind: 'unavailable' };

export const DRAFT_QUERY_KEY = ['hr-employee-draft'] as const;
export const DRAFT_SAVE_KEY = ['hr-employee-draft', 'save'] as const;

export const DRAFT_SAVE_DELAY_MS = 1000;

export interface DraftBody { step: number; data: EmployeeDraftData }

interface Options {
  session: DraftSession | undefined;
  open: boolean;
  /** Текущее тело черновика (канонический шаг и данные). */
  snapshot: () => DraftBody;
}

interface State {
  writable: boolean;
  onServer: boolean;
  dirty: boolean;
  frozen: boolean;
  version: number;
  /** Версия правок, которую несёт последний отправленный PUT. */
  sentVersion: number;
  epoch: number;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: Promise<void> | null;
  /** Следующий PUT: тело и версия правок — на момент постановки, эпоха —
   *  сессия, чьё состояние (`onServer`, `dirty`) он обновит; `step` — шаг,
   *  явно переданный сменой шага (его не теряет последующая правка). */
  queued: { body: DraftBody; version: number; epoch: number; step: number | undefined } | null;
}

/** Есть незаписанное, которого не несёт PUT в полёте. */
const hasUnsent = (s: State) => s.dirty && !(s.inFlight && s.version === s.sentVersion);

export function useEmployeeDraft({ session, open, snapshot }: Options) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // Запрос уходит синхронно в момент сохранения (до закрытия окна), а
  // мутация лишь отмечает его «в полёте» — по ней `HREmployees` выключает
  // кнопки плашки (`useIsMutating`).
  const mutation = useMutation({
    mutationKey: DRAFT_SAVE_KEY,
    mutationFn: (request: Promise<unknown>) => request,
    onSettled: () => queryClient.invalidateQueries({ queryKey: DRAFT_QUERY_KEY }),
  });

  const [onServer, setOnServer] = useState(false);
  const [dirty, setDirty] = useState(false);
  const state = useRef<State>({
    writable: false, onServer: false, dirty: false, frozen: false, version: 0, sentVersion: 0, epoch: 0,
    timer: null, inFlight: null, queued: null,
  });
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const mutateRef = useRef(mutation.mutateAsync);
  mutateRef.current = mutation.mutateAsync;
  const tRef = useRef(t);
  tRef.current = t;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const openRef = useRef(open);
  openRef.current = open;

  const clearTimer = useCallback(() => {
    const s = state.current;
    if (s.timer !== null) {
      clearTimeout(s.timer);
      s.timer = null;
    }
  }, []);

  // Снимок сессии на открытие; закрытие гасит таймер (сохранение при
  // закрытии пользователем делает вызывающий через `flushDirty`). Очередь
  // не трогается ни тут, ни там: в ней — правка, которую пользователь уже
  // сохранил, и она уходит, как только завершится PUT в полёте.
  useEffect(() => {
    const s = state.current;
    if (open) {
      const current = sessionRef.current;
      s.epoch += 1;
      s.writable = current?.kind === 'ready';
      s.onServer = current?.kind === 'ready' && current.initial !== null;
      s.dirty = false;
      s.frozen = false;
      s.version = 0;
      s.sentVersion = 0;
      setOnServer(s.onServer);
      setDirty(false);
    } else {
      clearTimer();
    }
  }, [open, clearTimer]);

  /** Один PUT; по завершении — следующий из очереди, если она есть. */
  const send = useCallback(async (body: DraftBody, version: number, epoch: number): Promise<void> => {
    const s = state.current;
    if (epoch === s.epoch) s.sentVersion = version;
    const request = (async () => {
      try {
        await mutateRef.current(saveEmployeeDraft(body));
        if (s.epoch !== epoch) return;
        s.onServer = true;
        setOnServer(true);
        if (s.version === version) {
          s.dirty = false;
          setDirty(false);
        }
      } catch {
        if (s.epoch !== epoch) return;
        // Данные остаются в окне, `dirty` не сбрасывается — следующая правка
        // или смена шага попробует снова.
        toast.error(tRef.current('hr.pages.employees.draft.saveFailed', 'Черновик не сохранён'));
      }
    })();
    s.inFlight = request;
    await request;
    s.inFlight = null;
    // Очередь идёт независимо от эпохи и от того, открыто ли окно: тело в ней
    // снято в момент постановки. Заморозку (создание, удаление) — уважаем.
    // Запись, которую сейчас отправить нельзя, выбрасывается: иначе она ушла
    // бы после первого PUT следующей сессии и затёрла бы свежий черновик.
    const next = s.queued;
    s.queued = null;
    if (next && !s.frozen && s.writable) {
      await send(next.body, next.version, next.epoch);
    }
  }, []);

  const save = useCallback(async (step?: number): Promise<void> => {
    const s = state.current;
    if (!s.writable || s.frozen) return;
    clearTimer();
    if (s.inFlight) {
      // Запрос в полёте уже несёт последние правки — второй не нужен
      // (кроме смены шага: её надо запомнить).
      if (s.version !== s.sentVersion || step !== undefined || s.queued) {
        const snap = snapshotRef.current();
        const nextStep = step ?? (s.queued?.epoch === s.epoch ? s.queued.step : undefined);
        s.queued = {
          body: nextStep === undefined ? snap : { ...snap, step: nextStep },
          version: s.version,
          epoch: s.epoch,
          step: nextStep,
        };
      }
      return s.inFlight;
    }
    const snap = snapshotRef.current();
    const body = step === undefined ? snap : { ...snap, step };
    await send(body, s.version, s.epoch);
  }, [clearTimer, send]);

  const schedule = useCallback(() => {
    const s = state.current;
    clearTimer();
    s.timer = setTimeout(() => {
      s.timer = null;
      void save();
    }, DRAFT_SAVE_DELAY_MS);
  }, [clearTimer, save]);

  const markDirty = useCallback(() => {
    const s = state.current;
    if (!openRef.current || !s.writable) return;
    s.version += 1;
    if (!s.dirty) {
      s.dirty = true;
      setDirty(true);
    }
    // Заморожено (идёт создание или удаление): правка запоминается, но PUT не
    // заводится — его заведёт `resume()`, если создание не удалось.
    if (s.frozen) return;
    schedule();
  }, [schedule]);

  /** Смена шага: PUT сразу, если есть правки или черновик уже на сервере. */
  const flushNow = useCallback(async (step: number) => {
    const s = state.current;
    if (s.dirty || s.onServer) await save(step);
  }, [save]);

  /** Закрытие пользователем: PUT сразу, если есть незаписанное. */
  const flushDirty = useCallback(async () => {
    if (hasUnsent(state.current)) await save();
  }, [save]);

  const settle = useCallback(async () => {
    const s = state.current;
    s.frozen = true;
    s.queued = null;
    clearTimer();
    if (s.inFlight) await s.inFlight;
  }, [clearTimer]);

  /** Снять заморозку (создание или удаление не удалось): незаписанное, в том
   *  числе правки за время заморозки, уходит обычной задержкой. */
  const resume = useCallback(() => {
    const s = state.current;
    s.frozen = false;
    if (openRef.current && s.writable && hasUnsent(s)) schedule();
  }, [schedule]);

  // Размонтирование: незаморожённый хук сохраняет незаписанное немедленно.
  useEffect(() => () => {
    const s = state.current;
    clearTimer();
    if (!s.frozen && s.writable && hasUnsent(s)) void save();
  }, [clearTimer, save]);

  return { onServer, dirty, markDirty, flushNow, flushDirty, settle, resume };
}
