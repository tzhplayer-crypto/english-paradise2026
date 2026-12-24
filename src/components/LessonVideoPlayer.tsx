import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ExternalLink, PlaySquare } from 'lucide-react';
import { parseVideoSource } from '../utils/youtube';

type VideoErrorState = {
  kind: 'embed_disabled' | 'unavailable' | 'invalid_url' | 'playback_error';
  message: string;
  watchUrl?: string;
};

const YOUTUBE_ORIGINS = new Set([
  'https://www.youtube.com',
  'https://www.youtube-nocookie.com',
]);

export function LessonVideoPlayer({
  url,
  title,
  borderRadius = 12,
  width,
  className = '',
  compact = false,
}: {
  url?: string;
  title?: string;
  borderRadius?: number;
  width?: string;
  className?: string;
  compact?: boolean;
}) {
  const parsed = useMemo(() => parseVideoSource(url), [url]);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const playerChannelId = useMemo(
    () => `ehub_yt_${Math.random().toString(36).slice(2, 10)}`,
    []
  );

  const [oembedTitle, setOembedTitle] = useState<string>('');
  const [ytError, setYtError] = useState<VideoErrorState | null>(null);
  const [directError, setDirectError] = useState<string>('');

  const parsedKey =
    parsed.kind === 'youtube'
      ? parsed.embedUrl
      : parsed.kind === 'direct'
        ? parsed.src
        : parsed.kind;

  // Reset error states whenever the source changes
  useEffect(() => {
    setYtError(null);
    setDirectError('');
    setOembedTitle('');
  }, [parsedKey]);

  // Verify public embed availability via YouTube oEmbed API (catches private/deleted/embed-disabled videos cleanly)
  useEffect(() => {
    if (parsed.kind !== 'youtube') return;
    const controller = new AbortController();
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${parsed.videoId}`
    )}&format=json`;

    fetch(oembedUrl, { signal: controller.signal })
      .then(async (res) => {
        if (controller.signal.aborted) return;
        if (res.ok) {
          try {
            const data = (await res.json()) as { title?: string };
            if (data?.title && !controller.signal.aborted) {
              setOembedTitle(data.title);
            }
          } catch {
            // Non-JSON oEmbed response ignored; iframe still plays
          }
          return;
        }
        if (res.status === 401 || res.status === 403) {
          setYtError({
            kind: 'embed_disabled',
            message:
              'Embedding is disabled by the video owner. You can watch this video directly on YouTube, or choose another embeddable video.',
            watchUrl: parsed.watchUrl,
          });
          return;
        }
        if (res.status === 404 || res.status === 400) {
          setYtError({
            kind: 'unavailable',
            message:
              'This YouTube video is unavailable, private, or has been deleted. Please check the video link.',
            watchUrl: parsed.watchUrl,
          });
        }
      })
      .catch(() => {
        // Ignore network/offline oEmbed failures so valid iframe embeds remain playable
      });

    return () => controller.abort();
  }, [parsed]);

  // Listen to YouTube IFrame Player API postMessage error events (codes 2, 5, 100, 101, 150)
  useEffect(() => {
    if (parsed.kind !== 'youtube') return;

    const handleMessage = (event: MessageEvent) => {
      if (!YOUTUBE_ORIGINS.has(event.origin)) return;
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) return;

      let data: unknown = event.data;
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      if (!data || typeof data !== 'object') return;
      const msg = data as { event?: string; info?: unknown };
      if (msg.event !== 'onError') return;

      const code = Number(msg.info);
      if (code === 101 || code === 150) {
        setYtError({
          kind: 'embed_disabled',
          message:
            'Playback on external websites has been disabled by the YouTube video owner.',
          watchUrl: parsed.watchUrl,
        });
      } else if (code === 100) {
        setYtError({
          kind: 'unavailable',
          message: 'This YouTube video was removed or set to private.',
          watchUrl: parsed.watchUrl,
        });
      } else if (code === 2) {
        setYtError({
          kind: 'invalid_url',
          message: 'Invalid YouTube video ID or embed parameter.',
          watchUrl: parsed.watchUrl,
        });
      } else if (code === 5) {
        setYtError({
          kind: 'playback_error',
          message: 'The video cannot be played in this browser player right now.',
          watchUrl: parsed.watchUrl,
        });
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [parsed]);

  if (parsed.kind === 'empty') {
    return null;
  }

  const containerStyle: React.CSSProperties = {
    borderRadius: `${borderRadius}px`,
    ...(width ? { width, maxWidth: '100%' } : {}),
  };

  if (parsed.kind === 'youtube_invalid' || parsed.kind === 'unsupported') {
    return (
      <div
        style={containerStyle}
        className={`w-full border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/45 text-rose-900 dark:text-rose-200 ${
          compact ? 'p-3.5 text-xs' : 'p-5 text-sm'
        } space-y-1.5 min-w-0 break-words ${className}`}
      >
        <div className="flex items-center gap-2 font-semibold text-rose-800 dark:text-rose-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>Unable to Load Video</span>
        </div>
        <p className="text-xs leading-relaxed text-rose-800/90 dark:text-rose-200/90">{parsed.reason}</p>
      </div>
    );
  }

  if (parsed.kind === 'youtube') {
    if (ytError) {
      return (
        <div
          style={containerStyle}
          className={`w-full aspect-video bg-slate-900 text-white flex flex-col items-center justify-center text-center p-5 sm:p-6 gap-3 border border-slate-800 ${className}`}
        >
          <PlaySquare className="w-8 h-8 text-amber-400 shrink-0" />
          <div className="space-y-1 max-w-md">
            <div className="text-sm font-semibold">Video Unavailable in Embedded Player</div>
            <p className="text-xs text-slate-300 leading-relaxed">{ytError.message}</p>
          </div>
          {ytError.watchUrl && (
            <a
              href={ytError.watchUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white transition-colors"
            >
              <span>Watch on YouTube</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      );
    }

    return (
      <div
        style={containerStyle}
        className={`relative w-full aspect-video bg-slate-950 overflow-hidden shadow-xs min-w-0 ${className}`}
      >
        <iframe
          key={parsed.embedUrl}
          ref={iframeRef}
          src={parsed.embedUrl}
          title={title || oembedTitle || 'English Paradise lesson video'}
          className="w-full h-full border-0 block"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          loading="eager"
          onLoad={() => {
            try {
              iframeRef.current?.contentWindow?.postMessage(
                JSON.stringify({ event: 'listening', id: playerChannelId }),
                'https://www.youtube.com'
              );
            } catch {
              // Cross-origin frame postMessage unavailable
            }
          }}
        />
      </div>
    );
  }

  // Direct uploaded video stream (.mp4 / .webm / /uploads/...)
  if (directError) {
    return (
      <div
        style={containerStyle}
        className={`w-full aspect-video bg-slate-900 text-white flex flex-col items-center justify-center text-center p-5 gap-2 border border-slate-800 ${className}`}
      >
        <AlertCircle className="w-7 h-7 text-rose-400 shrink-0" />
        <div className="text-sm font-semibold">Video File Could Not Play</div>
        <p className="text-xs text-slate-300 max-w-md">{directError}</p>
      </div>
    );
  }

  return (
    <div
      style={containerStyle}
      className={`relative w-full aspect-video bg-slate-950 overflow-hidden shadow-xs min-w-0 ${className}`}
    >
      <video
        key={parsed.src}
        src={parsed.src}
        controls
        playsInline
        preload="metadata"
        onError={() =>
          setDirectError(
            'The uploaded video file could not be loaded or is in an unsupported format.'
          )
        }
        className="w-full h-full object-contain block"
      />
    </div>
  );
}
