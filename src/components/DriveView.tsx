import { useMemo, useState, useRef, useEffect, DragEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  ChevronsUp,
  Columns3,
  Download,
  FolderPlus,
  Heart,
  ImagePlus,
  Info,
  LayoutGrid,
  List,
  ListPlus,
  MoreVertical,
  Pencil,
  Share2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  CloudFile,
  CloudFolder,
  FileCategory,
  SortDirection,
  SortField,
  ViewMode,
} from '../types/cloud';
import { formatBytes, formatCategoryLabel, formatDateTime } from '../lib/format';
import { FileTypeIcon, FolderGraphic } from './FileIcon';
import { cloudClient } from '../lib/cloudClient';
import {
  buildFolderMap,
  isDirectlyTrashedFolder,
  isFileEffectivelyTrashed,
  isFileTrashed,
  isFolderTrashed,
} from '../lib/trashUtils';

interface DriveViewProps {
  title: string;
  mode: 'drive' | 'recents' | 'favourites';
  folders: CloudFolder[];
  files: CloudFile[];
  currentFolderId: string | null;
  onOpenFolder: (folderId: string | null) => void;
  searchQuery: string;
  scopeActive: boolean;
  viewMode: ViewMode;
  onChangeViewMode: (mode: ViewMode) => void;
  loading: boolean;
  onUploadFiles: (files: File[]) => void;
  onOpenNewFolder: () => void;
  onToggleFolderFavorite: (folder: CloudFolder) => void;
  onToggleFileFavorite: (file: CloudFile) => void;
  onRenameFolder: (folder: CloudFolder) => void;
  onRenameFile: (file: CloudFile) => void;
  onTrashFolder: (folder: CloudFolder) => void;
  onTrashFile: (file: CloudFile) => void;
  onShareFolder: (folder: CloudFolder) => void;
  onShareFile: (file: CloudFile) => void;
  onPreviewFile: (file: CloudFile) => void;
  onDownloadFile: (file: CloudFile) => void;
  onAddToAlbum: (file: CloudFile) => void;
  onAddToPlaylist: (file: CloudFile) => void;
}

type DateFilter = 'all' | 'today' | '7d' | '30d';
type TypeFilter = 'all' | 'folder' | FileCategory;

function computeFolderSize(
  folderId: string,
  allFolders: CloudFolder[],
  allFiles: CloudFile[]
): number {
  let total = 0;
  for (const f of allFiles) {
    if (!isFileTrashed(f) && f.folderId === folderId) total += f.sizeBytes;
  }
  for (const sub of allFolders) {
    if (!isDirectlyTrashedFolder(sub) && sub.parentId === folderId) {
      total += computeFolderSize(sub.id, allFolders, allFiles);
    }
  }
  return total;
}

function matchesDateFilter(iso: string, filter: DateFilter): boolean {
  if (filter === 'all') return true;
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return false;
  const now = Date.now();
  if (filter === 'today') {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return ts >= start.getTime();
  }
  if (filter === '7d') return now - ts <= 7 * 24 * 60 * 60 * 1000;
  if (filter === '30d') return now - ts <= 30 * 24 * 60 * 60 * 1000;
  return true;
}

function ThumbnailPreview({ file }: { file: CloudFile }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let createdBlob: string | null = null;
    if (file.category === 'image') {
      cloudClient
        .getFileObjectUrl(file)
        .then((u) => {
          if (!active) {
            if (u.startsWith('blob:')) URL.revokeObjectURL(u);
            return;
          }
          if (u.startsWith('blob:')) createdBlob = u;
          setUrl(u);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
      if (createdBlob) URL.revokeObjectURL(createdBlob);
    };
  }, [file]);

  if (file.category === 'image' && url) {
    return (
      <img
        src={url}
        alt={file.name}
        referrerPolicy="no-referrer"
        className="w-full h-full object-cover"
      />
    );
  }
  return (
    <div className="w-full h-full flex items-center justify-center bg-[#181818]">
      <FileTypeIcon category={file.category} name={file.name} size={34} />
    </div>
  );
}

