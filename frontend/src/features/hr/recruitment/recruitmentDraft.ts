/** Черновик блока «Подбор сотрудника» окна «Создать задачу» и его проверка. */
import type { RecruitmentRequest } from '@/api/recruitment';

export interface RecruitmentDraft {
  department_id: string;
  position_id: string;
  headcount: string;
  desired_start: string;
  requirements: string;
  /** Объект строкой; '' — центральный офис (26.11). */
  site_id: string;
}

export const emptyRecruitmentDraft = (): RecruitmentDraft => ({
  department_id: '', position_id: '', headcount: '1', desired_start: '', requirements: '',
  site_id: '',
});

/** Блок для сервера или текст ошибки для человека. */
export function recruitmentPayload(draft: RecruitmentDraft, t: (k: string, d: string) => string):
  RecruitmentRequest | string {
  const headcount = Number(draft.headcount);
  if (!draft.department_id) return t('hr.recruitment.request.needDepartment', 'Выберите отдел');
  if (!draft.position_id) return t('hr.recruitment.request.needPosition', 'Выберите должность');
  if (!Number.isInteger(headcount) || headcount < 1 || headcount > 100) {
    return t('hr.recruitment.request.badHeadcount', 'Сколько человек нужно: от 1 до 100');
  }
  return {
    department_id: Number(draft.department_id),
    position_id: Number(draft.position_id),
    headcount,
    desired_start: draft.desired_start || null,
    requirements: draft.requirements.trim(),
    site_id: draft.site_id ? Number(draft.site_id) : null,
  };
}
