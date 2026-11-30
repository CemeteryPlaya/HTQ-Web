/**
 * «Поделиться» файлом отдела (спека волны 2, §2.6 п.2).
 *
 * Две вкладки — «Сотрудникам» (доступ на чтение конкретным коллегам) и «По
 * ссылке» («только сотрудникам с входом» или «любому») — и «Действующие
 * доступы» с отзывом по `can_revoke`. Сервер отдаёт у ссылки только `path`,
 * абсолютный адрес собирает фронт от адреса окна. Адрес с токеном живёт
 * ТОЛЬКО в состоянии открытого окна (G-3): создание ссылки идёт мимо
 * react-query, чтобы токен не осел в кэше мутаций.
 */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Copy, Link2, Loader2, Search, Share2, UserPlus, Users, X } from 'lucide-react';

import {
  createFileShareLink,
  listFileShares,
  revokeFileShare,
  searchShareRecipients,
  shareFileWithUsers,
} from '@/api/fileManager';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { explainedDetail } from '@/lib/apiError';
import type { FileShare, FileShareAudience, ShareRecipient } from '@/types/fileManager';

const SHARE_TERMS = [1, 3, 7, 14, 30, 60, 90] as const;
const DEFAULT_TERM = 7;
const SEARCH_MIN = 2;
const SEARCH_DELAY_MS = 300;

/** Адрес ссылки от адреса окна: на нём ссылку и откроют (§2.3 п.6, ред. 5). */
export function shareLinkUrl(path: string, origin: string = window.location.origin): string {
  return new URL(path, origin).toString();
}

export function formatShareDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** Подпись доступа: кому выдан или для кого ссылка. */
export function useShareLabel() {
  const { t } = useTranslation();
  return (share: FileShare) => {
    if (share.kind === 'user') {
      return t('files.share.toUser', { name: share.user_name ?? '—', defaultValue: 'Сотрудник: {{name}}' });
    }
    return share.audience === 'anyone'
      ? t('files.share.linkAnyone', 'Ссылка: любому')
      : t('files.share.linkMembers', 'Ссылка: только сотрудникам');
  };
}

const sharesQueryKey = (fileId: number) => ['department-file-shares', fileId] as const;

function TermSelect({ id, value, onChange }: { id: string; value: number; onChange: (days: number) => void }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{t('files.share.term', 'Срок доступа')}</Label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {SHARE_TERMS.map((days) => (
          <option key={days} value={days}>
            {t('files.share.termDays', { count: days, defaultValue: '{{count}} дн.' })}
          </option>
        ))}
      </select>
    </div>
  );
}

function errorToast(toast: ReturnType<typeof useToast>['toast'], title: string, err: unknown, fallback: string) {
  toast({ title, description: explainedDetail(err) || fallback, variant: 'destructive' });
}

/* ---------- Вкладка «Сотрудникам» ---------- */

