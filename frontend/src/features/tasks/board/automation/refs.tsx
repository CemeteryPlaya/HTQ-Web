/**
 * Справочники доски для фраз автоматизации: колонки (названия из настроек
 * доски), метки компании, свои поля и шаблоны чек-листов ЭТОЙ доски, имена
 * людей из сохранённых автоматизаций (`GET people?ids=`), таблица операций
 * полей и переменные каталога.
 */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { fetchLabels } from '@/api/tasks';
import { TASK_STATUS, TASK_STATUS_ORDER } from '@/lib/tasks/status';
import type { BoardFieldDef, ChecklistTemplate, Label, TaskStatus } from '@/types/tasks';

import { useBoardFieldDefs, useBoardSettings } from '../hooks/useBoardFields';
import type { SharedBoardKey } from '../types';
import { automationApi, automationKeys } from './api';
import type { Automation, AutomationCatalog, FieldOps, Step } from './types';

export interface ColumnRef {
  status: TaskStatus;
  title: string;
  hidden: boolean;
}

export interface AutomationRefs {
  columns: ColumnRef[];
  labels: Label[];
  fields: BoardFieldDef[];
  templates: ChecklistTemplate[];
  people: ReadonlyMap<number, string>;
  fieldOps: Record<string, FieldOps>;
  variables: string[];
  catalog: AutomationCatalog | undefined;
  /** Каталог и справочники доски загружены: готовый сценарий собирает
   * черновик только по ним (этап S5c). */
  ready: boolean;
  /** Конструктор запоминает имя выбранного человека. */
  rememberPerson: (id: number, name: string) => void;
}

const EMPTY_REFS: AutomationRefs = {
  columns: [], labels: [], fields: [], templates: [], people: new Map(), fieldOps: {}, variables: [],
  catalog: undefined, ready: false, rememberPerson: () => undefined,
};

const RefsContext = createContext<AutomationRefs>(EMPTY_REFS);

export const useAutomationRefs = () => useContext(RefsContext);

/** Люди, на которых ссылаются шаги: `user_id` и `user_ids`. */
export function personIds(automations: Automation[]): number[] {
  const ids = new Set<number>();
  const scan = (step: Step) => {
    if (typeof step.user_id === 'number') ids.add(step.user_id);
    if (Array.isArray(step.user_ids)) {
      for (const id of step.user_ids) if (typeof id === 'number') ids.add(id);
    }
  };
  for (const automation of automations) {
    scan(automation.trigger);
    automation.conditions.forEach(scan);
    automation.actions.forEach(scan);
  }
  return [...ids].sort((a, b) => a - b);
}

export function useCatalog() {
  return useQuery({
    queryKey: automationKeys.catalog(),
    queryFn: automationApi.catalog,
    staleTime: Infinity,
  });
}

export function AutomationRefsProvider({ boardKey, automations, children }: {
  boardKey: SharedBoardKey;
  automations: Automation[];
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { data: settings, isPending: settingsPending } = useBoardSettings(boardKey, true);
  const { data: fields = [], isPending: fieldsPending } = useBoardFieldDefs(boardKey);
  const { data: labels = [], isPending: labelsPending } = useQuery({ queryKey: ['hr-labels'], queryFn: fetchLabels });
  const { data: catalog } = useCatalog();
  const ids = useMemo(() => personIds(automations), [automations]);
  const { data: known = [] } = useQuery({
    queryKey: ['tasks', 'people', 'ids', ids.join(',')],
    queryFn: () => automationApi.people(ids),
    enabled: ids.length > 0,
  });
  const [picked, setPicked] = useState<ReadonlyMap<number, string>>(new Map());
  const rememberPerson = useCallback((id: number, name: string) => {
    setPicked((current) => (current.get(id) === name ? current : new Map(current).set(id, name)));
  }, []);

  const value = useMemo<AutomationRefs>(() => {
    const people = new Map<number, string>(picked);
    for (const person of known) people.set(person.id, person.full_name || person.email);
    const columns = TASK_STATUS_ORDER.map((status) => {
      const setting = settings?.columns?.[status];
      return {
        status,
        title: setting?.title || t(TASK_STATUS[status].labelKey, status),
        hidden: Boolean(setting?.hidden),
      };
    });
    return {
      columns, labels, fields, people, catalog, rememberPerson,
      templates: settings?.checklist_templates ?? [],
      fieldOps: catalog?.field_ops ?? {},
      variables: catalog?.variables ?? [],
      ready: Boolean(catalog) && !settingsPending && !fieldsPending && !labelsPending,
    };
  }, [settings, labels, fields, known, picked, catalog, rememberPerson, t,
    settingsPending, fieldsPending, labelsPending]);

  return <RefsContext.Provider value={value}>{children}</RefsContext.Provider>;
}
