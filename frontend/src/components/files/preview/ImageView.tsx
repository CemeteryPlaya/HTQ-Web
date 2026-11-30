/**
 * Картинка с зумом 25…400 %, шаг 25 % (спека волны 2, §2.4 п.3, AC-3).
 * Константы повторены, а не взяты из `contracts`: тот контур заморожен (G-1).
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Minus, Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';

const ZOOM_MIN = 0.25;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.25;

export function ImageView({ url, name }: { url: string; name: string }) {
  const { t } = useTranslation();
  const [zoom, setZoom] = useState(1);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-center gap-1 border-b px-2 py-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          aria-label={t('files.preview.zoomOut', 'Уменьшить')}
          disabled={zoom <= ZOOM_MIN}
          onClick={() => setZoom((z) => Math.max(ZOOM_MIN, z - ZOOM_STEP))}
        >
          <Minus className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-9 min-w-[4.5rem] tabular-nums"
          aria-label={t('files.preview.zoomReset', 'Исходный масштаб')}
          onClick={() => setZoom(1)}
        >
          <span data-testid="preview-zoom">{Math.round(zoom * 100)} %</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          aria-label={t('files.preview.zoomIn', 'Увеличить')}
          disabled={zoom >= ZOOM_MAX}
          onClick={() => setZoom((z) => Math.min(ZOOM_MAX, z + ZOOM_STEP))}
        >
          <Plus className="h-4 w-4" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-muted/30 p-4">
        <img
          src={url}
          alt={name}
          data-zoom={zoom}
          className="mx-auto max-w-full select-none"
          style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}
        />
      </div>
    </div>
  );
}

export default ImageView;