function UsersTab({ fileId, onShared }: { fileId: number; onShared: () => void }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [selected, setSelected] = useState<ShareRecipient[]>([]);
  const [term, setTerm] = useState<number>(DEFAULT_TERM);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const value = query.trim();
    const timer = window.setTimeout(() => setDebounced(value), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const searchEnabled = debounced.length >= SEARCH_MIN;
  const { data: found = [], isFetching } = useQuery({
    queryKey: ['department-file-share-recipients', debounced],
    queryFn: () => searchShareRecipients(debounced),
    enabled: searchEnabled,
    staleTime: 30_000,
  });
  const candidates = searchEnabled ? found.filter((r) => !selected.some((s) => s.user_id === r.user_id)) : [];

  const submit = async () => {
    if (selected.length === 0 || pending) return;
    setPending(true);
    try {
      const result = await shareFileWithUsers(fileId, {
        user_ids: selected.map((s) => s.user_id),
        expires_in_days: term,
      });
      toast({
        title: t('files.share.sharedTitle', { n: result.shares.length, defaultValue: 'Доступ открыт: {{n}}' }),
        description: t('files.share.notified', { n: result.notified.length, defaultValue: 'Уведомлено: {{n}}' }),
      });
      setSelected([]);
      setQuery('');
      onShared();
    } catch (err) {
      errorToast(toast, t('files.share.shareErrorTitle', 'Не удалось открыть доступ'), err,
        t('files.share.shareError', 'Попробуйте ещё раз'));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('files.share.searchPlaceholder', 'Имя или почта, от 2 букв')}
          aria-label={t('files.share.search', 'Найти сотрудника')}
          className="pl-9"
        />
      </div>

      {searchEnabled && (
        <div className="max-h-48 overflow-y-auto rounded-md border">
          {isFetching && candidates.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">{t('files.share.searching', 'Ищем…')}</p>
          ) : candidates.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">{t('files.share.nobody', 'Никого не нашли')}</p>
          ) : (
            candidates.map((r) => (
              <button
                key={r.user_id}
                type="button"
                onClick={() => setSelected((prev) => [...prev, r])}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
              >
                <UserPlus className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{r.name}</span>
                <span className="hidden truncate text-xs text-muted-foreground sm:inline">{r.email}</span>
              </button>
            ))
          )}
        </div>
      )}

      {selected.length > 0 && (
        <ul aria-label={t('files.share.selected', 'Выбранные сотрудники')} className="flex flex-wrap gap-1.5">
          {selected.map((r) => (
            <li key={r.user_id} className="inline-flex items-center gap-1 rounded-full bg-secondary py-1 pl-3 pr-1 text-xs">
              <span>{r.name}</span>
              <button
                type="button"
                onClick={() => setSelected((prev) => prev.filter((s) => s.user_id !== r.user_id))}
                aria-label={t('files.share.removeRecipient', { name: r.name, defaultValue: 'Убрать {{name}}' })}
                className="rounded-full p-1 hover:bg-background"
              >
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <TermSelect id={`share-users-term-${fileId}`} value={term} onChange={setTerm} />

      <Button type="button" className="w-full gap-2 sm:w-auto" disabled={selected.length === 0 || pending} onClick={() => void submit()}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Users className="h-4 w-4" />}
        {t('files.share.grant', 'Открыть доступ')}
      </Button>
    </div>
  );
}

/* ---------- Вкладка «По ссылке» ---------- */

function LinkTab({ fileId, onCreated }: { fileId: number; onCreated: () => void }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [audience, setAudience] = useState<FileShareAudience>('members');
  const [confirmed, setConfirmed] = useState(false);
  const [term, setTerm] = useState<number>(DEFAULT_TERM);
  const [pending, setPending] = useState(false);
  // Адрес с токеном — только здесь, в состоянии открытого окна.
  const [address, setAddress] = useState<string | null>(null);

  const external = audience === 'anyone';

  const create = async () => {
    if (pending || (external && !confirmed)) return;
    setPending(true);
    try {
      const created = await createFileShareLink(fileId, {
        audience,
        expires_in_days: term,
        confirm_external: external ? confirmed : false,
      });
      setAddress(shareLinkUrl(created.path));
      onCreated();
    } catch (err) {
      errorToast(toast, t('files.share.linkErrorTitle', 'Не удалось создать ссылку'), err,
        t('files.share.shareError', 'Попробуйте ещё раз'));
    } finally {
      setPending(false);
    }
  };

  const copy = async () => {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      toast({ title: t('files.share.copied', 'Ссылка скопирована') });
    } catch {
      toast({ title: t('files.share.copyFailed', 'Не удалось скопировать — выделите адрес вручную'), variant: 'destructive' });
    }
  };

  return (
    <div className="space-y-4">
      <RadioGroup
        value={audience}
        onValueChange={(value) => {
          setAudience(value as FileShareAudience);
          setConfirmed(false);
        }}
        className="space-y-2"
      >
        <div className="flex items-center gap-2">
          <RadioGroupItem value="members" id={`share-aud-members-${fileId}`} />
          <Label htmlFor={`share-aud-members-${fileId}`}>{t('files.share.audienceMembers', 'Только сотрудникам с входом')}</Label>
        </div>
        <div className="flex items-center gap-2">
          <RadioGroupItem value="anyone" id={`share-aud-anyone-${fileId}`} />
          <Label htmlFor={`share-aud-anyone-${fileId}`}>{t('files.share.audienceAnyone', 'Любому, у кого есть ссылка')}</Label>
        </div>
      </RadioGroup>

      {external && (
        <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
          <p className="font-medium">{t('files.share.externalWarning', 'Файл станет доступен вне компании')}</p>
          <div className="flex items-start gap-2">
            <Checkbox
              id={`share-confirm-${fileId}`}
              checked={confirmed}
              onCheckedChange={(value) => setConfirmed(value === true)}
            />
            <Label htmlFor={`share-confirm-${fileId}`} className="font-normal leading-snug">
              {t('files.share.externalConfirm', 'Понимаю: открыть файл сможет любой, у кого будет ссылка')}
            </Label>
          </div>
        </div>
      )}

      <TermSelect id={`share-link-term-${fileId}`} value={term} onChange={setTerm} />

      <Button
        type="button"
        className="w-full gap-2 sm:w-auto"
        disabled={pending || (external && !confirmed)}
        onClick={() => void create()}
      >
        {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
        {t('files.share.createLink', 'Создать ссылку')}
      </Button>

      {address && (
        <div className="space-y-1.5">
          <Label htmlFor={`share-address-${fileId}`}>{t('files.share.address', 'Адрес ссылки')}</Label>
          <div className="flex gap-2">
            <Input id={`share-address-${fileId}`} value={address} readOnly onFocus={(e) => e.currentTarget.select()} />
            <Button type="button" variant="outline" className="shrink-0 gap-2" onClick={() => void copy()}>
              <Copy className="h-4 w-4" />
              {t('files.share.copy', 'Копировать')}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {t('files.share.onceHint', 'Ссылка показывается один раз — скопируйте её сейчас')}
          </p>
        </div>
      )}
    </div>
  );
}

/* ---------- «Действующие доступы» ---------- */

function SharesList({ fileId }: { fileId: number }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const label = useShareLabel();
  const [toRevoke, setToRevoke] = useState<FileShare | null>(null);
  const { data: shares = [], isLoading } = useQuery({
    queryKey: sharesQueryKey(fileId),
    queryFn: () => listFileShares(fileId),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: sharesQueryKey(fileId) });
    void queryClient.invalidateQueries({ queryKey: ['department-file', fileId] });
  };

  const revoke = async (share: FileShare) => {
    try {
      await revokeFileShare(share.id);
      toast({ title: t('files.share.revoked', 'Доступ отозван') });
    } catch (err) {
      errorToast(toast, t('files.share.revokeErrorTitle', 'Не удалось отозвать доступ'), err,
        t('files.share.shareError', 'Попробуйте ещё раз'));
    } finally {
      setToRevoke(null);
      refresh();
    }
  };

  return (
    <section className="space-y-2 border-t pt-4">
      <h3 className="text-sm font-semibold text-foreground">{t('files.share.active', 'Действующие доступы')}</h3>
      {isLoading ? (
        <p className="text-sm text-muted-foreground">{t('files.share.loading', 'Загрузка…')}</p>
      ) : shares.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('files.share.none', 'Доступов пока нет')}</p>
      ) : (
        <ul aria-label={t('files.share.active', 'Действующие доступы')} className="space-y-2">
          {shares.map((share) => (
            <li key={share.id} className="flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1 text-sm">
                <p className="truncate font-medium text-foreground">{label(share)}</p>
                <p className="text-xs text-muted-foreground">
                  {t('files.share.until', { date: formatShareDay(share.expires_at), defaultValue: 'до {{date}}' })}
                  {' · '}
                  {t('files.share.opens', { n: share.download_count, defaultValue: 'открытий: {{n}}' })}
                  {' · '}
                  {t('files.share.issuedBy', { name: share.created_by_name, defaultValue: 'выдал {{name}}' })}
                </p>
              </div>
              {share.can_revoke && (
                <Button type="button" variant="outline" size="sm" onClick={() => setToRevoke(share)}>
                  {t('files.share.revoke', 'Отозвать')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      <AlertDialog open={toRevoke !== null} onOpenChange={(open) => { if (!open) setToRevoke(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('files.share.revokeTitle', 'Отозвать доступ?')}</AlertDialogTitle>
            <AlertDialogDescription>
              {toRevoke ? label(toRevoke) : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel', 'Отмена')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => toRevoke && void revoke(toRevoke)}>
              {t('files.share.revokeConfirm', 'Да, отозвать')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/* ---------- Окно ---------- */

export interface ShareFileDialogProps {
  fileId: number;
  fileName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ShareFileDialog({ fileId, fileName, open, onOpenChange }: ShareFileDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const refreshShares = () => {
    void queryClient.invalidateQueries({ queryKey: sharesQueryKey(fileId) });
    void queryClient.invalidateQueries({ queryKey: ['department-file', fileId] });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex min-w-0 items-center gap-2 pr-8">
            <Share2 className="h-5 w-5 shrink-0 text-primary" />
            <span className="truncate">{t('files.share.title', { name: fileName, defaultValue: 'Поделиться «{{name}}»' })}</span>
          </DialogTitle>
        </DialogHeader>
        {/* Содержимое окна размонтируется при закрытии: выбор, адрес ссылки
            и её токен пропадают вместе с ним. */}
        <div className="min-w-0 space-y-4">
          <Tabs defaultValue="users">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="users">{t('files.share.tabUsers', 'Сотрудникам')}</TabsTrigger>
              <TabsTrigger value="link">{t('files.share.tabLink', 'По ссылке')}</TabsTrigger>
            </TabsList>
            <TabsContent value="users" className="pt-3">
              <UsersTab fileId={fileId} onShared={refreshShares} />
            </TabsContent>
            <TabsContent value="link" className="pt-3">
              <LinkTab fileId={fileId} onCreated={refreshShares} />
            </TabsContent>
          </Tabs>
          <SharesList fileId={fileId} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default ShareFileDialog;
