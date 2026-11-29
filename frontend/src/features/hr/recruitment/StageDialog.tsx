/**
 * Смена этапа кандидата. Проверки и последствия — на сервере
 * (`apps/hr/recruitment/pipeline.py`): «Собеседование» ставит подзадачу
 * проводящему, «Принят» — подзадачу «Выход сотрудника», «Отказ» отменяет
 * собеседование. Здесь — только поля, которые этап требует.
 */
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  CANDIDATE_STAGES, changeStage, type Candidate, type CandidateStatus,
} from '@/api/recruitment';
import { Button } from '@/components/ui/button';
import { DateInput } from '@/components/ui/date-input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { reportApiError } from '@/lib/apiError';

import { candidateStatusLabel } from './labels';
import { usePeople } from './usePeople';

/** ISO-момент → значение `datetime-local` в поясе браузера. */
const toLocalInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

interface Props {
  candidate: Candidate;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Автор заявки — проводящий по умолчанию. */
  requesterId?: number | null;
  initialStatus?: CandidateStatus;
}

export function StageDialog({ candidate, open, onOpenChange, requesterId, initialStatus }: Props) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const people = usePeople(open);
  const [status, setStatus] = useState<CandidateStatus>(candidate.status);
  const [interviewAt, setInterviewAt] = useState('');
  const [place, setPlace] = useState('');
  const [interviewer, setInterviewer] = useState('');
  const [startDate, setStartDate] = useState('');
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');

  useEffect(() => {
    if (!open) return;
    setStatus(initialStatus ?? candidate.status);
    setInterviewAt(toLocalInput(candidate.interview_at));
    setPlace(candidate.interview_place || '');
    const who = candidate.interviewer_id ?? requesterId;
    setInterviewer(who ? String(who) : '');
    setStartDate(candidate.start_date || '');
    setReason(candidate.rejection_reason || '');
    setComment('');
  }, [open, candidate, requesterId, initialStatus]);

  const save = useMutation({
    mutationFn: () => changeStage(candidate.id, {
      status,
      comment,
      // Время — момент с поясом браузера: как ввели, так и покажется (без
      // пояса сервер понял бы его как время платформы).
      ...(status === 'interview' ? {
        interview_at: interviewAt ? new Date(interviewAt).toISOString() : null,
        interview_place: place,
        interviewer_id: interviewer ? Number(interviewer) : null,
      } : {}),
      ...(status === 'hired' ? { start_date: startDate || null } : {}),
      ...(status === 'rejected' ? { rejection_reason: reason } : {}),
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['recruitment'] });
      toast.success(status === 'interview'
        ? t('hr.recruitment.stageDialog.interviewSaved', 'Собеседование назначено — проводящему поставлена задача')
        : status === 'hired'
          ? t('hr.recruitment.stageDialog.hiredSaved', 'Кандидат принят — поставлена задача «Выход сотрудника»')
          : t('hr.recruitment.stageDialog.saved', 'Этап изменён'));
      onOpenChange(false);
    },
    onError: (err) => reportApiError(err, t('hr.recruitment.stageDialog.error', 'Не удалось сменить этап')),
  });

  const sameStage = status === candidate.status && status !== 'interview' && status !== 'hired';
  const missing = (status === 'interview' && (!interviewAt || !interviewer))
    || (status === 'hired' && !startDate)
    || (status === 'rejected' && reason.trim().length < 3);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('hr.recruitment.stageDialog.title', 'Этап кандидата')}</DialogTitle>
          <DialogDescription>{candidate.full_name} · {candidate.vacancy_title}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="stage-target">{t('hr.recruitment.stageDialog.stage', 'Этап')}</Label>
            <Select value={status} onValueChange={(v) => setStatus(v as CandidateStatus)}>
              <SelectTrigger id="stage-target"><SelectValue /></SelectTrigger>
              <SelectContent>
                {CANDIDATE_STAGES.map((stage) => (
                  <SelectItem key={stage} value={stage}>{candidateStatusLabel(t, stage)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {status === 'interview' && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="stage-at">{t('hr.recruitment.stageDialog.interviewAt', 'Дата и время')}</Label>
                  <Input id="stage-at" type="datetime-local" value={interviewAt}
                    onChange={(e) => setInterviewAt(e.target.value)} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="stage-who">{t('hr.recruitment.stageDialog.interviewer', 'Кто проводит')}</Label>
                  <Select value={interviewer} onValueChange={setInterviewer}>
                    <SelectTrigger id="stage-who">
                      <SelectValue placeholder={t('hr.recruitment.stageDialog.pickInterviewer', 'Выберите сотрудника')} />
                    </SelectTrigger>
                    <SelectContent>
                      {(people.data ?? []).map((p) => (
                        <SelectItem key={p.user_id} value={String(p.user_id)}>
                          {p.name}{p.department ? ` · ${p.department}` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="stage-place">{t('hr.recruitment.stageDialog.place', 'Где')}</Label>
                <Input id="stage-place" value={place} maxLength={255}
                  placeholder={t('hr.recruitment.stageDialog.placePlaceholder', 'Офис, переговорная, ссылка на звонок')}
                  onChange={(e) => setPlace(e.target.value)} />
              </div>
              <p className="text-xs text-muted-foreground">
                {t('hr.recruitment.stageDialog.interviewHint',
                  'Проводящему придёт задача «Собеседование» со сроком в этот день и резюме кандидата.')}
              </p>
            </>
          )}

          {status === 'hired' && (
            <div className="grid gap-1.5">
              <Label htmlFor="stage-start">{t('hr.recruitment.stageDialog.startDate', 'Дата выхода')}</Label>
              <DateInput id="stage-start" value={startDate} onChange={setStartDate} />
              <p className="text-xs text-muted-foreground">
                {t('hr.recruitment.stageDialog.hiredHint',
                  'Кадровику придёт задача «Выход сотрудника» с чек-листом: карточка, договор и приказ, личное дело, ЕСУТД.')}
              </p>
            </div>
          )}

          {status === 'rejected' && (
            <div className="grid gap-1.5">
              <Label htmlFor="stage-reason">{t('hr.recruitment.stageDialog.reason', 'Причина отказа')}</Label>
              <Textarea id="stage-reason" rows={2} maxLength={2000} value={reason}
                onChange={(e) => setReason(e.target.value)} />
            </div>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor="stage-comment">{t('hr.recruitment.stageDialog.comment', 'Комментарий')}</Label>
            <Textarea id="stage-comment" rows={2} maxLength={2000} value={comment}
              onChange={(e) => setComment(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('hr.common.cancel', 'Отмена')}
          </Button>
          <Button onClick={() => save.mutate()} disabled={sameStage || missing || save.isPending}>
            {save.isPending ? t('hr.common.saving', 'Сохранение…') : t('hr.common.save', 'Сохранить')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
