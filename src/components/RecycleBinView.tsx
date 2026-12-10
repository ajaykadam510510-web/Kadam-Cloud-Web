import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronsDown,
  ChevronsUp,
  Info,
  LayoutGrid,
  List,
  Minus,
  MoreHorizontal,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { CloudFile, CloudFolder } from '../types/cloud';
import { formatBytes, formatCategoryLabel, formatDateTime } from '../lib/format';
import {
  getDisplayFileName,
  getDisplayFolderName,
  isDirectlyTrashedFolder,
  isFileTrashed,
} from '../lib/trashUtils';
import { FileTypeIcon, FolderGraphic } from './FileIcon';
import { MobileBottomSheet, MobileRadioCircle } from './MobileBottomSheet';
import { useResolvedImageUrl } from '../lib/heicPreview';

type BinTypeFilter = 'all' | 'folder' | 'image' | 'video' | 'audio' | 'document' | 'pdf' | 'other';
type DateFilter = 'all' | 'today' | '7d' | '30d' | 'year' | 'older';

interface RecycleBinViewProps {
  folders: CloudFolder[];
  files: CloudFile[];
  searchQuery: string;
  binRetentionDays?: number;
  onOpenRetentionSettings?: () => void;
  toolbarCollapsed?: boolean;
  onToggleToolbarCollapsed?: () => void;
  confirmEmptyOpen?: boolean;
  onSetConfirmEmptyOpen?: (open: boolean) => void;
  onRestoreFolder: (folder: CloudFolder) => Promise<void>;
  onRestoreFile: (file: CloudFile) => Promise<void>;
  onDeleteFolderPermanently: (folder: CloudFolder) => Promise<void>;
  onDeleteFilePermanently: (file: CloudFile) => Promise<void>;
  onEmptyBin: () => Promise<void>;
}

function matchesDateFilter(iso: string | null | undefined, filter: DateFilter): boolean {
  if (filter === 'all') return true;
  if (!iso) return false;
  const d = new Date(iso);
  const ts = d.getTime();
  if (Number.isNaN(ts)) return false;
  const now = new Date();
  if (filter === 'today') {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return ts >= start.getTime();
  }
  if (filter === '7d') return now.getTime() - ts <= 7 * 24 * 60 * 60 * 1000;
  if (filter === '30d') return now.getTime() - ts <= 30 * 24 * 60 * 60 * 1000;
  if (filter === 'year') return d.getFullYear() === now.getFullYear();
  if (filter === 'older') return d.getFullYear() < now.getFullYear();
  return true;
}

function BinThumbnail({ file }: { file: CloudFile }) {
  const { targetRef, url, imgFailed, onImgError } = useResolvedImageUrl(file, {
    enabled: file.category === 'image',
    variant: 'thumb',
    lazy: true,
  });

  if (url && !imgFailed) {
    return (
      <div ref={targetRef} className="w-full h-full">
        <img
          src={url}
          alt={getDisplayFileName(file)}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={onImgError}
          className="w-full h-full object-cover"
        />
      </div>
    );
  }

  return (
    <div ref={targetRef} className="w-full h-full flex items-center justify-center bg-[#181818]">
      <FileTypeIcon category={file.category} name={getDisplayFileName(file)} size={36} />
    </div>
  );
}

