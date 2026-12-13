import { useEffect, useRef, useState } from 'react';
import {
  Download,
  FileAudio,
  FileVideo,
  Maximize,
  Minimize,
  Pause,
  Play,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { formatBytes, formatMediaDuration } from '../../lib/format';
import { getFileExtension } from '../../lib/textCodePreview';

export function VideoPlayer({
  url,
  fileName,
  onDownload,
}: {
  url: string;
  fileName: string;
  onDownload?: () => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [codecError, setCodecError] = useState(false);

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setCodecError(false);
  }, [url]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const togglePlay = async () => {
    const el = videoRef.current;
    if (!el || codecError) return;
    if (el.paused) {
      try {
        await el.play();
      } catch {
        // ignore autoplay restriction
      }
    } else {
      el.pause();
    }
  };

  const toggleMute = () => {
    const el = videoRef.current;
    if (!el) return;
    const next = !muted;
    el.muted = next;
    setMuted(next);
  };

  const handleVolumeChange = (val: number) => {
    const el = videoRef.current;
    setVolume(val);
    if (el) {
      el.volume = val;
      if (val === 0) {
        el.muted = true;
        setMuted(true);
      } else if (muted) {
        el.muted = false;
        setMuted(false);
      }
    }
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement === wrapRef.current) {
        await document.exitFullscreen();
      } else if (wrapRef.current) {
        await wrapRef.current.requestFullscreen();
      }
    } catch {
      // ignore fullscreen restrictions
    }
  };

  if (codecError) {
    return (
      <div className="bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-8 text-center max-w-sm">
        <div className="flex justify-center mb-3">
          <FileVideo size={42} className="text-[#E04F5F]" />
        </div>
        <p className="text-[14px] font-semibold text-white mb-1 break-all">{fileName}</p>
        <p className="text-[13px] text-[#9A9A9A] mb-5">
          This video format or codec is not supported by your browser for inline playback.
        </p>
        {onDownload && (
          <button
            type="button"
            onClick={onDownload}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13.5px] font-semibold inline-flex items-center gap-2"
          >
            <Download size={15} />
            <span>Download video</span>
          </button>
        )}
      </div>
    );
  }

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div
      ref={wrapRef}
      className="w-full max-w-5xl max-h-full bg-[#0A0A0A] border border-[#262626] rounded-[6px] overflow-hidden flex flex-col justify-center"
    >
      <div
        className="relative flex-1 min-h-0 flex items-center justify-center bg-black cursor-pointer"
        onClick={() => void togglePlay()}
        onDoubleClick={() => void toggleFullscreen()}
      >
        <video
          ref={videoRef}
          src={url}
          playsInline
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d)) setDuration(d);
          }}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onError={() => setCodecError(true)}
          className="max-w-full max-h-[68dvh] w-auto object-contain"
        />
        {!playing && (
          <span className="pointer-events-none absolute w-14 h-14 rounded-full bg-black/70 border border-white/25 text-white flex items-center justify-center shadow-xl">
            <Play size={22} className="ml-0.5 fill-current" />
          </span>
        )}
      </div>

      {/* Integrated Dark Video Control Bar */}
      <div className="px-3.5 py-2.5 bg-[#151515] border-t border-[#262626] flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={() => void togglePlay()}
          aria-label={playing ? 'Pause video' : 'Play video'}
          className="p-1.5 rounded text-white hover:bg-[#2A2A2A] transition-colors shrink-0"
        >
          {playing ? <Pause size={17} /> : <Play size={17} className="fill-current" />}
        </button>

        <span className="text-[12px] text-[#CCCCCC] tabular-nums shrink-0">
          {formatMediaDuration(currentTime)} / {formatMediaDuration(duration)}
        </span>

        <input
          type="range"
          min={0}
          max={duration || 100}
          step={0.1}
          value={Math.min(currentTime, duration || 100)}
          aria-label="Seek video"
          onChange={(e) => {
            const next = Number(e.target.value);
            setCurrentTime(next);
            if (videoRef.current) videoRef.current.currentTime = next;
          }}
          style={{
            background: `linear-gradient(to right, #ffffff ${progressPct}%, #3f3f3f ${progressPct}%)`,
          }}
          className="flex-1 h-[4px] rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
        />

        <div className="hidden sm:flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={toggleMute}
            aria-label={muted ? 'Unmute' : 'Mute'}
            className="p-1.5 rounded text-[#D4D4D4] hover:text-white hover:bg-[#2A2A2A]"
          >
            {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            aria-label="Video volume"
            onChange={(e) => handleVolumeChange(Number(e.target.value))}
            className="w-16 h-[3px] accent-white cursor-pointer"
          />
        </div>

        <button
          type="button"
          onClick={() => void toggleFullscreen()}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen video'}
          className="p-1.5 rounded text-[#D4D4D4] hover:text-white hover:bg-[#2A2A2A] shrink-0"
        >
          {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
        </button>
      </div>
    </div>
  );
}

