import React, { useState, useCallback, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  createDepartmentFileFolder,
  fetchMyFolders,
  fetchDepartmentFileFolders,
  fetchFolderFiles,
  uploadFile,
  deleteFile,
  downloadFileUrl,
  fetchDepartmentFileLink,
} from '@/api/fileManager';
import type { DepartmentFolder, DepartmentFile, DepartmentFileFolder } from '@/types/fileManager';
import { BackToProfile } from '@/components/BackToProfile';
import { FilePreview } from '@/components/files/FilePreview';
import FilePropertiesDialog from '@/pages/departmentFiles/FilePropertiesDialog';
import ShareFileDialog from '@/pages/departmentFiles/ShareFileDialog';
import SharedWithMe from '@/pages/departmentFiles/SharedWithMe';
import { explainedDetail } from '@/lib/apiError';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import i18next from '@/i18n';
import { useTranslation } from 'react-i18next';
import {
  FolderOpen,
  Upload,
  Download,
  Trash2,
  FileText,
  FileImage,
  FileSpreadsheet,
  FileArchive,
  File as FileIcon,
  Loader2,
  Cloud,
  HardDrive,
  Search,
  X,
  FilePlus,
  FolderLock,
  ArrowLeft,
  FolderPlus,
  Eye,
  Info,
  Share2,
  Inbox,
} from 'lucide-react';

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function formatBytes(bytes: number): string {
  const units = ['files.unitB', 'files.unitKB', 'files.unitMB', 'files.unitGB'];
  if (bytes === 0) return `0 ${i18next.t(units[0])}`;
  const k = 1024;
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + i18next.t(units[i]);
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getFileIcon(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'].includes(ext))
    return <FileImage className="h-8 w-8 text-pink-400" />;
  if (['xls', 'xlsx', 'csv'].includes(ext))
    return <FileSpreadsheet className="h-8 w-8 text-green-400" />;
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext))
    return <FileArchive className="h-8 w-8 text-amber-400" />;
  if (['pdf'].includes(ext))
    return <FileText className="h-8 w-8 text-red-400" />;
  if (['doc', 'docx', 'txt', 'rtf'].includes(ext))
    return <FileText className="h-8 w-8 text-blue-400" />;
  return <FileIcon className="h-8 w-8 text-slate-400" />;
}

/** Split a filename into base + extension so the extension stays visible
 *  when the base is truncated (e.g. "очень длинное имя… .pdf"). */
function splitFileName(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return { base: name, ext: '' };
  return { base: name.slice(0, dot), ext: name.slice(dot) };
}

function getFileColor(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'].includes(ext))
    return 'from-pink-500/10 to-pink-500/5';
  if (['xls', 'xlsx', 'csv'].includes(ext))
    return 'from-green-500/10 to-green-500/5';
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext))
    return 'from-amber-500/10 to-amber-500/5';
  if (['pdf'].includes(ext))
    return 'from-red-500/10 to-red-500/5';
  if (['doc', 'docx', 'txt', 'rtf'].includes(ext))
    return 'from-blue-500/10 to-blue-500/5';
  return 'from-slate-500/10 to-slate-500/5';
}

/** Формы множественного числа отдаёт i18next: в русском их три, в
 *  английском две, и вручную это уже пересчитывали неправильно. */
function formatFileCount(count: number): string {
  return i18next.t('files.fileCount', { count });
}

/** Вкладки страницы: `?tab=files|shared`, нет или неизвестный — `files`. */
type PageTab = 'files' | 'shared';

/* ------------------------------------------------------------------ */
/*  Main Component                                                     */
/* ------------------------------------------------------------------ */

