/** Сотрудники с учётной записью — для выбора проводящего собеседование и
 *  того, кто оформляет выход. Пункт хранит id учётки (`user_id`). */
import { useQuery } from '@tanstack/react-query';

import { fetchEmployees } from '@/api/hr';

export interface PersonOption {
  user_id: number;
  name: string;
  department: string | null;
}

export function usePeople(enabled = true) {
  return useQuery({
    queryKey: ['recruitment', 'people'],
    enabled,
    staleTime: 60_000,
    queryFn: async (): Promise<PersonOption[]> => {
      const rows = await fetchEmployees({ limit: '200' });
      return rows
        .filter((e) => e.user_id && !e.termination_date)
        .map((e) => ({
          user_id: Number(e.user_id),
          name: e.full_name || [e.last_name, e.first_name, e.middle_name].filter(Boolean).join(' '),
          department: e.department_name ?? null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    },
  });
}
