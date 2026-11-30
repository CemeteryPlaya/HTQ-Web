/**
 * Страница ссылки на файл отдела `/s/f/:token` (спека волны 2, §2.6 п.6).
 *
 * Открывается и у вошедшего, и у гостя, и у человека со старой сессией — без
 * перехода на `/login`: запросы идут своим `fetch` (`sharedFileApi.ts`), а
 * оболочка приложения здесь не монтируется (`AppShellGate`). При монтировании —
 * ровно один запрос к ручкам ссылки (кроме веток 401/403), выданная им ссылка
 * идёт в предпросмотр как `initialUrl`: второй выдачи при показе нет.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FileWarning, Link2, Loader2, LogIn, RotateCcw } from 'lucide-react';

import { FilePreviewBody } from '@/components/files/FilePreview';
import { Button } from '@/components/ui/button';

import {
  forgetSharedLinkPath,
  openSharedLink,
  sharedLinkFailure,
  sharedLoadLink,
  type SharedOpenResult,
} from './sharedFileApi';

type PageState =
  | { phase: 'loading' }
  | { phase: 'ready'; result: SharedOpenResult }
  | { phase: 'error'; result: SharedOpenResult };

function formatDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export default function SharedFile() {
  const { t } = useTranslation();
  const { token = '' } = useParams<{ token: string }>();
  const location = useLocation();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<PageState>({ phase: 'loading' });

  useEffect(() => {
    let alive = true;
    openSharedLink(token, 'inline').then((result) => {
      if (!alive) return;
      setState(result.status === 200 && result.data ? { phase: 'ready', result } : { phase: 'error', result });
    });
    return () => {
      alive = false;
    };
  }, [token, attempt]);

  // Запомненный путь живёт, пока открыта страница.
  useEffect(() => () => forgetSharedLinkPath(token), [token]);

  const loadLink = useMemo(() => sharedLoadLink(token), [token]);
  const retry = useCallback(() => {
    setState({ phase: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  let body: ReactNode;
  if (state.phase === 'loading') {
    body = (
      <div className="flex flex-1 items-center justify-center gap-2 py-24 text-sm text-muted-foreground" role="status">
        <Loader2 className="h-5 w-5 animate-spin" />
        {t('files.sharedPage.loading', 'Открываем ссылку…')}
      </div>
    );
  } else if (state.phase === 'error') {
    const { message, retryable } = sharedLinkFailure(state.result);
    const offerLogin = state.result.status === 404 && state.result.via === 'anon';
    body = (
      <div className="mx-auto flex max-w-md flex-col items-center gap-4 rounded-2xl border bg-background p-8 text-center">
        <div className="rounded-full bg-muted p-3 text-muted-foreground">
          <FileWarning className="h-6 w-6" />
        </div>
        <p className="text-sm font-medium text-foreground">{message}</p>
        <div className="flex flex-wrap justify-center gap-2">
          {retryable && (
            <Button type="button" onClick={retry} className="gap-2">
              <RotateCcw className="h-4 w-4" />
              {t('files.sharedPage.retry', 'Повторить')}
            </Button>
          )}
          {offerLogin && (
            <Button asChild variant="outline" className="gap-2">
              <Link to="/login" state={{ from: location }}>
                <LogIn className="h-4 w-4" />
                {t('files.sharedPage.login', 'Войти')}
              </Link>
            </Button>
          )}
        </div>
      </div>
    );
  } else {
    const data = state.result.data!;
    const author = data.shared_by_name
      ? t('files.sharedPage.sharedBy', { name: data.shared_by_name, defaultValue: 'Поделился {{name}}' })
      : data.company_name ?? '';
    body = (
      <>
        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          {author && <span>{author}</span>}
          <span>
            {t('files.sharedPage.validUntil', { date: formatDay(data.expires_at), defaultValue: 'Доступна до {{date}}' })}
          </span>
        </div>
        <div className="flex h-[calc(100dvh-11rem)] min-h-[24rem] flex-col">
          <FilePreviewBody
            name={data.file.name}
            mime={data.file.mime_type}
            size={data.file.file_size}
            loadLink={loadLink}
            initialUrl={data.link.url}
          />
        </div>
      </>
    );
  }

  return (
    <div className="min-h-screen bg-page">
      <div className="mx-auto max-w-6xl px-4 py-6">
        <div className="mb-4 flex items-center gap-3">
          <div className="rounded-xl bg-primary/10 p-2.5">
            <Link2 className="h-5 w-5 text-primary" />
          </div>
          <h1 className="page-title">{t('files.sharedPage.title', 'Файл по ссылке')}</h1>
        </div>
        {body}
      </div>
    </div>
  );
}
