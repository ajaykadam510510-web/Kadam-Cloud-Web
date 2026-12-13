import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronsUpDown,
  CircleArrowDown,
  Film,
  FolderOpen,
  FolderPlus,
  Heart,
  Image as ImageIcon,
  Info,
  Link2,
  Minus,
  MoreHorizontal,
  MoreVertical,
  Play,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { CloudFile, CloudFolder, ViewMode } from '../types/cloud';
import { MobileBottomSheet } from './MobileBottomSheet';
import { formatBytes, formatCategoryLabel, formatDateTime } from '../lib/format';
import { cloudClient } from '../lib/cloudClient';
import {
  buildFolderMap,
  collectDescendantFolderIds,
  getDisplayFileName,
  isFileEffectivelyTrashed,
  isFolderTrashed,
} from '../lib/trashUtils';
import { FileTypeIcon } from './FileIcon';
import { isHeicLikeFile, useResolvedImageUrl } from '../lib/heicPreview';
import {
  ensureExifMetadataForFile,
  formatExposureTime,
  getCachedExifMetadata,
  isExifCandidateNameOrMime,
  resolvePhotoCaptureDate,
  subscribeExifCache,
} from '../lib/exifMetadata';

type TimelineGranularity = 'years' | 'months' | 'all';
type MediaTypeFilter = 'all' | 'image' | 'video';
type MediaSortKey = 'date_taken' | 'date_updated' | 'name' | 'size';

const PREFS_STORAGE_KEY = 'kadam_media_timeline_prefs_v1';

interface MediaViewProps {
  kind?: 'all' | 'photos' | 'videos';
  files: CloudFile[];
  folders?: CloudFolder[];
  searchQuery: string;
  viewMode: ViewMode;
  onChangeViewMode: (mode: ViewMode) => void;
  onUploadFiles: (files: File[]) => void;
  onPreviewFile: (file: CloudFile, contextFiles?: CloudFile[]) => void;
  onDownloadFile: (file: CloudFile) => void;
  onShareFile: (file: CloudFile) => void;
  onToggleFavorite: (file: CloudFile) => void;
  onTrashFile: (file: CloudFile) => void;
  onBulkTrash?: (files: CloudFile[]) => Promise<void>;
  onBulkFavorite?: (files: CloudFile[], isFavorite: boolean) => Promise<void>;
  onAddToCollection: (file: CloudFile) => void;
  onAddToCollectionMany?: (files: CloudFile[]) => void;
  onOpenFolderInDrive?: (folderId: string | null) => void;
}

