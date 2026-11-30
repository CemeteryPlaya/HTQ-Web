/**
 * Полная история видеоконференций — вкладка «История» раздела `/conference`
 * (`?tab=history`; волна 1 доработок по ревью, п.5). Отдельной страницы нет:
 * `/conference/history` переадресует сюда.
 *
 * Отвечает на вопрос «кто собирал встречу, когда и что от неё осталось».
 * Строки заводит не человек, а SFU по факту звонка (apps.conference), поэтому
 * здесь нет ни создания, ни редактирования — только чтение и переход в
 * карточку. Пагинация серверная: список растёт бесконечно.
 *
 * Radix размонтирует неактивную вкладку, поэтому состояние списка (страница,
 * «Все / Мои», строка поиска) при уходе с неё не хранится.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ChevronLeft, ChevronRight, Search, Video } from 'lucide-react';

import { listSessions } from '@/api/conference';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SessionRow } from '@/components/conference/OverviewPanels';

const PAGE_LIMIT = 25;

/**
 * Текст ошибки из ответа axios, если он там есть.
 *
 * Разбираем `unknown` вручную, а не приводим к `any`: тело ошибки приходит
 * с сервера, и предполагать его форму без проверки — ровно тот случай,
 * когда падает уже сам обработчик ошибки.
 */
const errorDetail = (error: unknown): string => {
  if (typeof error !== 'object' || error === null) return '';
  const detail = (error as { response?: { data?: { detail?: unknown } } })
    .response?.data?.detail;
  if (typeof detail === 'string') return detail;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' ? message : '';
};

type ScopeFilter = 'all' | 'mine';

interface ConferenceHistoryListProps {
  /** `false` — запрос не уходит (нет токена или контекста компании). */
  enabled: boolean;
}

export function ConferenceHistoryList({ enabled }: ConferenceHistoryListProps) {
  const { t } = useTranslation();
  const [scope, setScope] = useState<ScopeFilter>('all');
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');

  // Поиск отправляем с задержкой: список ходит на сервер, и запрос на
  // каждое нажатие клавиши — это десяток лишних обращений на одно слово.
  // Строка не изменилась (монтирование вкладки, пробел в конце) — ни таймера,
  // ни сброса страницы: иначе «Вперёд» в первые 400 мс откатывался бы назад.
  useEffect(() => {
    const next = searchInput.trim();
    if (next === query) return undefined;
    const timer = setTimeout(() => {
      setQuery(next);
      setPage(1);
    }, 400);
    return () => clearTimeout(timer);
  }, [searchInput, query]);

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ['conference-history', scope, query, page],
    queryFn: () => listSessions({
      page, limit: PAGE_LIMIT, q: query || undefined, mine: scope === 'mine',
    }),
    enabled,
  });

  // Пустой список и упавший запрос выглядят одинаково, если про ошибку
  // молчать, — а «встреч нет» и «история не грузится» требуют разных
  // действий от пользователя.
  useEffect(() => {
    if (!error) return;
    const detail = errorDetail(error);
    toast.error(t('conference.history.loadError', 'Не удалось загрузить историю встреч')
      + (detail ? `: ${detail}` : ''));
  }, [error, t]);

  const items = data?.items ?? [];
  const totalPages = data?.pages ?? 1;
  const total = data?.total ?? 0;
  const recordedTotal = data?.recorded_total ?? 0;

  const summary = useMemo(() => (
    t('conference.history.summary', { total, recorded: recordedTotal })
  ), [t, total, recordedTotal]);

  return (
    <div>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <p className="text-sm text-muted-foreground">{summary}</p>

        <Tabs value={scope} onValueChange={(value) => {
          setScope(value as ScopeFilter);
          setPage(1);
        }}>
          <TabsList>
            <TabsTrigger value="all">
              {t('conference.history.scopeAll', 'Все')}
            </TabsTrigger>
            <TabsTrigger value="mine">
              {t('conference.history.scopeMine', 'Мои')}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <div className="relative mb-6">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder={t('conference.history.searchPlaceholder',
            'Поиск по названию или организатору')}
          className="pl-9"
        />
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, index) => (
            <Skeleton key={index} className="h-24 w-full rounded-lg" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-dashed p-12 text-center">
          <Video className="mx-auto h-10 w-10 text-muted-foreground/50" />
          <p className="mt-4 text-muted-foreground">
            {query
              ? t('conference.history.emptySearch', 'Ничего не найдено')
              : t('conference.history.empty', 'Встреч пока не было')}
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {items.map((session) => (
            <SessionRow key={session.id} session={session} />
          ))}
        </ul>
      )}

      {totalPages > 1 && (
        <div className="mt-8 flex items-center justify-between">
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1 || isFetching}
            onClick={() => setPage((value) => Math.max(1, value - 1))}
          >
            <ChevronLeft className="mr-1 h-4 w-4" />
            {t('conference.history.prev', 'Назад')}
          </Button>
          <span className="text-sm text-muted-foreground">
            {page} / {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= totalPages || isFetching}
            onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
          >
            {t('conference.history.next', 'Вперёд')}
            <ChevronRight className="ml-1 h-4 w-4" />
          </Button>
        </div>
      )}
    </div>
  );
}