const DepartmentFiles: React.FC = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderNameInputRef = useRef<HTMLInputElement>(null);

  const [selectedFolder, setSelectedFolder] = useState<DepartmentFolder | null>(null);
  const [selectedFileFolder, setSelectedFileFolder] = useState<DepartmentFileFolder | null>(null);
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false);
  const [createFolderDialogOpen, setCreateFolderDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [fileToDelete, setFileToDelete] = useState<DepartmentFile | null>(null);
  const [uploadDescription, setUploadDescription] = useState('');
  const [newFolderName, setNewFolderName] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [previewFile, setPreviewFile] = useState<DepartmentFile | null>(null);
  const [propertiesFileId, setPropertiesFileId] = useState<number | null>(null);
  const [shareFile, setShareFile] = useState<DepartmentFile | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const tab: PageTab = searchParams.get('tab') === 'shared' ? 'shared' : 'files';

  // Смена вкладки — `replace`, прочие параметры адреса сохраняются.
  const selectTab = useCallback(
    (next: PageTab) => {
      if (next === tab && searchParams.get('tab') === next) return;
      const params = new URLSearchParams(searchParams);
      params.set('tab', next);
      if (next === 'files') params.delete('file');
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams, tab],
  );

  /* ---------- Queries ---------- */

  const { data: folders = [], isLoading: foldersLoading } = useQuery({
    queryKey: ['department-folders'],
    queryFn: fetchMyFolders,
  });

  const { data: fileFolders = [], isLoading: fileFoldersLoading } = useQuery({
    queryKey: ['department-file-folders', selectedFolder?.id],
    queryFn: () => fetchDepartmentFileFolders(selectedFolder!.id),
    enabled: !!selectedFolder,
  });

  const { data: files = [], isLoading: filesLoading } = useQuery({
    queryKey: ['department-files', selectedFolder?.id, selectedFileFolder?.id ?? 'root'],
    queryFn: () =>
      fetchFolderFiles(selectedFolder!.id, {
        fileFolderId: selectedFileFolder?.id ?? null,
        rootOnly: !selectedFileFolder,
      }),
    enabled: !!selectedFolder,
  });

  /* ---------- Mutations ---------- */

  const uploadMutation = useMutation({
    mutationFn: ({ folderId, file, description, fileFolderId }: {
      folderId: number;
      file: File;
      description?: string;
      fileFolderId?: number | null;
    }) => uploadFile(folderId, file, description, fileFolderId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['department-files'] });
      queryClient.invalidateQueries({ queryKey: ['department-folders'] });
      queryClient.invalidateQueries({ queryKey: ['department-file-folders'] });
      toast({ title: t('files.uploaded'), description: t('files.uploadedHint') });
      setUploadDialogOpen(false);
      setSelectedFile(null);
      setUploadDescription('');
    },
    onError: (err: any) => {
      toast({
        title: t('files.uploadErrorTitle'),
        description: explainedDetail(err) || t('files.uploadError'),
        variant: 'destructive',
      });
    },
  });

  const createFolderMutation = useMutation({
    mutationFn: ({ departmentId, name }: { departmentId: number; name: string }) =>
      createDepartmentFileFolder(departmentId, name),
    onSuccess: (folder) => {
      queryClient.invalidateQueries({ queryKey: ['department-file-folders'] });
      // Не проваливаемся внутрь созданной папки и не закрываем диалог:
      // папки в отделе ПЛОСКИЕ (у DepartmentFileFolder нет родителя), и
      // «телепорт» внутрь первой же созданной выглядел как «больше папок
      // тут не бывает» — следующую негде было создать. Остаёмся в корне
      // отдела: новая папка появляется в сетке, а окно ждёт следующее имя.
      setSelectedFileFolder(null);
      toast({ title: t('files.folderCreated'), description: t('files.folderCreatedHint', { name: folder.name }) });
      setNewFolderName('');
      setSearchQuery('');
      folderNameInputRef.current?.focus();
    },
    onError: (err: any) => {
      toast({
        title: t('files.folderErrorTitle'),
        description: explainedDetail(err) || t('files.folderError'),
        variant: 'destructive',
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (fileId: number) => deleteFile(fileId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['department-files'] });
      queryClient.invalidateQueries({ queryKey: ['department-folders'] });
      queryClient.invalidateQueries({ queryKey: ['department-file-folders'] });
      toast({ title: t('files.deleted'), description: t('files.deletedHint') });
      setDeleteDialogOpen(false);
      setFileToDelete(null);
    },
    onError: (err: any) => {
      toast({
        title: t('files.deleteErrorTitle'),
        description: explainedDetail(err) || t('files.deleteError'),
        variant: 'destructive',
      });
    },
  });

  /* ---------- Handlers ---------- */

  // Байты файла — только по подписанной ссылке на 5 минут (спека волны 2,
  // G-20): неподписанный адрес из выдачи без JWT отвечал 401.
  const handleDownload = useCallback(
    async (file: DepartmentFile) => {
      try {
        const { url } = await fetchDepartmentFileLink(file.id, 'attachment');
        downloadFileUrl(url);
      } catch (err) {
        toast({
          title: t('files.actions.downloadErrorTitle', 'Не удалось скачать файл'),
          description: explainedDetail(err) || t('files.actions.downloadError', 'Попробуйте ещё раз'),
          variant: 'destructive',
        });
      }
    },
    [t, toast],
  );

  const handleUpload = useCallback(() => {
    if (!selectedFolder || !selectedFile) return;
    uploadMutation.mutate({
      folderId: selectedFolder.id,
      file: selectedFile,
      description: uploadDescription,
      fileFolderId: selectedFileFolder?.id ?? null,
    });
  }, [selectedFolder, selectedFile, uploadDescription, selectedFileFolder, uploadMutation]);

  const handleCreateFolder = useCallback(() => {
    const name = newFolderName.trim();
    if (!selectedFolder || !name || createFolderMutation.isPending) return;
    if (fileFolders.some((folder) => folder.name.toLowerCase() === name.toLowerCase())) return;
    createFolderMutation.mutate({ departmentId: selectedFolder.id, name });
  }, [selectedFolder, newFolderName, fileFolders, createFolderMutation]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const droppedFile = e.dataTransfer.files[0];
    if (droppedFile) {
      setSelectedFile(droppedFile);
      setUploadDialogOpen(true);
    }
  }, []);

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setSelectedFile(file);
      setUploadDialogOpen(true);
    }
    // Reset the input so re-selecting the *same* file still fires `onChange`
    // (otherwise the dialog won't reopen after closing it).
    e.target.value = '';
  }, []);

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredFiles = files.filter((f) => f.name.toLowerCase().includes(normalizedSearch));
  const filteredFileFolders = selectedFileFolder
    ? []
    : fileFolders.filter((folder) => folder.name.toLowerCase().includes(normalizedSearch));
  const contentLoading = filesLoading || (!selectedFileFolder && fileFoldersLoading);
  const trimmedFolderName = newFolderName.trim();
  const folderNameTaken = fileFolders.some(
    (folder) => folder.name.toLowerCase() === trimmedFolderName.toLowerCase(),
  );

  /* ---------- Auto-select first folder ---------- */
  React.useEffect(() => {
    if (!selectedFolder && folders.length > 0) {
      setSelectedFolder(folders[0]);
    }
  }, [folders, selectedFolder]);

  React.useEffect(() => {
    setSelectedFileFolder(null);
    setSearchQuery('');
  }, [selectedFolder?.id]);

  const tabStrip = (
    <div
      role="tablist"
      aria-label={t('files.tabs.label', 'Разделы файлов')}
      className="mb-6 inline-flex max-w-full gap-1 overflow-x-auto rounded-xl border border-border/50 bg-background/60 p-1"
    >
      {(['files', 'shared'] as const).map((value) => (
        <button
          key={value}
          type="button"
          role="tab"
          aria-selected={tab === value}
          onClick={() => selectTab(value)}
          className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
            tab === value ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          {value === 'files' ? <HardDrive className="h-4 w-4" /> : <Inbox className="h-4 w-4" />}
          {value === 'files' ? t('files.tabs.files', 'Файлы отдела') : t('files.tabs.shared', 'Мне поделились')}
        </button>
      ))}
    </div>
  );

  const pageTitle = (
    <div className="flex items-center gap-3">
      <div className="p-2.5 rounded-xl bg-gradient-to-br from-primary/20 to-primary/10 shadow-lg shadow-primary/5">
        <HardDrive className="h-6 w-6 text-primary" />
      </div>
      <h1 className="page-title">
        {t('profile.sidebar.departmentFiles')}
      </h1>
    </div>
  );

  /* ---------- «Мне поделились» ---------- */

  if (tab === 'shared') {
    return (
      <div className="min-h-screen bg-page">
        <div className="max-w-7xl mx-auto px-4 py-6 pb-24 md:pb-6">
          <div className="mb-6 flex flex-col gap-4">
            <BackToProfile className="mb-0" keepOnPhone />
            {pageTitle}
          </div>
          {tabStrip}
          <SharedWithMe />
        </div>
      </div>
    );
  }

  /* ---------- Loading State ---------- */

  if (foldersLoading) {
    return (
      <div className="min-h-screen bg-page flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <BackToProfile className="mb-0" keepOnPhone />
          <Loader2 className="h-10 w-10 animate-spin text-primary" />
          <p className="text-muted-foreground text-sm animate-pulse">{t('files.loadingFolders')}</p>
        </div>
      </div>
    );
  }

  /* ---------- No folders (no department) ---------- */

  if (folders.length === 0) {
    return (
      <div className="min-h-screen bg-page p-4">
        <div className="max-w-7xl mx-auto py-2">{tabStrip}</div>
        <div className="flex items-center justify-center py-10">
        <Card className="max-w-md w-full bg-background/60 backdrop-blur-xl border-border/50 shadow-2xl">
          <CardContent className="flex flex-col items-center gap-4 py-12">
            <div className="p-4 rounded-full bg-muted/50">
              <FolderLock className="h-12 w-12 text-muted-foreground" />
            </div>
            <h2 className="text-xl font-semibold text-foreground">{t('files.noFolders')}</h2>
            <p className="text-sm text-muted-foreground text-center max-w-xs">
              {t('files.noDepartment')}
            </p>
            <BackToProfile className="mb-0 mt-2" keepOnPhone />
          </CardContent>
        </Card>
        </div>
      </div>
    );
  }

  /* ---------- Main Render ---------- */

  return (
    <div className="min-h-screen bg-page">
      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        onChange={handleFileSelect}
      />

      <div className="max-w-7xl mx-auto px-4 py-6 pb-24 md:pb-6">
        {/* ── Header ── */}
        <div className="mb-6 flex flex-col gap-4">
          <BackToProfile className="mb-0" keepOnPhone />

          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            {pageTitle}
            {selectedFolder && (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() => setCreateFolderDialogOpen(true)}
                  className="gap-2 bg-background/70"
                >
                  <FolderPlus className="h-4 w-4" />
                  <span>{t('files.createFolder')}</span>
                </Button>
                <Button
                  onClick={() => fileInputRef.current?.click()}
                  className="gap-2 bg-gradient-to-r from-primary to-primary/80 hover:from-primary/90 hover:to-primary/70 shadow-lg shadow-primary/20 transition-all duration-300 hover:shadow-primary/30 hover:scale-[1.02]"
                >
                  <Upload className="h-4 w-4" />
                  <span>{t('files.uploadFile')}</span>
                </Button>
              </div>
            )}
          </div>
        </div>

        {tabStrip}

        {/* ── Folder Tabs (for multi-folder users like admin) ── */}
        {folders.length > 1 && (
          <div className="flex gap-2 mb-6 overflow-x-auto pb-2 scrollbar-thin">
            {folders.map((folder) => (
              <button
                key={folder.id}
                onClick={() => setSelectedFolder(folder)}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium transition-all duration-300 whitespace-nowrap ${
                  selectedFolder?.id === folder.id
                    ? 'bg-primary text-primary-foreground shadow-lg shadow-primary/25 scale-[1.02]'
                    : 'bg-background/60 backdrop-blur-sm text-muted-foreground hover:text-foreground hover:bg-background/80 border border-border/50'
                }`}
              >
                <FolderOpen className="h-4 w-4" />
                {folder.department_name}
                <Badge
                  variant="secondary"
                  className={`text-[10px] px-1.5 ${
                    selectedFolder?.id === folder.id
                      ? 'bg-primary-foreground/20 text-primary-foreground'
                      : ''
                  }`}
                >
                  {folder.files_count}
                </Badge>
              </button>
            ))}
          </div>
        )}

        {/* ── Selected folder header ── */}
        {selectedFolder && (
          <Card className="mb-6 bg-gradient-to-r from-primary/5 via-background to-primary/5 border-border/50 backdrop-blur-sm overflow-hidden">
            <CardContent className="py-4">
              <div className="flex items-center justify-between flex-wrap gap-4">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-primary/10">
                    <FolderOpen className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    {selectedFileFolder && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedFileFolder(null);
                          setSearchQuery('');
                        }}
                        className="mb-1 inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                      >
                        <ArrowLeft className="h-3 w-3" />
                        {selectedFolder.department_name}
                      </button>
                    )}
                    <h2 className="font-semibold text-foreground">
                      {selectedFileFolder?.name ?? selectedFolder.department_name}
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      {formatFileCount(selectedFileFolder ? files.length : selectedFolder.files_count)}
                    </p>
                  </div>
                </div>
                {/* Search */}
                <div className="relative w-full sm:w-64">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder={selectedFileFolder ? t('files.searchInFolder') : t('files.searchAll')}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="pl-9 bg-background/60 border-border/50"
                  />
                  {searchQuery && (
                    <button
                      onClick={() => setSearchQuery('')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {/* ── Drag & Drop Area + Files ── */}
        {selectedFolder && (
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`relative min-h-[300px] rounded-2xl transition-all duration-300 ${
              isDragging
                ? 'ring-2 ring-primary ring-offset-2 ring-offset-background bg-primary/5'
                : ''
            }`}
          >
            {/* Drag overlay */}
            {isDragging && (
              <div className="absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-primary/10 backdrop-blur-sm border-2 border-dashed border-primary">
                <div className="flex flex-col items-center gap-3">
                  <Cloud className="h-12 w-12 text-primary animate-bounce" />
                  <p className="text-primary font-medium">{t('files.dropToUpload')}</p>
                </div>
              </div>
            )}

            {contentLoading ? (
              <div className="flex items-center justify-center py-20">
                <Loader2 className="h-8 w-8 animate-spin text-primary" />
              </div>
            ) : filteredFileFolders.length === 0 && filteredFiles.length === 0 ? (
              <Card className="bg-background/40 backdrop-blur-sm border-border/30 border-dashed">
                <CardContent className="flex flex-col items-center gap-4 py-16">
                  <div className="p-4 rounded-full bg-muted/30">
                    {selectedFileFolder ? (
                      <FilePlus className="h-10 w-10 text-muted-foreground/60" />
                    ) : (
                      <FolderPlus className="h-10 w-10 text-muted-foreground/60" />
                    )}
                  </div>
                  <div className="text-center">
                    <p className="text-muted-foreground font-medium">
                      {searchQuery
                        ? t('common.nothingFound')
                        : selectedFileFolder
                        ? t('files.folderEmpty')
                        : t('files.empty')}
                    </p>
                    {/* В корне отдела подсказки нет: кнопки «Создать папку» и
                        «Загрузить» стоят прямо под этой строкой. */}
                    {(searchQuery || selectedFileFolder) && (
                      <p className="text-xs text-muted-foreground/60 mt-1">
                        {searchQuery ? t('files.tryAnotherQuery') : t('files.dragHint')}
                      </p>
                    )}
                  </div>
                  {!searchQuery && (
                    <div className="mt-2 flex flex-wrap justify-center gap-2">
                      {/* Кнопка есть и внутри папки: она создаёт СОСЕДНЮЮ
                          папку отдела (куда именно — написано в диалоге),
                          а без неё пустая папка выглядела как тупик. */}
                      <Button
                        variant="outline"
                        onClick={() => setCreateFolderDialogOpen(true)}
                        className="gap-2"
                      >
                        <FolderPlus className="h-4 w-4" />
                        {t('files.createFolder')}
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => fileInputRef.current?.click()}
                        className="gap-2"
                      >
                        <Upload className="h-4 w-4" />
                        {t('files.uploadFile')}
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {filteredFileFolders.map((folder, idx) => (
                  <Card
                    key={`folder-${folder.id}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setSelectedFileFolder(folder);
                      setSearchQuery('');
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setSelectedFileFolder(folder);
                        setSearchQuery('');
                      }
                    }}
                    className="group cursor-pointer bg-gradient-to-br from-primary/10 to-background backdrop-blur-sm border-border/30 hover:border-primary/40 hover:shadow-lg transition-all duration-300 hover:scale-[1.01] animate-in fade-in-0 slide-in-from-bottom-2"
                    style={{ animationDelay: `${idx * 50}ms`, animationFillMode: 'backwards' }}
                  >
                    <CardContent className="p-4">
                      <div className="flex items-start gap-3">
                        <div className="shrink-0 mt-0.5 rounded-lg bg-primary/10 p-2">
                          <FolderOpen className="h-8 w-8 text-primary" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="font-medium text-sm text-foreground truncate" title={folder.name}>
                            {folder.name}
                          </p>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-[11px] text-muted-foreground">
                            <span>{formatFileCount(folder.files_count)}</span>
                            <span>•</span>
                            <span>{formatDate(folder.created_at)}</span>
                          </div>
                          {folder.created_by_name && (
                            <p className="text-[11px] text-muted-foreground/70 mt-1 truncate">
                              {t('files.createdBy', { name: folder.created_by_name })}
                            </p>
                          )}
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
                {filteredFiles.map((file, idx) => (
                  <Card
                    key={file.id}
                    className={`group bg-gradient-to-br ${getFileColor(file.name)} backdrop-blur-sm border-border/30 hover:border-border/60 hover:shadow-lg transition-all duration-300 hover:scale-[1.01] animate-in fade-in-0 slide-in-from-bottom-2`}
                    style={{
                      animationDelay: `${(idx + filteredFileFolders.length) * 50}ms`,
                      animationFillMode: 'backwards',
                    }}
                  >
                    <CardContent className="p-4">
                      <div className="flex items-start gap-3">
                        {/* File Icon */}
                        <div className="shrink-0 mt-0.5">{getFileIcon(file.name)}</div>

                        {/* File Info */}
                        <div className="flex-1 min-w-0">
                          <button
                            type="button"
                            onClick={() => setPreviewFile(file)}
                            className="block w-full truncate rounded-sm text-left font-medium text-sm text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            title={file.name}
                          >
                            {file.name}
                          </button>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-[11px] text-muted-foreground">
                            <span>{formatBytes(file.file_size)}</span>
                            <span>•</span>
                            <span>{formatDate(file.created_at)}</span>
                          </div>
                          {file.uploaded_by_name && (
                            <p className="text-[11px] text-muted-foreground/70 mt-1 truncate">
                              👤 {file.uploaded_by_name}
                            </p>
                          )}
                          {file.description && (
                            <p className="text-[11px] text-muted-foreground/60 mt-1 line-clamp-2">
                              {file.description}
                            </p>
                          )}
                        </div>

                        {/* Actions: видны и без наведения — с клавиатуры и на сенсорном экране */}
                        <div className="flex flex-col gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity duration-200">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-muted-foreground hover:text-primary"
                            onClick={() => setPreviewFile(file)}
                            title={t('files.preview.view', 'Просмотр')}
                            aria-label={t('files.preview.view', 'Просмотр')}
                          >
                            <Eye className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-muted-foreground hover:text-primary"
                            onClick={() => void handleDownload(file)}
                            title={t('files.actions.download', 'Скачать')}
                            aria-label={t('files.actions.download', 'Скачать')}
                          >
                            <Download className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-muted-foreground hover:text-primary"
                            onClick={() => setShareFile(file)}
                            title={t('files.share.action', 'Поделиться')}
                            aria-label={t('files.share.action', 'Поделиться')}
                          >
                            <Share2 className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-muted-foreground hover:text-primary"
                            onClick={() => setPropertiesFileId(file.id)}
                            title={t('files.actions.properties', 'Свойства')}
                            aria-label={t('files.actions.properties', 'Свойства')}
                          >
                            <Info className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-muted-foreground hover:text-destructive"
                            onClick={() => {
                              setFileToDelete(file);
                              setDeleteDialogOpen(true);
                            }}
                            title={t('files.actions.delete', 'Удалить')}
                            aria-label={t('files.actions.delete', 'Удалить')}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Create Folder Dialog ── */}
      <Dialog
        open={createFolderDialogOpen}
        onOpenChange={(open) => {
          setCreateFolderDialogOpen(open);
          if (!open) setNewFolderName('');
        }}
      >
        <DialogContent className="sm:max-w-md bg-background/95 backdrop-blur-xl border-border/50">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FolderPlus className="h-5 w-5 text-primary" />
              {t('files.createFolder')}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <label className="text-sm font-medium text-foreground">{t('files.folderName')}</label>
            <Input
              ref={folderNameInputRef}
              autoFocus
              placeholder={t('files.folderNamePlaceholder')}
              value={newFolderName}
              onChange={(event) => setNewFolderName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleCreateFolder();
                }
              }}
              className="bg-background/60 border-border/50"
            />
            {/* Куда именно ляжет папка: кнопку жмут и изнутри другой папки,
                а вложенности у папок отдела нет — это должно быть видно. */}
            {selectedFolder && (
              <p className="text-xs text-muted-foreground">
                {t('files.folderTargetHint', { name: selectedFolder.department_name })}
              </p>
            )}
            {trimmedFolderName && folderNameTaken ? (
              <p className="text-xs text-destructive">{t('files.folderExistsHint')}</p>
            ) : (
              <p className="text-xs text-muted-foreground/70">{t('files.createMoreHint')}</p>
            )}
            {fileFolders.length > 0 && (
              <div className="pt-1">
                <p className="text-[11px] text-muted-foreground/70 mb-1.5">{t('files.existingFolders')}</p>
                <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                  {fileFolders.map((folder) => (
                    <Badge
                      key={folder.id}
                      variant="secondary"
                      className="text-[11px] font-normal max-w-[12rem] truncate"
                      title={folder.name}
                    >
                      {folder.name}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            {/* «Готово», а не «Отмена»: созданные папки уже сохранены,
                отменять на этом шаге нечего. */}
            <Button variant="ghost" onClick={() => setCreateFolderDialogOpen(false)}>
              {t('common.done')}
            </Button>
            <Button
              onClick={handleCreateFolder}
              disabled={!trimmedFolderName || folderNameTaken || createFolderMutation.isPending}
              className="gap-2 bg-gradient-to-r from-primary to-primary/80"
            >
              {createFolderMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FolderPlus className="h-4 w-4" />
              )}
              {t('common.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Upload Dialog ── */}
      <Dialog open={uploadDialogOpen} onOpenChange={setUploadDialogOpen}>
        <DialogContent className="sm:max-w-md bg-background/95 backdrop-blur-xl border-border/50">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Upload className="h-5 w-5 text-primary" />
              {t('files.uploadFile')}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2 min-w-0">
            {selectedFile && (
              <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/30 border border-border/30 min-w-0">
                {getFileIcon(selectedFile.name)}
                <div className="flex-1 min-w-0">
                  <p className="flex text-sm font-medium min-w-0" title={selectedFile.name}>
                    <span className="truncate min-w-0">{splitFileName(selectedFile.name).base}</span>
                    <span className="shrink-0 whitespace-pre">{splitFileName(selectedFile.name).ext}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">{formatBytes(selectedFile.size)}</p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 shrink-0"
                  onClick={() => setSelectedFile(null)}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            )}
            {!selectedFile && (
              <div
                className="flex flex-col items-center gap-3 p-6 rounded-lg border-2 border-dashed border-border/50 cursor-pointer hover:border-primary/50 transition-colors"
                onClick={() => fileInputRef.current?.click()}
              >
                <Cloud className="h-8 w-8 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">{t('files.pickFile')}</p>
              </div>
            )}
            <div className="space-y-2">
              <label className="text-sm font-medium text-foreground">
                {t('calendar.form.description')} <span className="text-muted-foreground">{t('files.optionalParen')}</span>
              </label>
              <Textarea
                placeholder={t('files.descriptionPlaceholder')}
                value={uploadDescription}
                onChange={(e) => setUploadDescription(e.target.value)}
                rows={2}
                className="resize-none bg-background/60 border-border/50"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setUploadDialogOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              onClick={handleUpload}
              disabled={!selectedFile || uploadMutation.isPending}
              className="gap-2 bg-gradient-to-r from-primary to-primary/80"
            >
              {uploadMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              {t('files.upload')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Preview ── */}
      {previewFile && (
        <FilePreview
          open
          onOpenChange={(open) => {
            if (!open) setPreviewFile(null);
          }}
          name={previewFile.name}
          mime={previewFile.mime_type}
          size={previewFile.file_size}
          loadLink={(mode) => fetchDepartmentFileLink(previewFile.id, mode)}
        />
      )}

      {/* ── Properties ── */}
      {propertiesFileId !== null && (
        <FilePropertiesDialog
          fileId={propertiesFileId}
          open
          onOpenChange={(open) => {
            if (!open) setPropertiesFileId(null);
          }}
        />
      )}

      {/* ── Share ── */}
      {shareFile && (
        <ShareFileDialog
          fileId={shareFile.id}
          fileName={shareFile.name}
          open
          onOpenChange={(open) => {
            if (!open) setShareFile(null);
          }}
        />
      )}

      {/* ── Delete Confirmation Dialog ── */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="sm:max-w-sm bg-background/95 backdrop-blur-xl border-border/50">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <Trash2 className="h-5 w-5" />
              {t('files.deleteConfirmTitle')}
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground py-2">
            {t('files.deleteConfirmBefore')}{' '}
            <strong className="text-foreground">{fileToDelete?.name}</strong>{' '}
            {t('files.deleteConfirmAfter')}
          </p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteDialogOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => fileToDelete && deleteMutation.mutate(fileToDelete.id)}
              disabled={deleteMutation.isPending}
              className="gap-2"
            >
              {deleteMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
              {t('common.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default DepartmentFiles;
