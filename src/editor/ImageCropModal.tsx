import { useEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { uploadScopedFile } from '../utils/mediaUpload';

interface ImageCropModalProps {
  imageUrl: string;
  onClose: () => void;
  onCropped: (newUrl: string) => void;
}

export function ImageCropModal({ imageUrl, onClose, onCropped }: ImageCropModalProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [aspect, setAspect] = useState<'16:9' | '4:3' | '1:1'>('16:9');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => setImgEl(img);
    img.onerror = () => setError('Unable to load image for cropping.');
    img.src = imageUrl;
  }, [imageUrl]);

  const targetDims =
    aspect === '16:9'
      ? { w: 640, h: 360 }
      : aspect === '4:3'
        ? { w: 560, h: 420 }
        : { w: 440, h: 440 };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !imgEl) return;
    canvas.width = targetDims.w;
    canvas.height = targetDims.h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const scale = Math.max(canvas.width / imgEl.width, canvas.height / imgEl.height) * zoom;
    const drawW = imgEl.width * scale;
    const drawH = imgEl.height * scale;
    const x = (canvas.width - drawW) / 2 + offsetX;
    const y = (canvas.height - drawH) / 2 + offsetY;
    ctx.drawImage(imgEl, x, y, drawW, drawH);
  }, [imgEl, zoom, offsetX, offsetY, targetDims.w, targetDims.h]);

  const handleApplyCrop = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setSaving(true);
    setError('');
    try {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.92)
      );
      if (!blob) throw new Error('Failed to generate cropped image.');
      const file = new File([blob], `cropped-${Date.now()}.jpg`, { type: 'image/jpeg' });
      const data = await uploadScopedFile(file, 'public');
      onCropped(data.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Crop failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl max-w-2xl w-full p-4 sm:p-6 space-y-4 sm:space-y-5 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-[var(--theme-border)] pb-3">
          <h3 className="text-lg font-semibold text-[var(--theme-text-primary)]">Crop Image</h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)] hover:text-[var(--theme-text-primary)]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-700 dark:text-rose-200">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-[var(--theme-text-secondary)] mr-2">Aspect Ratio:</span>
          {(['16:9', '4:3', '1:1'] as const).map((ratio) => (
            <button
              key={ratio}
              type="button"
              onClick={() => setAspect(ratio)}
              className={`px-3 py-1 text-xs font-semibold rounded-md border ${
                aspect === ratio
                  ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] border-[var(--theme-button-bg)]'
                  : 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)]'
              }`}
            >
              {ratio}
            </button>
          ))}
        </div>

        <div className="bg-slate-900 rounded-xl p-4 flex items-center justify-center overflow-hidden">
          <canvas ref={canvasRef} className="max-w-full max-h-[340px] rounded shadow" />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
              Zoom ({zoom.toFixed(2)}x)
            </label>
            <input
              type="range"
              min={1}
              max={2.5}
              step={0.05}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              className="w-full"
            />
          </div>
          <div>
            <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
              Pan Horizontal ({offsetX}px)
            </label>
            <input
              type="range"
              min={-250}
              max={250}
              step={5}
              value={offsetX}
              onChange={(e) => setOffsetX(Number(e.target.value))}
              className="w-full"
            />
          </div>
          <div>
            <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
              Pan Vertical ({offsetY}px)
            </label>
            <input
              type="range"
              min={-250}
              max={250}
              step={5}
              value={offsetY}
              onChange={(e) => setOffsetY(Number(e.target.value))}
              className="w-full"
            />
          </div>
        </div>

        <div className="flex justify-end gap-3 pt-2 border-t border-[var(--theme-border)]">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold border border-[var(--theme-border)] rounded-lg text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || !imgEl}
            onClick={handleApplyCrop}
            className="px-5 py-2 text-xs font-semibold bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <Check className="w-4 h-4" />
            <span>{saving ? 'Applying Crop...' : 'Save Cropped Image'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
