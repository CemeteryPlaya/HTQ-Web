/* ------------------------------------------------------------------ */
/*  Department File Manager — API helpers                              */
/* ------------------------------------------------------------------ */
import api from '@/api/client';
import { API_ENDPOINTS } from '@/api/endpoints';
import type {
  DepartmentFile,
  DepartmentFileDetail,
  DepartmentFileFolder,
  DepartmentFolder,
  FileLink,
  FileShare,
  FileShareAudience,
  FileShareLinkCreated,
  ShareRecipient,
  SharedWithMeItem,
  ShareUsersResult,
} from '@/types/fileManager';

const HR = `${API_ENDPOINTS.hr}/`;

/* Unwrap paginated or plain array response */
function unwrap<T>(data: any): T[] {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.results)) return data.results;
  return [];
}

/* ---------- Folders ---------- */
export const fetchMyFolders = async (): Promise<DepartmentFolder[]> => {
  const res = await api.get(`${HR}department-folders/`);
  return unwrap<DepartmentFolder>(res.data);
};

// fetchFolder(id) удалён: в бэкенде есть только коллекция
// `department-folders/` (список папок, доступных пользователю), карточки
// одной папки нет — вызов уходил в 404. Потребителей у хелпера не было.

export const fetchDepartmentFileFolders = async (
  departmentId: number,
): Promise<DepartmentFileFolder[]> => {
  const res = await api.get(`${HR}department-file-folders/`, {
    params: { department: departmentId },
  });
  return unwrap<DepartmentFileFolder>(res.data);
};

export const createDepartmentFileFolder = async (
  departmentId: number,
  name: string,
): Promise<DepartmentFileFolder> => {
  const res = await api.post(`${HR}department-file-folders/`, {
    department: departmentId,
    name,
  });
  return res.data;
};

/* ---------- Files ---------- */
export const fetchFolderFiles = async (
  folderId: number,
  options: { fileFolderId?: number | null; rootOnly?: boolean } = {},
): Promise<DepartmentFile[]> => {
  const res = await api.get(`${HR}department-files/`, {
    params: {
      folder: folderId,
      file_folder: options.fileFolderId ?? undefined,
      root_only: options.rootOnly || undefined,
    },
  });
  return unwrap<DepartmentFile>(res.data);
};

export const uploadFile = async (
  folderId: number,
  file: File,
  description?: string,
  fileFolderId?: number | null,
): Promise<DepartmentFile> => {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('folder', String(folderId));
  formData.append('name', file.name);
  if (fileFolderId != null) formData.append('file_folder', String(fileFolderId));
  if (description) formData.append('description', description);

  const res = await api.post(`${HR}department-files/`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return res.data;
};

export const deleteFile = async (fileId: number): Promise<void> => {
  await api.delete(`${HR}department-files/${fileId}/`);
};

/* ---------- Cross-department search ---------- */
export const searchFiles = async (
  q: string,
  limit = 20,
): Promise<DepartmentFile[]> => {
  const query = new URLSearchParams({ q, limit: String(limit) }).toString();
  const res = await api.get(`${HR}department-files/search/?${query}`);
  return unwrap<DepartmentFile>(res.data);
};

/* ---------- Link, card, description (волна 2, §2.5) ---------- */

/** Подписанная ссылка на байты файла на 5 минут: `inline` — показать,
 *  `attachment` — скачать с исходным именем. Других адресов фронт не берёт. */
export const fetchDepartmentFileLink = async (
  fileId: number,
  mode: 'inline' | 'attachment' = 'inline',
): Promise<FileLink> => {
  const res = await api.get(`${HR}department-files/${fileId}/link`, { params: { mode } });
  return res.data;
};

export const fetchDepartmentFile = async (fileId: number): Promise<DepartmentFileDetail> => {
  const res = await api.get(`${HR}department-files/${fileId}`);
  return res.data;
};

export const updateDepartmentFile = async (
  fileId: number,
  payload: { description: string },
): Promise<DepartmentFileDetail> => {
  const res = await api.patch(`${HR}department-files/${fileId}`, payload);
  return res.data;
};

/* ---------- Shares (волна 2, §2.6 п.1; контракт ручек — §2.3) ---------- */

export const listFileShares = async (fileId: number): Promise<FileShare[]> => {
  const res = await api.get(`${HR}department-files/${fileId}/shares`);
  return unwrap<FileShare>(res.data);
};

export const shareFileWithUsers = async (
  fileId: number,
  payload: { user_ids: number[]; expires_in_days: number },
): Promise<ShareUsersResult> => {
  const res = await api.post(`${HR}department-files/${fileId}/shares`, { kind: 'user', ...payload });
  return res.data;
};

/** Ответ несёт сырой `token` и относительный `path` — показываются один раз
 *  и живут только в состоянии окна (спека G-3). */
export const createFileShareLink = async (
  fileId: number,
  payload: { audience: FileShareAudience; expires_in_days: number; confirm_external: boolean },
): Promise<FileShareLinkCreated> => {
  const res = await api.post(`${HR}department-files/${fileId}/shares`, { kind: 'link', ...payload });
  return res.data;
};

export const revokeFileShare = async (shareId: number): Promise<void> => {
  await api.delete(`${HR}department-file-shares/${shareId}`);
};

export const fetchSharedWithMe = async (): Promise<SharedWithMeItem[]> => {
  const res = await api.get(`${HR}department-files/shared-with-me`);
  return unwrap<SharedWithMeItem>(res.data);
};

export const searchShareRecipients = async (q: string): Promise<ShareRecipient[]> => {
  const res = await api.get(`${HR}department-files/share-recipients`, { params: { q } });
  return unwrap<ShareRecipient>(res.data);
};

/* ---------- Download helper ---------- */
export const downloadFileUrl = (fileUrl: string): void => {
  const a = document.createElement('a');
  a.href = fileUrl;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
};