function MediaThumbnail({ file }: { file: CloudFile }) {
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const { targetRef, url: imageUrl, imgFailed, onImgError } = useResolvedImageUrl(file, {
    enabled: file.category === 'image',
    variant: 'thumb',
    lazy: true,
  });

  useEffect(() => {
    let active = true;
    let blobUrl: string | null = null;
    setVideoUrl(null);

    if (file.category !== 'video') {
      return () => {
        active = false;
      };
    }

    cloudClient
      .getFileObjectUrl(file)
      .then((u) => {
        if (!active) {
          if (u.startsWith('blob:')) URL.revokeObjectURL(u);
          return;
        }
        if (u.startsWith('blob:')) blobUrl = u;
        setVideoUrl(u);
      })
      .catch(() => {});

    return () => {
      active = false;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [file]);

  if (file.category === 'image' && imageUrl && !imgFailed) {
    return (
      <div ref={targetRef} className="w-full h-full">
        <img
          src={imageUrl}
          alt={getDisplayFileName(file)}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={onImgError}
          className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
        />
      </div>
    );
  }

  if (file.category === 'video' && videoUrl) {
    return (
      <div className="relative w-full h-full bg-[#111111]">
        <video
          src={videoUrl}
          muted
          preload="metadata"
          className="w-full h-full object-cover opacity-85"
        />
        <div className="absolute inset-0 flex items-center justify-center bg-black/25 group-hover:bg-black/40 transition-colors">
          <span className="w-10 h-10 rounded-full bg-white/90 text-[#141414] flex items-center justify-center shadow-lg">
            <Play size={16} className="ml-0.5 fill-current" />
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={targetRef}
      className="w-full h-full flex flex-col items-center justify-center bg-[#181818] p-2 gap-1.5"
    >
      <FileTypeIcon category={file.category} name={getDisplayFileName(file)} size={28} />
      {isHeicLikeFile(file) && (
        <span className="px-1.5 py-0.5 rounded bg-[#262626] text-[10px] font-semibold text-[#BDBDBD] uppercase tracking-wider">
          HEIC
        </span>
      )}
    </div>
  );
}

function getGroupMeta(
  iso: string,
  granularity: TimelineGranularity
): { key: string; label: string; year: number; monthLabel: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return { key: 'unknown', label: 'Unknown date', year: 0, monthLabel: 'Unknown' };
  }
  const year = d.getFullYear();
  const monthName = d.toLocaleDateString('en-GB', { month: 'long' });
  const monthLabel = `${monthName} ${year}`;

  if (granularity === 'years') {
    return { key: String(year), label: String(year), year, monthLabel };
  }
  if (granularity === 'months') {
    const key = `${year}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    return { key, label: `${monthName} ${year}`, year, monthLabel };
  }
  const key = `${year}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const currentYear = new Date().getFullYear();
  const label = d.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(year !== currentYear ? { year: 'numeric' } : {}),
  });
  return { key, label, year, monthLabel };
}

export function MediaView({
  kind = 'all',
  files,
  folders = [],
  searchQuery,
  onUploadFiles,
  onPreviewFile,
  onDownloadFile,
  onShareFile,
  onToggleFavorite,
  onTrashFile,
  onBulkTrash,
  onBulkFavorite,
  onAddToCollection,
  onAddToCollectionMany,
  onOpenFolderInDrive,
}: MediaViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const sortMenuRef = useRef<HTMLDivElement>(null);
  const groupRefs = useRef<Record<string, HTMLElement | null>>({});
  const lastClickedIdRef = useRef<string | null>(null);

  const initialPrefs = useMemo(() => {
    try {
      const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
      if (raw) {
        return JSON.parse(raw) as {
          remember?: boolean;
          location?: string;
          typeFilter?: MediaTypeFilter;
          granularity?: TimelineGranularity;
          zoomLevel?: number;
        };
      }
    } catch {
      // ignore
    }
    return {};
  }, []);

  const [rememberPrefs, setRememberPrefs] = useState<boolean>(Boolean(initialPrefs.remember));
  const [locationFilter, setLocationFilter] = useState<string>(
    initialPrefs.remember && initialPrefs.location ? initialPrefs.location : 'all'
  );
  const [typeFilter, setTypeFilter] = useState<MediaTypeFilter>(
    kind === 'photos'
      ? 'image'
      : kind === 'videos'
        ? 'video'
        : initialPrefs.remember && initialPrefs.typeFilter
          ? initialPrefs.typeFilter
          : 'all'
  );
  const [granularity, setGranularity] = useState<TimelineGranularity>(
    initialPrefs.remember && initialPrefs.granularity ? initialPrefs.granularity : 'all'
  );
  const [sortKey, setSortKey] = useState<MediaSortKey>('date_taken');
  const [sortDesc, setSortDesc] = useState(true);
  const [zoomLevel, setZoomLevel] = useState<number>(
    initialPrefs.remember && typeof initialPrefs.zoomLevel === 'number'
      ? Math.min(5, Math.max(1, initialPrefs.zoomLevel))
      : 3
  );
  const [openMenu, setOpenMenu] = useState<'location' | 'type' | 'more' | 'sort' | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [infoOpen, setInfoOpen] = useState(false);
  const [hoveredScrubberKey, setHoveredScrubberKey] = useState<string | null>(null);
  const [mobileActionFile, setMobileActionFile] = useState<CloudFile | null>(null);
  const [exifVersion, setExifVersion] = useState(0);

  useEffect(() => subscribeExifCache(() => setExifVersion((v) => v + 1)), []);

  useEffect(() => {
    if (rememberPrefs) {
      try {
        window.localStorage.setItem(
          PREFS_STORAGE_KEY,
          JSON.stringify({
            remember: true,
            location: locationFilter,
            typeFilter,
            granularity,
            zoomLevel,
          })
        );
      } catch {
        // ignore
      }
    } else {
      try {
        window.localStorage.removeItem(PREFS_STORAGE_KEY);
      } catch {
        // ignore
      }
    }
  }, [rememberPrefs, locationFilter, typeFilter, granularity, zoomLevel]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      const inDropdown = dropdownRef.current?.contains(target);
      const inSort = sortMenuRef.current?.contains(target);
      if (!inDropdown && !inSort) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const folderMap = useMemo(() => buildFolderMap(folders), [folders]);

  const activeFolders = useMemo(
    () => folders.filter((f) => !isFolderTrashed(f, folderMap)),
    [folders, folderMap]
  );

  const locationOptions = useMemo(() => {
    const rootFolders = activeFolders
      .filter((f) => f.parentId === null)
      .sort((a, b) => {
        if (a.iconVariant === 'camera' && b.iconVariant !== 'camera') return -1;
        if (b.iconVariant === 'camera' && a.iconVariant !== 'camera') return 1;
        return a.name.localeCompare(b.name);
      });
    return rootFolders;
  }, [activeFolders]);

  useEffect(() => {
    let cancelled = false;
    const candidates = files
      .filter((f) => !isFileEffectivelyTrashed(f, folderMap))
      .filter((f) => f.category === 'image')
      .filter((f) => isExifCandidateNameOrMime(getDisplayFileName(f), f.mimeType))
      .filter((f) => !getCachedExifMetadata(f))
      .slice(0, 60);

    if (candidates.length === 0) return;

    let cursor = 0;
    const runWorker = async () => {
      while (!cancelled) {
        const idx = cursor;
        cursor += 1;
        if (idx >= candidates.length) break;
        await ensureExifMetadataForFile(candidates[idx], (f) => cloudClient.getFileObjectUrl(f));
      }
    };

    const workers = Array.from({ length: Math.min(3, candidates.length) }, () => runWorker());
    void Promise.all(workers);

    return () => {
      cancelled = true;
    };
  }, [files, folderMap]);

  const items = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const allowedFolderIds =
      locationFilter !== 'all' && locationFilter !== 'root'
        ? collectDescendantFolderIds([locationFilter], activeFolders)
        : null;

    return files
      .filter((f) => !isFileEffectivelyTrashed(f, folderMap))
      .filter((f) => f.category === 'image' || f.category === 'video')
      .filter((f) => (typeFilter === 'all' ? true : f.category === typeFilter))
      .filter((f) => {
        if (locationFilter === 'all') return true;
        if (locationFilter === 'root') return f.folderId === null;
        return Boolean(f.folderId && allowedFolderIds?.has(f.folderId));
      })
      .filter((f) => (!q ? true : getDisplayFileName(f).toLowerCase().includes(q)))
      .sort((a, b) => {
        let cmp = 0;
        if (sortKey === 'name') {
          cmp = getDisplayFileName(a).localeCompare(getDisplayFileName(b));
        } else if (sortKey === 'size') {
          cmp = a.sizeBytes - b.sizeBytes;
        } else if (sortKey === 'date_updated') {
          cmp = new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
        } else {
          const dateA = resolvePhotoCaptureDate(a).iso;
          const dateB = resolvePhotoCaptureDate(b).iso;
          cmp = new Date(dateA).getTime() - new Date(dateB).getTime();
        }
        return sortDesc ? -cmp : cmp;
      });
  }, [files, folderMap, activeFolders, locationFilter, typeFilter, searchQuery, sortKey, sortDesc, exifVersion]);

  useEffect(() => {
    const validIds = new Set(items.map((f) => f.id));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      }
      if (next.size === 0) setInfoOpen(false);
      return changed ? next : prev;
    });
  }, [items]);

  const groups = useMemo(() => {
    const map = new Map<
      string,
      { key: string; label: string; year: number; monthLabel: string; files: CloudFile[] }
    >();
    for (const file of items) {
      const iso =
        sortKey === 'date_updated' ? file.updatedAt : resolvePhotoCaptureDate(file).iso;
      const meta = getGroupMeta(iso, granularity);
      const existing = map.get(meta.key);
      if (existing) {
        existing.files.push(file);
      } else {
        map.set(meta.key, { ...meta, files: [file] });
      }
    }
    return Array.from(map.values());
  }, [items, granularity, sortKey, exifVersion]);

  const scrubberMarkers = useMemo(() => {
    const seenYears = new Set<number>();
    return groups.map((g) => {
      const showYear = g.year > 0 && !seenYears.has(g.year);
      if (showYear) seenYears.add(g.year);
      return {
        key: g.key,
        yearLabel: showYear ? String(g.year) : null,
        tooltip: `${g.monthLabel} · ${g.files.length} ${g.files.length === 1 ? 'item' : 'items'}`,
      };
    });
  }, [groups]);

  const selectedFiles = useMemo(
    () => items.filter((f) => selectedIds.has(f.id)),
    [items, selectedIds]
  );

  const selectedTotalBytes = useMemo(
    () => selectedFiles.reduce((s, f) => s + f.sizeBytes, 0),
    [selectedFiles]
  );

  const allSelectedFav =
    selectedFiles.length > 0 && selectedFiles.every((f) => f.isFavorite);

  const clearSelection = () => {
    setSelectedIds(new Set());
    setInfoOpen(false);
    setOpenMenu((m) => (m === 'more' ? null : m));
    lastClickedIdRef.current = null;
  };

  const toggleGroupSelect = (groupFiles: CloudFile[]) => {
    const allChecked = groupFiles.every((f) => selectedIds.has(f.id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const f of groupFiles) {
        if (allChecked) next.delete(f.id);
        else next.add(f.id);
      }
      if (next.size === 0) setInfoOpen(false);
      return next;
    });
  };

  const toggleItemSelect = (id: string, shiftKey = false) => {
    if (shiftKey && lastClickedIdRef.current) {
      const a = items.findIndex((f) => f.id === lastClickedIdRef.current);
      const b = items.findIndex((f) => f.id === id);
      if (a >= 0 && b >= 0) {
        const [start, end] = a < b ? [a, b] : [b, a];
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (let i = start; i <= end; i += 1) {
            next.add(items[i].id);
          }
          return next;
        });
        lastClickedIdRef.current = id;
        return;
      }
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      if (next.size === 0) setInfoOpen(false);
      return next;
    });
    lastClickedIdRef.current = id;
  };

  const handleBulkAddToAlbum = () => {
    if (selectedFiles.length === 0) return;
    if (selectedFiles.length === 1) {
      onAddToCollection(selectedFiles[0]);
      return;
    }
    if (onAddToCollectionMany) {
      onAddToCollectionMany(selectedFiles);
      return;
    }
    onAddToCollection(selectedFiles[0]);
  };

  const gridColsClass =
    zoomLevel === 1
      ? 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7'
      : zoomLevel === 2
        ? 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6'
        : zoomLevel === 3
          ? 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5'
          : zoomLevel === 4
            ? 'grid-cols-2 sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-4'
            : 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3';

  const locationLabel =
    locationFilter === 'all'
      ? 'All locations'
      : locationFilter === 'root'
        ? 'Cloud drive'
        : folderMap.get(locationFilter)?.name || 'All locations';

  const typeLabel =
    typeFilter === 'all' ? 'Type' : typeFilter === 'image' ? 'Images' : 'Videos';

  const sortLabel =
    sortKey === 'date_taken'
      ? 'Date taken'
      : sortKey === 'date_updated'
        ? 'Date modified'
        : sortKey === 'name'
          ? 'Name'
          : 'Size';

  const getFolderLocationLabel = (folderId: string | null) => {
    if (!folderId) return 'Cloud drive';
    const parts: string[] = [];
    let cur: string | null = folderId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const folder = folderMap.get(cur);
      if (!folder) break;
      parts.unshift(folder.name);
      cur = folder.parentId;
    }
    return parts.length > 0 ? `Cloud drive / ${parts.join(' / ')}` : 'Cloud drive';
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 px-3 sm:px-4 md:px-6 pt-3 pb-0 md:pb-6 relative">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,video/*"
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files || []);
          if (picked.length > 0) onUploadFiles(picked);
          e.target.value = '';
        }}
      />

      {/* Top Bar: Selection Action Bar (when items selected) OR Filter Pills + Right Years/Months/All Switch */}
      <div className="flex items-center justify-between gap-3 mb-3 flex-wrap min-h-[34px]" ref={dropdownRef}>
        {selectedIds.size > 0 ? (
          <div className="flex items-center gap-1 flex-wrap">
            <div className="h-[30px] pl-3.5 pr-2 rounded-full bg-[#7A1C21] text-white text-[13px] font-semibold inline-flex items-center gap-2 tabular-nums">
              <span>
                {selectedIds.size} selected · {formatBytes(selectedTotalBytes)}
              </span>
              <button
                type="button"
                onClick={clearSelection}
                aria-label="Clear selection"
                className="p-0.5 rounded-full hover:bg-black/25 transition-colors"
              >
                <X size={13} strokeWidth={2.3} />
              </button>
            </div>

            <span className="h-5 w-px bg-[#2E2E2E] mx-2 hidden sm:inline-block" />

            <button
              type="button"
              onClick={() => selectedFiles.forEach((f) => onDownloadFile(f))}
              title="Download selected"
              aria-label="Download selected"
              className="p-1.5 rounded text-[#D4D4D4] hover:bg-[#242424] hover:text-white transition-colors"
            >
              <CircleArrowDown size={18} strokeWidth={1.75} />
            </button>

            <button
              type="button"
              onClick={handleBulkAddToAlbum}
              title="Add to album"
              aria-label="Add to album"
              className="p-1.5 rounded text-[#D4D4D4] hover:bg-[#242424] hover:text-white transition-colors"
            >
              <FolderPlus size={18} strokeWidth={1.75} />
            </button>

            <button
              type="button"
              onClick={() => setInfoOpen((v) => !v)}
              title="Info"
              aria-label="Toggle selection info"
              className={`p-1.5 rounded transition-colors ${
                infoOpen
                  ? 'bg-[#2C2C2C] text-white'
                  : 'text-[#D4D4D4] hover:bg-[#242424] hover:text-white'
              }`}
            >
              <Info size={18} strokeWidth={1.75} />
            </button>

            <button
              type="button"
              onClick={async () => {
                if (onBulkTrash) {
                  await onBulkTrash(selectedFiles);
                } else {
                  for (const f of selectedFiles) onTrashFile(f);
                }
                clearSelection();
              }}
              title="Move to Rubbish bin"
              aria-label="Move to Rubbish bin"
              className="p-1.5 rounded text-[#D4D4D4] hover:bg-[#242424] hover:text-[#F87171] transition-colors"
            >
              <Trash2 size={18} strokeWidth={1.75} />
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'more' ? null : 'more'))}
                title="More actions"
                aria-label="More actions"
                className={`p-1.5 rounded transition-colors ${
                  openMenu === 'more'
                    ? 'bg-[#2C2C2C] text-white'
                    : 'text-[#D4D4D4] hover:bg-[#242424] hover:text-white'
                }`}
              >
                <MoreVertical size={18} strokeWidth={1.75} />
              </button>

              {openMenu === 'more' && (
                <div className="absolute left-0 mt-1.5 w-52 max-w-[calc(100vw-2rem)] bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-1.5 z-40 text-[13px]">
                  <button
                    type="button"
                    onClick={async () => {
                      setOpenMenu(null);
                      const next = !allSelectedFav;
                      if (onBulkFavorite) {
                        await onBulkFavorite(selectedFiles, next);
                      } else {
                        for (const f of selectedFiles) {
                          if (f.isFavorite !== next) onToggleFavorite(f);
                        }
                      }
                    }}
                    className="w-full px-3.5 py-2 text-left text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                  >
                    <Heart size={14} className={allSelectedFav ? 'fill-white text-white' : ''} />
                    <span>{allSelectedFav ? 'Remove from favourites' : 'Add to favourites'}</span>
                  </button>
                  {selectedFiles.length === 1 && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setOpenMenu(null);
                          onShareFile(selectedFiles[0]);
                        }}
                        className="w-full px-3.5 py-2 text-left text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                      >
                        <Link2 size={14} />
                        <span>Share link</span>
                      </button>
                      {onOpenFolderInDrive && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenu(null);
                            onOpenFolderInDrive(selectedFiles[0].folderId);
                          }}
                          className="w-full px-3.5 py-2 text-left text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                        >
                          <FolderOpen size={14} />
                          <span>Show in Cloud drive</span>
                        </button>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedIds(new Set(items.map((f) => f.id)));
                      setOpenMenu(null);
                    }}
                    className="w-full px-3.5 py-2 text-left text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                  >
                    <Check size={14} />
                    <span>Select all ({items.length})</span>
                  </button>
                  <div className="my-1 border-t border-[#2E2E2E]" />
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="w-full px-3.5 py-2 text-left text-[#A3A3A3] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                  >
                    <X size={14} />
                    <span>Clear selection</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 flex-wrap">
            {/* Location Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'location' ? null : 'location'))}
                className={`h-[30px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                  locationFilter !== 'all'
                    ? 'bg-[#3A3A3A] text-white'
                    : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
                }`}
              >
                <span>{locationLabel}</span>
                <ChevronDown size={14} className="text-[#A3A3A3]" />
              </button>

              {openMenu === 'location' && (
                <div className="absolute left-0 mt-1.5 w-60 max-w-[calc(100vw-2rem)] bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-2 z-40">
                  <p className="px-4 py-1.5 text-[12px] font-semibold text-white">Location</p>
                  <button
                    type="button"
                    onClick={() => {
                      setLocationFilter('all');
                      setOpenMenu(null);
                    }}
                    className={`w-full px-4 py-2 text-left text-[13px] hover:bg-[#2A2A2A] flex items-center justify-between ${
                      locationFilter === 'all' ? 'text-white font-semibold bg-[#252525]' : 'text-[#D4D4D4]'
                    }`}
                  >
                    <span>All locations</span>
                    {locationFilter === 'all' && <Check size={14} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setLocationFilter('root');
                      setOpenMenu(null);
                    }}
                    className={`w-full px-4 py-2 text-left text-[13px] hover:bg-[#2A2A2A] flex items-center justify-between ${
                      locationFilter === 'root' ? 'text-white font-semibold bg-[#252525]' : 'text-[#D4D4D4]'
                    }`}
                  >
                    <span>Cloud drive</span>
                    {locationFilter === 'root' && <Check size={14} />}
                  </button>
                  {locationOptions.map((folder) => (
                    <button
                      key={folder.id}
                      type="button"
                      onClick={() => {
                        setLocationFilter(folder.id);
                        setOpenMenu(null);
                      }}
                      className={`w-full px-4 py-2 text-left text-[13px] hover:bg-[#2A2A2A] flex items-center justify-between gap-2 ${
                        locationFilter === folder.id
                          ? 'text-white font-semibold bg-[#252525]'
                          : 'text-[#D4D4D4]'
                      }`}
                    >
                      <span className="truncate">{folder.name}</span>
                      {locationFilter === folder.id && <Check size={14} className="shrink-0" />}
                    </button>
                  ))}
                  <div className="my-1.5 border-t border-[#2E2E2E]" />
                  <button
                    type="button"
                    onClick={() => setRememberPrefs((v) => !v)}
                    className="w-full px-4 py-2 text-left text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center justify-between"
                  >
                    <span>Remember preferences</span>
                    <span
                      className={`w-4 h-4 rounded-[3px] border flex items-center justify-center ${
                        rememberPrefs ? 'bg-white border-white text-[#141414]' : 'border-[#737373]'
                      }`}
                    >
                      {rememberPrefs && <Check size={11} strokeWidth={3} />}
                    </span>
                  </button>
                </div>
              )}
            </div>

            {/* Type Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'type' ? null : 'type'))}
                className={`h-[30px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                  typeFilter !== 'all'
                    ? 'bg-[#3A3A3A] text-white'
                    : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
                }`}
              >
                <span>{typeLabel}</span>
                <ChevronDown size={14} className="text-[#A3A3A3]" />
              </button>

              {openMenu === 'type' && (
                <div className="absolute left-0 mt-1.5 w-48 max-w-[calc(100vw-2rem)] bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-2 z-40">
                  <p className="px-4 py-1.5 text-[12px] font-semibold text-white">Type</p>
                  <button
                    type="button"
                    onClick={() => {
                      setTypeFilter((prev) => (prev === 'image' ? 'all' : 'image'));
                      setOpenMenu(null);
                    }}
                    className={`w-full px-4 py-2 text-left text-[13px] hover:bg-[#2A2A2A] flex items-center justify-between ${
                      typeFilter === 'image' ? 'text-white font-semibold bg-[#252525]' : 'text-[#D4D4D4]'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <ImageIcon size={15} />
                      <span>Images</span>
                    </span>
                    {typeFilter === 'image' && <Check size={14} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTypeFilter((prev) => (prev === 'video' ? 'all' : 'video'));
                      setOpenMenu(null);
                    }}
                    className={`w-full px-4 py-2 text-left text-[13px] hover:bg-[#2A2A2A] flex items-center justify-between ${
                      typeFilter === 'video' ? 'text-white font-semibold bg-[#252525]' : 'text-[#D4D4D4]'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Film size={15} />
                      <span>Videos</span>
                    </span>
                    {typeFilter === 'video' && <Check size={14} />}
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="h-[30px] px-3 rounded-full bg-[#262626] hover:bg-[#323232] text-[#E5E5E5] text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Upload size={13} />
              <span>Upload</span>
            </button>
          </div>
        )}

        {/* Right Years / Months / All Segmented Switch */}
        <div className="inline-flex items-center rounded-full bg-[#222222] p-0.5 border border-[#2C2C2C] ml-auto">
          {(
            [
              ['years', 'Years'],
              ['months', 'Months'],
              ['all', 'All'],
            ] as const
          ).map(([id, label]) => {
            const active = granularity === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setGranularity(id)}
                className={`px-3.5 py-1 rounded-full text-[12.5px] transition-colors ${
                  active
                    ? 'bg-[#141414] text-white font-semibold shadow-sm'
                    : 'text-[#CFCFCF] hover:text-white'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Sub-toolbar: Date taken sort + Zoom - / + */}
      <div className="flex items-center justify-between gap-3 mb-3 min-h-[30px]">
        <div className="relative flex items-center gap-1" ref={sortMenuRef}>
          <button
            type="button"
            onClick={() => setSortDesc((v) => !v)}
            title={sortDesc ? 'Newest first (click to reverse)' : 'Oldest first (click to reverse)'}
            className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#A3A3A3] hover:text-white transition-colors"
          >
            {sortDesc ? <ArrowDown size={13} /> : <ArrowUp size={13} />}
            <span>{sortLabel}</span>
          </button>
          <button
            type="button"
            onClick={() => setOpenMenu((m) => (m === 'sort' ? null : 'sort'))}
            aria-label="Choose sort field"
            className="p-1 rounded text-[#8E8E8E] hover:text-white hover:bg-[#242424] transition-colors"
          >
            <ChevronsUpDown size={13} />
          </button>

          {openMenu === 'sort' && (
            <div className="absolute left-0 top-full mt-1.5 w-44 max-w-[calc(100vw-2rem)] bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-1.5 z-40 text-[12.5px]">
              {(
                [
                  ['date_taken', 'Date taken'],
                  ['date_updated', 'Date modified'],
                  ['name', 'Name'],
                  ['size', 'Size'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    if (sortKey === key) setSortDesc((v) => !v);
                    else {
                      setSortKey(key);
                      setSortDesc(key !== 'name');
                    }
                    setOpenMenu(null);
                  }}
                  className={`w-full px-3.5 py-2 text-left hover:bg-[#2A2A2A] flex items-center justify-between ${
                    sortKey === key ? 'text-white font-semibold bg-[#252525]' : 'text-[#D4D4D4]'
                  }`}
                >
                  <span>{label}</span>
                  {sortKey === key && <Check size={13} />}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1 text-[#D4D4D4]">
          <button
            type="button"
            disabled={zoomLevel <= 1}
            onClick={() => setZoomLevel((z) => Math.max(1, z - 1))}
            aria-label="Zoom out thumbnails"
            className="p-1.5 rounded hover:bg-[#242424] disabled:opacity-35"
          >
            <Minus size={16} />
          </button>
          <button
            type="button"
            disabled={zoomLevel >= 5}
            onClick={() => setZoomLevel((z) => Math.min(5, z + 1))}
            aria-label="Zoom in thumbnails"
            className="p-1.5 rounded hover:bg-[#242424] disabled:opacity-35"
          >
            <Plus size={16} />
          </button>
        </div>
      </div>

      {/* Main Timeline Body + Info Drawer + Right Scrubber */}
      <div className="flex-1 flex min-h-0 relative">
        <div className="flex-1 overflow-y-auto pr-0 sm:pr-4 pb-6 md:pb-4 space-y-6">
          {items.length === 0 ? (
            <div className="py-16 px-4 text-center border border-dashed border-[#2B2B2B] rounded-[6px]">
              <p className="text-[15px] font-semibold text-white mb-1">
                {searchQuery || typeFilter !== 'all' || locationFilter !== 'all'
                  ? 'No matching media found'
                  : 'No photos or videos uploaded yet'}
              </p>
              <p className="text-[13px] text-[#8E8E8E] mb-5">
                Upload images or videos to browse them on your Media timeline.
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2"
              >
                <Upload size={15} />
                <span>Upload media</span>
              </button>
            </div>
          ) : (
            groups.map((group) => {
              const allGroupChecked =
                group.files.length > 0 && group.files.every((f) => selectedIds.has(f.id));
              const someGroupChecked =
                !allGroupChecked && group.files.some((f) => selectedIds.has(f.id));
              return (
                <section
                  key={group.key}
                  ref={(el) => {
                    groupRefs.current[group.key] = el;
                  }}
                >
                  <div className="flex items-center gap-2.5 mb-2.5">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={allGroupChecked ? true : someGroupChecked ? 'mixed' : false}
                      aria-label={`Select all from ${group.label}`}
                      onClick={() => toggleGroupSelect(group.files)}
                      className={`w-4 h-4 rounded-[3px] border flex items-center justify-center transition-colors ${
                        allGroupChecked || someGroupChecked
                          ? 'bg-white border-white text-[#141414]'
                          : 'border-[#666666] hover:border-white'
                      }`}
                    >
                      {allGroupChecked ? (
                        <Check size={11} strokeWidth={3} />
                      ) : someGroupChecked ? (
                        <Minus size={11} strokeWidth={3} />
                      ) : null}
                    </button>
                    <h2 className="text-[14px] font-semibold text-white">{group.label}</h2>
                    <span className="text-[12.5px] text-[#8E8E8E] tabular-nums">
                      — {group.files.length} {group.files.length === 1 ? 'item' : 'items'}
                    </span>
                  </div>

                  <div className={`grid ${gridColsClass} gap-1.5`}>
                    {group.files.map((file) => {
                      const selected = selectedIds.has(file.id);
                      const displayName = getDisplayFileName(file);
                      return (
                        <div
                          key={file.id}
                          onClick={(e) => {
                            if (e.ctrlKey || e.metaKey) {
                              toggleItemSelect(file.id, e.shiftKey);
                              return;
                            }
                            onPreviewFile(file, items);
                          }}
                          className={`group relative aspect-square bg-[#161616] overflow-hidden cursor-pointer ${
                            selected ? 'ring-2 ring-inset ring-[#D91B23]' : ''
                          }`}
                        >
                          <MediaThumbnail file={file} />

                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={selected}
                            aria-label={`Select ${displayName}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleItemSelect(file.id, e.shiftKey);
                            }}
                            className={`absolute top-2 left-2 w-[17px] h-[17px] rounded-[3px] border flex items-center justify-center transition-opacity ${
                              selected
                                ? 'bg-white border-white text-[#141414] opacity-100 shadow'
                                : selectedIds.size > 0
                                  ? 'bg-black/60 border-[#E5E5E5] opacity-100 hover:border-white'
                                  : 'bg-black/60 border-[#D4D4D4] opacity-0 group-hover:opacity-100 focus:opacity-100'
                            }`}
                          >
                            {selected && <Check size={11} strokeWidth={3} />}
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleFavorite(file);
                            }}
                            aria-label="Toggle favourite"
                            className={`absolute top-2 right-2 p-1 rounded bg-black/55 text-white transition-opacity ${
                              file.isFavorite
                                ? 'opacity-100'
                                : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                            }`}
                          >
                            <Heart
                              size={13}
                              className={file.isFavorite ? 'fill-white text-white' : ''}
                            />
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMobileActionFile(file);
                            }}
                            aria-label={`More options for ${displayName}`}
                            className="md:hidden absolute bottom-1.5 right-1.5 w-8 h-8 rounded-full bg-black/65 text-white flex items-center justify-center"
                          >
                            <MoreHorizontal size={16} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })
          )}
        </div>

        {/* Selection Info Side Drawer */}
        {infoOpen && selectedFiles.length > 0 && (
          <aside className="hidden md:flex flex-col w-72 shrink-0 bg-[#181818] border-l border-[#2B2B2B] pl-4 pr-3 py-2 ml-2 overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-[14px] font-bold text-white">
                {selectedFiles.length === 1 ? 'File info' : 'Selection info'}
              </h3>
              <button
                type="button"
                onClick={() => setInfoOpen(false)}
                aria-label="Close info"
                className="p-1 text-[#8E8E8E] hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            {selectedFiles.length === 1 ? (() => {
              const singleFile = selectedFiles[0];
              const capture = resolvePhotoCaptureDate(singleFile);
              const exif = getCachedExifMetadata(singleFile);
              const cameraLabel = [exif?.cameraMake, exif?.cameraModel].filter(Boolean).join(' ');
              const exposure = formatExposureTime(exif?.exposureTime);
              const shotParts = [
                exif?.fNumber ? `f/${exif.fNumber}` : null,
                exposure,
                exif?.iso ? `ISO ${exif.iso}` : null,
                exif?.focalLength ? `${Math.round(exif.focalLength)}mm` : null,
              ].filter(Boolean);
              return (
              <div className="space-y-4">
                <div className="aspect-square w-full rounded-[4px] overflow-hidden bg-[#111111] border border-[#2A2A2A]">
                  <MediaThumbnail file={singleFile} />
                </div>
                <p className="text-[13.5px] font-semibold text-white break-all">
                  {getDisplayFileName(singleFile)}
                </p>
                <dl className="space-y-2.5 text-[12.5px]">
                  <div className="flex justify-between gap-3">
                    <dt className="text-[#8E8E8E]">Type</dt>
                    <dd className="text-[#E5E5E5]">{formatCategoryLabel(singleFile.category)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-[#8E8E8E]">Size</dt>
                    <dd className="text-[#E5E5E5] tabular-nums">
                      {formatBytes(singleFile.sizeBytes)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-[#8E8E8E]">
                      {capture.source === 'exif' ? 'Date taken (EXIF)' : 'Date taken'}
                    </dt>
                    <dd className="text-[#E5E5E5] tabular-nums text-right">
                      {formatDateTime(capture.iso)}
                    </dd>
                  </div>
                  {exif?.width && exif?.height && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-[#8E8E8E]">Dimensions</dt>
                      <dd className="text-[#E5E5E5] tabular-nums text-right">
                        {exif.width} × {exif.height}
                      </dd>
                    </div>
                  )}
                  {cameraLabel && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-[#8E8E8E]">Camera</dt>
                      <dd className="text-[#E5E5E5] text-right truncate max-w-[155px]">
                        {cameraLabel}
                      </dd>
                    </div>
                  )}
                  {shotParts.length > 0 && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-[#8E8E8E]">Settings</dt>
                      <dd className="text-[#E5E5E5] text-right tabular-nums">
                        {shotParts.join(' · ')}
                      </dd>
                    </div>
                  )}
                  <div className="flex justify-between gap-3">
                    <dt className="text-[#8E8E8E]">Last modified</dt>
                    <dd className="text-[#E5E5E5] tabular-nums text-right">
                      {formatDateTime(singleFile.updatedAt)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-[#8E8E8E] shrink-0">Location</dt>
                    <dd className="text-[#E5E5E5] text-right break-words">
                      {getFolderLocationLabel(singleFile.folderId)}
                    </dd>
                  </div>
                </dl>
              </div>
              );
            })() : (
              <dl className="space-y-3 text-[12.5px]">
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">Items selected</dt>
                  <dd className="text-white font-semibold tabular-nums">{selectedFiles.length}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">Total size</dt>
                  <dd className="text-white font-semibold tabular-nums">
                    {formatBytes(selectedTotalBytes)}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">Images</dt>
                  <dd className="text-[#E5E5E5] tabular-nums">
                    {selectedFiles.filter((f) => f.category === 'image').length}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">Videos</dt>
                  <dd className="text-[#E5E5E5] tabular-nums">
                    {selectedFiles.filter((f) => f.category === 'video').length}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">Earliest</dt>
                  <dd className="text-[#E5E5E5] tabular-nums text-right">
                    {formatDateTime(
                      selectedFiles.reduce((min, f) => {
                        const d = resolvePhotoCaptureDate(f).iso;
                        return new Date(d).getTime() < new Date(min).getTime() ? d : min;
                      }, resolvePhotoCaptureDate(selectedFiles[0]).iso)
                    )}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">Latest</dt>
                  <dd className="text-[#E5E5E5] tabular-nums text-right">
                    {formatDateTime(
                      selectedFiles.reduce((max, f) => {
                        const d = resolvePhotoCaptureDate(f).iso;
                        return new Date(d).getTime() > new Date(max).getTime() ? d : max;
                      }, resolvePhotoCaptureDate(selectedFiles[0]).iso)
                    )}
                  </dd>
                </div>
              </dl>
            )}
          </aside>
        )}

        {/* Right Timeline Ruler Scrubber */}
        {scrubberMarkers.length > 0 && (
          <div
            aria-label="Timeline scrubber"
            className="hidden sm:flex flex-col items-end justify-start py-1 pl-2 pr-1 border-r border-[#2E2E2E] select-none shrink-0 relative"
          >
            {scrubberMarkers.map((marker) => {
              const hovered = hoveredScrubberKey === marker.key;
              return (
                <div key={marker.key} className="relative flex items-center justify-end h-5">
                  {hovered && (
                    <div className="absolute right-7 px-2.5 py-1.5 rounded-[6px] bg-[#242424] border border-[#383838] text-[11.5px] text-white whitespace-nowrap shadow-xl pointer-events-none z-20">
                      <p className="font-semibold">{marker.tooltip.split(' · ')[0]}</p>
                      <p className="text-[#A3A3A3] text-[11px]">
                        {marker.tooltip.split(' · ')[1]}
                      </p>
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setHoveredScrubberKey(marker.key)}
                    onMouseLeave={() => setHoveredScrubberKey(null)}
                    onClick={() =>
                      groupRefs.current[marker.key]?.scrollIntoView({
                        behavior: 'smooth',
                        block: 'start',
                      })
                    }
                    className="flex items-center gap-1.5 group/tick py-0.5"
                    aria-label={marker.tooltip}
                  >
                    {marker.yearLabel && (
                      <span className="text-[10.5px] text-[#8E8E8E] group-hover/tick:text-white tabular-nums">
                        {marker.yearLabel}
                      </span>
                    )}
                    <span
                      className={`h-[1.5px] transition-all ${
                        hovered
                          ? 'w-4 bg-white'
                          : marker.yearLabel
                            ? 'w-3 bg-[#7A7A7A]'
                            : 'w-2.5 bg-[#4A4A4A] group-hover/tick:bg-[#A3A3A3]'
                      }`}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Mobile Selection Info Bottom Sheet */}
      <div className="md:hidden">
        <MobileBottomSheet
          open={infoOpen && selectedFiles.length > 0}
          onClose={() => setInfoOpen(false)}
          title={selectedFiles.length === 1 ? 'File info' : 'Selection info'}
        >
          {selectedFiles.length === 1 ? (
            <div className="px-5 py-4 space-y-4">
              <p className="text-[14px] font-semibold text-white break-all">
                {getDisplayFileName(selectedFiles[0])}
              </p>
              <dl className="space-y-2.5 text-[13px]">
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">Type</dt>
                  <dd className="text-[#E5E5E5]">{formatCategoryLabel(selectedFiles[0].category)}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">Size</dt>
                  <dd className="text-[#E5E5E5] tabular-nums">
                    {formatBytes(selectedFiles[0].sizeBytes)}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">
                    {resolvePhotoCaptureDate(selectedFiles[0]).source === 'exif'
                      ? 'Date taken (EXIF)'
                      : 'Date taken'}
                  </dt>
                  <dd className="text-[#E5E5E5] tabular-nums text-right">
                    {formatDateTime(resolvePhotoCaptureDate(selectedFiles[0]).iso)}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">Last modified</dt>
                  <dd className="text-[#E5E5E5] tabular-nums text-right">
                    {formatDateTime(selectedFiles[0].updatedAt)}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E] shrink-0">Location</dt>
                  <dd className="text-[#E5E5E5] text-right break-words">
                    {getFolderLocationLabel(selectedFiles[0].folderId)}
                  </dd>
                </div>
              </dl>
            </div>
          ) : selectedFiles.length > 1 ? (
            <div className="px-5 py-4">
              <dl className="space-y-3 text-[13px]">
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">Items selected</dt>
                  <dd className="text-white font-semibold tabular-nums">{selectedFiles.length}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">Total size</dt>
                  <dd className="text-white font-semibold tabular-nums">
                    {formatBytes(selectedTotalBytes)}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">Images</dt>
                  <dd className="text-[#E5E5E5] tabular-nums">
                    {selectedFiles.filter((f) => f.category === 'image').length}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[#8E8E8E]">Videos</dt>
                  <dd className="text-[#E5E5E5] tabular-nums">
                    {selectedFiles.filter((f) => f.category === 'video').length}
                  </dd>
                </div>
              </dl>
            </div>
          ) : null}
        </MobileBottomSheet>
      </div>

      {/* Mobile Media Tile Action Sheet */}
      <div className="md:hidden">
        <MobileBottomSheet
          open={Boolean(mobileActionFile)}
          onClose={() => setMobileActionFile(null)}
          title={mobileActionFile ? getDisplayFileName(mobileActionFile) : ''}
        >
          {mobileActionFile && (
            <div className="py-1 text-[14.5px]">
              <button
                type="button"
                onClick={() => {
                  const f = mobileActionFile;
                  setMobileActionFile(null);
                  onPreviewFile(f, items);
                }}
                className="w-full min-h-[48px] px-5 flex items-center gap-3.5 text-left text-white active:bg-[#2A2A2A]"
              >
                <Play size={18} className="text-[#A3A3A3] shrink-0" />
                <span>Preview</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const f = mobileActionFile;
                  setMobileActionFile(null);
                  toggleItemSelect(f.id);
                }}
                className="w-full min-h-[48px] px-5 flex items-center gap-3.5 text-left text-white active:bg-[#2A2A2A]"
              >
                <Check size={18} className="text-[#A3A3A3] shrink-0" />
                <span>{selectedIds.has(mobileActionFile.id) ? 'Deselect' : 'Select'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const f = mobileActionFile;
                  setMobileActionFile(null);
                  onToggleFavorite(f);
                }}
                className="w-full min-h-[48px] px-5 flex items-center gap-3.5 text-left text-white active:bg-[#2A2A2A]"
              >
                <Heart
                  size={18}
                  className={mobileActionFile.isFavorite ? 'fill-white text-white shrink-0' : 'text-[#A3A3A3] shrink-0'}
                />
                <span>{mobileActionFile.isFavorite ? 'Remove from favourites' : 'Add to favourites'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const f = mobileActionFile;
                  setMobileActionFile(null);
                  onAddToCollection(f);
                }}
                className="w-full min-h-[48px] px-5 flex items-center gap-3.5 text-left text-white active:bg-[#2A2A2A]"
              >
                <FolderPlus size={18} className="text-[#A3A3A3] shrink-0" />
                <span>{mobileActionFile.category === 'video' ? 'Add to playlist' : 'Add to album'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const f = mobileActionFile;
                  setMobileActionFile(null);
                  onShareFile(f);
                }}
                className="w-full min-h-[48px] px-5 flex items-center gap-3.5 text-left text-white active:bg-[#2A2A2A]"
              >
                <Link2 size={18} className="text-[#A3A3A3] shrink-0" />
                <span>Share link</span>
              </button>
              {onOpenFolderInDrive && (
                <button
                  type="button"
                  onClick={() => {
                    const f = mobileActionFile;
                    setMobileActionFile(null);
                    onOpenFolderInDrive(f.folderId);
                  }}
                  className="w-full min-h-[48px] px-5 flex items-center gap-3.5 text-left text-white active:bg-[#2A2A2A]"
                >
                  <FolderOpen size={18} className="text-[#A3A3A3] shrink-0" />
                  <span>Show in Cloud drive</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const f = mobileActionFile;
                  setMobileActionFile(null);
                  onDownloadFile(f);
                }}
                className="w-full min-h-[48px] px-5 flex items-center gap-3.5 text-left text-white active:bg-[#2A2A2A]"
              >
                <CircleArrowDown size={18} className="text-[#A3A3A3] shrink-0" />
                <span>Download</span>
              </button>
              <div className="my-1 border-t border-[#2E2E2E]" />
              <button
                type="button"
                onClick={() => {
                  const f = mobileActionFile;
                  setMobileActionFile(null);
                  onTrashFile(f);
                }}
                className="w-full min-h-[48px] px-5 flex items-center gap-3.5 text-left text-[#F87171] active:bg-[#2A2A2A]"
              >
                <Trash2 size={18} className="shrink-0" />
                <span>Move to Rubbish bin</span>
              </button>
            </div>
          )}
        </MobileBottomSheet>
      </div>
    </div>
  );
}
