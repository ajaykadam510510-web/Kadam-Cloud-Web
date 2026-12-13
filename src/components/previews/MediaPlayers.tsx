import { ChangeEvent, useEffect, useRef, useState } from 'react';
import {
  Captions,
  Check,
  Download,
  FileAudio,
  FileVideo,
  Maximize,
  Minimize,
  Minus,
  Pause,
  Play,
  Plus,
  Repeat,
  Settings,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { formatBytes, formatMediaDuration } from '../../lib/format';
import { getFileExtension } from '../../lib/textCodePreview';

function formatPaddedMediaDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '00:00';
  }
  const whole = Math.floor(seconds);
  const hrs = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function convertSrtToVtt(srtText: string): string {
  const normalized = srtText
    .replace(/\r\n/g, '\n')
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${normalized}`;
}

type VideoPopover = 'speed' | 'subtitles' | 'settings' | null;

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
  const subtitleInputRef = useRef<HTMLInputElement>(null);
  const popoverAreaRef = useRef<HTMLDivElement>(null);

  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [loop, setLoop] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [brightness, setBrightness] = useState(50);
  const [contrast, setContrast] = useState(50);
  const [saturation, setSaturation] = useState(50);
  const [activePopover, setActivePopover] = useState<VideoPopover>(null);
  const [subtitleTrack, setSubtitleTrack] = useState<{ label: string; url: string } | null>(null);
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [codecError, setCodecError] = useState(false);

  useEffect(() => {
    setPlaying(false);
    setBuffering(true);
    setCurrentTime(0);
    setDuration(0);
    setCodecError(false);
    setActivePopover(null);
  }, [url]);

  useEffect(() => {
    return () => {
      if (subtitleTrack?.url.startsWith('blob:')) {
        URL.revokeObjectURL(subtitleTrack.url);
      }
    };
  }, [subtitleTrack]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (popoverAreaRef.current && !popoverAreaRef.current.contains(e.target as Node)) {
        setActivePopover(null);
      }
    };
    if (activePopover) {
      document.addEventListener('mousedown', onDocDown);
      return () => document.removeEventListener('mousedown', onDocDown);
    }
  }, [activePopover]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.loop = loop;
    }
  }, [loop]);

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

  const handleSubtitleUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    try {
      const text = await picked.text();
      const vttText = picked.name.toLowerCase().endsWith('.srt')
        ? convertSrtToVtt(text)
        : text;
      const blob = new Blob([vttText], { type: 'text/vtt' });
      const trackUrl = URL.createObjectURL(blob);
      setSubtitleTrack({ label: picked.name, url: trackUrl });
      setSubtitlesEnabled(true);
      setActivePopover(null);
    } catch {
      // ignore invalid subtitle file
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
  const videoFilter = `brightness(${brightness * 2}%) contrast(${contrast * 2}%) saturate(${saturation * 2}%)`;

  return (
    <div
      ref={wrapRef}
      className="w-full h-full bg-[#000000] flex flex-col justify-between overflow-hidden"
    >
      <input
        ref={subtitleInputRef}
        type="file"
        accept=".vtt,.srt,text/vtt"
        className="hidden"
        onChange={(e) => void handleSubtitleUpload(e)}
      />

      {/* Video Canvas Stage */}
      <div
        className="relative flex-1 min-h-0 flex items-center justify-center bg-black cursor-pointer overflow-hidden"
        onClick={() => void togglePlay()}
        onDoubleClick={() => void toggleFullscreen()}
      >
        <video
          ref={videoRef}
          src={url}
          playsInline
          preload="metadata"
          loop={loop}
          onLoadStart={() => setBuffering(true)}
          onWaiting={() => setBuffering(true)}
          onCanPlay={() => setBuffering(false)}
          onLoadedData={() => setBuffering(false)}
          onPlay={() => {
            setPlaying(true);
            setBuffering(false);
          }}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d)) setDuration(d);
            e.currentTarget.playbackRate = playbackRate;
            setBuffering(false);
          }}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onError={() => {
            setBuffering(false);
            setCodecError(true);
          }}
          style={{ filter: videoFilter }}
          className="max-w-full max-h-full w-auto h-auto object-contain"
        >
          {subtitleTrack && subtitlesEnabled && (
            <track
              kind="subtitles"
              src={subtitleTrack.url}
              label={subtitleTrack.label}
              default
            />
          )}
        </video>

        {buffering && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="w-14 h-14 rounded-full border-[4px] border-white/25 border-t-white animate-spin" />
          </div>
        )}
      </div>

      {/* Edge-to-Edge Dark Bottom Control Bar matching MEGA screenshots */}
      <div ref={popoverAreaRef} className="relative shrink-0 bg-[#0A0A0A]/95 z-30">
        {/* Popover Menus anchored above bottom-right controls */}
        {activePopover === 'speed' && (
          <div className="absolute right-4 bottom-16 w-[264px] bg-[#1E1E1E] border border-[#343434] rounded-[10px] p-4 shadow-2xl space-y-3 z-40">
            <p className="text-[12px] text-[#9E9E9E]">Playback speed</p>
            <p className="text-[14px] font-bold text-white text-center tabular-nums">
              {playbackRate}x
            </p>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setPlaybackRate((r) => Math.max(0.25, Number((r - 0.25).toFixed(2))))}
                aria-label="Decrease speed"
                className="text-[#CCCCCC] hover:text-white"
              >
                <Minus size={14} />
              </button>
              <input
                type="range"
                min={0.5}
                max={3}
                step={0.25}
                value={playbackRate}
                onChange={(e) => setPlaybackRate(Number(e.target.value))}
                className="flex-1 h-[4px] accent-white cursor-pointer"
              />
              <button
                type="button"
                onClick={() => setPlaybackRate((r) => Math.min(3, Number((r + 0.25).toFixed(2))))}
                aria-label="Increase speed"
                className="text-[#CCCCCC] hover:text-white"
              >
                <Plus size={14} />
              </button>
            </div>
            <div className="grid grid-cols-6 gap-1 pt-1">
              {[1.0, 1.25, 1.5, 1.75, 2.0, 3.0].map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => setPlaybackRate(rate)}
                  className={`h-[30px] rounded-[5px] text-[12px] font-medium tabular-nums transition-colors ${
                    playbackRate === rate
                      ? 'bg-[#363636] text-white border border-[#5A5A5A]'
                      : 'bg-[#262626] text-[#D4D4D4] hover:bg-[#323232]'
                  }`}
                >
                  {rate.toFixed(rate % 1 === 0 ? 1 : rate === 1.25 || rate === 1.75 ? 2 : 1)}
                </button>
              ))}
            </div>
          </div>
        )}

        {activePopover === 'subtitles' && (
          <div className="absolute right-4 bottom-16 w-[220px] bg-[#1E1E1E] border border-[#343434] rounded-[10px] py-2 shadow-2xl z-40">
            <p className="px-4 py-1.5 text-[12px] text-[#9E9E9E]">Subtitles</p>
            <button
              type="button"
              onClick={() => {
                setSubtitlesEnabled(false);
                setActivePopover(null);
              }}
              className="w-full px-4 py-2 text-left text-[13.5px] text-white hover:bg-[#2A2A2A] flex items-center justify-between"
            >
              <span>Off</span>
              {!subtitlesEnabled && <Check size={14} />}
            </button>
            {subtitleTrack && (
              <button
                type="button"
                onClick={() => {
                  setSubtitlesEnabled(true);
                  setActivePopover(null);
                }}
                className="w-full px-4 py-2 text-left text-[13.5px] text-white hover:bg-[#2A2A2A] flex items-center justify-between gap-2"
              >
                <span className="truncate">{subtitleTrack.label}</span>
                {subtitlesEnabled && <Check size={14} className="shrink-0" />}
              </button>
            )}
            <div className="my-1 border-t border-[#2E2E2E]" />
            <button
              type="button"
              onClick={() => subtitleInputRef.current?.click()}
              className="w-full px-4 py-2 text-left text-[13.5px] text-white hover:bg-[#2A2A2A]"
            >
              Add subtitles...
            </button>
          </div>
        )}

        {activePopover === 'settings' && (
          <div className="absolute right-4 bottom-16 w-[260px] bg-[#1E1E1E] border border-[#343434] rounded-[10px] p-4 shadow-2xl space-y-3.5 z-40">
            {[
              { label: 'Brightness', value: brightness, setter: setBrightness },
              { label: 'Contrast', value: contrast, setter: setContrast },
              { label: 'Saturation', value: saturation, setter: setSaturation },
            ].map((item) => (
              <div key={item.label} className="space-y-1">
                <div className="flex items-center justify-between text-[12px] text-[#B5B5B5]">
                  <span>{item.label}</span>
                  {(brightness !== 50 || contrast !== 50 || saturation !== 50) &&
                    item.label === 'Brightness' && (
                      <button
                        type="button"
                        onClick={() => {
                          setBrightness(50);
                          setContrast(50);
                          setSaturation(50);
                        }}
                        className="text-[11px] text-[#9E9E9E] hover:text-white underline"
                      >
                        Reset
                      </button>
                    )}
                </div>
                <div className="flex items-center gap-2 text-[11px] text-[#9E9E9E] tabular-nums">
                  <span>0</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={item.value}
                    onChange={(e) => item.setter(Number(e.target.value))}
                    className="flex-1 h-[4px] accent-white cursor-pointer"
                  />
                  <span>100</span>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Full-Width Red Seek Track */}
        <div className="w-full flex items-center group">
          <input
            type="range"
            min={0}
            max={duration || 100}
            step={0.05}
            value={Math.min(currentTime, duration || 100)}
            aria-label="Seek video"
            onChange={(e) => {
              const next = Number(e.target.value);
              setCurrentTime(next);
              if (videoRef.current) videoRef.current.currentTime = next;
            }}
            style={{
              background: `linear-gradient(to right, #EE3237 ${progressPct}%, #3F3F3F ${progressPct}%)`,
            }}
            className="w-full h-[3px] group-hover:h-[5px] transition-all appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-2.5 [&::-webkit-slider-thumb]:h-2.5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#EE3237] [&::-webkit-slider-thumb]:opacity-0 group-hover:[&::-webkit-slider-thumb]:opacity-100"
          />
        </div>

        {/* Bottom Controls Row */}
        <div className="h-[48px] px-4 sm:px-5 flex items-center justify-between gap-4 relative">
          {/* Left: Play + Volume */}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void togglePlay()}
              aria-label={playing ? 'Pause video' : 'Play video'}
              className="p-1.5 rounded text-white hover:bg-white/10 transition-colors"
            >
              {playing ? <Pause size={18} /> : <Play size={18} />}
            </button>

            <div className="flex items-center gap-2 group/vol">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={muted ? 'Unmute' : 'Mute'}
                className="p-1.5 rounded text-white hover:bg-white/10 transition-colors"
              >
                {muted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                aria-label="Video volume"
                onChange={(e) => handleVolumeChange(Number(e.target.value))}
                className="w-0 group-hover/vol:w-16 opacity-0 group-hover/vol:opacity-100 transition-all h-[3px] accent-white cursor-pointer hidden sm:block"
              />
            </div>
          </div>

          {/* Center: Timestamp 00:03 / 00:07 */}
          <div className="text-[12.5px] font-medium text-[#E5E5E5] tabular-nums select-none">
            {formatPaddedMediaDuration(currentTime)} &nbsp;/&nbsp; {formatPaddedMediaDuration(duration)}
          </div>

          {/* Right: Speed, Repeat, Subtitles, Settings, Fullscreen */}
          <div className="flex items-center gap-1.5 sm:gap-2.5">
            <button
              type="button"
              onClick={() => setActivePopover((p) => (p === 'speed' ? null : 'speed'))}
              title="Playback speed"
              aria-label="Playback speed"
              className={`px-2 py-1 rounded text-[13px] font-semibold tabular-nums transition-colors ${
                activePopover === 'speed'
                  ? 'bg-white/15 text-white'
                  : 'text-[#EAEAEA] hover:text-white hover:bg-white/10'
              }`}
            >
              {playbackRate}x
            </button>

            <button
              type="button"
              onClick={() => setLoop((v) => !v)}
              title={loop ? 'Stop repeating' : 'Repeat'}
              aria-label={loop ? 'Stop repeating' : 'Repeat video'}
              className={`p-1.5 rounded transition-colors ${
                loop
                  ? 'text-[#EE3237] hover:bg-white/10'
                  : 'text-[#EAEAEA] hover:text-white hover:bg-white/10'
              }`}
            >
              <Repeat size={17} />
            </button>

            <button
              type="button"
              onClick={() => setActivePopover((p) => (p === 'subtitles' ? null : 'subtitles'))}
              title="Subtitles"
              aria-label="Subtitles"
              className={`p-1.5 rounded transition-colors ${
                activePopover === 'subtitles' || subtitlesEnabled
                  ? 'text-white bg-white/15'
                  : 'text-[#EAEAEA] hover:text-white hover:bg-white/10'
              }`}
            >
              <Captions size={18} />
            </button>

            <button
              type="button"
              onClick={() => setActivePopover((p) => (p === 'settings' ? null : 'settings'))}
              title="Video adjustments"
              aria-label="Video adjustments"
              className={`p-1.5 rounded transition-colors ${
                activePopover === 'settings'
                  ? 'text-white bg-white/15'
                  : 'text-[#EAEAEA] hover:text-white hover:bg-white/10'
              }`}
            >
              <Settings size={17} />
            </button>

            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen video'}
              className="p-1.5 rounded text-[#EAEAEA] hover:text-white hover:bg-white/10 transition-colors"
            >
              {isFullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
            </button>
          </div>
        </div>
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
            background: `linear-gradient(to right, #EE3237 ${progressPct}%, #363636 ${progressPct}%)`,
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
