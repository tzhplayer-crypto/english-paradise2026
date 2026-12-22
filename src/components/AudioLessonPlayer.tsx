import { useEffect, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, Volume2 } from 'lucide-react';
import { resolveMediaUrl } from '../utils/apiClient';

interface AudioLessonPlayerProps {
  audioUrl?: string;
  transcriptText?: string;
  title: string;
}

export function AudioLessonPlayer({ audioUrl, transcriptText, title }: AudioLessonPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState<number>(1);
  const [progressPct, setProgressPct] = useState(0);
  const [durationLabel, setDurationLabel] = useState('0:00');
  const [currentLabel, setCurrentLabel] = useState('0:00');

  useEffect(() => {
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, [title, transcriptText]);

  const formatTime = (sec: number) => {
    if (!Number.isFinite(sec)) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const resolvedAudioUrl = resolveMediaUrl(audioUrl);
  if (resolvedAudioUrl) {
    return (
      <div className="bg-[#0F2342] dark:bg-[var(--theme-card-bg)] border border-transparent dark:border-[var(--theme-border)] text-white rounded-xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
              <Volume2 className="w-5 h-5 text-amber-400" />
            </div>
            <div className="min-w-0">
              <div className="text-xs text-slate-300">Studio Audio Recording</div>
              <div className="text-sm font-semibold truncate">{title}</div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {[0.8, 1, 1.2].map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => {
                  setRate(spd);
                  if (audioRef.current) audioRef.current.playbackRate = spd;
                }}
                className={`px-2 py-1 text-xs font-mono-tabular rounded ${
                  rate === spd ? 'bg-amber-600 text-white' : 'bg-white/10 text-slate-200 hover:bg-white/20'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>
        </div>
        <audio
          ref={audioRef}
          src={resolvedAudioUrl}
          controls
          className="w-full h-10"
          onTimeUpdate={(e) => {
            const el = e.currentTarget;
            setCurrentLabel(formatTime(el.currentTime));
            setDurationLabel(formatTime(el.duration));
            setProgressPct(el.duration ? (el.currentTime / el.duration) * 100 : 0);
          }}
        />
        <div className="flex justify-between text-xs text-slate-300 font-mono-tabular">
          <span>{currentLabel}</span>
          <span>{durationLabel} · {Math.round(progressPct)}%</span>
        </div>
      </div>
    );
  }

  // Built-in Speech Synthesis narration player for lessons without external MP3 upload
  const toggleSpeech = () => {
    if (!('speechSynthesis' in window) || !transcriptText) return;
    if (playing) {
      window.speechSynthesis.cancel();
      setPlaying(false);
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(transcriptText);
    utterance.lang = 'en-GB';
    utterance.rate = rate;
    utterance.onend = () => {
      setPlaying(false);
      setProgressPct(100);
    };
    utterance.onboundary = (ev) => {
      if (transcriptText.length > 0) {
        setProgressPct(Math.min(100, Math.round((ev.charIndex / transcriptText.length) * 100)));
      }
    };
    setProgressPct(2);
    setPlaying(true);
    window.speechSynthesis.speak(utterance);
  };

  const resetSpeech = () => {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    setPlaying(false);
    setProgressPct(0);
  };

  return (
    <div className="bg-[#0F2342] dark:bg-[var(--theme-card-bg)] border border-transparent dark:border-[var(--theme-border)] text-white rounded-xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={toggleSpeech}
            className="w-11 h-11 rounded-full bg-amber-600 hover:bg-amber-500 text-white flex items-center justify-center transition-colors shrink-0"
            aria-label={playing ? 'Pause audio narration' : 'Play audio narration'}
          >
            {playing ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
          </button>
          <div>
            <div className="text-xs text-slate-300">Interactive Audio Narration</div>
            <div className="text-sm font-semibold">{title}</div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {[0.8, 1, 1.2].map((spd) => (
            <button
              key={spd}
              type="button"
              onClick={() => setRate(spd)}
              className={`px-2.5 py-1 text-xs font-mono-tabular rounded-md transition-colors ${
                rate === spd ? 'bg-white text-[#0F2342] font-semibold' : 'bg-white/10 text-slate-200 hover:bg-white/20'
              }`}
            >
              {spd}x
            </button>
          ))}
          <button
            type="button"
            onClick={resetSpeech}
            className="p-2 rounded-md bg-white/10 hover:bg-white/20 text-slate-200"
            aria-label="Restart audio"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="w-full h-2 bg-white/15 rounded-full overflow-hidden">
        <div
          className="h-full bg-amber-500 transition-all duration-200"
          style={{ width: `${progressPct}%` }}
        />
      </div>
      <div className="mt-2 flex items-center justify-between text-xs text-slate-300 font-mono-tabular">
        <span>{playing ? 'Playing narration' : 'Ready to play'}</span>
        <span>{progressPct}%</span>
      </div>
    </div>
  );
}
