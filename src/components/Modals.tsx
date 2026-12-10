import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleArrowDown,
  Copy,
  Download,
  ExternalLink,
  Folder,
  HardDrive,
  Heart,
  Image as ImageIcon,
  ImagePlus,
  Info,
  Link2,
  Maximize,
  Minimize,
  MoreHorizontal,
  Pause,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import { Album, CloudFile, CloudFolder, Playlist, SharedLink, UserProfile } from '../types/cloud';
import { formatBytes, formatCategoryLabel, formatDateTime } from '../lib/format';
import { cloudClient } from '../lib/cloudClient';
import {
  buildFolderMap,
  getDisplayFileName,
  isFileEffectivelyTrashed,
  isFolderTrashed,
} from '../lib/trashUtils';
import { FileTypeIcon, FolderGraphic } from './FileIcon';
import { isHeicLikeFile, useResolvedImageUrl } from '../lib/heicPreview';

export { isHeicLikeFile };

export function NewFolderModal({
  open,
  onClose,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onSubmit(name.trim());
      setName('');
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[15px] font-bold text-white">New folder</h2>
          <button type="button" onClick={onClose} className="text-[#8E8E8E] hover:text-white">
            <X size={18} />
          </button>
        </div>
        <input
          type="text"
          autoFocus
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Folder name"
          className="w-full h-[38px] px-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13.5px] text-white outline-none mb-4"
        />
        <div className="flex justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!name.trim() || busy}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[13px] font-semibold"
          >
            {busy ? 'Creating...' : 'Create folder'}
          </button>
        </div>
      </form>
    </div>
  );
}

export function RenameModal({
  initialName,
  label,
  onClose,
  onSubmit,
}: {
  initialName: string | null;
  label: string;
  onClose: () => void;
  onSubmit: (nextName: string) => Promise<void>;
}) {
  const [name, setName] = useState(initialName || '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(initialName || '');
  }, [initialName]);

  if (initialName === null) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onSubmit(name.trim());
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[15px] font-bold text-white">Rename {label}</h2>
          <button type="button" onClick={onClose} className="text-[#8E8E8E] hover:text-white">
            <X size={18} />
          </button>
        </div>
        <input
          type="text"
          autoFocus
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full h-[38px] px-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13.5px] text-white outline-none mb-4"
        />
        <div className="flex justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!name.trim() || busy}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[13px] font-semibold"
          >
            {busy ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}

