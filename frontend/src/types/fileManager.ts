/* Types for department folder / file manager */
import type { FileLink } from '@/types/files';

export type { FileLink };

export interface DepartmentFolder {
  id: number;
  department: number;
  department_name: string;
  files_count: number;
  created_at: string;
}

export interface DepartmentFileFolder {
  id: number;
  department: number;
  name: string;
  files_count: number;
  created_by: number | null;
  created_by_name: string | null;
  created_at: string;
}

export interface DepartmentFile {
  id: number;
  folder: number;
  file_folder: number | null;
  name: string;
  file: string;
  /** Неподписанный адрес — только ради совместимости; фронт его не читает
   *  (спека волны 2, G-20): байты — через `department-files/<id>/link`. */
  file_url: string;
  file_size: number;
  /** На бэкенде — NOT NULL с умолчанием `application/octet-stream`. */
  mime_type: string;
  uploaded_by: number | null;
  uploaded_by_name: string | null;
  description: string;
  created_at: string;
  updated_at: string;
}

/* ---------- Доступы и ссылки (спека волны 2, §2.3) ---------- */

export type FileShareKind = 'user' | 'link';
export type FileShareAudience = 'members' | 'anyone';

/** Действующий доступ к файлу (§2.3 п.9). Ни токена, ни его хеша нет. */
export interface FileShare {
  id: number;
  kind: FileShareKind;
  audience: FileShareAudience | null;
  user_id: number | null;
  user_name: string | null;
  created_by_name: string;
  created_at: string;
  expires_at: string;
  download_count: number;
  can_revoke: boolean;
}

/** Ответ выдачи доступа сотрудникам: строки и кому ушло уведомление. */
export interface ShareUsersResult {
  shares: FileShare[];
  notified: number[];
}

/** Ответ создания ссылки (§2.3 п.6, ред. 5): сырой токен — один раз, адрес —
 *  только относительный `path`, абсолютный собирает фронт. */
export interface FileShareLinkCreated extends FileShare {
  token: string;
  path: string;
}

/** Карточка файла отдела (§2.2 AC-6, §2.3 п.11). */
export interface DepartmentFileDetail extends DepartmentFile {
  extension: string;
  department_name: string;
  file_folder_name: string | null;
  can_edit: boolean;
  can_share: boolean;
  shares: FileShare[];
}

/** Строка «Мне поделились» (§2.3 п.10). */
export interface SharedWithMeItem {
  share_id: number;
  file: DepartmentFile & { extension: string };
  department_name: string;
  shared_by_name: string;
  expires_at: string;
}

/** Кандидат в получатели (§2.3 п.13). */
export interface ShareRecipient {
  user_id: number;
  name: string;
  email: string;
}

/** Ответ открытия ссылки (§2.3 п.12). Имя автора — только у JWT-ручки,
 *  анонимному получателю — название компании. */
export interface SharedFileOpenResponse {
  file: {
    name: string;
    mime_type: string;
    extension: string;
    file_size: number;
  };
  expires_at: string;
  audience: FileShareAudience;
  shared_by_name?: string;
  company_name?: string;
  link: FileLink;
}