export function AudioPlayer({
  url,
  fileName,
  mimeType,
  sizeBytes,
  onDownload,
}: {
  url: string;
  fileName: string;
  mimeType?: string;
  sizeBytes?: number;
  onDownload?: () => void;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [codecError, setCodecError] = useState(false);

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setCodecError(false);
  }, [url]);

  const togglePlay = async () => {
    const el = audioRef.current;
    if (!el || codecError) return;
    if (el.paused) {
      try {
        await el.play();
      } catch {
        // ignore
      }
    } else {
      el.pause();
    }
  };

  const ext = getFileExtension(fileName).toUpperCase() || 'AUDIO';
  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  if (codecError) {
    return (
      <div className="bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-8 text-center max-w-sm">
        <div className="flex justify-center mb-3">
          <FileAudio size={40} className="text-[#34D399]" />
        </div>
        <p className="text-[14px] font-semibold text-white mb-1 break-all">{fileName}</p>
        <p className="text-[13px] text-[#9A9A9A] mb-5">
          This audio format cannot be played directly in your browser.
        </p>
        {onDownload && (
          <button
            type="button"
            onClick={onDownload}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13.5px] font-semibold inline-flex items-center gap-2"
          >
            <Download size={15} />
            <span>Download audio</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="w-full max-w-md bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-6 space-y-5 shadow-2xl">
      <audio
        ref={audioRef}
        src={url}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d)) setDuration(d);
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onError={() => setCodecError(true)}
      />

      <div className="flex items-center gap-4">
        <div className="w-14 h-14 rounded-[8px] bg-[#141414] border border-[#2E2E2E] flex items-center justify-center shrink-0">
          <FileAudio size={28} className="text-[#34D399]" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[14.5px] font-semibold text-white truncate">{fileName}</p>
          <p className="text-[12px] text-[#9A9A9A] mt-0.5 tabular-nums truncate">
            {ext}
            {typeof sizeBytes === 'number' && sizeBytes > 0 ? ` · ${formatBytes(sizeBytes)}` : ''}
            {duration > 0 ? ` · ${formatMediaDuration(duration)}` : ''}
            {mimeType ? ` · ${mimeType}` : ''}
          </p>
        </div>
      </div>

      {/* Seek Scrubber */}
      <div className="space-y-1.5">
        <input
          type="range"
          min={0}
          max={duration || 100}
          step={0.1}
          value={Math.min(currentTime, duration || 100)}
          aria-label="Seek audio"
          onChange={(e) => {
            const next = Number(e.target.value);
            setCurrentTime(next);
            if (audioRef.current) audioRef.current.currentTime = next;
          }}
          style={{
            background: `linear-gradient(to right, #34D399 ${progressPct}%, #363636 ${progressPct}%)`,
          }}
          className="w-full h-[4px] rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
        />
        <div className="flex items-center justify-between text-[11.5px] text-[#9A9A9A] tabular-nums">
          <span>{formatMediaDuration(currentTime)}</span>
          <span>{formatMediaDuration(duration)}</span>
        </div>
      </div>

      {/* Transport & Volume Row */}
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => void togglePlay()}
          aria-label={playing ? 'Pause audio' : 'Play audio'}
          className="h-[38px] px-5 rounded-[6px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13px] inline-flex items-center gap-2 transition-colors"
        >
          {playing ? <Pause size={15} /> : <Play size={15} className="fill-current" />}
          <span>{playing ? 'Pause' : 'Play'}</span>
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const next = !muted;
              setMuted(next);
              if (audioRef.current) audioRef.current.muted = next;
            }}
            aria-label={muted ? 'Unmute audio' : 'Mute audio'}
            className="p-1.5 rounded text-[#D4D4D4] hover:text-white hover:bg-[#2A2A2A]"
          >
            {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            aria-label="Audio volume"
            onChange={(e) => {
              const val = Number(e.target.value);
              setVolume(val);
              if (audioRef.current) {
                audioRef.current.volume = val;
                audioRef.current.muted = val === 0;
              }
              setMuted(val === 0);
            }}
            className="w-20 h-[3px] accent-white cursor-pointer"
          />
        </div>
      </div>
    </div>
  );
}
