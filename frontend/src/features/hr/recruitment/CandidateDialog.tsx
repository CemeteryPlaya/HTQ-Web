/**
 * Анкета кандидата: новая (рекрутер заводит вручную — решение 22.11) или
 * существующая — контакты, этап, резюме, журнал, удаление.
 *
 * Новая анкета без отметки о согласии на обработку персональных данных не
 * сохраняется. После сохранения окно остаётся открытым на этой анкете —
 * чтобы сразу приложить резюме.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ArrowRightLeft, ExternalLink, Pencil, Trash2 } from 'lucide-react';

import {
  CANDIDATE_SOURCES, createCandidate, deleteCandidate, fetchCandidate, patchCandidate,
  recruitmentKeys, type CandidateInput, type CandidateSource,
} from '@/api/recruitment';
import { FilesPanel } from '@/components/files/FilesPanel';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { usePermissions } from '@/hooks/usePermissions';
import { reportApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

import { STAGE_TONE, candidateStatusLabel, formatDate, formatDateTime, sourceLabel } from './labels';
import { StageDialog } from './StageDialog';

const NONE = '__none__';

type Draft = Omit<CandidateInput, 'vacancy_id'>;

const emptyDraft = (): Draft => ({
  last_name: '', first_name: '', middle_name: '', phone: '', email: '', source: '',
  cover_letter: '', notes: '', pd_consent: false,
});

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Новая анкета в эту вакансию. */
  vacancyId?: number;
  /** Существующая анкета. */
  candidateId?: number | null;
  requesterId?: number | null;
}

