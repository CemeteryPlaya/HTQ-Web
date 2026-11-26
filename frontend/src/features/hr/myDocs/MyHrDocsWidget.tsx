/**
 * «Кадровые документы» в профиле работника (24.11, ознакомление): изданные
 * документы о нём — приказы, премии, поощрения, взыскания, отпуска,
 * командировки и графики отпусков (только его строки) — с теми же
 * реквизитами, что в печатной форме. Работник открывает документ, при желании
 * PDF, и отмечает «Ознакомлен(а)»; кадровик видит отметку у себя в документе.
 *
 * Неознакомленные идут первыми. Ссылка из уведомления «Ознакомьтесь…» —
 * `/myprofile?hr-doc=<тип>:<id>` — сразу открывает документ. Учётная запись
 * без карточки сотрудника или без документов — блока нет; сбой запроса
 * тоже прячет блок, профиль из-за него не ломается.
 */
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { CheckCircle2, FileSignature, FileText } from 'lucide-react';

import {
  MY_HR_DOCS_KEY, acknowledgeMyHrDoc, fetchMyHrDocs, openMyHrDocPdf, type MyHrDoc, type MyHrDocs,
} from '@/api/hrDocs';
import { Button } from '@/components/ui/button';
import { fromIsoDate } from '@/components/ui/date-input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

const K = 'profile.hrDocs';
const PARAM = 'hr-doc';
/** Сколько документов видно сразу; остальные — «Показать все». */
const SHOWN = 5;
const BLOCK = 'bg-card rounded-3xl border p-6 shadow-2xs hover:shadow-xs transition-all';

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Дата под заголовком: номер уже в заголовке («Приказ № 1-к …»), здесь —
 *  дата регистрации, а у незарегистрированного — дата документа. */
function dateLine(item: MyHrDoc, t: ReturnType<typeof useTranslation>['t']): string {
  if (item.reg_date) {
    return t(`${K}.regDate`, 'от {{date}}', { date: fromIsoDate(item.reg_date) });
  }
  return fromIsoDate(item.date);
}

function Status({ item }: { item: MyHrDoc }) {
  const { t } = useTranslation();
  const mark = item.acknowledged ?? item.hr_mark;
  if (!mark) {
    return (
      <span className="rounded-md bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
        {t(`${K}.pending`, 'Ознакомьтесь')}
      </span>
    );
  }
  return (
    <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
      {t(`${K}.done`, 'Ознакомлен(а) {{date}}', { date: fromIsoDate(mark.on) })}
    </span>
  );
}