export function RecycleBinView({
  folders,
  files,
  searchQuery,
  binRetentionDays = 7,
  onOpenRetentionSettings,
  toolbarCollapsed = false,
  onToggleToolbarCollapsed,
  confirmEmptyOpen,
  onSetConfirmEmptyOpen,
  onRestoreFolder,
  onRestoreFile,
  onDeleteFolderPermanently,
  onDeleteFilePermanently,
  onEmptyBin,
}: RecycleBinViewProps) {
  const [internalConfirmEmpty, setInternalConfirmEmpty] = useState(false);
  const confirmEmpty = confirmEmptyOpen ?? internalConfirmEmpty;
  const setConfirmEmpty = (next: boolean) => {
    if (onSetConfirmEmptyOpen) onSetConfirmEmptyOpen(next);
    else setInternalConfirmEmpty(next);
  };

  const [busy, setBusy] = useState(false);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [infoOpen, setInfoOpen] = useState(false);
  const [typeFilter, setTypeFilter] = useState<BinTypeFilter>('all');
  const [modifiedFilter, setModifiedFilter] = useState<DateFilter>('all');
  const [addedFilter, setAddedFilter] = useState<DateFilter>('all');
  const [openMenu, setOpenMenu] = useState<'type' | 'modified' | 'added' | null>(null);
  const [sortAsc, setSortAsc] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [mobileViewSortOpen, setMobileViewSortOpen] = useState(false);
  const [pendingMobileView, setPendingMobileView] = useState<'grid' | 'list'>('grid');
  const [pendingMobileSortAsc, setPendingMobileSortAsc] = useState(true);
  const [mobileBinTarget, setMobileBinTarget] = useState<
    { kind: 'folder'; folder: CloudFolder } | { kind: 'file'; file: CloudFile } | null
  >(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const rawTrashedFolders = useMemo(
    () => folders.filter((f) => isDirectlyTrashedFolder(f)),
    [folders]
  );
  const rawTrashedFiles = useMemo(
    () => files.filter((f) => isFileTrashed(f)),
    [files]
  );
  const totalRawItems = rawTrashedFolders.length + rawTrashedFiles.length;

  const trashedFolders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (typeFilter !== 'all' && typeFilter !== 'folder') return [];
    return rawTrashedFolders
      .filter((f) => (!q ? true : getDisplayFolderName(f).toLowerCase().includes(q)))
      .filter((f) => matchesDateFilter(f.updatedAt, modifiedFilter))
      .filter((f) => matchesDateFilter(f.deletedAt || f.createdAt, addedFilter))
      .sort((a, b) => {
        const cmp = getDisplayFolderName(a).localeCompare(getDisplayFolderName(b));
        return sortAsc ? cmp : -cmp;
      });
  }, [rawTrashedFolders, searchQuery, typeFilter, modifiedFilter, addedFilter, sortAsc]);

  const trashedFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (typeFilter === 'folder') return [];
    return rawTrashedFiles
      .filter((f) => (!q ? true : getDisplayFileName(f).toLowerCase().includes(q)))
      .filter((f) => (typeFilter === 'all' ? true : f.category === typeFilter))
      .filter((f) => matchesDateFilter(f.updatedAt, modifiedFilter))
      .filter((f) => matchesDateFilter(f.deletedAt || f.createdAt, addedFilter))
      .sort((a, b) => {
        const cmp = getDisplayFileName(a).localeCompare(getDisplayFileName(b));
        return sortAsc ? cmp : -cmp;
      });
  }, [rawTrashedFiles, searchQuery, typeFilter, modifiedFilter, addedFilter, sortAsc]);

  const totalItems = trashedFolders.length + trashedFiles.length;

  const allRowKeys = useMemo(
    () => [
      ...trashedFolders.map((f) => `folder:${f.id}`),
      ...trashedFiles.map((f) => `file:${f.id}`),
    ],
    [trashedFolders, trashedFiles]
  );

  const selectedFolders = useMemo(
    () => trashedFolders.filter((f) => selectedIds.has(`folder:${f.id}`)),
    [trashedFolders, selectedIds]
  );
  const selectedFiles = useMemo(
    () => trashedFiles.filter((f) => selectedIds.has(`file:${f.id}`)),
    [trashedFiles, selectedIds]
  );
  const selectedBytes = useMemo(
    () => selectedFiles.reduce((s, f) => s + f.sizeBytes, 0),
    [selectedFiles]
  );

  const allSelected =
    allRowKeys.length > 0 && allRowKeys.every((k) => selectedIds.has(k));
  const someSelected = selectedIds.size > 0 && !allSelected;

  const toggleSelect = (key: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setActiveKey(key);
  };

  const inspectedItem = useMemo(() => {
    const key = selectedIds.size === 1 ? Array.from(selectedIds)[0] : activeKey;
    if (!key) return null;
    if (key.startsWith('folder:')) {
      const f = trashedFolders.find((item) => item.id === key.slice(7));
      return f ? { kind: 'folder' as const, item: f } : null;
    }
    if (key.startsWith('file:')) {
      const f = trashedFiles.find((item) => item.id === key.slice(5));
      return f ? { kind: 'file' as const, item: f } : null;
    }
    return null;
  }, [selectedIds, activeKey, trashedFolders, trashedFiles]);

  const handleEmpty = async () => {
    setBusy(true);
    try {
      await onEmptyBin();
      setSelectedIds(new Set());
      setConfirmEmpty(false);
    } finally {
      setBusy(false);
    }
  };

  const handleBulkRestore = async () => {
    for (const folder of selectedFolders) await onRestoreFolder(folder);
    for (const file of selectedFiles) await onRestoreFile(file);
    setSelectedIds(new Set());
  };

  const handleBulkDelete = async () => {
    for (const folder of selectedFolders) await onDeleteFolderPermanently(folder);
    for (const file of selectedFiles) await onDeleteFilePermanently(file);
    setSelectedIds(new Set());
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 px-4 md:px-6 pt-2 pb-6">
      {/* Mobile Native Rubbish Bin (< md) matching screenshot af34324f */}
      <div className="md:hidden -mx-4 flex-1 flex flex-col min-h-0">
        <div className="px-4 pt-0.5 pb-3 shrink-0">
          <div className="flex items-center justify-end gap-1 min-h-[36px]">
            {totalRawItems > 0 && (
              <button
                type="button"
                onClick={() => setConfirmEmpty(true)}
                aria-label="Empty Rubbish bin"
                className="w-11 h-11 rounded-full flex items-center justify-center text-white active:bg-[#242424]"
              >
                <Trash2 size={20} strokeWidth={1.9} />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setPendingMobileView(viewMode);
                setPendingMobileSortAsc(sortAsc);
                setMobileViewSortOpen(true);
              }}
              aria-label="View and sort rubbish bin"
              className="w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-white active:bg-[#242424]"
            >
              <SlidersHorizontal size={20} strokeWidth={1.9} />
            </button>
          </div>

          <h1 className="text-[22px] font-bold text-white tracking-tight">Rubbish bin</h1>
          <p className="text-[12px] text-[#8E8E8E] mt-1">
            Items older than {binRetentionDays} days are removed automatically
            {onOpenRetentionSettings && (
              <>
                {' · '}
                <button
                  type="button"
                  onClick={onOpenRetentionSettings}
                  className="text-[#7DD3FC] font-medium"
                >
                  Change
                </button>
              </>
            )}
          </p>
        </div>

        <div className="flex-1 overflow-y-auto pb-24">
          {totalItems === 0 ? (
            <div className="mx-4 mt-2 py-14 px-5 text-center border border-dashed border-[#2B2B2B] rounded-[10px]">
              <p className="text-[16px] font-semibold text-white mb-1">
                {totalRawItems > 0 ? 'No matching items in Rubbish bin' : 'Rubbish bin is empty'}
              </p>
              <p className="text-[13px] text-[#8E8E8E]">
                Deleted files and folders are held here so you can restore or delete them permanently.
              </p>
            </div>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-2 gap-3 px-4">
              {trashedFolders.map((folder) => {
                const displayName = getDisplayFolderName(folder);
                return (
                  <div
                    key={folder.id}
                    onClick={() => setMobileBinTarget({ kind: 'folder', folder })}
                    className="cursor-pointer"
                  >
                    <div className="relative aspect-square rounded-[8px] bg-[#1C1C1C] border border-[#282828] overflow-hidden flex items-center justify-center">
                      <FolderGraphic variant={folder.iconVariant} size={48} />
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMobileBinTarget({ kind: 'folder', folder });
                        }}
                        aria-label={`Actions for ${displayName}`}
                        className="absolute top-1.5 right-1.5 w-9 h-9 rounded-full bg-black/50 text-white flex items-center justify-center"
                      >
                        <MoreHorizontal size={18} />
                      </button>
                    </div>
                    <p className="mt-1.5 text-[13.5px] font-medium text-white truncate">
                      {displayName}
                    </p>
                  </div>
                );
              })}

              {trashedFiles.map((file) => {
                const displayName = getDisplayFileName(file);
                return (
                  <div
                    key={file.id}
                    onClick={() => setMobileBinTarget({ kind: 'file', file })}
                    className="cursor-pointer"
                  >
                    <div className="relative aspect-square rounded-[8px] bg-[#1C1C1C] border border-[#282828] overflow-hidden">
                      <BinThumbnail file={file} />
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMobileBinTarget({ kind: 'file', file });
                        }}
                        aria-label={`Actions for ${displayName}`}
                        className="absolute top-1.5 right-1.5 w-9 h-9 rounded-full bg-black/55 text-white flex items-center justify-center"
                      >
                        <MoreHorizontal size={18} />
                      </button>
                    </div>
                    <p className="mt-1.5 text-[13.5px] font-medium text-white truncate">
                      {displayName}
                    </p>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="px-4">
              {trashedFolders.map((folder) => {
                const displayName = getDisplayFolderName(folder);
                return (
                  <div
                    key={folder.id}
                    className="min-h-[60px] py-2 flex items-center gap-3.5 active:bg-[#1D1D1D] rounded-[8px] -mx-2 px-2"
                  >
                    <button
                      type="button"
                      onClick={() => setMobileBinTarget({ kind: 'folder', folder })}
                      className="flex-1 min-w-0 flex items-center gap-3.5 text-left"
                    >
                      <FolderGraphic variant={folder.iconVariant} size={28} />
                      <div className="min-w-0 flex-1">
                        <p className="text-[15px] font-semibold text-white truncate">
                          {displayName}
                        </p>
                        <p className="text-[12.5px] text-[#8E8E8E] truncate mt-0.5">
                          Folder{folder.deletedAt ? ` · ${formatDateTime(folder.deletedAt)}` : ''}
                        </p>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMobileBinTarget({ kind: 'folder', folder })}
                      aria-label={`Actions for ${displayName}`}
                      className="w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-[#E5E5E5]"
                    >
                      <MoreHorizontal size={20} />
                    </button>
                  </div>
                );
              })}

              {trashedFiles.map((file) => {
                const displayName = getDisplayFileName(file);
                return (
                  <div
                    key={file.id}
                    className="min-h-[60px] py-2 flex items-center gap-3.5 active:bg-[#1D1D1D] rounded-[8px] -mx-2 px-2"
                  >
                    <button
                      type="button"
                      onClick={() => setMobileBinTarget({ kind: 'file', file })}
                      className="flex-1 min-w-0 flex items-center gap-3.5 text-left"
                    >
                      <FileTypeIcon category={file.category} name={displayName} size={25} />
                      <div className="min-w-0 flex-1">
                        <p className="text-[15px] font-semibold text-white truncate">
                          {displayName}
                        </p>
                        <p className="text-[12.5px] text-[#8E8E8E] truncate mt-0.5 tabular-nums">
                          {formatBytes(file.sizeBytes)}
                          {file.deletedAt ? ` · ${formatDateTime(file.deletedAt)}` : ''}
                        </p>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMobileBinTarget({ kind: 'file', file })}
                      aria-label={`Actions for ${displayName}`}
                      className="w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-[#E5E5E5]"
                    >
                      <MoreHorizontal size={20} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Mobile View & Sort Sheet */}
        <MobileBottomSheet
          open={mobileViewSortOpen}
          onClose={() => setMobileViewSortOpen(false)}
        >
          <div className="pb-2">
            <p className="text-[16px] font-bold text-white mb-2">View</p>
            <div className="space-y-0.5 mb-5">
              {(
                [
                  ['list', 'List'],
                  ['grid', 'Thumbnails'],
                ] as const
              ).map(([modeId, label]) => (
                <button
                  key={modeId}
                  type="button"
                  onClick={() => setPendingMobileView(modeId)}
                  className="w-full min-h-[48px] flex items-center justify-between text-left text-[16px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <span>{label}</span>
                  <MobileRadioCircle selected={pendingMobileView === modeId} />
                </button>
              ))}
            </div>

            <p className="text-[16px] font-bold text-white mb-2">Sort by</p>
            <div className="space-y-0.5 mb-5">
              <button
                type="button"
                onClick={() => setPendingMobileSortAsc(true)}
                className="w-full min-h-[48px] flex items-center justify-between text-left text-[16px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
              >
                <span className="inline-flex items-center gap-2">
                  <span>Name (A–Z)</span>
                  <ArrowDown size={16} />
                </span>
                <MobileRadioCircle selected={pendingMobileSortAsc} />
              </button>
              <button
                type="button"
                onClick={() => setPendingMobileSortAsc(false)}
                className="w-full min-h-[48px] flex items-center justify-between text-left text-[16px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
              >
                <span className="inline-flex items-center gap-2">
                  <span>Name (Z–A)</span>
                  <ArrowUp size={16} />
                </span>
                <MobileRadioCircle selected={!pendingMobileSortAsc} />
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setViewMode(pendingMobileView);
                setSortAsc(pendingMobileSortAsc);
                setMobileViewSortOpen(false);
              }}
              className="w-full h-[46px] rounded-[8px] bg-white active:bg-[#E5E5E5] text-[#141414] font-semibold text-[15.5px]"
            >
              Apply
            </button>
          </div>
        </MobileBottomSheet>

        {/* Mobile Bin Item Action Sheet */}
        <MobileBottomSheet
          open={mobileBinTarget !== null}
          onClose={() => setMobileBinTarget(null)}
          title={
            mobileBinTarget?.kind === 'folder'
              ? getDisplayFolderName(mobileBinTarget.folder)
              : mobileBinTarget
                ? getDisplayFileName(mobileBinTarget.file)
                : undefined
          }
        >
          {mobileBinTarget && (
            <div className="space-y-0.5 pb-2">
              <button
                type="button"
                onClick={() => {
                  const target = mobileBinTarget;
                  setMobileBinTarget(null);
                  if (target.kind === 'folder') void onRestoreFolder(target.folder);
                  else void onRestoreFile(target.file);
                }}
                className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
              >
                <RotateCcw size={20} className="text-[#D4D4D4]" />
                <span>Restore</span>
              </button>
              <div className="my-1.5 border-t border-[#2C2C2C]" />
              <button
                type="button"
                onClick={() => {
                  const target = mobileBinTarget;
                  setMobileBinTarget(null);
                  if (target.kind === 'folder') void onDeleteFolderPermanently(target.folder);
                  else void onDeleteFilePermanently(target.file);
                }}
                className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-[#F87171] active:bg-[#292929] rounded-[8px] px-2 -mx-2"
              >
                <Trash2 size={20} />
                <span>Delete permanently</span>
              </button>
            </div>
          )}
        </MobileBottomSheet>
      </div>

      {/* Desktop View (>= md) — Untouched */}
      <div className="hidden md:flex flex-1 flex-col min-h-0">
      {/* Expanded Top Empty Rubbish Bin CTA */}
      {!toolbarCollapsed && totalRawItems > 0 && (
        <div className="mb-4">
          <button
            type="button"
            onClick={() => setConfirmEmpty(true)}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors whitespace-nowrap"
          >
            <X size={16} strokeWidth={2.2} />
            <span>Empty Rubbish bin</span>
          </button>
        </div>
      )}

      {/* Heading Row */}
      <div className="flex items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2.5">
          <h1 className="text-[15px] font-bold text-white">Rubbish bin</h1>
          <span className="text-[12.5px] text-[#8E8E8E] tabular-nums">
            {totalItems} {totalItems === 1 ? 'item' : 'items'}
          </span>
        </div>

        {toolbarCollapsed && onToggleToolbarCollapsed && (
          <button
            type="button"
            onClick={onToggleToolbarCollapsed}
            title="Expand toolbar"
            aria-label="Expand toolbar"
            className="p-1.5 rounded text-[#D4D4D4] hover:bg-[#242424] hover:text-white transition-colors"
          >
            <ChevronsDown size={18} />
          </button>
        )}
      </div>

      {/* Filter Pills + Grid/List + Info + Collapse Row */}
      {(!toolbarCollapsed || selectedIds.size > 0) && (
        <div className="flex items-center justify-between gap-3 mb-3 flex-wrap" ref={menuRef}>
          {selectedIds.size > 0 ? (
            <div className="flex items-center gap-2 flex-wrap">
              <div className="h-[28px] pl-3 pr-2 rounded-full bg-[#7A1B22] text-white text-[12px] font-semibold inline-flex items-center gap-2 tabular-nums">
                <span>
                  {selectedIds.size} selected
                  {selectedBytes > 0 ? ` · ${formatBytes(selectedBytes)}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  aria-label="Clear selection"
                  className="p-0.5 rounded-full hover:bg-black/25"
                >
                  <X size={12} />
                </button>
              </div>
              <button
                type="button"
                onClick={handleBulkRestore}
                className="h-[28px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-white text-[12px] font-medium inline-flex items-center gap-1.5"
              >
                <RotateCcw size={12} />
                <span>Restore</span>
              </button>
              <button
                type="button"
                onClick={handleBulkDelete}
                className="h-[28px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#D91B23] text-[#F87171] hover:text-white text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors"
              >
                <Trash2 size={12} />
                <span>Delete</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 flex-wrap">
              {/* Type */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu((m) => (m === 'type' ? null : 'type'))}
                  className={`h-[30px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors ${
                    typeFilter !== 'all'
                      ? 'bg-[#3A3A3A] text-white'
                      : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
                  }`}
                >
                  <span>{typeFilter === 'all' ? 'Type' : typeFilter}</span>
                  <ChevronDown size={14} className="text-[#A3A3A3]" />
                </button>
                {openMenu === 'type' && (
                  <div className="absolute left-0 mt-1.5 w-44 bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-1.5 z-40">
                    {(
                      [
                        ['all', 'All types'],
                        ['folder', 'Folders'],
                        ['image', 'Images'],
                        ['video', 'Videos'],
                        ['audio', 'Audio'],
                        ['document', 'Documents'],
                        ['pdf', 'PDFs'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          setTypeFilter(id);
                          setOpenMenu(null);
                        }}
                        className={`w-full px-3.5 py-1.5 text-left text-[13px] hover:bg-[#2A2A2A] flex items-center justify-between ${
                          typeFilter === id ? 'text-white font-semibold' : 'text-[#D4D4D4]'
                        }`}
                      >
                        <span>{label}</span>
                        {typeFilter === id && <Check size={13} />}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Last modified */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu((m) => (m === 'modified' ? null : 'modified'))}
                  className={`h-[30px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors ${
                    modifiedFilter !== 'all'
                      ? 'bg-[#3A3A3A] text-white'
                      : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
                  }`}
                >
                  <span>Last modified</span>
                  <ChevronDown size={14} className="text-[#A3A3A3]" />
                </button>
                {openMenu === 'modified' && (
                  <div className="absolute left-0 mt-1.5 w-44 bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-1.5 z-40">
                    {(
                      [
                        ['all', 'Any time'],
                        ['today', 'Today'],
                        ['7d', 'Last 7 days'],
                        ['30d', 'Last 30 days'],
                        ['year', 'This year'],
                        ['older', 'Older'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          setModifiedFilter(id);
                          setOpenMenu(null);
                        }}
                        className={`w-full px-3.5 py-1.5 text-left text-[13px] hover:bg-[#2A2A2A] flex items-center justify-between ${
                          modifiedFilter === id ? 'text-white font-semibold' : 'text-[#D4D4D4]'
                        }`}
                      >
                        <span>{label}</span>
                        {modifiedFilter === id && <Check size={13} />}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Date added */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu((m) => (m === 'added' ? null : 'added'))}
                  className={`h-[30px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors ${
                    addedFilter !== 'all'
                      ? 'bg-[#3A3A3A] text-white'
                      : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
                  }`}
                >
                  <span>Date added</span>
                  <ChevronDown size={14} className="text-[#A3A3A3]" />
                </button>
                {openMenu === 'added' && (
                  <div className="absolute left-0 mt-1.5 w-44 bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-1.5 z-40">
                    {(
                      [
                        ['all', 'Any time'],
                        ['today', 'Today'],
                        ['7d', 'Last 7 days'],
                        ['30d', 'Last 30 days'],
                        ['year', 'This year'],
                        ['older', 'Older'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          setAddedFilter(id);
                          setOpenMenu(null);
                        }}
                        className={`w-full px-3.5 py-1.5 text-left text-[13px] hover:bg-[#2A2A2A] flex items-center justify-between ${
                          addedFilter === id ? 'text-white font-semibold' : 'text-[#D4D4D4]'
                        }`}
                      >
                        <span>{label}</span>
                        {addedFilter === id && <Check size={13} />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="flex items-center gap-1 ml-auto text-[#D4D4D4]">
            <button
              type="button"
              onClick={() => setViewMode((m) => (m === 'grid' ? 'list' : 'grid'))}
              title={viewMode === 'grid' ? 'List view' : 'Grid view'}
              aria-label="Toggle bin layout"
              className="p-1.5 rounded hover:bg-[#242424] hover:text-white"
            >
              {viewMode === 'grid' ? <List size={18} /> : <LayoutGrid size={18} />}
            </button>
            <button
              type="button"
              onClick={() => setInfoOpen((v) => !v)}
              title="Info"
              aria-label="Toggle info drawer"
              className={`p-1.5 rounded transition-colors ${
                infoOpen ? 'bg-[#2B2B2B] text-white' : 'hover:bg-[#242424] hover:text-white'
              }`}
            >
              <Info size={18} />
            </button>
            {onToggleToolbarCollapsed && (
              <button
                type="button"
                onClick={onToggleToolbarCollapsed}
                title={toolbarCollapsed ? 'Expand toolbar' : 'Collapse toolbar'}
                aria-label={toolbarCollapsed ? 'Expand toolbar' : 'Collapse toolbar'}
                className="p-1.5 rounded hover:bg-[#242424] hover:text-white"
              >
                {toolbarCollapsed ? <ChevronsDown size={18} /> : <ChevronsUp size={18} />}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Blue Retention Info Banner matching screenshots 215519 / 215527 */}
      <div className="rounded-[6px] bg-[#0B4F78] border border-[#146597] px-4 py-2.5 mb-3 flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-2.5 text-[13px] text-white">
          <Info size={16} className="text-[#BAE6FD] shrink-0" />
          <span>
            Rubbish bin items older than {binRetentionDays} days are removed automatically
          </span>
        </div>
        {onOpenRetentionSettings && (
          <button
            type="button"
            onClick={onOpenRetentionSettings}
            className="text-[13px] font-semibold text-[#7DD3FC] hover:text-white hover:underline shrink-0"
          >
            Change
          </button>
        )}
      </div>

      <div className="flex-1 flex gap-5 min-h-0 overflow-hidden">
        <div className="flex-1 overflow-y-auto min-w-0">
          {totalItems === 0 ? (
            <div className="py-16 px-4 text-center border border-dashed border-[#2B2B2B] rounded-[6px]">
              <p className="text-[15px] font-semibold text-white mb-1">
                {totalRawItems > 0 ? 'No matching items in Rubbish bin' : 'Rubbish bin is empty'}
              </p>
              <p className="text-[13px] text-[#8E8E8E] max-w-md mx-auto">
                Deleted files and folders are held here so you can restore them or delete them
                permanently.
              </p>
            </div>
          ) : viewMode === 'grid' ? (
            <div>
              <div className="flex items-center gap-3 pb-2.5 mb-3 border-b border-[#222222]">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={allSelected ? true : someSelected ? 'mixed' : false}
                  aria-label="Select all trashed items"
                  onClick={() =>
                    setSelectedIds(allSelected ? new Set() : new Set(allRowKeys))
                  }
                  className={`w-4 h-4 rounded-[2px] border flex items-center justify-center ${
                    allSelected || someSelected
                      ? 'bg-white border-white text-[#141414]'
                      : 'border-[#737373] hover:border-white'
                  }`}
                >
                  {allSelected ? (
                    <Check size={11} strokeWidth={3} />
                  ) : someSelected ? (
                    <Minus size={11} strokeWidth={3} />
                  ) : null}
                </button>
                <button
                  type="button"
                  onClick={() => setSortAsc((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#A3A3A3] hover:text-white"
                >
                  {sortAsc ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
                  <span>Name</span>
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
                {trashedFolders.map((folder) => {
                  const key = `folder:${folder.id}`;
                  const selected = selectedIds.has(key);
                  const displayName = getDisplayFolderName(folder);
                  return (
                    <div
                      key={folder.id}
                      onClick={() => setActiveKey(key)}
                      className={`group rounded-[6px] border overflow-hidden transition-colors cursor-pointer ${
                        selected
                          ? 'bg-[#211A1A] border-[#D91B23]'
                          : 'bg-[#1B1B1B] border-[#262626] hover:border-[#404040]'
                      }`}
                    >
                      <div className="relative aspect-[4/3] bg-[#161616] flex items-center justify-center">
                        <FolderGraphic variant={folder.iconVariant} size={46} />
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={selected}
                          aria-label={`Select ${displayName}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSelect(key);
                          }}
                          className={`absolute top-2 left-2 w-4 h-4 rounded-[2px] border flex items-center justify-center transition-opacity ${
                            selected
                              ? 'bg-white border-white text-[#141414] opacity-100'
                              : selectedIds.size > 0
                                ? 'bg-black/65 border-[#D4D4D4] opacity-100'
                                : 'bg-black/65 border-[#D4D4D4] opacity-0 group-hover:opacity-100 focus:opacity-100'
                          }`}
                        >
                          {selected && <Check size={11} strokeWidth={3} />}
                        </button>
                        <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRestoreFolder(folder);
                            }}
                            title="Restore"
                            aria-label={`Restore ${displayName}`}
                            className="p-1.5 rounded bg-black/75 text-white hover:bg-black"
                          >
                            <RotateCcw size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteFolderPermanently(folder);
                            }}
                            title="Delete permanently"
                            aria-label={`Delete ${displayName} permanently`}
                            className="p-1.5 rounded bg-black/75 text-[#F87171] hover:bg-[#D91B23] hover:text-white"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                      <div className="p-2.5">
                        <p className="text-[13px] font-medium text-white truncate">
                          {displayName}
                        </p>
                      </div>
                    </div>
                  );
                })}

                {trashedFiles.map((file) => {
                  const key = `file:${file.id}`;
                  const selected = selectedIds.has(key);
                  const displayName = getDisplayFileName(file);
                  return (
                    <div
                      key={file.id}
                      onClick={() => setActiveKey(key)}
                      className={`group rounded-[6px] border overflow-hidden transition-colors cursor-pointer ${
                        selected
                          ? 'bg-[#211A1A] border-[#D91B23]'
                          : 'bg-[#1B1B1B] border-[#262626] hover:border-[#404040]'
                      }`}
                    >
                      <div className="relative aspect-[4/3] bg-[#161616] overflow-hidden">
                        <BinThumbnail file={file} />
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={selected}
                          aria-label={`Select ${displayName}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSelect(key);
                          }}
                          className={`absolute top-2 left-2 w-4 h-4 rounded-[2px] border flex items-center justify-center transition-opacity ${
                            selected
                              ? 'bg-white border-white text-[#141414] opacity-100'
                              : selectedIds.size > 0
                                ? 'bg-black/65 border-[#D4D4D4] opacity-100'
                                : 'bg-black/65 border-[#D4D4D4] opacity-0 group-hover:opacity-100 focus:opacity-100'
                          }`}
                        >
                          {selected && <Check size={11} strokeWidth={3} />}
                        </button>
                        <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRestoreFile(file);
                            }}
                            title="Restore"
                            aria-label={`Restore ${displayName}`}
                            className="p-1.5 rounded bg-black/75 text-white hover:bg-black"
                          >
                            <RotateCcw size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteFilePermanently(file);
                            }}
                            title="Delete permanently"
                            aria-label={`Delete ${displayName} permanently`}
                            className="p-1.5 rounded bg-black/75 text-[#F87171] hover:bg-[#D91B23] hover:text-white"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                      <div className="p-2.5">
                        <p className="text-[13px] font-medium text-white truncate" title={displayName}>
                          {displayName}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left min-w-[650px]">
                <thead>
                  <tr className="h-[40px] border-b border-[#262626] text-[12px] font-medium text-[#A3A3A3]">
                    <th className="w-10 pl-2 pr-2">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={allSelected ? true : someSelected ? 'mixed' : false}
                        aria-label="Select all trashed items"
                        onClick={() =>
                          setSelectedIds(allSelected ? new Set() : new Set(allRowKeys))
                        }
                        className={`w-4 h-4 rounded-[2px] border flex items-center justify-center ${
                          allSelected || someSelected
                            ? 'bg-white border-white text-[#141414]'
                            : 'border-[#737373] hover:border-white'
                        }`}
                      >
                        {allSelected ? (
                          <Check size={11} strokeWidth={3} />
                        ) : someSelected ? (
                          <Minus size={11} strokeWidth={3} />
                        ) : null}
                      </button>
                    </th>
                    <th className="py-2 pr-4">
                      <button
                        type="button"
                        onClick={() => setSortAsc((v) => !v)}
                        className="inline-flex items-center gap-1.5 hover:text-white"
                      >
                        {sortAsc ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
                        <span>Name</span>
                      </button>
                    </th>
                    <th className="w-40 py-2 pr-4">Deleted on</th>
                    <th className="w-24 py-2 pr-4">Type</th>
                    <th className="w-24 py-2 pr-4">Size</th>
                    <th className="w-44 text-right py-2">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {trashedFolders.map((folder) => {
                    const key = `folder:${folder.id}`;
                    const checked = selectedIds.has(key);
                    const displayName = getDisplayFolderName(folder);
                    return (
                      <tr
                        key={folder.id}
                        onClick={() => setActiveKey(key)}
                        className={`group h-[44px] border-b border-[#1E1E1E] transition-colors ${
                          checked ? 'bg-[#211A1A]' : 'hover:bg-[#1C1C1C]'
                        }`}
                      >
                        <td className="pl-2 pr-2">
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={checked}
                            aria-label={`Select ${displayName}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSelect(key);
                            }}
                            className={`w-4 h-4 rounded-[2px] border flex items-center justify-center ${
                              checked
                                ? 'bg-white border-white text-[#141414]'
                                : 'border-[#666666] opacity-0 group-hover:opacity-100 focus:opacity-100'
                            }`}
                          >
                            {checked && <Check size={11} strokeWidth={3} />}
                          </button>
                        </td>
                        <td className="pr-4 max-w-[300px]">
                          <div className="flex items-center gap-3">
                            <FolderGraphic variant={folder.iconVariant} size={19} />
                            <span className="text-[13.5px] text-[#F2F2F2] truncate">
                              {displayName}
                            </span>
                          </div>
                        </td>
                        <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums">
                          {folder.deletedAt ? formatDateTime(folder.deletedAt) : '—'}
                        </td>
                        <td className="pr-4 text-[13px] text-[#B3B3B3]">Folder</td>
                        <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums">—</td>
                        <td className="text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onRestoreFolder(folder)}
                              className="h-[28px] px-2.5 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-[12px] text-white inline-flex items-center gap-1.5"
                            >
                              <RotateCcw size={12} />
                              <span>Restore</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteFolderPermanently(folder)}
                              className="h-[28px] px-2.5 rounded-[4px] bg-[#262626] hover:bg-[#D91B23] text-[12px] text-[#F87171] hover:text-white inline-flex items-center gap-1.5 transition-colors"
                            >
                              <Trash2 size={12} />
                              <span>Delete</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  {trashedFiles.map((file) => {
                    const key = `file:${file.id}`;
                    const checked = selectedIds.has(key);
                    const displayName = getDisplayFileName(file);
                    return (
                      <tr
                        key={file.id}
                        onClick={() => setActiveKey(key)}
                        className={`group h-[44px] border-b border-[#1E1E1E] transition-colors ${
                          checked ? 'bg-[#211A1A]' : 'hover:bg-[#1C1C1C]'
                        }`}
                      >
                        <td className="pl-2 pr-2">
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={checked}
                            aria-label={`Select ${displayName}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSelect(key);
                            }}
                            className={`w-4 h-4 rounded-[2px] border flex items-center justify-center ${
                              checked
                                ? 'bg-white border-white text-[#141414]'
                                : 'border-[#666666] opacity-0 group-hover:opacity-100 focus:opacity-100'
                            }`}
                          >
                            {checked && <Check size={11} strokeWidth={3} />}
                          </button>
                        </td>
                        <td className="pr-4 max-w-[300px]">
                          <div className="flex items-center gap-3">
                            <FileTypeIcon category={file.category} name={displayName} size={18} />
                            <span className="text-[13.5px] text-[#F2F2F2] truncate">
                              {displayName}
                            </span>
                          </div>
                        </td>
                        <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums">
                          {file.deletedAt ? formatDateTime(file.deletedAt) : '—'}
                        </td>
                        <td className="pr-4 text-[13px] text-[#B3B3B3]">
                          {formatCategoryLabel(file.category)}
                        </td>
                        <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums">
                          {formatBytes(file.sizeBytes)}
                        </td>
                        <td className="text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onRestoreFile(file)}
                              className="h-[28px] px-2.5 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-[12px] text-white inline-flex items-center gap-1.5"
                            >
                              <RotateCcw size={12} />
                              <span>Restore</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteFilePermanently(file)}
                              className="h-[28px] px-2.5 rounded-[4px] bg-[#262626] hover:bg-[#D91B23] text-[12px] text-[#F87171] hover:text-white inline-flex items-center gap-1.5 transition-colors"
                            >
                              <Trash2 size={12} />
                              <span>Delete</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Optional Info Drawer */}
        {infoOpen && (
          <aside className="fixed inset-y-0 right-0 z-40 md:static flex flex-col w-72 bg-[#161616] border-l border-[#262626] pl-5 pr-3 md:pr-1 py-4 md:py-1 shrink-0 overflow-y-auto shadow-2xl md:shadow-none">
            <div className="flex items-center justify-between mb-4">
              <span className="text-[15px] font-bold text-white">Info</span>
              <button
                type="button"
                onClick={() => setInfoOpen(false)}
                aria-label="Close info panel"
                className="text-[#A3A3A3] hover:text-white p-1"
              >
                <X size={16} />
              </button>
            </div>
            {!inspectedItem ? (
              <p className="text-[13px] text-[#8A8A8A]">
                Select any item in Rubbish bin to view its details.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="h-[140px] rounded-[8px] bg-[#222222] overflow-hidden flex items-center justify-center">
                  {inspectedItem.kind === 'folder' ? (
                    <FolderGraphic variant={inspectedItem.item.iconVariant} size={44} />
                  ) : (
                    <BinThumbnail file={inspectedItem.item} />
                  )}
                </div>
                <p className="text-[14px] font-semibold text-white break-all">
                  {inspectedItem.kind === 'folder'
                    ? getDisplayFolderName(inspectedItem.item)
                    : getDisplayFileName(inspectedItem.item)}
                </p>
                <dl className="space-y-2 text-[12.5px]">
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#8A8A8A]">Type</dt>
                    <dd className="text-[#E5E5E5]">
                      {inspectedItem.kind === 'folder'
                        ? 'Folder'
                        : formatCategoryLabel(inspectedItem.item.category)}
                    </dd>
                  </div>
                  {inspectedItem.kind === 'file' && (
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#8A8A8A]">Size</dt>
                      <dd className="text-[#E5E5E5] tabular-nums">
                        {formatBytes(inspectedItem.item.sizeBytes)}
                      </dd>
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#8A8A8A]">Deleted</dt>
                    <dd className="text-[#E5E5E5] tabular-nums">
                      {inspectedItem.item.deletedAt
                        ? formatDateTime(inspectedItem.item.deletedAt)
                        : '—'}
                    </dd>
                  </div>
                </dl>
              </div>
            )}
          </aside>
        )}
      </div>
      </div>

      {confirmEmpty && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5">
            <h2 className="text-[15px] font-bold text-white mb-2">Empty Rubbish bin?</h2>
            <p className="text-[13.5px] text-[#A3A3A3] mb-5">
              This will permanently delete all {totalRawItems} items from storage and cannot be
              undone.
            </p>
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmEmpty(false)}
                className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleEmpty}
                className="h-[36px] px-4 rounded-[4px] bg-[#D91B23] hover:bg-[#B91C1C] disabled:opacity-50 text-white text-[13px] font-semibold"
              >
                {busy ? 'Deleting...' : 'Delete permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
