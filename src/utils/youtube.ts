import { resolveMediaUrl } from './apiClient';

export const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export type ParsedVideoSource =
  | { kind: 'empty' }
  | {
      kind: 'youtube';
      videoId: string;
      embedUrl: string;
      watchUrl: string;
      startSeconds?: number;
    }
  | {
      kind: 'youtube_invalid';
      rawUrl: string;
      reason: string;
    }
  | {
      kind: 'direct';
      src: string;
    }
  | {
      kind: 'unsupported';
      rawUrl: string;
      reason: string;
    };

function parseStartTimeSeconds(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (/^\d+$/.test(cleaned)) {
    const secs = Number(cleaned);
    return secs > 0 && secs < 86400 ? secs : undefined;
  }
  const hmsMatch = cleaned.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (!hmsMatch) return undefined;
  const hours = Number(hmsMatch[1] || 0);
  const mins = Number(hmsMatch[2] || 0);
  const secs = Number(hmsMatch[3] || 0);
  const total = hours * 3600 + mins * 60 + secs;
  return total > 0 && total < 86400 ? total : undefined;
}

function unwrapIframeSnippet(input: string): string {
  const trimmed = input.trim();
  if (!trimmed.toLowerCase().includes('<iframe')) return trimmed;
  const match = trimmed.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
  return match?.[1]?.trim() || trimmed;
}

function normalizeCandidateUrl(raw: string): URL | null {
  const cleaned = unwrapIframeSnippet(raw);
  if (!cleaned) return null;
  if (/^(?:www\.|m\.|music\.)?youtu(?:be\.com|\.be|be-nocookie\.com)\//i.test(cleaned)) {
    try {
      return new URL(`https://${cleaned}`);
    } catch {
      return null;
    }
  }
  try {
    return new URL(cleaned);
  } catch {
    return null;
  }
}

export function isYouTubeHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  return (
    host === 'youtu.be' ||
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com'
  );
}

export function extractYouTubeVideoId(rawUrl: string): {
  videoId: string | null;
  startSeconds?: number;
  isYouTubeUrl: boolean;
  reason?: string;
} {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { videoId: null, isYouTubeUrl: false };
  }

  // Allow bare 11-char video ID only if explicitly not a path/URL? No, keep URL-based + validate strictly.
  const url = normalizeCandidateUrl(trimmed);
  if (!url) {
    const looksLikeYoutube = /youtu\.be|youtube\.com|youtube-nocookie\.com/i.test(trimmed);
    return {
      videoId: null,
      isYouTubeUrl: looksLikeYoutube,
      reason: looksLikeYoutube
        ? 'The pasted YouTube URL format could not be parsed. Please paste a full youtube.com or youtu.be link.'
        : undefined,
    };
  }

  if (!isYouTubeHostname(url.hostname)) {
    return { videoId: null, isYouTubeUrl: false };
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const segments = url.pathname.split('/').filter(Boolean);
  let candidateId: string | null = null;

  if (host === 'youtu.be') {
    candidateId = segments[0] || null;
  } else {
    // Handle watch?v=VIDEO_ID, /embed/VIDEO_ID, /shorts/VIDEO_ID, /live/VIDEO_ID, /v/VIDEO_ID
    const first = (segments[0] || '').toLowerCase();
    if (first === 'watch' || url.searchParams.has('v')) {
      candidateId = url.searchParams.get('v');
    } else if (first === 'embed' || first === 'shorts' || first === 'live' || first === 'v' || first === 'e') {
      candidateId = segments[1] || null;
    } else if (url.searchParams.has('vi')) {
      candidateId = url.searchParams.get('vi');
    }
  }

  if (candidateId) {
    // Strip any stray punctuation only at end if non-ID chars accidentally appended after 11 chars? Wait: strict 11-char validation is safer!
    candidateId = candidateId.trim();
  }

  if (!candidateId || !YOUTUBE_VIDEO_ID_RE.test(candidateId)) {
    return {
      videoId: null,
      isYouTubeUrl: true,
      reason:
        'Could not find a valid 11-character YouTube video ID in this URL. Supported formats: youtube.com/watch?v=VIDEO_ID, youtu.be/VIDEO_ID, or youtube.com/embed/VIDEO_ID.',
    };
  }

  const startSeconds =
    parseStartTimeSeconds(url.searchParams.get('t')) ??
    parseStartTimeSeconds(url.searchParams.get('start')) ??
    parseStartTimeSeconds(
      url.hash ? new URLSearchParams(url.hash.replace(/^#/, '')).get('t') : null
    );

  return {
    videoId: candidateId,
    startSeconds,
    isYouTubeUrl: true,
  };
}

export function buildYouTubeEmbedUrl(videoId: string, startSeconds?: number): string {
  const params = new URLSearchParams({
    rel: '0',
    modestbranding: '1',
    playsinline: '1',
    enablejsapi: '1',
  });
  if (typeof startSeconds === 'number' && startSeconds > 0) {
    params.set('start', String(startSeconds));
  }
  return `https://www.youtube.com/embed/${videoId}?${params.toString()}`;
}

export function parseVideoSource(rawUrl?: string): ParsedVideoSource {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { kind: 'empty' };
  }

  const yt = extractYouTubeVideoId(trimmed);
  if (yt.isYouTubeUrl) {
    if (!yt.videoId) {
      return {
        kind: 'youtube_invalid',
        rawUrl: trimmed,
        reason:
          yt.reason ||
          'Invalid YouTube URL. Please use youtube.com/watch?v=VIDEO_ID, youtu.be/VIDEO_ID, or youtube.com/embed/VIDEO_ID.',
      };
    }
    return {
      kind: 'youtube',
      videoId: yt.videoId,
      embedUrl: buildYouTubeEmbedUrl(yt.videoId, yt.startSeconds),
      watchUrl: `https://www.youtube.com/watch?v=${yt.videoId}${
        yt.startSeconds ? `&t=${yt.startSeconds}s` : ''
      }`,
      startSeconds: yt.startSeconds,
    };
  }

  // Allow relative backend media/upload paths and blob: previews
  if (
    trimmed.startsWith('/uploads/') ||
    trimmed.startsWith('/api/media/') ||
    trimmed.startsWith('/api/private/')
  ) {
    return { kind: 'direct', src: resolveMediaUrl(trimmed) };
  }
  if (trimmed.startsWith('blob:')) {
    return { kind: 'direct', src: trimmed };
  }

  // Allow valid http(s) direct video streams (.mp4, .webm, etc.)
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return { kind: 'direct', src: parsed.toString() };
    }
  } catch {
    // Malformed URL
  }

  return {
    kind: 'unsupported',
    rawUrl: trimmed,
    reason: 'Unsupported video link. Paste a valid YouTube URL or upload an MP4/WebM video file.',
  };
}