export function ShareModal({
  share,
  itemName,
  onClose,
}: {
  share: SharedLink | null;
  itemName: string;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  if (!share) return null;

  const url = `${window.location.origin}/?share=${encodeURIComponent(share.token)}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[15px] font-bold text-white">Share link ready</h2>
          <button type="button" onClick={onClose} className="text-[#8E8E8E] hover:text-white">
            <X size={18} />
          </button>
        </div>
        <p className="text-[13px] text-[#A3A3A3] mb-3 truncate">Sharing: {itemName}</p>
        <div className="flex items-center gap-2 mb-4">
          <input
            type="text"
            readOnly
            value={url}
            className="flex-1 min-w-0 h-[38px] px-3 bg-[#141414] border border-[#353535] rounded-[4px] text-[12.5px] text-[#E5E5E5] font-mono outline-none"
          />
          <button
            type="button"
            onClick={handleCopy}
            className="h-[38px] px-3.5 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13px] font-semibold inline-flex items-center gap-1.5 shrink-0"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
        <div className="flex justify-between items-center">
          <a
            href={url}
            className="text-[12.5px] text-[#4A90E2] hover:underline inline-flex items-center gap-1"
          >
            <span>Open link</span>
            <ExternalLink size={12} />
          </a>
          <button
            type="button"
            onClick={onClose}
            className="h-[34px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

export function FilePreviewModal({
  file,
  files = [],
  onSelectFile,
  onClose,
  onDownload,
  onShareFile,
  onToggleFavorite,
  onTrashFile,
  onAddToCollection,
}: {
  file: CloudFile | null;
  files?: CloudFile[];
  onSelectFile?: (file: CloudFile) => void;
  onClose: () => void;
  onDownload: (file: CloudFile) => void;
  onShareFile?: (file: CloudFile) => void;
  onToggleFavorite?: (file: CloudFile) => void;
  onTrashFile?: (file: CloudFile) => void;
  onAddToCollection?: (file: CloudFile) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [textPreview, setTextPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [zoomPct, setZoomPct] = useState(100);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragOriginRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  const [slideshowPlaying, setSlideshowPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);

  const galleryFiles = useMemo(() => {
    if (!file) return [];
    if (files.length === 0) return [file];
    return files.some((f) => f.id === file.id) ? files : [file, ...files];
  }, [file, files]);

  const currentIndex = useMemo(() => {
    if (!file) return -1;
    const idx = galleryFiles.findIndex((f) => f.id === file.id);
    return idx >= 0 ? idx : 0;
  }, [file, galleryFiles]);

  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < galleryFiles.length - 1;

  const goToIndex = useCallback(
    (idx: number) => {
      if (!onSelectFile || idx < 0 || idx >= galleryFiles.length) return;
      onSelectFile(galleryFiles[idx]);
    },
    [galleryFiles, onSelectFile]
  );

  const goPrev = useCallback(() => {
    if (hasPrev) goToIndex(currentIndex - 1);
  }, [hasPrev, currentIndex, goToIndex]);

  const goNext = useCallback(() => {
    if (hasNext) goToIndex(currentIndex + 1);
  }, [hasNext, currentIndex, goToIndex]);

  useEffect(() => {
    setZoomPct(100);
    setPan({ x: 0, y: 0 });
    setMoreOpen(false);
  }, [file?.id]);

  useEffect(() => {
    if (!file) {
      setSlideshowPlaying(false);
      setInfoOpen(false);
      setMoreOpen(false);
    }
  }, [file]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    if (moreOpen) {
      document.addEventListener('mousedown', onDocClick);
      return () => document.removeEventListener('mousedown', onDocClick);
    }
  }, [moreOpen]);

  useEffect(() => {
    if (!file) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        } else {
          onClose();
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setZoomPct((z) => Math.min(300, z + 25));
      } else if (e.key === '-') {
        e.preventDefault();
        setZoomPct((z) => {
          const next = Math.max(100, z - 25);
          if (next === 100) setPan({ x: 0, y: 0 });
          return next;
        });
      } else if (e.key === '0') {
        e.preventDefault();
        setZoomPct(100);
        setPan({ x: 0, y: 0 });
      } else if (e.key === ' ' && file.category === 'image' && galleryFiles.length > 1) {
        e.preventDefault();
        setSlideshowPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [file, galleryFiles.length, goNext, goPrev, onClose]);

  useEffect(() => {
    if (!slideshowPlaying || galleryFiles.length <= 1) return;
    const timer = window.setInterval(() => {
      if (currentIndex < galleryFiles.length - 1) {
        goToIndex(currentIndex + 1);
      } else {
        goToIndex(0);
      }
    }, 3500);
    return () => window.clearInterval(timer);
  }, [slideshowPlaying, currentIndex, galleryFiles.length, goToIndex]);

  const isImageFile = Boolean(file && file.category === 'image');
  const imageState = useResolvedImageUrl(file, {
    enabled: isImageFile,
    variant: 'full',
    lazy: false,
  });

  useEffect(() => {
    if (!file || file.category === 'image') {
      setUrl(null);
      setTextPreview(null);
      setError(null);
      return;
    }
    let active = true;
    let blobUrl: string | null = null;
    setUrl(null);
    setTextPreview(null);
    setError(null);

    cloudClient
      .getFileObjectUrl(file)
      .then(async (u) => {
        if (!active) {
          if (u.startsWith('blob:')) URL.revokeObjectURL(u);
          return;
        }
        if (u.startsWith('blob:')) blobUrl = u;
        setUrl(u);
        if (
          file.category === 'document' &&
          (file.mimeType.startsWith('text/') ||
            /\.(txt|md|json|csv)$/i.test(file.name))
        ) {
          try {
            const resp = await fetch(u);
            const txt = await resp.text();
            if (active) setTextPreview(txt.slice(0, 12000));
          } catch {
            // ignore
          }
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load preview');
      });

    return () => {
      active = false;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [file]);

  if (!file) return null;

  const displayName = getDisplayFileName(file);
  const imageReady = isImageFile && Boolean(imageState.url) && !imageState.imgFailed;
  const zoomScale = zoomPct / 100;
  const sliderProgress = ((zoomPct - 100) / 200) * 100;

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && containerRef.current) {
        await containerRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // ignore fullscreen restrictions
    }
  };

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-50 bg-[#000000] flex flex-col select-none"
    >
      {/* Top Bar matching reference screenshot */}
      <div className="relative h-[62px] px-4 md:px-5 bg-[#0F0F0F]/95 flex items-center justify-between gap-4 shrink-0 z-20">
        {/* Top-Left Action Icons */}
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onDownload(file)}
            title="Download"
            aria-label="Download file"
            className="p-2 rounded-full text-[#E5E5E5] hover:text-white hover:bg-white/10 transition-colors"
          >
            <CircleArrowDown size={20} strokeWidth={1.75} />
          </button>

          <button
            type="button"
            onClick={() => setInfoOpen((v) => !v)}
            title="File details"
            aria-label="Toggle file details"
            className={`p-2 rounded-full transition-colors ${
              infoOpen
                ? 'text-white bg-white/15'
                : 'text-[#E5E5E5] hover:text-white hover:bg-white/10'
            }`}
          >
            <Info size={19} strokeWidth={1.75} />
          </button>

          {onShareFile && (
            <button
              type="button"
              onClick={() => onShareFile(file)}
              title="Get share link"
              aria-label="Get share link"
              className="p-2 rounded-full text-[#E5E5E5] hover:text-white hover:bg-white/10 transition-colors"
            >
              <Link2 size={19} strokeWidth={1.75} />
            </button>
          )}

          <div className="relative" ref={moreRef}>
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              title="More options"
              aria-label="More options"
              className={`p-2 rounded-full transition-colors ${
                moreOpen
                  ? 'text-white bg-white/15'
                  : 'text-[#E5E5E5] hover:text-white hover:bg-white/10'
              }`}
            >
              <MoreHorizontal size={19} strokeWidth={1.75} />
            </button>

            {moreOpen && (
              <div className="absolute left-0 mt-1.5 w-52 bg-[#1E1E1E] border border-[#323232] rounded-[6px] shadow-2xl py-1.5 z-50 text-[13px]">
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onDownload(file);
                  }}
                  className="w-full px-3.5 py-2 text-left text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                >
                  <Download size={14} />
                  <span>Download</span>
                </button>
                {onToggleFavorite && (
                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      onToggleFavorite(file);
                    }}
                    className="w-full px-3.5 py-2 text-left text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                  >
                    <Heart
                      size={14}
                      className={file.isFavorite ? 'fill-white text-white' : ''}
                    />
                    <span>{file.isFavorite ? 'Remove from favourites' : 'Add to favourites'}</span>
                  </button>
                )}
                {onAddToCollection && (file.category === 'image' || file.category === 'video' || file.category === 'audio') && (
                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      onAddToCollection(file);
                    }}
                    className="w-full px-3.5 py-2 text-left text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                  >
                    <ImagePlus size={14} />
                    <span>{file.category === 'image' ? 'Add to album' : 'Add to playlist'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    setInfoOpen((v) => !v);
                  }}
                  className="w-full px-3.5 py-2 text-left text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                >
                  <Info size={14} />
                  <span>{infoOpen ? 'Hide info' : 'File info'}</span>
                </button>
                {onTrashFile && (
                  <>
                    <div className="my-1 border-t border-[#2D2D2D]" />
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        onTrashFile(file);
                        onClose();
                      }}
                      className="w-full px-3.5 py-2 text-left text-[#F87171] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                    >
                      <Trash2 size={14} />
                      <span>Move to Rubbish bin</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Center Filename + File Counter Pill */}
        <div className="absolute left-1/2 -translate-x-1/2 flex flex-col items-center justify-center max-w-[44vw] sm:max-w-[52vw] pointer-events-none">
          <p className="text-[13.5px] sm:text-[14.5px] font-semibold text-white truncate w-full text-center leading-tight">
            {displayName}
          </p>
          <span className="mt-0.5 px-3 py-0.5 rounded-full bg-[#242424] text-[#D4D4D4] text-[11px] sm:text-[11.5px] font-medium tabular-nums">
            File {Math.max(1, currentIndex + 1)} of {Math.max(1, galleryFiles.length)}
          </span>
        </div>

        {/* Top-Right Close Button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close preview"
          className="p-2 rounded-full text-[#E5E5E5] hover:text-white hover:bg-white/10 transition-colors shrink-0"
        >
          <X size={20} strokeWidth={1.75} />
        </button>
      </div>

      {/* Main Media Stage + Left/Right Navigation Arrows */}
      <div className="flex-1 relative bg-[#000000] flex items-center justify-center overflow-hidden min-h-0">
        {galleryFiles.length > 1 && (
          <button
            type="button"
            onClick={goPrev}
            disabled={!hasPrev}
            aria-label="Previous file"
            className={`absolute left-1.5 sm:left-3 md:left-5 z-20 p-2 sm:p-2.5 rounded-full transition-colors ${
              hasPrev
                ? 'text-[#E5E5E5] hover:text-white hover:bg-white/10'
                : 'text-[#555555] cursor-not-allowed'
            }`}
          >
            <ArrowLeft size={20} strokeWidth={1.8} />
          </button>
        )}

        <div
          className={`w-full h-full flex items-center justify-center px-3 sm:px-14 py-2 overflow-hidden ${
            isImageFile && zoomScale > 1
              ? dragging
                ? 'cursor-grabbing'
                : 'cursor-grab'
              : ''
          }`}
          onMouseDown={(e) => {
            if (!isImageFile || zoomScale <= 1) return;
            dragOriginRef.current = {
              x: e.clientX,
              y: e.clientY,
              panX: pan.x,
              panY: pan.y,
            };
            setDragging(true);
          }}
          onMouseMove={(e) => {
            if (!dragging || !dragOriginRef.current) return;
            setPan({
              x: dragOriginRef.current.panX + (e.clientX - dragOriginRef.current.x),
              y: dragOriginRef.current.panY + (e.clientY - dragOriginRef.current.y),
            });
          }}
          onMouseUp={() => {
            setDragging(false);
            dragOriginRef.current = null;
          }}
          onMouseLeave={() => {
            setDragging(false);
            dragOriginRef.current = null;
          }}
          onWheel={(e) => {
            if (!isImageFile) return;
            if (e.ctrlKey || zoomScale > 1) {
              e.preventDefault();
              const delta = e.deltaY < 0 ? 15 : -15;
              setZoomPct((z) => {
                const next = Math.min(300, Math.max(100, z + delta));
                if (next === 100) setPan({ x: 0, y: 0 });
                return next;
              });
            }
          }}
        >
          {isImageFile ? (
            imageState.loading || (!imageState.url && !imageState.error && !imageState.imgFailed) ? (
              <p className="text-[14px] text-[#A3A3A3]">
                {isHeicLikeFile(file) ? 'Converting HEIC image...' : 'Loading preview...'}
              </p>
            ) : imageReady && imageState.url ? (
              <img
                src={imageState.url}
                alt={displayName}
                draggable={false}
                referrerPolicy="no-referrer"
                onError={imageState.onImgError}
                onDoubleClick={() => {
                  if (zoomPct > 100) {
                    setZoomPct(100);
                    setPan({ x: 0, y: 0 });
                  } else {
                    setZoomPct(200);
                  }
                }}
                style={{
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoomScale})`,
                }}
                className={`max-w-full max-h-full object-contain ${
                  dragging ? '' : 'transition-transform duration-150 ease-out'
                }`}
              />
            ) : (
              <div className="bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-8 text-center max-w-sm">
                <div className="flex justify-center mb-3">
                  <FileTypeIcon category={file.category} name={displayName} size={42} />
                </div>
                <p className="text-[14px] font-semibold text-white mb-1 break-all">{displayName}</p>
                <p className="text-[13px] text-[#9A9A9A] mb-5">
                  {isHeicLikeFile(file)
                    ? 'Unable to convert this HEIC image for inline preview. Download the file to view it.'
                    : imageState.error || 'Inline preview is not available for this image.'}
                </p>
                <button
                  type="button"
                  onClick={() => onDownload(file)}
                  className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13.5px] font-semibold inline-flex items-center gap-2"
                >
                  <Download size={15} />
                  <span>Download file</span>
                </button>
              </div>
            )
          ) : error ? (
            <p className="text-[14px] text-[#FCA5A5]">{error}</p>
          ) : !url ? (
            <p className="text-[14px] text-[#A3A3A3]">Loading preview...</p>
          ) : file.category === 'video' ? (
            <video src={url} controls autoPlay className="max-w-full max-h-full rounded-[4px]" />
          ) : file.category === 'audio' ? (
            <div className="w-full max-w-md bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-6 text-center space-y-4">
              <FileTypeIcon category="audio" name={displayName} size={40} />
              <p className="text-[14px] font-semibold text-white truncate">{displayName}</p>
              <audio src={url} controls autoPlay className="w-full" />
            </div>
          ) : file.category === 'pdf' ? (
            <iframe
              src={url}
              title={displayName}
              className="w-full h-full max-w-5xl bg-white rounded-[4px]"
            />
          ) : textPreview !== null ? (
            <pre className="w-full max-w-4xl max-h-full overflow-auto bg-[#1A1A1A] border border-[#2C2C2C] rounded-[6px] p-5 text-[13px] font-mono text-[#E5E5E5] whitespace-pre-wrap select-text">
              {textPreview}
            </pre>
          ) : (
            <div className="bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-8 text-center max-w-sm">
              <div className="flex justify-center mb-3">
                <FileTypeIcon category={file.category} name={displayName} size={42} />
              </div>
              <p className="text-[14px] font-semibold text-white mb-1 break-all">{displayName}</p>
              <p className="text-[13px] text-[#9A9A9A] mb-5">
                Inline preview is not available for this file type.
              </p>
              <button
                type="button"
                onClick={() => onDownload(file)}
                className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13.5px] font-semibold inline-flex items-center gap-2"
              >
                <Download size={15} />
                <span>Download file</span>
              </button>
            </div>
          )}
        </div>

        {galleryFiles.length > 1 && (
          <button
            type="button"
            onClick={goNext}
            disabled={!hasNext}
            aria-label="Next file"
            className={`absolute right-1.5 sm:right-3 md:right-5 z-20 p-2 sm:p-2.5 rounded-full transition-colors ${
              hasNext
                ? 'text-[#E5E5E5] hover:text-white hover:bg-white/10'
                : 'text-[#555555] cursor-not-allowed'
            }`}
          >
            <ArrowRight size={20} strokeWidth={1.8} />
          </button>
        )}

        {/* Optional File Details Side Drawer */}
        {infoOpen && (
          <aside className="absolute right-0 top-0 bottom-0 w-[min(100vw,288px)] bg-[#161616]/95 border-l border-[#2B2B2B] p-5 z-30 overflow-y-auto backdrop-blur-sm">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-[14px] font-bold text-white">File details</h3>
              <button
                type="button"
                onClick={() => setInfoOpen(false)}
                className="p-1 text-[#8E8E8E] hover:text-white"
                aria-label="Close details"
              >
                <X size={16} />
              </button>
            </div>
            <p className="text-[13.5px] font-semibold text-white break-all mb-4">{displayName}</p>
            <dl className="space-y-3 text-[12.5px]">
              <div className="flex justify-between gap-3">
                <dt className="text-[#8E8E8E]">Type</dt>
                <dd className="text-[#E5E5E5]">{formatCategoryLabel(file.category)}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[#8E8E8E]">MIME</dt>
                <dd className="text-[#E5E5E5] truncate max-w-[140px]">{file.mimeType || '—'}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[#8E8E8E]">Size</dt>
                <dd className="text-[#E5E5E5] tabular-nums">{formatBytes(file.sizeBytes)}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[#8E8E8E]">Date added</dt>
                <dd className="text-[#E5E5E5] tabular-nums">{formatDateTime(file.createdAt)}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[#8E8E8E]">Last modified</dt>
                <dd className="text-[#E5E5E5] tabular-nums">{formatDateTime(file.updatedAt)}</dd>
              </div>
            </dl>
          </aside>
        )}
      </div>

      {/* Bottom Controls Bar matching reference screenshot */}
      <div className="h-[56px] px-4 md:px-5 bg-[#0F0F0F]/95 flex items-center justify-between shrink-0 z-20">
        {/* Bottom-Left Slideshow Play/Pause */}
        <button
          type="button"
          onClick={() => {
            if (galleryFiles.length > 1) setSlideshowPlaying((p) => !p);
          }}
          disabled={galleryFiles.length <= 1}
          title={
            galleryFiles.length <= 1
              ? 'Slideshow unavailable for single file'
              : slideshowPlaying
                ? 'Pause slideshow'
                : 'Start slideshow'
          }
          aria-label={slideshowPlaying ? 'Pause slideshow' : 'Start slideshow'}
          className={`p-2 rounded-full transition-colors ${
            galleryFiles.length <= 1
              ? 'text-[#666666] cursor-default'
              : slideshowPlaying
                ? 'text-white bg-white/15'
                : 'text-[#E5E5E5] hover:text-white hover:bg-white/10'
          }`}
        >
          {slideshowPlaying ? <Pause size={18} /> : <Play size={18} />}
        </button>

        {/* Bottom-Center Zoom Slider for Images */}
        {isImageFile ? (
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() =>
                setZoomPct((z) => {
                  const next = Math.max(100, z - 25);
                  if (next === 100) setPan({ x: 0, y: 0 });
                  return next;
                })
              }
              title="Zoom out"
              aria-label="Zoom out"
              className="text-[#CCCCCC] hover:text-white transition-colors p-1"
            >
              <ImageIcon size={14} strokeWidth={1.8} />
            </button>

            <input
              type="range"
              min={100}
              max={300}
              step={5}
              value={zoomPct}
              aria-label="Zoom level"
              onChange={(e) => {
                const next = Number(e.target.value);
                setZoomPct(next);
                if (next === 100) setPan({ x: 0, y: 0 });
              }}
              style={{
                background: `linear-gradient(to right, #ffffff ${sliderProgress}%, #4a4a4a ${sliderProgress}%)`,
              }}
              className="w-32 sm:w-44 h-[3px] rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow [&::-moz-range-thumb]:w-3.5 [&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:border-0"
            />

            <button
              type="button"
              onClick={() => setZoomPct((z) => Math.min(300, z + 25))}
              title="Zoom in"
              aria-label="Zoom in"
              className="text-[#CCCCCC] hover:text-white transition-colors p-1"
            >
              <ImageIcon size={19} strokeWidth={1.8} />
            </button>
          </div>
        ) : (
          <div />
        )}

        {/* Bottom-Right Fullscreen Toggle */}
        <button
          type="button"
          onClick={toggleFullscreen}
          title={isFullscreen ? 'Exit full screen' : 'Full screen'}
          aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
          className="p-2 rounded-full text-[#E5E5E5] hover:text-white hover:bg-white/10 transition-colors"
        >
          {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
        </button>
      </div>
    </div>
  );
}

export function CollectionPickerModal({
  target,
  albums,
  playlists,
  onClose,
  onSelectAlbum,
  onSelectPlaylist,
  onSelectAlbumMany,
  onSelectPlaylistMany,
}: {
  target: { kind: 'album' | 'playlist'; file?: CloudFile; files?: CloudFile[] } | null;
  albums: Album[];
  playlists: Playlist[];
  onClose: () => void;
  onSelectAlbum: (albumId: string, fileId: string) => Promise<void>;
  onSelectPlaylist: (playlistId: string, fileId: string) => Promise<void>;
  onSelectAlbumMany?: (albumId: string, fileIds: string[]) => Promise<void>;
  onSelectPlaylistMany?: (playlistId: string, fileIds: string[]) => Promise<void>;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  if (!target) return null;

  const targetFiles = target.files && target.files.length > 0 ? target.files : target.file ? [target.file] : [];
  if (targetFiles.length === 0) return null;

  const items = target.kind === 'album' ? albums : playlists;
  const labelText =
    targetFiles.length === 1
      ? getDisplayFileName(targetFiles[0])
      : `${targetFiles.length} selected items`;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[15px] font-bold text-white">
            {target.kind === 'album'
              ? targetFiles.length === 1
                ? 'Add photo to album'
                : `Add ${targetFiles.length} items to album`
              : targetFiles.length === 1
                ? 'Add media to playlist'
                : `Add ${targetFiles.length} items to playlist`}
          </h2>
          <button type="button" onClick={onClose} className="text-[#8E8E8E] hover:text-white">
            <X size={18} />
          </button>
        </div>
        <p className="text-[12.5px] text-[#9A9A9A] truncate mb-4">{labelText}</p>

        {items.length === 0 ? (
          <p className="text-[13px] text-[#8E8E8E] py-4 text-center">
            No {target.kind === 'album' ? 'albums' : 'playlists'} created yet. Create one in the{' '}
            {target.kind === 'album' ? 'Albums' : 'Playlists'} tab first.
          </p>
        ) : (
          <div className="space-y-1.5 max-h-64 overflow-y-auto">
            {items.map((col) => {
              const missingIds = targetFiles
                .map((f) => f.id)
                .filter((id) => !col.itemIds.includes(id));
              const allAdded = missingIds.length === 0;
              const isBusy = busyId === col.id;
              return (
                <button
                  key={col.id}
                  type="button"
                  disabled={allAdded || busyId !== null}
                  onClick={async () => {
                    setBusyId(col.id);
                    try {
                      if (target.kind === 'album') {
                        if (onSelectAlbumMany) {
                          await onSelectAlbumMany(col.id, missingIds);
                        } else {
                          for (const fileId of missingIds) {
                            await onSelectAlbum(col.id, fileId);
                          }
                        }
                      } else {
                        if (onSelectPlaylistMany) {
                          await onSelectPlaylistMany(col.id, missingIds);
                        } else {
                          for (const fileId of missingIds) {
                            await onSelectPlaylist(col.id, fileId);
                          }
                        }
                      }
                      onClose();
                    } finally {
                      setBusyId(null);
                    }
                  }}
                  className="w-full px-3.5 py-2.5 rounded-[4px] bg-[#141414] hover:bg-[#262626] disabled:opacity-50 flex items-center justify-between text-left"
                >
                  <span className="text-[13.5px] text-white truncate">{col.name}</span>
                  <span className="text-[12px] text-[#9A9A9A] shrink-0 ml-2">
                    {isBusy
                      ? 'Adding...'
                      : allAdded
                        ? 'Added'
                        : `${col.itemIds.length} items`}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function UpgradeModal({
  open,
  profile,
  onClose,
  onSelectPlan,
}: {
  open: boolean;
  profile: UserProfile;
  onClose: () => void;
  onSelectPlan: (planName: 'Free' | 'Pro' | 'Business') => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  if (!open) return null;

  const plans: Array<{ name: 'Free' | 'Pro' | 'Business'; quota: string; detail: string }> = [
    { name: 'Free', quota: '20 GB', detail: 'Personal cloud drive, albums, playlists & sharing' },
    { name: 'Pro', quota: '200 GB', detail: 'Expanded storage for HD photo & video libraries' },
    { name: 'Business', quota: '2 TB', detail: 'Maximum capacity for large archives & team links' },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-lg max-h-[90dvh] overflow-y-auto bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[15px] font-bold text-white">Kadam Cloud Storage Plans</h2>
          <button type="button" onClick={onClose} className="text-[#8E8E8E] hover:text-white">
            <X size={18} />
          </button>
        </div>
        <div className="space-y-3">
          {plans.map((plan) => {
            const active = profile.planName === plan.name;
            return (
              <div
                key={plan.name}
                className={`p-4 rounded-[6px] border flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 ${
                  active ? 'bg-[#262626] border-white' : 'bg-[#141414] border-[#2E2E2E]'
                }`}
              >
                <div>
                  <p className="text-[14px] font-bold text-white">
                    {plan.name} · {plan.quota}
                  </p>
                  <p className="text-[12.5px] text-[#9A9A9A] mt-0.5">{plan.detail}</p>
                </div>
                <button
                  type="button"
                  disabled={active || busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onSelectPlan(plan.name);
                      onClose();
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className={`h-[34px] px-4 rounded-[4px] text-[13px] font-semibold shrink-0 ${
                    active
                      ? 'bg-[#333333] text-[#9A9A9A]'
                      : 'bg-white hover:bg-[#E5E5E5] text-[#141414]'
                  }`}
                >
                  {active ? 'Current' : 'Select'}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function FolderDestinationModal({
  open,
  mode,
  itemCount,
  folders,
  disabledFolderIds,
  currentFolderId,
  onClose,
  onSubmit,
}: {
  open: boolean;
  mode: 'move' | 'copy';
  itemCount: number;
  folders: CloudFolder[];
  disabledFolderIds?: Set<string>;
  currentFolderId: string | null;
  onClose: () => void;
  onSubmit: (targetFolderId: string | null) => Promise<void>;
}) {
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(currentFolderId);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setSelectedFolderId(currentFolderId);
      setBusy(false);
    }
  }, [open, currentFolderId]);

  const orderedFolders = useMemo(() => {
    const folderMap = buildFolderMap(folders);
    const active = folders.filter((f) => !isFolderTrashed(f, folderMap));
    const byParent = new Map<string | null, CloudFolder[]>();
    for (const f of active) {
      const key = f.parentId && folderMap.has(f.parentId) ? f.parentId : null;
      const list = byParent.get(key) || [];
      list.push(f);
      byParent.set(key, list);
    }
    for (const list of byParent.values()) {
      list.sort((a, b) => a.name.localeCompare(b.name));
    }

    const flat: Array<{ folder: CloudFolder; depth: number }> = [];
    const visited = new Set<string>();
    const walk = (parentId: string | null, depth: number) => {
      for (const f of byParent.get(parentId) || []) {
        if (visited.has(f.id)) continue;
        visited.add(f.id);
        flat.push({ folder: f, depth });
        walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return flat;
  }, [folders]);

  if (!open) return null;

  const isSelectedDisabled = Boolean(selectedFolderId && disabledFolderIds?.has(selectedFolderId));
  const isSameMoveLocation = mode === 'move' && selectedFolderId === currentFolderId;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[15px] font-bold text-white">
            {mode === 'move' ? 'Move' : 'Copy'} {itemCount} {itemCount === 1 ? 'item' : 'items'}
          </h2>
          <button type="button" onClick={onClose} className="text-[#8E8E8E] hover:text-white">
            <X size={18} />
          </button>
        </div>
        <p className="text-[12.5px] text-[#9A9A9A] mb-3">
          Choose a destination folder in your Cloud drive.
        </p>

        <div className="max-h-64 overflow-y-auto border border-[#2C2C2C] rounded-[6px] bg-[#141414] divide-y divide-[#1E1E1E] mb-4">
          <button
            type="button"
            onClick={() => setSelectedFolderId(null)}
            className={`w-full px-3 py-2.5 flex items-center gap-2.5 text-left text-[13px] transition-colors ${
              selectedFolderId === null
                ? 'bg-[#2A2A2A] text-white font-semibold'
                : 'text-[#D4D4D4] hover:bg-[#1E1E1E]'
            }`}
          >
            <HardDrive size={15} className="text-[#A3A3A3] shrink-0" />
            <span className="truncate flex-1">Cloud drive</span>
            {selectedFolderId === null && <Check size={14} className="text-white shrink-0" />}
          </button>

          {orderedFolders.map(({ folder, depth }) => {
            const disabled = Boolean(disabledFolderIds?.has(folder.id));
            const selected = selectedFolderId === folder.id;
            return (
              <button
                key={folder.id}
                type="button"
                disabled={disabled}
                onClick={() => setSelectedFolderId(folder.id)}
                style={{ paddingLeft: `${12 + (depth + 1) * 16}px` }}
                className={`w-full pr-3 py-2 flex items-center gap-2.5 text-left text-[13px] transition-colors ${
                  disabled
                    ? 'text-[#555555] cursor-not-allowed'
                    : selected
                      ? 'bg-[#2A2A2A] text-white font-semibold'
                      : 'text-[#D4D4D4] hover:bg-[#1E1E1E]'
                }`}
              >
                <Folder size={15} className="text-[#F5B014] shrink-0" />
                <span className="truncate flex-1">{folder.name}</span>
                {selected && <Check size={14} className="text-white shrink-0" />}
              </button>
            );
          })}
        </div>

        <div className="flex justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || isSelectedDisabled || isSameMoveLocation}
            onClick={async () => {
              setBusy(true);
              try {
                await onSubmit(selectedFolderId);
                onClose();
              } finally {
                setBusy(false);
              }
            }}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[13px] font-semibold"
          >
            {busy
              ? mode === 'move'
                ? 'Moving...'
                : 'Copying...'
              : mode === 'move'
                ? 'Move here'
                : 'Copy here'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function SharePickerModal({
  open,
  folders,
  files,
  onClose,
  onShareFolder,
  onShareFile,
}: {
  open: boolean;
  folders: CloudFolder[];
  files: CloudFile[];
  onClose: () => void;
  onShareFolder: (folder: CloudFolder) => Promise<void>;
  onShareFile: (file: CloudFile) => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setBusyId(null);
    }
  }, [open]);

  const { activeFolders, activeFiles } = useMemo(() => {
    const folderMap = buildFolderMap(folders);
    const q = query.trim().toLowerCase();
    return {
      activeFolders: folders
        .filter((f) => !isFolderTrashed(f, folderMap))
        .filter((f) => (!q ? true : f.name.toLowerCase().includes(q))),
      activeFiles: files
        .filter((f) => !isFileEffectivelyTrashed(f, folderMap))
        .filter((f) => (!q ? true : getDisplayFileName(f).toLowerCase().includes(q))),
    };
  }, [folders, files, query]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-lg max-h-[90dvh] flex flex-col bg-[#1E1E1E] border border-[#323232] rounded-[8px] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#2C2C2C] flex items-center justify-between shrink-0">
          <h2 className="text-[15px] font-bold text-white">Create new share link</h2>
          <button type="button" onClick={onClose} className="text-[#8E8E8E] hover:text-white">
            <X size={18} />
          </button>
        </div>

        <div className="p-4 border-b border-[#262626] shrink-0">
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search Cloud drive files or folders..."
            className="w-full h-[36px] px-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13px] text-white outline-none"
          />
        </div>

        <div className="flex-1 max-h-80 overflow-y-auto divide-y divide-[#252525] p-2">
          {activeFolders.length === 0 && activeFiles.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-[#8E8E8E]">
              No matching files or folders found in Cloud drive.
            </p>
          ) : (
            <>
              {activeFolders.map((folder) => (
                <div
                  key={`folder-${folder.id}`}
                  className="flex items-center justify-between px-3 py-2.5 hover:bg-[#252525] rounded"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FolderGraphic variant={folder.iconVariant} size={18} />
                    <span className="text-[13px] text-white truncate">{folder.name}</span>
                  </div>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={async () => {
                      setBusyId(folder.id);
                      try {
                        await onShareFolder(folder);
                        onClose();
                      } finally {
                        setBusyId(null);
                      }
                    }}
                    className="h-[30px] px-3 rounded-[4px] bg-white hover:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[12px] font-semibold inline-flex items-center gap-1.5 shrink-0"
                  >
                    <Link2 size={13} />
                    <span>{busyId === folder.id ? 'Creating...' : 'Create link'}</span>
                  </button>
                </div>
              ))}
              {activeFiles.map((file) => {
                const displayName = getDisplayFileName(file);
                return (
                  <div
                    key={`file-${file.id}`}
                    className="flex items-center justify-between px-3 py-2.5 hover:bg-[#252525] rounded"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileTypeIcon category={file.category} name={displayName} size={18} />
                      <div className="min-w-0">
                        <p className="text-[13px] text-white truncate">{displayName}</p>
                        <p className="text-[11px] text-[#8E8E8E] tabular-nums">
                          {formatBytes(file.sizeBytes)}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={async () => {
                        setBusyId(file.id);
                        try {
                          await onShareFile(file);
                          onClose();
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="h-[30px] px-3 rounded-[4px] bg-white hover:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[12px] font-semibold inline-flex items-center gap-1.5 shrink-0"
                    >
                      <Link2 size={13} />
                      <span>{busyId === file.id ? 'Creating...' : 'Create link'}</span>
                    </button>
                  </div>
                );
              })}
            </>
          )}
        </div>
      </div>
    </div>
  );
}


