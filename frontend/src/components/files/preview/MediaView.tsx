/**
 * Видео и аудио встроенным плеером (спека волны 2, §2.4 п.3, AC-4, AC-25).
 *
 * Подпись ссылки живёт 5 минут, и перемотка позже упиралась бы в 401. Поэтому
 * на первый `error` плеер просит новую ссылку, ставит её и возвращает позицию
 * воспроизведения; второй `error` — карточка «Не удалось воспроизвести».
 * Ошибку самой выдачи ссылки разбирает `FilePreview` (`onLinkError`).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

interface MediaViewProps {
  kind: 'video' | 'audio';
  url: string;
  name: string;
  refreshLink: () => Promise<string>;
  onLinkError: (error: unknown) => void;
  onPlaybackFailed: () => void;
}

export function MediaView({ kind, url, name, refreshLink, onLinkError, onPlaybackFailed }: MediaViewProps) {
  const [src, setSrc] = useState(url);
  const mediaRef = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const retried = useRef(false);
  const resumeAt = useRef<number | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Позиция ставится сразу после смены адреса (до метаданных браузер берёт
  // её как стартовую) и ещё раз на `loadedmetadata`.
  useLayoutEffect(() => {
    const el = mediaRef.current;
    if (el && resumeAt.current !== null) el.currentTime = resumeAt.current;
  }, [src]);

  const handleError = () => {
    const el = mediaRef.current;
    if (retried.current) {
      onPlaybackFailed();
      return;
    }
    retried.current = true;
    resumeAt.current = el ? el.currentTime : null;
    refreshLink().then(
      (next) => {
        if (alive.current) setSrc(next);
      },
      (error: unknown) => {
        if (alive.current) onLinkError(error);
      },
    );
  };

  const handleLoadedMetadata = () => {
    const el = mediaRef.current;
    if (el && resumeAt.current !== null) {
      el.currentTime = resumeAt.current;
      resumeAt.current = null;
    }
  };

  if (kind === 'audio') {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <audio
          ref={mediaRef}
          src={src}
          controls
          aria-label={name}
          className="w-full max-w-xl"
          onError={handleError}
          onLoadedMetadata={handleLoadedMetadata}
        />
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center bg-black">
      <video
        ref={mediaRef}
        src={src}
        controls
        playsInline
        aria-label={name}
        className="max-h-full max-w-full"
        onError={handleError}
        onLoadedMetadata={handleLoadedMetadata}
      />
    </div>
  );
}

export default MediaView;