export function DriveView({
  title,
  mode,
  folders,
  files,
  currentFolderId,
  onOpenFolder,
  searchQuery,
  scopeActive,
  viewMode,
  onChangeViewMode,
  loading,
  onUploadFiles,
  onOpenNewFolder,
  onToggleFolderFavorite,
  onToggleFileFavorite,
  onRenameFolder,
  onRenameFile,
  onTrashFolder,
  onTrashFile,
  onShareFolder,
  onShareFile,
  onPreviewFile,
  onDownloadFile,
  onAddToAlbum,
  onAddToPlaylist,
}: DriveViewProps) {
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [modifiedFilter, setModifiedFilter] = useState<DateFilter>('all');
  const [addedFilter, setAddedFilter] = useState<DateFilter>('all');
  const [openDropdown, setOpenDropdown] = useState<'type' | 'modified' | 'added' | null>(null);
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortDir, setSortDir] = useState<SortDirection>('asc');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [menuRowId, setMenuRowId] = useState<string | null>(null);
  const [draggingOver, setDraggingOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const filterBarRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (filterBarRef.current && !filterBarRef.current.contains(e.target as Node)) {
        setOpenDropdown(null);
      }
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuRowId(null);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Build breadcrumb trail
  const breadcrumbs = useMemo(() => {
    if (mode !== 'drive') return [];
    const trail: CloudFolder[] = [];
    let cursor = currentFolderId;
    const map = new Map(folders.map((f) => [f.id, f]));
    while (cursor) {
      const f = map.get(cursor);
      if (!f) break;
      trail.unshift(f);
      cursor = f.parentId;
    }
    return trail;
  }, [mode, currentFolderId, folders]);

  const folderMap = useMemo(() => buildFolderMap(folders), [folders]);

  const activeFolders = useMemo(
    () => folders.filter((f) => !isFolderTrashed(f, folderMap)),
    [folders, folderMap]
  );
  const activeFiles = useMemo(
    () => files.filter((f) => !isFileEffectivelyTrashed(f, folderMap)),
    [files, folderMap]
  );

  const { visibleFolders, visibleFiles } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const isGlobalSearch = Boolean(q && !scopeActive);

    let fList = activeFolders.filter((folder) => {
      if (mode === 'favourites') return folder.isFavorite;
      if (mode === 'recents') return false;
      if (isGlobalSearch) return true;
      return folder.parentId === currentFolderId;
    });

    let fileList = activeFiles.filter((file) => {
      if (mode === 'favourites') return file.isFavorite;
      if (mode === 'recents') return true;
      if (isGlobalSearch) return true;
      return file.folderId === currentFolderId;
    });

    if (q) {
      fList = fList.filter((f) => f.name.toLowerCase().includes(q));
      fileList = fileList.filter((f) => f.name.toLowerCase().includes(q));
    }

    if (typeFilter !== 'all') {
      if (typeFilter === 'folder') {
        fileList = [];
      } else {
        fList = [];
        fileList = fileList.filter((f) => f.category === typeFilter);
      }
    }

    if (modifiedFilter !== 'all') {
      fList = fList.filter((f) => matchesDateFilter(f.updatedAt, modifiedFilter));
      fileList = fileList.filter((f) => matchesDateFilter(f.updatedAt, modifiedFilter));
    }

    if (addedFilter !== 'all') {
      fList = fList.filter((f) => matchesDateFilter(f.createdAt, addedFilter));
      fileList = fileList.filter((f) => matchesDateFilter(f.createdAt, addedFilter));
    }

    const withSize = fList.map((folder) => ({
      ...folder,
      computedSizeBytes: computeFolderSize(folder.id, activeFolders, activeFiles),
    }));

    const dir = sortDir === 'asc' ? 1 : -1;
    withSize.sort((a, b) => {
      if (sortField === 'name') return a.name.localeCompare(b.name) * dir;
      if (sortField === 'created_at')
        return (new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()) * dir;
      if (sortField === 'updated_at')
        return (new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime()) * dir;
      if (sortField === 'size_bytes')
        return ((a.computedSizeBytes || 0) - (b.computedSizeBytes || 0)) * dir;
      return a.name.localeCompare(b.name) * dir;
    });

    fileList = [...fileList].sort((a, b) => {
      if (mode === 'recents' && sortField === 'name' && sortDir === 'asc') {
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      }
      if (sortField === 'name') return a.name.localeCompare(b.name) * dir;
      if (sortField === 'created_at')
        return (new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()) * dir;
      if (sortField === 'updated_at')
        return (new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime()) * dir;
      if (sortField === 'size_bytes') return (a.sizeBytes - b.sizeBytes) * dir;
      if (sortField === 'type') return a.category.localeCompare(b.category) * dir;
      return a.name.localeCompare(b.name) * dir;
    });

    return { visibleFolders: withSize, visibleFiles: fileList };
  }, [
    activeFolders,
    activeFiles,
    mode,
    currentFolderId,
    searchQuery,
    scopeActive,
    typeFilter,
    modifiedFilter,
    addedFilter,
    sortField,
    sortDir,
  ]);

  const allRowIds = [
    ...visibleFolders.map((f) => `folder:${f.id}`),
    ...visibleFiles.map((f) => `file:${f.id}`),
  ];

  const allSelected = allRowIds.length > 0 && allRowIds.every((id) => selectedIds.has(id));

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(allRowIds));
    }
  };

  const toggleSelectRow = (rowKey: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
    setActiveItemId(rowKey);
  };

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingOver(false);
    if (mode !== 'drive') return;
    const dropped = Array.from(e.dataTransfer.files || []);
    if (dropped.length > 0) onUploadFiles(dropped);
  };

  const inspectedItem = useMemo(() => {
    if (!activeItemId) return null;
    if (activeItemId.startsWith('folder:')) {
      const id = activeItemId.slice(7);
      const folder = visibleFolders.find((f) => f.id === id);
      return folder ? { kind: 'folder' as const, item: folder } : null;
    }
    if (activeItemId.startsWith('file:')) {
      const id = activeItemId.slice(5);
      const file = visibleFiles.find((f) => f.id === id);
      return file ? { kind: 'file' as const, item: file } : null;
    }
    return null;
  }, [activeItemId, visibleFolders, visibleFiles]);

  const hasFilters = typeFilter !== 'all' || modifiedFilter !== 'all' || addedFilter !== 'all';

  return (
    <div
      className={`flex-1 flex flex-col min-h-0 px-4 md:px-6 pt-2 pb-6 relative ${
        draggingOver ? 'ring-2 ring-inset ring-[#4A90E2]/70 bg-[#18202C]/30' : ''
      }`}
      onDragOver={(e) => {
        if (mode === 'drive') {
          e.preventDefault();
          setDraggingOver(true);
        }
      }}
      onDragLeave={() => setDraggingOver(false)}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files || []);
          if (picked.length > 0) onUploadFiles(picked);
          e.target.value = '';
        }}
      />

      {/* Primary Action Buttons matching exact screenshot */}
      <div className="flex items-center gap-3 mb-5 flex-wrap">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
        >
          <Upload size={16} strokeWidth={2.2} />
          <span>Upload</span>
        </button>

        {mode === 'drive' && (
          <button
            type="button"
            onClick={onOpenNewFolder}
            className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <FolderPlus size={16} strokeWidth={2} />
            <span>New folder</span>
          </button>
        )}

        {selectedIds.size > 0 && (
          <div className="ml-auto flex items-center gap-2">
            <span className="text-[12.5px] text-[#A3A3A3] tabular-nums mr-1">
              {selectedIds.size} selected
            </span>
            <button
              type="button"
              onClick={() => {
                for (const key of selectedIds) {
                  if (key.startsWith('folder:')) {
                    const f = visibleFolders.find((x) => x.id === key.slice(7));
                    if (f) onTrashFolder(f);
                  } else if (key.startsWith('file:')) {
                    const f = visibleFiles.find((x) => x.id === key.slice(5));
                    if (f) onTrashFile(f);
                  }
                }
                setSelectedIds(new Set());
              }}
              className="h-[32px] px-3 rounded-[4px] bg-[#2B2B2B] hover:bg-[#D91B23] text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Trash2 size={14} />
              <span>Move to bin</span>
            </button>
          </div>
        )}
      </div>

      {/* Title / Breadcrumb Row */}
      <div className="flex items-center gap-1.5 mb-4 min-h-[24px] flex-wrap">
        <button
          type="button"
          onClick={() => mode === 'drive' && onOpenFolder(null)}
          className={`text-[15px] font-bold tracking-tight transition-colors ${
            breadcrumbs.length > 0 ? 'text-[#A3A3A3] hover:text-white' : 'text-white'
          }`}
        >
          {title}
        </button>
        {breadcrumbs.map((crumb, idx) => {
          const isLast = idx === breadcrumbs.length - 1;
          return (
            <div key={crumb.id} className="flex items-center gap-1.5">
              <ChevronRight size={15} className="text-[#737373]" />
              <button
                type="button"
                onClick={() => onOpenFolder(crumb.id)}
                className={`text-[15px] font-bold tracking-tight transition-colors ${
                  isLast ? 'text-white' : 'text-[#A3A3A3] hover:text-white'
                }`}
              >
                {crumb.name}
              </button>
            </div>
          );
        })}
      </div>

      {/* Filter Pills + Right View Controls */}
      <div className="flex items-center justify-between gap-3 mb-3 flex-wrap" ref={filterBarRef}>
        <div className="flex items-center gap-2 flex-wrap">
          {/* Type Filter */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenDropdown((v) => (v === 'type' ? null : 'type'))}
              className={`h-[30px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                typeFilter !== 'all'
                  ? 'bg-[#3A3A3A] text-white'
                  : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
              }`}
            >
              <span>{typeFilter === 'all' ? 'Type' : formatCategoryLabel(typeFilter)}</span>
              <ChevronDown size={14} className="text-[#A3A3A3]" />
            </button>
            {openDropdown === 'type' && (
              <div className="absolute left-0 mt-1.5 w-44 bg-[#1E1E1E] border border-[#323232] rounded-[6px] shadow-xl py-1 z-30">
                {(
                  [
                    ['all', 'All types'],
                    ['folder', 'Folders'],
                    ['image', 'Images'],
                    ['video', 'Videos'],
                    ['pdf', 'PDFs'],
                    ['document', 'Documents'],
                    ['audio', 'Audio'],
                    ['archive', 'Archives'],
                  ] as [TypeFilter, string][]
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => {
                      setTypeFilter(val);
                      setOpenDropdown(null);
                    }}
                    className={`w-full px-3.5 py-1.5 text-left text-[13px] hover:bg-[#2A2A2A] ${
                      typeFilter === val ? 'text-white font-semibold' : 'text-[#D4D4D4]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Last modified Filter */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenDropdown((v) => (v === 'modified' ? null : 'modified'))}
              className={`h-[30px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                modifiedFilter !== 'all'
                  ? 'bg-[#3A3A3A] text-white'
                  : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
              }`}
            >
              <span>Last modified</span>
              <ChevronDown size={14} className="text-[#A3A3A3]" />
            </button>
            {openDropdown === 'modified' && (
              <div className="absolute left-0 mt-1.5 w-44 bg-[#1E1E1E] border border-[#323232] rounded-[6px] shadow-xl py-1 z-30">
                {(
                  [
                    ['all', 'Any time'],
                    ['today', 'Today'],
                    ['7d', 'Last 7 days'],
                    ['30d', 'Last 30 days'],
                  ] as [DateFilter, string][]
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => {
                      setModifiedFilter(val);
                      setOpenDropdown(null);
                    }}
                    className={`w-full px-3.5 py-1.5 text-left text-[13px] hover:bg-[#2A2A2A] ${
                      modifiedFilter === val ? 'text-white font-semibold' : 'text-[#D4D4D4]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Date added Filter */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenDropdown((v) => (v === 'added' ? null : 'added'))}
              className={`h-[30px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                addedFilter !== 'all'
                  ? 'bg-[#3A3A3A] text-white'
                  : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
              }`}
            >
              <span>Date added</span>
              <ChevronDown size={14} className="text-[#A3A3A3]" />
            </button>
            {openDropdown === 'added' && (
              <div className="absolute left-0 mt-1.5 w-44 bg-[#1E1E1E] border border-[#323232] rounded-[6px] shadow-xl py-1 z-30">
                {(
                  [
                    ['all', 'Any time'],
                    ['today', 'Today'],
                    ['7d', 'Last 7 days'],
                    ['30d', 'Last 30 days'],
                  ] as [DateFilter, string][]
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => {
                      setAddedFilter(val);
                      setOpenDropdown(null);
                    }}
                    className={`w-full px-3.5 py-1.5 text-left text-[13px] hover:bg-[#2A2A2A] ${
                      addedFilter === val ? 'text-white font-semibold' : 'text-[#D4D4D4]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setTypeFilter('all');
                setModifiedFilter('all');
                setAddedFilter('all');
              }}
              className="text-[12.5px] text-[#9A9A9A] hover:text-white px-2 py-1"
            >
              Clear
            </button>
          )}
        </div>

        {/* Right Toolbar Icons matching screenshot */}
        <div className="flex items-center gap-1 text-[#D4D4D4]">
          <button
            type="button"
            onClick={() => onChangeViewMode(viewMode === 'list' ? 'grid' : 'list')}
            title={viewMode === 'list' ? 'Grid view' : 'List view'}
            aria-label="Switch view layout"
            className="p-1.5 rounded hover:bg-[#242424] hover:text-white transition-colors"
          >
            {viewMode === 'list' ? <List size={18} /> : <LayoutGrid size={18} />}
          </button>
          <button
            type="button"
            onClick={() => setInspectorOpen((v) => !v)}
            title="Item details"
            aria-label="Toggle details panel"
            className={`p-1.5 rounded transition-colors ${
              inspectorOpen
                ? 'bg-[#2B2B2B] text-white'
                : 'hover:bg-[#242424] hover:text-white'
            }`}
          >
            <Info size={18} />
          </button>
          <button
            type="button"
            onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
            title="Toggle sort direction"
            aria-label="Toggle sort direction"
            className="p-1.5 rounded hover:bg-[#242424] hover:text-white transition-colors"
          >
            {sortDir === 'asc' ? <ChevronsUp size={18} /> : <ChevronsDown size={18} />}
          </button>
        </div>
      </div>

      {/* Main Content + Optional Right Details Drawer */}
      <div className="flex-1 flex gap-5 min-h-0 overflow-hidden">
        <div className="flex-1 overflow-y-auto min-w-0">
          {loading ? (
            <div className="divide-y divide-[#1E1E1E]">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="h-[42px] flex items-center gap-4 px-2 animate-pulse">
                  <div className="w-4 h-4 bg-[#262626] rounded-[2px]" />
                  <div className="w-5 h-5 bg-[#2A2A2A] rounded" />
                  <div className="h-3.5 bg-[#262626] rounded w-48" />
                  <div className="ml-auto h-3.5 bg-[#222222] rounded w-28" />
                </div>
              ))}
            </div>
          ) : visibleFolders.length === 0 && visibleFiles.length === 0 ? (
            <div className="py-16 px-4 text-center border border-dashed border-[#2B2B2B] rounded-[6px] mt-2">
              <p className="text-[15px] font-semibold text-white mb-1">
                {searchQuery || hasFilters
                  ? 'No matching items found'
                  : mode === 'favourites'
                    ? 'No favourites yet'
                    : mode === 'recents'
                      ? 'No recent files yet'
                      : 'This folder is empty'}
              </p>
              <p className="text-[13px] text-[#8E8E8E] mb-5 max-w-md mx-auto">
                {searchQuery || hasFilters
                  ? 'Try clearing your search or filter criteria.'
                  : mode === 'drive'
                    ? 'Drag and drop files anywhere here, or use Upload and New folder above.'
                    : 'Files you upload or star in Cloud drive will appear here.'}
              </p>
              {mode === 'drive' && !searchQuery && !hasFilters && (
                <div className="inline-flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2"
                  >
                    <Upload size={15} />
                    <span>Upload files</span>
                  </button>
                  <button
                    type="button"
                    onClick={onOpenNewFolder}
                    className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white font-semibold text-[13.5px] inline-flex items-center gap-2"
                  >
                    <FolderPlus size={15} />
                    <span>New folder</span>
                  </button>
                </div>
              )}
            </div>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5 pt-1">
              {visibleFolders.map((folder) => {
                const rowKey = `folder:${folder.id}`;
                const selected = selectedIds.has(rowKey);
                return (
                  <div
                    key={folder.id}
                    onClick={() => setActiveItemId(rowKey)}
                    onDoubleClick={() => onOpenFolder(folder.id)}
                    className={`group rounded-[6px] border p-3.5 transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[#252525] border-[#606060]'
                        : 'bg-[#1B1B1B] border-[#2A2A2A] hover:border-[#404040]'
                    }`}
                  >
                    <div className="flex items-start justify-between mb-3">
                      <FolderGraphic variant={folder.iconVariant} size={30} />
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleFolderFavorite(folder);
                          }}
                          aria-label="Toggle favourite"
                          className="p-1 text-[#888888] hover:text-white"
                        >
                          <Heart
                            size={15}
                            className={folder.isFavorite ? 'fill-white text-white' : ''}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onTrashFolder(folder);
                          }}
                          aria-label="Move folder to bin"
                          className="p-1 text-[#888888] hover:text-[#F87171]"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenFolder(folder.id);
                      }}
                      className="text-left w-full text-[13.5px] font-medium text-white truncate hover:underline"
                    >
                      {folder.name}
                    </button>
                    <p className="text-[12px] text-[#8A8A8A] mt-0.5 tabular-nums">
                      Folder · {formatBytes(folder.computedSizeBytes || 0)}
                    </p>
                  </div>
                );
              })}

              {visibleFiles.map((file) => {
                const rowKey = `file:${file.id}`;
                const selected = selectedIds.has(rowKey);
                return (
                  <div
                    key={file.id}
                    onClick={() => setActiveItemId(rowKey)}
                    onDoubleClick={() => onPreviewFile(file)}
                    className={`group rounded-[6px] border overflow-hidden transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[#252525] border-[#606060]'
                        : 'bg-[#1B1B1B] border-[#2A2A2A] hover:border-[#404040]'
                    }`}
                  >
                    <div className="aspect-[4/3] bg-[#171717] relative overflow-hidden">
                      <ThumbnailPreview file={file} />
                      <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDownloadFile(file);
                          }}
                          aria-label="Download"
                          className="p-1.5 rounded bg-black/75 text-white hover:bg-black"
                        >
                          <Download size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onShareFile(file);
                          }}
                          aria-label="Share"
                          className="p-1.5 rounded bg-black/75 text-white hover:bg-black"
                        >
                          <Share2 size={14} />
                        </button>
                      </div>
                    </div>
                    <div className="p-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[13px] font-medium text-white truncate">{file.name}</p>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleFileFavorite(file);
                          }}
                          aria-label="Toggle favourite"
                          className="text-[#888888] hover:text-white shrink-0"
                        >
                          <Heart
                            size={14}
                            className={file.isFavorite ? 'fill-white text-white' : ''}
                          />
                        </button>
                      </div>
                      <p className="text-[11.5px] text-[#8A8A8A] mt-0.5 tabular-nums">
                        {formatCategoryLabel(file.category)} · {formatBytes(file.sizeBytes)}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            /* Exact Data Table matching Reference Screenshot */
            <div className="w-full overflow-x-auto">
              <table className="w-full border-collapse text-left min-w-[680px]">
                <thead>
                  <tr className="h-[40px] border-b border-[#262626] text-[12px] font-medium text-[#A3A3A3] select-none">
                    <th className="w-10 pl-2 pr-2">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={allSelected}
                        aria-label="Select all items"
                        onClick={toggleSelectAll}
                        className={`w-4 h-4 rounded-[2px] border flex items-center justify-center transition-colors ${
                          allSelected
                            ? 'bg-white border-white text-[#141414]'
                            : 'border-[#737373] hover:border-white'
                        }`}
                      >
                        {allSelected && <span className="text-[10px] font-bold leading-none">✓</span>}
                      </button>
                    </th>
                    <th className="py-2 pr-4">
                      <button
                        type="button"
                        onClick={() => handleSort('name')}
                        className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
                      >
                        {sortField === 'name' && sortDir === 'desc' ? (
                          <ArrowUp size={13} />
                        ) : (
                          <ArrowDown size={13} />
                        )}
                        <span>Name</span>
                      </button>
                    </th>
                    <th className="w-12 text-center py-2">
                      <span className="inline-flex items-center justify-center" title="Favourites">
                        <Heart size={13} className="fill-white text-white" />
                      </span>
                    </th>
                    <th className="w-44 py-2 pr-4">
                      <button
                        type="button"
                        onClick={() => handleSort('created_at')}
                        className="hover:text-white transition-colors"
                      >
                        Date added
                      </button>
                    </th>
                    <th className="w-28 py-2 pr-4">
                      <button
                        type="button"
                        onClick={() => handleSort('type')}
                        className="hover:text-white transition-colors"
                      >
                        Type
                      </button>
                    </th>
                    <th className="w-28 py-2 pr-4">
                      <button
                        type="button"
                        onClick={() => handleSort('size_bytes')}
                        className="hover:text-white transition-colors"
                      >
                        Size
                      </button>
                    </th>
                    <th className="w-10 text-right pr-2">
                      <span className="inline-flex items-center justify-end text-[#A3A3A3]">
                        <Columns3 size={14} />
                      </span>
                    </th>
                  </tr>
                </thead>

                <tbody>
                  {visibleFolders.map((folder) => {
                    const rowKey = `folder:${folder.id}`;
                    const checked = selectedIds.has(rowKey);
                    const isMenuOpen = menuRowId === rowKey;
                    return (
                      <tr
                        key={folder.id}
                        onClick={() => setActiveItemId(rowKey)}
                        className={`group h-[42px] border-b border-[#1E1E1E] transition-colors ${
                          checked ? 'bg-[#222222]' : 'hover:bg-[#1C1C1C]'
                        }`}
                      >
                        <td className="pl-2 pr-2">
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={checked}
                            aria-label={`Select ${folder.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSelectRow(rowKey);
                            }}
                            className={`w-4 h-4 rounded-[2px] border flex items-center justify-center transition-opacity ${
                              checked
                                ? 'bg-white border-white text-[#141414] opacity-100'
                                : 'border-[#666666] opacity-0 group-hover:opacity-100 focus:opacity-100'
                            }`}
                          >
                            {checked && <span className="text-[10px] font-bold leading-none">✓</span>}
                          </button>
                        </td>

                        <td className="pr-4 max-w-[320px]">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenFolder(folder.id);
                            }}
                            className="flex items-center gap-3 w-full text-left py-1 focus-visible:outline-none focus-visible:underline"
                          >
                            <FolderGraphic variant={folder.iconVariant} size={19} />
                            <span className="text-[13.5px] text-[#F2F2F2] truncate">
                              {folder.name}
                            </span>
                          </button>
                        </td>

                        <td className="text-center">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleFolderFavorite(folder);
                            }}
                            aria-label={
                              folder.isFavorite ? 'Remove from favourites' : 'Add to favourites'
                            }
                            className="p-1 text-[#737373] hover:text-white transition-colors"
                          >
                            <Heart
                              size={14}
                              className={folder.isFavorite ? 'fill-white text-white' : ''}
                            />
                          </button>
                        </td>

                        <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums whitespace-nowrap">
                          {formatDateTime(folder.createdAt)}
                        </td>

                        <td className="pr-4 text-[13px] text-[#B3B3B3] whitespace-nowrap">
                          Folder
                        </td>

                        <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums whitespace-nowrap">
                          {formatBytes(folder.computedSizeBytes || 0)}
                        </td>

                        <td className="text-right pr-2 relative">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMenuRowId(isMenuOpen ? null : rowKey);
                            }}
                            aria-label={`Actions for ${folder.name}`}
                            className="p-1.5 rounded text-[#8E8E8E] hover:text-white hover:bg-[#2B2B2B]"
                          >
                            <MoreVertical size={15} />
                          </button>

                          {isMenuOpen && (
                            <div
                              ref={menuRef}
                              className="absolute right-2 top-9 w-48 bg-[#1E1E1E] border border-[#323232] rounded-[6px] shadow-xl py-1 z-30 text-left"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setMenuRowId(null);
                                  onShareFolder(folder);
                                }}
                                className="w-full px-3.5 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                              >
                                <Share2 size={14} />
                                <span>Share link</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setMenuRowId(null);
                                  onRenameFolder(folder);
                                }}
                                className="w-full px-3.5 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                              >
                                <Pencil size={14} />
                                <span>Rename</span>
                              </button>
                              <div className="my-1 border-t border-[#2C2C2C]" />
                              <button
                                type="button"
                                onClick={() => {
                                  setMenuRowId(null);
                                  onTrashFolder(folder);
                                }}
                                className="w-full px-3.5 py-2 text-[13px] text-[#F87171] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                              >
                                <Trash2 size={14} />
                                <span>Move to Recycle bin</span>
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}

                  {visibleFiles.map((file) => {
                    const rowKey = `file:${file.id}`;
                    const checked = selectedIds.has(rowKey);
                    const isMenuOpen = menuRowId === rowKey;
                    return (
                      <tr
                        key={file.id}
                        onClick={() => setActiveItemId(rowKey)}
                        className={`group h-[42px] border-b border-[#1E1E1E] transition-colors ${
                          checked ? 'bg-[#222222]' : 'hover:bg-[#1C1C1C]'
                        }`}
                      >
                        <td className="pl-2 pr-2">
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={checked}
                            aria-label={`Select ${file.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSelectRow(rowKey);
                            }}
                            className={`w-4 h-4 rounded-[2px] border flex items-center justify-center transition-opacity ${
                              checked
                                ? 'bg-white border-white text-[#141414] opacity-100'
                                : 'border-[#666666] opacity-0 group-hover:opacity-100 focus:opacity-100'
                            }`}
                          >
                            {checked && <span className="text-[10px] font-bold leading-none">✓</span>}
                          </button>
                        </td>

                        <td className="pr-4 max-w-[320px]">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onPreviewFile(file);
                            }}
                            className="flex items-center gap-3 w-full text-left py-1 focus-visible:outline-none focus-visible:underline"
                          >
                            <FileTypeIcon category={file.category} name={file.name} size={18} />
                            <span className="text-[13.5px] text-[#F2F2F2] truncate">
                              {file.name}
                            </span>
                          </button>
                        </td>

                        <td className="text-center">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleFileFavorite(file);
                            }}
                            aria-label={
                              file.isFavorite ? 'Remove from favourites' : 'Add to favourites'
                            }
                            className="p-1 text-[#737373] hover:text-white transition-colors"
                          >
                            <Heart
                              size={14}
                              className={file.isFavorite ? 'fill-white text-white' : ''}
                            />
                          </button>
                        </td>

                        <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums whitespace-nowrap">
                          {formatDateTime(file.createdAt)}
                        </td>

                        <td className="pr-4 text-[13px] text-[#B3B3B3] whitespace-nowrap">
                          {formatCategoryLabel(file.category)}
                        </td>

                        <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums whitespace-nowrap">
                          {formatBytes(file.sizeBytes)}
                        </td>

                        <td className="text-right pr-2 relative">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMenuRowId(isMenuOpen ? null : rowKey);
                            }}
                            aria-label={`Actions for ${file.name}`}
                            className="p-1.5 rounded text-[#8E8E8E] hover:text-white hover:bg-[#2B2B2B]"
                          >
                            <MoreVertical size={15} />
                          </button>

                          {isMenuOpen && (
                            <div
                              ref={menuRef}
                              className="absolute right-2 top-9 w-52 bg-[#1E1E1E] border border-[#323232] rounded-[6px] shadow-xl py-1 z-30 text-left"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setMenuRowId(null);
                                  onDownloadFile(file);
                                }}
                                className="w-full px-3.5 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                              >
                                <Download size={14} />
                                <span>Download</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setMenuRowId(null);
                                  onShareFile(file);
                                }}
                                className="w-full px-3.5 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                              >
                                <Share2 size={14} />
                                <span>Share link</span>
                              </button>
                              {file.category === 'image' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMenuRowId(null);
                                    onAddToAlbum(file);
                                  }}
                                  className="w-full px-3.5 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                >
                                  <ImagePlus size={14} />
                                  <span>Add to album</span>
                                </button>
                              )}
                              {(file.category === 'video' || file.category === 'audio') && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMenuRowId(null);
                                    onAddToPlaylist(file);
                                  }}
                                  className="w-full px-3.5 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                >
                                  <ListPlus size={14} />
                                  <span>Add to playlist</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setMenuRowId(null);
                                  onRenameFile(file);
                                }}
                                className="w-full px-3.5 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                              >
                                <Pencil size={14} />
                                <span>Rename</span>
                              </button>
                              <div className="my-1 border-t border-[#2C2C2C]" />
                              <button
                                type="button"
                                onClick={() => {
                                  setMenuRowId(null);
                                  onTrashFile(file);
                                }}
                                className="w-full px-3.5 py-2 text-[13px] text-[#F87171] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                              >
                                <Trash2 size={14} />
                                <span>Move to Recycle bin</span>
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Optional Details Inspector Drawer */}
        {inspectorOpen && (
          <aside className="hidden lg:flex flex-col w-72 bg-[#1A1A1A] border border-[#2A2A2A] rounded-[6px] p-4 shrink-0 overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-[#282828] mb-4">
              <span className="text-[13.5px] font-semibold text-white">Details</span>
              <button
                type="button"
                onClick={() => setInspectorOpen(false)}
                aria-label="Close details"
                className="text-[#888888] hover:text-white p-1"
              >
                <X size={15} />
              </button>
            </div>
            {!inspectedItem ? (
              <p className="text-[13px] text-[#8A8A8A]">
                Select any file or folder row to inspect its properties.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center gap-3">
                  {inspectedItem.kind === 'folder' ? (
                    <FolderGraphic variant={inspectedItem.item.iconVariant} size={28} />
                  ) : (
                    <FileTypeIcon
                      category={inspectedItem.item.category}
                      name={inspectedItem.item.name}
                      size={26}
                    />
                  )}
                  <p className="text-[14px] font-semibold text-white break-all">
                    {inspectedItem.item.name}
                  </p>
                </div>

                <dl className="space-y-2.5 text-[12.5px]">
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#8A8A8A]">Type</dt>
                    <dd className="text-[#E5E5E5]">
                      {inspectedItem.kind === 'folder'
                        ? 'Folder'
                        : formatCategoryLabel(inspectedItem.item.category)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#8A8A8A]">Size</dt>
                    <dd className="text-[#E5E5E5] tabular-nums">
                      {inspectedItem.kind === 'folder'
                        ? formatBytes(inspectedItem.item.computedSizeBytes || 0)
                        : formatBytes(inspectedItem.item.sizeBytes)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#8A8A8A]">Date added</dt>
                    <dd className="text-[#E5E5E5] tabular-nums">
                      {formatDateTime(inspectedItem.item.createdAt)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#8A8A8A]">Last modified</dt>
                    <dd className="text-[#E5E5E5] tabular-nums">
                      {formatDateTime(inspectedItem.item.updatedAt)}
                    </dd>
                  </div>
                </dl>

                <div className="pt-3 border-t border-[#282828] flex flex-col gap-2">
                  {inspectedItem.kind === 'file' && (
                    <button
                      type="button"
                      onClick={() => onDownloadFile(inspectedItem.item)}
                      className="w-full py-2 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13px] font-semibold"
                    >
                      Download
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      inspectedItem.kind === 'folder'
                        ? onShareFolder(inspectedItem.item)
                        : onShareFile(inspectedItem.item)
                    }
                    className="w-full py-2 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium"
                  >
                    Share link
                  </button>
                </div>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