function CandidateForm({ draft, onChange, creating }: {
  draft: Draft; onChange: (d: Draft) => void; creating: boolean;
}) {
  const { t } = useTranslation();
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  return (
    <div className="grid gap-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="grid gap-1.5">
          <Label htmlFor="cand-last">{t('hr.recruitment.candidate.lastName', 'Фамилия')}</Label>
          <Input id="cand-last" value={draft.last_name} maxLength={100}
            onChange={(e) => set({ last_name: e.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="cand-first">{t('hr.recruitment.candidate.firstName', 'Имя')}</Label>
          <Input id="cand-first" value={draft.first_name} maxLength={100}
            onChange={(e) => set({ first_name: e.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="cand-middle">{t('hr.recruitment.candidate.middleName', 'Отчество')}</Label>
          <Input id="cand-middle" value={draft.middle_name} maxLength={100}
            onChange={(e) => set({ middle_name: e.target.value })} />
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="grid gap-1.5">
          <Label htmlFor="cand-phone">{t('hr.recruitment.candidate.phone', 'Телефон')}</Label>
          <Input id="cand-phone" type="tel" value={draft.phone} maxLength={20}
            onChange={(e) => set({ phone: e.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="cand-email">{t('hr.recruitment.candidate.email', 'Почта')}</Label>
          <Input id="cand-email" type="email" value={draft.email} maxLength={255}
            onChange={(e) => set({ email: e.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="cand-source">{t('hr.recruitment.candidate.source', 'Источник')}</Label>
          <Select value={draft.source || NONE}
            onValueChange={(v) => set({ source: (v === NONE ? '' : v) as CandidateSource })}>
            <SelectTrigger id="cand-source"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>{t('hr.recruitment.candidate.noSource', 'Не указан')}</SelectItem>
              {CANDIDATE_SOURCES.map((source) => (
                <SelectItem key={source} value={source}>{sourceLabel(t, source)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="cand-letter">{t('hr.recruitment.candidate.coverLetter', 'О кандидате')}</Label>
        <Textarea id="cand-letter" rows={2} maxLength={10000} value={draft.cover_letter}
          placeholder={t('hr.recruitment.candidate.coverLetterPlaceholder', 'Опыт, ожидания, когда может выйти')}
          onChange={(e) => set({ cover_letter: e.target.value })} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="cand-notes">{t('hr.recruitment.candidate.notes', 'Заметки рекрутера')}</Label>
        <Textarea id="cand-notes" rows={2} maxLength={10000} value={draft.notes}
          onChange={(e) => set({ notes: e.target.value })} />
      </div>
      {creating && (
        <label className="flex items-start gap-2 text-sm" htmlFor="cand-consent">
          <Checkbox id="cand-consent" checked={draft.pd_consent}
            onCheckedChange={(v) => set({ pd_consent: v === true })} />
          <span>{t('hr.recruitment.candidate.consent',
            'Кандидат дал согласие на обработку персональных данных (резюме, контакты) для подбора')}</span>
        </label>
      )}
    </div>
  );
}

export function CandidateDialog({ open, onOpenChange, vacancyId, candidateId, requesterId }: Props) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const permissions = usePermissions();
  const canEdit = permissions.can('hr.recruitment', 'edit');
  const canDelete = permissions.can('hr.recruitment', 'delete');
  const canIssueOrder = permissions.can('hr.orders', 'create');
  const [currentId, setCurrentId] = useState<number | null>(candidateId ?? null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [stageOpen, setStageOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCurrentId(candidateId ?? null);
    setEditing(false);
    setDraft(emptyDraft());
  }, [open, candidateId]);

  const detail = useQuery({
    queryKey: recruitmentKeys.candidate(currentId ?? 0),
    queryFn: () => fetchCandidate(currentId as number),
    enabled: open && currentId != null,
  });
  const candidate = detail.data;

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['recruitment'] });

  const create = useMutation({
    mutationFn: () => createCandidate({ ...draft, vacancy_id: vacancyId as number }),
    onSuccess: (created) => {
      refresh();
      setCurrentId(created.id);
      toast.success(t('hr.recruitment.candidate.created', 'Кандидат добавлен — приложите резюме'));
    },
    onError: (err) => reportApiError(err, t('hr.recruitment.candidate.saveError', 'Не удалось сохранить анкету')),
  });

  const update = useMutation({
    mutationFn: () => {
      const { pd_consent: _consent, ...rest } = draft;
      return patchCandidate(currentId as number, rest);
    },
    onSuccess: () => { refresh(); setEditing(false); },
    onError: (err) => reportApiError(err, t('hr.recruitment.candidate.saveError', 'Не удалось сохранить анкету')),
  });

  const remove = useMutation({
    mutationFn: () => deleteCandidate(currentId as number),
    onSuccess: () => {
      refresh();
      toast.success(t('hr.recruitment.candidate.deleted', 'Анкета удалена вместе с резюме'));
      onOpenChange(false);
    },
    onError: (err) => reportApiError(err, t('hr.recruitment.candidate.deleteError', 'Не удалось удалить анкету')),
  });

  const startEdit = () => {
    if (!candidate) return;
    setDraft({
      last_name: candidate.last_name, first_name: candidate.first_name,
      middle_name: candidate.middle_name, phone: candidate.phone, email: candidate.email,
      source: candidate.source, cover_letter: candidate.cover_letter, notes: candidate.notes,
      pd_consent: true,
    });
    setEditing(true);
  };

  const creating = currentId == null;
  const draftReady = draft.last_name.trim() && draft.first_name.trim()
    && (draft.phone.trim() || draft.email.trim());

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {creating ? t('hr.recruitment.candidate.new', 'Новый кандидат')
              : candidate?.full_name ?? t('hr.recruitment.candidate.title', 'Кандидат')}
          </DialogTitle>
          {!creating && candidate && (
            <DialogDescription>{candidate.vacancy_title}</DialogDescription>
          )}
        </DialogHeader>

        {creating && (
          <>
            <CandidateForm draft={draft} onChange={setDraft} creating />
            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>{t('hr.common.cancel', 'Отмена')}</Button>
              <Button onClick={() => create.mutate()}
                disabled={!draftReady || !draft.pd_consent || create.isPending || !vacancyId}>
                {create.isPending ? t('hr.common.saving', 'Сохранение…') : t('hr.common.save', 'Сохранить')}
              </Button>
            </DialogFooter>
          </>
        )}

        {!creating && detail.isLoading && <Skeleton className="h-40" />}

        {!creating && candidate && (
          <div className="grid gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn('rounded-full px-2.5 py-0.5 text-xs font-medium', STAGE_TONE[candidate.status])}>
                {candidateStatusLabel(t, candidate.status)}
              </span>
              {candidate.source && (
                <span className="text-xs text-muted-foreground">{sourceLabel(t, candidate.source)}</span>
              )}
              <div className="ml-auto flex flex-wrap gap-2">
                {canEdit && (
                  <Button size="sm" className="gap-1.5" onClick={() => setStageOpen(true)}>
                    <ArrowRightLeft className="h-4 w-4" />{t('hr.recruitment.candidate.changeStage', 'Сменить этап')}
                  </Button>
                )}
                {canEdit && !editing && (
                  <Button size="sm" variant="outline" className="gap-1.5" onClick={startEdit}>
                    <Pencil className="h-4 w-4" />{t('hr.common.edit', 'Изменить')}
                  </Button>
                )}
              </div>
            </div>

            {editing ? (
              <>
                <CandidateForm draft={draft} onChange={setDraft} creating={false} />
                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setEditing(false)}>{t('hr.common.cancel', 'Отмена')}</Button>
                  <Button onClick={() => update.mutate()} disabled={!draftReady || update.isPending}>
                    {t('hr.common.save', 'Сохранить')}
                  </Button>
                </div>
              </>
            ) : (
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <div><dt className="text-xs text-muted-foreground">{t('hr.recruitment.candidate.phone', 'Телефон')}</dt>
                  <dd>{candidate.phone ? <a className="text-primary hover:underline" href={`tel:${candidate.phone}`}>{candidate.phone}</a> : '—'}</dd></div>
                <div><dt className="text-xs text-muted-foreground">{t('hr.recruitment.candidate.email', 'Почта')}</dt>
                  <dd className="truncate">{candidate.email || '—'}</dd></div>
                {candidate.interview_at && (
                  <div><dt className="text-xs text-muted-foreground">{t('hr.recruitment.candidate.interview', 'Собеседование')}</dt>
                    <dd>{formatDateTime(candidate.interview_at)}{candidate.interviewer_name ? ` · ${candidate.interviewer_name}` : ''}
                      {candidate.interview_task_id && (
                        <Link className="ml-2 inline-flex items-center gap-1 text-primary hover:underline"
                          to={`/tasks/${candidate.interview_task_id}`}>
                          <ExternalLink className="h-3 w-3" />{t('hr.recruitment.candidate.task', 'задача')}
                        </Link>
                      )}</dd></div>
                )}
                {candidate.start_date && (
                  <div><dt className="text-xs text-muted-foreground">{t('hr.recruitment.candidate.startDate', 'Дата выхода')}</dt>
                    <dd>{formatDate(candidate.start_date)}
                      {candidate.onboarding_task_id && (
                        <Link className="ml-2 inline-flex items-center gap-1 text-primary hover:underline"
                          to={`/tasks/${candidate.onboarding_task_id}`}>
                          <ExternalLink className="h-3 w-3" />{t('hr.recruitment.candidate.task', 'задача')}
                        </Link>
                      )}</dd></div>
                )}
                {candidate.employee_id && (
                  <div><dt className="text-xs text-muted-foreground">{t('hr.recruitment.candidate.employee', 'Карточка сотрудника')}</dt>
                    <dd><Link className="text-primary hover:underline" to={`/hr/employees/${candidate.employee_id}`}>
                      {candidate.employee_name}</Link>
                      {/* Принят и карточка заведена (25.11): приказ о приёме — с
                          сотрудником и датой выхода; должность и отдел форма
                          возьмёт из карточки. */}
                      {canIssueOrder && (
                        <Link className="ml-3 text-primary hover:underline"
                          to={`/hr/orders?new=1&kind=hire&employee_id=${candidate.employee_id}${
                            candidate.start_date ? `&effective_date=${candidate.start_date}` : ''}`}>
                          {t('hr.recruitment.candidate.hireOrder', 'Оформить приказ о приёме')}
                        </Link>
                      )}</dd></div>
                )}
                {candidate.rejection_reason && candidate.status === 'rejected' && (
                  <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">{t('hr.recruitment.candidate.rejection', 'Причина отказа')}</dt>
                    <dd>{candidate.rejection_reason}</dd></div>
                )}
                {candidate.cover_letter && (
                  <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">{t('hr.recruitment.candidate.coverLetter', 'О кандидате')}</dt>
                    <dd className="whitespace-pre-line">{candidate.cover_letter}</dd></div>
                )}
                {candidate.notes && (
                  <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">{t('hr.recruitment.candidate.notes', 'Заметки рекрутера')}</dt>
                    <dd className="whitespace-pre-line">{candidate.notes}</dd></div>
                )}
              </dl>
            )}

            {/* Оффер (26.11): тип «Оффер» рядом с резюме; после приёма и связи с
                карточкой оба документа засчитываются в личное дело сами. */}
            {(candidate.status === 'offer' || candidate.status === 'hired') && (
              <p role="note" className="rounded-xl border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
                {candidate.employee_id
                  ? t('hr.recruitment.candidate.offerInFile', 'Резюме и оффер — в личном деле сотрудника (пункты «Резюме» и «Предложение о работе»). Удалить их теперь можно только с пометкой, без стирания.')
                  : t('hr.recruitment.candidate.offerHint', 'Приложите оффер типом «Оффер». Когда кандидата примут и заведут карточку, резюме и оффер сами попадут в его личное дело.')}
              </p>
            )}
            <FilesPanel ownerType="hr.application" ownerId={candidate.id}
              title={t('hr.recruitment.candidate.files', 'Резюме и оффер')} readOnly={!canEdit} />

            {candidate.events.length > 0 && (
              <section>
                <h4 className="mb-2 text-sm font-semibold">{t('hr.recruitment.candidate.history', 'История')}</h4>
                <ol className="space-y-1.5 text-sm">
                  {candidate.events.map((event) => (
                    <li key={event.id} className="flex flex-wrap gap-x-2 text-muted-foreground">
                      <span className="tabular-nums">{formatDateTime(event.at)}</span>
                      <span className="text-foreground">
                        {event.kind === 'stage' ? candidateStatusLabel(t, event.to_status) : event.kind_label}
                      </span>
                      {event.actor_name && <span>· {event.actor_name}</span>}
                      {event.comment && <span className="w-full pl-2 text-foreground/80">{event.comment}</span>}
                    </li>
                  ))}
                </ol>
              </section>
            )}

            {canDelete && candidate.status !== 'hired' && !candidate.employee_id && (
              <div className="flex justify-end border-t pt-3">
                <Button variant="ghost" size="sm" className="gap-1.5 text-destructive"
                  disabled={remove.isPending}
                  onClick={() => {
                    if (window.confirm(t('hr.recruitment.candidate.deleteConfirm',
                      'Удалить анкету кандидата вместе с резюме? Это нельзя отменить.'))) remove.mutate();
                  }}>
                  <Trash2 className="h-4 w-4" />{t('hr.recruitment.candidate.delete', 'Удалить анкету')}
                </Button>
              </div>
            )}

            <StageDialog candidate={candidate} open={stageOpen} onOpenChange={setStageOpen}
              requesterId={requesterId} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