function DocumentDialog({ item, onClose }: { item: MyHrDoc; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [opening, setOpening] = useState(false);
  const acknowledge = useMutation({
    mutationFn: () => acknowledgeMyHrDoc(item.doc, item.id),
    onSuccess: (saved) => {
      qc.setQueryData<MyHrDocs>(MY_HR_DOCS_KEY, (old) => old && {
        ...old,
        pending: Math.max(0, old.pending - (item.pending ? 1 : 0)),
        items: old.items.map((row) => (row.doc === saved.doc && row.id === saved.id ? saved : row)),
      });
      toast.success(t(`${K}.acknowledged`, 'Отметка об ознакомлении сохранена'));
    },
    onError: (err) => reportApiError(err, t('hr.common.unknownError')),
  });
  const openPdf = async () => {
    setOpening(true);
    try {
      await openMyHrDocPdf(item.doc, item.id);
    } catch (err) {
      reportApiError(err, t('hr.docs.printFailed', 'Не удалось сформировать печатную форму'));
    } finally {
      setOpening(false);
    }
  };
  const { form } = item;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{capitalize(item.caption)}</DialogTitle>
          <DialogDescription>{dateLine(item, t)}</DialogDescription>
        </DialogHeader>
        <div className="grid max-h-[60vh] gap-3 overflow-y-auto pr-1 text-sm">
          {form.order_text && <p className="font-medium">{form.order_text}</p>}
          {form.rows.length > 0 && (
            <dl className="divide-y rounded-lg border">
              {form.rows.map(([name, value]) => (
                <div key={name} className="grid gap-1 px-3 py-1.5 sm:grid-cols-[12rem_minmax(0,1fr)]">
                  <dt className="text-muted-foreground">{name}</dt>
                  <dd className="whitespace-pre-line">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {form.table && form.table.rows.length > 0 && (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left">
                  <tr>{form.table.columns.map((col) => <th key={col} className="px-3 py-1.5 font-medium">{col}</th>)}</tr>
                </thead>
                <tbody className="divide-y">
                  {form.table.rows.map((row) => (
                    <tr key={row.join('|')}>{row.map((cell, i) => <td key={i} className="px-3 py-1.5">{cell}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {form.basis && (
            <p><span className="text-muted-foreground">{t(`${K}.basis`, 'Основание')}:</span> {form.basis}</p>
          )}
          {item.hr_mark && (
            <p className="text-muted-foreground">
              {t(`${K}.hrMark`, 'Отметка кадровой службы: {{label}}, {{date}}',
                { label: item.hr_mark.label.toLowerCase(), date: fromIsoDate(item.hr_mark.on) })}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {t(`${K}.hint`, 'Отметка подтверждает, что вы прочитали документ. Подпись на бумажном экземпляре ставится отдельно, если её попросит кадровая служба.')}
          </p>
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="outline" className="gap-1.5" disabled={opening} onClick={() => void openPdf()}>
            <FileText className="h-4 w-4" />{t(`${K}.pdf`, 'Открыть PDF')}
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            {item.acknowledged ? (
              <span className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4" aria-hidden />
                {t(`${K}.youAcknowledged`, 'Вы ознакомились {{date}}', { date: fromIsoDate(item.acknowledged.on) })}
              </span>
            ) : (
              <Button disabled={acknowledge.isPending} onClick={() => acknowledge.mutate()}>
                {t(`${K}.acknowledge`, 'Ознакомлен(а)')}
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>{t('common.close', 'Закрыть')}</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function MyHrDocsWidget() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const [showAll, setShowAll] = useState(false);
  const { data } = useQuery({ queryKey: MY_HR_DOCS_KEY, queryFn: fetchMyHrDocs, retry: false });

  const target = params.get(PARAM);
  const opened = target && data
    ? data.items.find((item) => `${item.doc}:${item.id}` === target) ?? null
    : null;
  const setTarget = (value: string | null) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (value) next.set(PARAM, value); else next.delete(PARAM);
    return next;
  }, { replace: true });

  if (!data?.linked || data.items.length === 0) return null;
  const visible = showAll ? data.items : data.items.slice(0, SHOWN);

  return (
    <section aria-labelledby="profile-hr-docs-title" className={BLOCK}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-2">
          <FileSignature className="h-5 w-5 text-primary" />
          <h3 id="profile-hr-docs-title" className="text-lg font-bold">{t(`${K}.title`, 'Кадровые документы')}</h3>
        </div>
        {data.pending > 0 && (
          <span className="rounded-lg bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-700 dark:text-amber-300">
            {t(`${K}.pendingCount`, 'Ждут ознакомления: {{count}}', { count: data.pending })}
          </span>
        )}
      </div>
      <ul className="space-y-2">
        {visible.map((item) => (
          <li key={`${item.doc}:${item.id}`}>
            <button type="button" onClick={() => setTarget(`${item.doc}:${item.id}`)}
              className={cn('flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors',
                item.pending ? 'bg-amber-500/5 hover:bg-amber-500/10' : 'bg-muted/30 hover:bg-muted/50')}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{capitalize(item.caption)}</span>
                <span className="block text-xs text-muted-foreground">{dateLine(item, t)}</span>
              </span>
              <Status item={item} />
            </button>
          </li>
        ))}
      </ul>
      {data.items.length > SHOWN && (
        <Button variant="ghost" size="sm" className="mt-2" onClick={() => setShowAll((v) => !v)}>
          {showAll
            ? t(`${K}.showLess`, 'Свернуть')
            : t(`${K}.showAll`, 'Показать все ({{count}})', { count: data.items.length })}
        </Button>
      )}
      {opened && <DocumentDialog item={opened} onClose={() => setTarget(null)} />}
    </section>
  );
}

export default MyHrDocsWidget;
