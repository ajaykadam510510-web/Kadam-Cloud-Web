import { useMemo, useState, useRef, useEffect, DragEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  ChevronsUp,
  CircleArrowDown,
  CloudDownload,
  Columns3,
  Copy,
  Download,
  File,
  FileText,
  FileType,
  Folder,
  FolderPlus,
  Heart,
  HeartCrack,
  Image as ImageIcon,
  ImagePlus,
  Info,
  LayoutGrid,
  Link2,
  List,
  ListPlus,
  Lock,
  Mic,
  Minus,
  MoreHorizontal,
  MoreVertical,
  Move,
  Pencil,
  Plus,
  Presentation,
  Rows3,
  Share2,
  SlidersHorizontal,
  Table,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  CloudFile,
  CloudFolder,
  SortDirection,
  SortField,
  ViewMode,
} from '../types/cloud';
import { formatBytes, formatCategoryLabel, formatDateTime } from '../lib/format';
import { FileTypeIcon, FolderGraphic } from './FileIcon';
import { FolderDestinationModal } from './Modals';
import { MobileBottomSheet, MobileRadioCircle } from './MobileBottomSheet';
import { useResolvedImageUrl } from '../lib/heicPreview';
import {
  buildFolderMap,
  collectDescendantFolderIds,
  isDirectlyTrashedFolder,
  isFileEffectivelyTrashed,
  isFileTrashed,
  isFolderTrashed,
} from '../lib/trashUtils';

const LABEL_COLORS = [
  { id: 'red', hex: '#EF4444', name: 'Red' },
  { id: 'orange', hex: '#F59E0B', name: 'Orange' },
  { id: 'yellow', hex: '#EAB308', name: 'Yellow' },
  { id: 'green', hex: '#22C55E', name: 'Green' },
  { id: 'blue', hex: '#3B82F6', name: 'Blue' },
  { id: 'purple', hex: '#A855F7', name: 'Purple' },
  { id: 'gray', hex: '#737373', name: 'Gray' },
] as const;

const LABELS_STORAGE_KEY = 'kadam_item_labels_v1';
const TAGS_STORAGE_KEY = 'kadam_item_tags_v1';
const DENSITY_STORAGE_KEY = 'kadam_drive_list_density_v1';
const COLUMNS_STORAGE_KEY = 'kadam_drive_columns_v1';

type ListDensity = 'compact' | 'list';
type ColumnKey =
  | 'label'
  | 'dateAdded'
  | 'lastModified'
  | 'type'
  | 'size'
  | 'versions'
  | 'duration'
  | 'location';

type VisibleColumnsState = Record<ColumnKey, boolean>;

const DEFAULT_VISIBLE_COLUMNS: VisibleColumnsState = {
  label: false,
  dateAdded: true,
  lastModified: false,
  type: true,
  size: true,
  versions: false,
  duration: false,
  location: false,
};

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
  onDropFiles?: (files: File[], targetFolderId: string | null) => void;
  onOpenNewFolder: () => void;
  onOpenRemoteImport?: () => void;
  onToggleFolderFavorite: (folder: CloudFolder) => void;
  onToggleFileFavorite: (file: CloudFile) => void;
  onRenameFolder: (folder: CloudFolder) => void;
  onRenameFile: (file: CloudFile) => void;
  onTrashFolder: (folder: CloudFolder) => void;
  onTrashFile: (file: CloudFile) => void;
  onBulkTrash?: (folders: CloudFolder[], files: CloudFile[]) => Promise<void>;
  onBulkFavorite?: (
    folders: CloudFolder[],
    files: CloudFile[],
    isFavorite: boolean
  ) => Promise<void>;
  onMoveItems?: (
    folders: CloudFolder[],
    files: CloudFile[],
    targetFolderId: string | null
  ) => Promise<void>;
  onCopyItems?: (
    folders: CloudFolder[],
    files: CloudFile[],
    targetFolderId: string | null
  ) => Promise<void>;
  onShareFolder: (folder: CloudFolder) => void;
  onShareFile: (file: CloudFile) => void;
  onPreviewFile: (file: CloudFile, contextFiles?: CloudFile[]) => void;
  onDownloadFile: (file: CloudFile) => void;
  onAddToAlbum: (file: CloudFile) => void;
  onAddToPlaylist: (file: CloudFile) => void;
  toolbarCollapsed?: boolean;
  onToggleToolbarCollapsed?: () => void;
  showRecentActivity?: boolean;
  recentActorName?: string;
  onEnableRecentActivity?: () => Promise<void>;
  onNavigateToDriveFolder?: (folderId: string | null) => void;
}

type DateFilter = 'all' | 'today' | '7d' | '30d' | 'year' | 'older';
type TypeFilter =
  | 'all'
  | 'folder'
  | 'image'
  | 'video'
  | 'audio'
  | 'document'
  | 'pdf'
  | 'presentation'
  | 'spreadsheet'
  | 'other';

const TYPE_FILTER_OPTIONS: {
  id: Exclude<TypeFilter, 'all'>;
  label: string;
  icon: typeof Folder;
}[] = [
  { id: 'folder', label: 'Folders', icon: Folder },
  { id: 'image', label: 'Images', icon: ImageIcon },
  { id: 'video', label: 'Video', icon: Video },
  { id: 'audio', label: 'Audio', icon: Mic },
  { id: 'document', label: 'Documents', icon: FileText },
  { id: 'pdf', label: 'PDFs', icon: FileType },
  { id: 'presentation', label: 'Presentations', icon: Presentation },
  { id: 'spreadsheet', label: 'Spreadsheets', icon: Table },
  { id: 'other', label: 'Other', icon: File },
];

const DATE_FILTER_OPTIONS: { id: Exclude<DateFilter, 'all'>; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: 'Last 7 days' },
  { id: '30d', label: 'Last 30 days' },
  { id: 'year', label: 'This year' },
  { id: 'older', label: 'Older' },
];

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

function isPresentationFile(file: CloudFile): boolean {
  const lower = file.name.toLowerCase();
  return (
    /\.(pptx?|key|odp)$/.test(lower) ||
    file.mimeType.includes('presentation') ||
    file.mimeType.includes('powerpoint')
  );
}

function isSpreadsheetFile(file: CloudFile): boolean {
  const lower = file.name.toLowerCase();
  return (
    /\.(xlsx?|csv|ods|numbers)$/.test(lower) ||
    file.mimeType.includes('spreadsheet') ||
    file.mimeType.includes('excel')
  );
}

function matchesTypeFilter(file: CloudFile, filter: TypeFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'folder') return false;
  if (filter === 'presentation') return isPresentationFile(file);
  if (filter === 'spreadsheet') return isSpreadsheetFile(file);
  if (filter === 'document') {
    return file.category === 'document' && !isPresentationFile(file) && !isSpreadsheetFile(file);
  }
  if (filter === 'other') {
    return file.category === 'other' || file.category === 'archive';
  }
  return file.category === filter;
}

function getTypeFilterButtonLabel(filter: TypeFilter): string {
  if (filter === 'all') return 'Type';
  return TYPE_FILTER_OPTIONS.find((opt) => opt.id === filter)?.label || 'Type';
}

function getDateFilterButtonLabel(base: string, filter: DateFilter): string {
  if (filter === 'all') return base;
  const option = DATE_FILTER_OPTIONS.find((opt) => opt.id === filter);
  return option ? `${base}: ${option.label}` : base;
}

function getItemLocationPath(
  parentFolderId: string | null,
  folderMap: Map<string, CloudFolder>
): string {
  const parts: string[] = [];
  let cursor = parentFolderId;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const folder = folderMap.get(cursor);
    if (!folder) break;
    parts.unshift(folder.name);
    cursor = folder.parentId;
  }
  return ['Cloud drive', ...parts].join(' / ');
}

function ThumbnailPreview({ file, small = false }: { file: CloudFile; small?: boolean }) {
  const { targetRef, url, imgFailed, onImgError } = useResolvedImageUrl(file, {
    enabled: file.category === 'image',
    variant: 'thumb',
    lazy: !small,
  });

  if (file.category === 'image' && url && !imgFailed) {
    return (
      <div ref={targetRef} className="w-full h-full">
        <img
          src={url}
          alt={file.name}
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
      <FileTypeIcon category={file.category} name={file.name} size={small ? 16 : 34} />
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
  onDropFiles,
  onOpenNewFolder,
  onOpenRemoteImport,
  onToggleFolderFavorite,
  onToggleFileFavorite,
  onRenameFolder,
  onRenameFile,
  onTrashFolder,
  onTrashFile,
  onBulkTrash,
  onBulkFavorite,
  onMoveItems,
  onCopyItems,
  onShareFolder,
  onShareFile,
  onPreviewFile,
  onDownloadFile,
  onAddToAlbum,
  onAddToPlaylist,
  toolbarCollapsed = false,
  onToggleToolbarCollapsed,
  showRecentActivity = true,
  recentActorName = 'Me',
  onEnableRecentActivity,
  onNavigateToDriveFolder,
}: DriveViewProps) {
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [locationFilter, setLocationFilter] = useState<string>('all');
  const [modifiedFilter, setModifiedFilter] = useState<DateFilter>('all');
  const [addedFilter, setAddedFilter] = useState<DateFilter>('all');
  const [openDropdown, setOpenDropdown] = useState<
    'location' | 'type' | 'modified' | 'added' | 'selection-more' | 'layout' | 'columns' | null
  >(null);
  const [collapsedRecentGroups, setCollapsedRecentGroups] = useState<Record<string, boolean>>({});
  const [enablingRecents, setEnablingRecents] = useState(false);
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortDir, setSortDir] = useState<SortDirection>('asc');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [menuRowId, setMenuRowId] = useState<string | null>(null);
  const [draggingOver, setDraggingOver] = useState(false);
  const [destinationModalMode, setDestinationModalMode] = useState<'move' | 'copy' | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [mobilePlusOpen, setMobilePlusOpen] = useState(false);
  const [mobileViewSortOpen, setMobileViewSortOpen] = useState(false);
  const [mobileSortMode, setMobileSortMode] = useState<'name' | 'size_bytes' | 'type' | 'created_at' | 'updated_at' | 'favorite'>('name');
  const [pendingMobileView, setPendingMobileView] = useState<ViewMode>(viewMode);
  const [pendingMobileSort, setPendingMobileSort] = useState<'name' | 'size_bytes' | 'type' | 'created_at' | 'updated_at' | 'favorite'>('name');
  const [pendingMobileDir, setPendingMobileDir] = useState<SortDirection>(sortDir);
  const [mobileActionTarget, setMobileActionTarget] = useState<
    | { kind: 'folder'; folder: CloudFolder & { computedSizeBytes?: number } }
    | { kind: 'file'; file: CloudFile }
    | null
  >(null);

  const [listDensity, setListDensity] = useState<ListDensity>(() => {
    try {
      const saved = window.localStorage.getItem(DENSITY_STORAGE_KEY);
      return saved === 'list' ? 'list' : 'compact';
    } catch {
      return 'compact';
    }
  });

  const [itemLabels, setItemLabels] = useState<Record<string, string>>(() => {
    try {
      const raw = window.localStorage.getItem(LABELS_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });

  const [itemTags, setItemTags] = useState<Record<string, string[]>>(() => {
    try {
      const raw = window.localStorage.getItem(TAGS_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as Record<string, string[]>) : {};
    } catch {
      return {};
    }
  });

  const [visibleColumns, setVisibleColumns] = useState<VisibleColumnsState>(() => {
    try {
      const raw = window.localStorage.getItem(COLUMNS_STORAGE_KEY);
      return raw ? { ...DEFAULT_VISIBLE_COLUMNS, ...(JSON.parse(raw) as Partial<VisibleColumnsState>) } : DEFAULT_VISIBLE_COLUMNS;
    } catch {
      return DEFAULT_VISIBLE_COLUMNS;
    }
  });

  const toggleColumn = (key: ColumnKey) => {
    setVisibleColumns((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        window.localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const filterBarRef = useRef<HTMLDivElement>(null);
  const columnsMenuRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);
  const desktopContentRef = useRef<HTMLDivElement>(null);
  const marqueeCleanupRef = useRef<(() => void) | null>(null);
  const [marqueeBox, setMarqueeBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  useEffect(() => {
    setSelectedIds(new Set());
    setOpenDropdown(null);
    marqueeCleanupRef.current?.();
    setMarqueeBox(null);
  }, [currentFolderId, mode]);

  useEffect(() => {
    return () => {
      marqueeCleanupRef.current?.();
    };
  }, []);

  const handleDesktopMarqueeMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || loading || mode === 'recents') return;
    if (visibleFolders.length === 0 && visibleFiles.length === 0) return;

    const targetEl = e.target as HTMLElement | null;
    if (!targetEl) return;
    if (
      targetEl.closest(
        'button, a, input, select, textarea, thead, [role="menu"], [data-row-menu]'
      )
    ) {
      return;
    }

    const contentEl = desktopContentRef.current;
    if (!contentEl) return;

    const initialRect = contentEl.getBoundingClientRect();
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startLocalX = Math.max(0, Math.min(initialRect.width, e.clientX - initialRect.left));
    const startLocalY = Math.max(0, Math.min(initialRect.height, e.clientY - initialRect.top));
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    const baseSelection = new Set(additive ? selectedIds : []);
    let dragActive = false;

    marqueeCleanupRef.current?.();

    const updateSelectionForBox = (box: {
      left: number;
      top: number;
      width: number;
      height: number;
    }) => {
      const rect = contentEl.getBoundingClientRect();
      const boxLeft = rect.left + box.left;
      const boxTop = rect.top + box.top;
      const boxRight = boxLeft + box.width;
      const boxBottom = boxTop + box.height;

      const next = new Set<string>(additive ? baseSelection : []);
      const items = contentEl.querySelectorAll<HTMLElement>('[data-select-key]');
      items.forEach((itemEl) => {
        const key = itemEl.dataset.selectKey;
        if (!key) return;
        const itemRect = itemEl.getBoundingClientRect();
        if (
          itemRect.left < boxRight &&
          itemRect.right > boxLeft &&
          itemRect.top < boxBottom &&
          itemRect.bottom > boxTop
        ) {
          next.add(key);
        }
      });
      setSelectedIds(next);
    };

    const onMouseMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startClientX;
      const dy = ev.clientY - startClientY;
      if (!dragActive && Math.hypot(dx, dy) < 5) {
        return;
      }
      if (!dragActive) {
        dragActive = true;
        setMenuRowId(null);
        window.getSelection()?.removeAllRanges();
      }
      const curRect = contentEl.getBoundingClientRect();
      const curLocalX = Math.max(0, Math.min(curRect.width, ev.clientX - curRect.left));
      const curLocalY = Math.max(0, Math.min(curRect.height, ev.clientY - curRect.top));
      const nextBox = {
        left: Math.min(startLocalX, curLocalX),
        top: Math.min(startLocalY, curLocalY),
        width: Math.abs(curLocalX - startLocalX),
        height: Math.abs(curLocalY - startLocalY),
      };
      setMarqueeBox(nextBox);
      updateSelectionForBox(nextBox);
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('blur', cleanup);
      marqueeCleanupRef.current = null;
      setMarqueeBox(null);
    };

    const onMouseUp = () => {
      if (!dragActive && !additive && !targetEl.closest('[data-select-key]')) {
        setSelectedIds(new Set());
      }
      cleanup();
    };

    marqueeCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('blur', cleanup);
  };

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      const inFilterBar = filterBarRef.current?.contains(target);
      const inColumns = columnsMenuRef.current?.contains(target);
      if (!inFilterBar && !inColumns) {
        setOpenDropdown(null);
      }
      if (menuRef.current && !menuRef.current.contains(target)) {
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

    if (mode === 'recents' && locationFilter !== 'all') {
      if (locationFilter === 'root') {
        fileList = fileList.filter((f) => f.folderId === null);
      } else {
        const desc = collectDescendantFolderIds([locationFilter], activeFolders);
        fileList = fileList.filter((f) => Boolean(f.folderId && desc.has(f.folderId)));
      }
    }

    if (q) {
      fList = fList.filter((f) => f.name.toLowerCase().includes(q));
      fileList = fileList.filter((f) => f.name.toLowerCase().includes(q));
    }

    if (typeFilter !== 'all') {
      if (typeFilter === 'folder') {
        fileList = [];
      } else {
        fList = [];
        fileList = fileList.filter((f) => matchesTypeFilter(f, typeFilter));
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
      if (mobileSortMode === 'favorite') {
        const favDiff = Number(b.isFavorite) - Number(a.isFavorite);
        if (favDiff !== 0) return favDiff * dir;
      }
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
      if (mobileSortMode === 'favorite') {
        const favDiff = Number(b.isFavorite) - Number(a.isFavorite);
        if (favDiff !== 0) return favDiff * dir;
      }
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
    locationFilter,
    typeFilter,
    modifiedFilter,
    addedFilter,
    sortField,
    sortDir,
    mobileSortMode,
  ]);

  const folderCountsMap = useMemo(() => {
    const childFolders = new Map<string, string[]>();
    const directFiles = new Map<string, number>();
    for (const f of activeFolders) {
      if (f.parentId) {
        const list = childFolders.get(f.parentId) || [];
        list.push(f.id);
        childFolders.set(f.parentId, list);
      }
    }
    for (const file of activeFiles) {
      if (file.folderId) {
        directFiles.set(file.folderId, (directFiles.get(file.folderId) || 0) + 1);
      }
    }
    const cache = new Map<string, { folders: number; files: number }>();
    const countRecursive = (id: string): { folders: number; files: number } => {
      const hit = cache.get(id);
      if (hit) return hit;
      const subs = childFolders.get(id) || [];
      let foldersTotal = subs.length;
      let filesTotal = directFiles.get(id) || 0;
      for (const subId of subs) {
        const subCounts = countRecursive(subId);
        foldersTotal += subCounts.folders;
        filesTotal += subCounts.files;
      }
      const res = { folders: foldersTotal, files: filesTotal };
      cache.set(id, res);
      return res;
    };
    for (const f of activeFolders) countRecursive(f.id);
    return cache;
  }, [activeFolders, activeFiles]);

  const formatFolderCountText = (folderId: string) => {
    const counts = folderCountsMap.get(folderId) || { folders: 0, files: 0 };
    if (counts.folders === 0 && counts.files === 0) return 'Empty folder';
    const parts: string[] = [];
    if (counts.folders > 0) {
      parts.push(`${counts.folders} ${counts.folders === 1 ? 'folder' : 'folders'}`);
    }
    if (counts.files > 0) {
      parts.push(`${counts.files} ${counts.files === 1 ? 'file' : 'files'}`);
    }
    return parts.join(', ');
  };

  const recentLocationOptions = useMemo(
    () =>
      activeFolders
        .filter((f) => f.parentId === null)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [activeFolders]
  );

  const recentDayGroups = useMemo(() => {
    if (mode !== 'recents') return [];
    const sorted = [...visibleFiles].sort(
      (a, b) =>
        new Date(b.updatedAt || b.createdAt).getTime() -
        new Date(a.updatedAt || a.createdAt).getTime()
    );
    const byDay = new Map<
      string,
      {
        dayKey: string;
        dayLabel: string;
        foldersMap: Map<
          string,
          {
            groupKey: string;
            folderId: string | null;
            folderName: string;
            variant: 'folder' | 'camera';
            parentFolderId: string | null;
            parentLocationLabel: string;
            files: CloudFile[];
          }
        >;
      }
    >();

    for (const file of sorted) {
      const iso = file.updatedAt || file.createdAt;
      const d = new Date(iso);
      const dayKey = Number.isNaN(d.getTime())
        ? 'unknown'
        : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const dayLabel = Number.isNaN(d.getTime())
        ? 'Recent'
        : d.toLocaleDateString('en-GB', {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            year: 'numeric',
          });

      let dayEntry = byDay.get(dayKey);
      if (!dayEntry) {
        dayEntry = { dayKey, dayLabel, foldersMap: new Map() };
        byDay.set(dayKey, dayEntry);
      }

      const folder = file.folderId ? folderMap.get(file.folderId) : undefined;
      const folderKey = folder ? folder.id : '__root__';
      let folderEntry = dayEntry.foldersMap.get(folderKey);
      if (!folderEntry) {
        const parentFolder =
          folder?.parentId ? folderMap.get(folder.parentId) : undefined;
        folderEntry = {
          groupKey: `${dayKey}::${folderKey}`,
          folderId: folder ? folder.id : null,
          folderName: folder ? folder.name : 'Cloud drive',
          variant: folder?.iconVariant || 'folder',
          parentFolderId: folder?.parentId ?? null,
          parentLocationLabel: parentFolder ? parentFolder.name : 'Cloud drive',
          files: [],
        };
        dayEntry.foldersMap.set(folderKey, folderEntry);
      }
      folderEntry.files.push(file);
    }

    return Array.from(byDay.values()).map((day) => ({
      dayKey: day.dayKey,
      dayLabel: day.dayLabel,
      folderGroups: Array.from(day.foldersMap.values()),
    }));
  }, [mode, visibleFiles, folderMap]);

  const allRowIds = useMemo(
    () => [
      ...visibleFolders.map((f) => `folder:${f.id}`),
      ...visibleFiles.map((f) => `file:${f.id}`),
    ],
    [visibleFolders, visibleFiles]
  );

  const selectedFolders = useMemo(
    () => visibleFolders.filter((f) => selectedIds.has(`folder:${f.id}`)),
    [visibleFolders, selectedIds]
  );

  const selectedFiles = useMemo(
    () => visibleFiles.filter((f) => selectedIds.has(`file:${f.id}`)),
    [visibleFiles, selectedIds]
  );

  const selectedTotalBytes = useMemo(() => {
    const folderBytes = selectedFolders.reduce(
      (sum, f) => sum + (f.computedSizeBytes || 0),
      0
    );
    const fileBytes = selectedFiles.reduce((sum, f) => sum + f.sizeBytes, 0);
    return folderBytes + fileBytes;
  }, [selectedFolders, selectedFiles]);

  const selectedRowKeys = useMemo(
    () => [
      ...selectedFolders.map((f) => `folder:${f.id}`),
      ...selectedFiles.map((f) => `file:${f.id}`),
    ],
    [selectedFolders, selectedFiles]
  );

  const allSelected = allRowIds.length > 0 && allRowIds.every((id) => selectedIds.has(id));
  const someSelected = selectedIds.size > 0 && !allSelected;

  const allSelectedFavorites =
    selectedFolders.length + selectedFiles.length > 0 &&
    selectedFolders.every((f) => f.isFavorite) &&
    selectedFiles.every((f) => f.isFavorite);

  const disabledMoveFolderIds = useMemo(() => {
    if (destinationModalMode !== 'move' || selectedFolders.length === 0) return undefined;
    return collectDescendantFolderIds(
      selectedFolders.map((f) => f.id),
      activeFolders
    );
  }, [destinationModalMode, selectedFolders, activeFolders]);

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

  const handleFolderClick = (e: React.MouseEvent, rowKey: string) => {
    if (e.metaKey || e.ctrlKey) {
      toggleSelectRow(rowKey);
      return;
    }
    if (e.shiftKey && activeItemId) {
      const startIdx = allRowIds.indexOf(activeItemId);
      const endIdx = allRowIds.indexOf(rowKey);
      if (startIdx !== -1 && endIdx !== -1) {
        const [from, to] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (let i = from; i <= to; i += 1) {
            next.add(allRowIds[i]);
          }
          return next;
        });
        setActiveItemId(rowKey);
        return;
      }
    }
    setSelectedIds(new Set([rowKey]));
    setActiveItemId(rowKey);
  };

  const persistLabels = (next: Record<string, string>) => {
    setItemLabels(next);
    try {
      window.localStorage.setItem(LABELS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  };

  const applyLabelToSelection = (hex: string | null) => {
    const next = { ...itemLabels };
    for (const key of selectedRowKeys) {
      if (!hex || next[key] === hex) {
        delete next[key];
      } else {
        next[key] = hex;
      }
    }
    persistLabels(next);
  };

  const persistTags = (next: Record<string, string[]>) => {
    setItemTags(next);
    try {
      window.localStorage.setItem(TAGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  };

  const inspectorTargetKeys = useMemo(() => {
    if (selectedRowKeys.length > 0) return selectedRowKeys;
    return activeItemId ? [activeItemId] : [];
  }, [selectedRowKeys, activeItemId]);

  const commonTags = useMemo(() => {
    if (inspectorTargetKeys.length === 0) return [];
    const seen = new Set<string>();
    const combined: string[] = [];
    for (const key of inspectorTargetKeys) {
      for (const tag of itemTags[key] || []) {
        if (!seen.has(tag)) {
          seen.add(tag);
          combined.push(tag);
        }
      }
    }
    return combined;
  }, [inspectorTargetKeys, itemTags]);

  const handleAddTag = (rawTag: string) => {
    const cleaned = rawTag.trim().replace(/^#+/, '');
    if (!cleaned || inspectorTargetKeys.length === 0) return;
    const normalized = `#${cleaned}`;
    const next = { ...itemTags };
    for (const key of inspectorTargetKeys) {
      const existing = next[key] || [];
      if (!existing.includes(normalized)) {
        next[key] = [...existing, normalized];
      }
    }
    persistTags(next);
    setTagInput('');
  };

  const handleRemoveTag = (tagToRemove: string) => {
    if (inspectorTargetKeys.length === 0) return;
    const next = { ...itemTags };
    for (const key of inspectorTargetKeys) {
      const filtered = (next[key] || []).filter((t) => t !== tagToRemove);
      if (filtered.length > 0) next[key] = filtered;
      else delete next[key];
    }
    persistTags(next);
  };

  const handleSelectDensity = (nextMode: 'compact' | 'list' | 'grid') => {
    if (nextMode === 'grid') {
      onChangeViewMode('grid');
    } else {
      setListDensity(nextMode);
      try {
        window.localStorage.setItem(DENSITY_STORAGE_KEY, nextMode);
      } catch {
        // ignore
      }
      if (viewMode !== 'list') {
        onChangeViewMode('list');
      }
    }
    setOpenDropdown(null);
  };

  const handleDownloadSelection = async () => {
    const folderIds = collectDescendantFolderIds(
      selectedFolders.map((f) => f.id),
      activeFolders
    );
    const filesToDownloadMap = new Map<string, CloudFile>();
    for (const file of selectedFiles) {
      filesToDownloadMap.set(file.id, file);
    }
    for (const file of activeFiles) {
      if (file.folderId && folderIds.has(file.folderId)) {
        filesToDownloadMap.set(file.id, file);
      }
    }
    for (const file of filesToDownloadMap.values()) {
      await onDownloadFile(file);
    }
  };

  const handleShareSelection = () => {
    if (selectedFolders.length === 1 && selectedFiles.length === 0) {
      onShareFolder(selectedFolders[0]);
    } else if (selectedFiles.length === 1 && selectedFolders.length === 0) {
      onShareFile(selectedFiles[0]);
    } else if (selectedFolders.length > 0) {
      onShareFolder(selectedFolders[0]);
    } else if (selectedFiles.length > 0) {
      onShareFile(selectedFiles[0]);
    }
  };

  const handleTrashSelection = async () => {
    if (onBulkTrash) {
      await onBulkTrash(selectedFolders, selectedFiles);
    } else {
      for (const f of selectedFolders) onTrashFolder(f);
      for (const f of selectedFiles) onTrashFile(f);
    }
    setSelectedIds(new Set());
  };

  const handleToggleFavoriteSelection = async () => {
    const nextFav = !allSelectedFavorites;
    if (onBulkFavorite) {
      await onBulkFavorite(selectedFolders, selectedFiles, nextFav);
    } else {
      for (const f of selectedFolders) {
        if (f.isFavorite !== nextFav) onToggleFolderFavorite(f);
      }
      for (const f of selectedFiles) {
        if (f.isFavorite !== nextFav) onToggleFileFavorite(f);
      }
    }
    setOpenDropdown(null);
  };

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };

  const isFileDragEvent = (e: DragEvent<HTMLDivElement>) => {
    const types = e.dataTransfer?.types;
    return Boolean(types && Array.from(types).includes('Files'));
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setDraggingOver(false);
    if (mode !== 'drive') return;
    const dropped = Array.from(e.dataTransfer.files || []);
    if (dropped.length > 0) {
      if (onDropFiles) {
        onDropFiles(dropped, currentFolderId);
      } else {
        onUploadFiles(dropped);
      }
    }
  };

  const inspectedItem = useMemo(() => {
    const targetKey =
      selectedRowKeys.length === 1 ? selectedRowKeys[0] : activeItemId;
    if (!targetKey) return null;
    if (targetKey.startsWith('folder:')) {
      const id = targetKey.slice(7);
      const folder = visibleFolders.find((f) => f.id === id);
      return folder ? { kind: 'folder' as const, item: folder } : null;
    }
    if (targetKey.startsWith('file:')) {
      const id = targetKey.slice(5);
      const file = visibleFiles.find((f) => f.id === id);
      return file ? { kind: 'file' as const, item: file } : null;
    }
    return null;
  }, [selectedRowKeys, activeItemId, visibleFolders, visibleFiles]);

  const hasFilters = typeFilter !== 'all' || modifiedFilter !== 'all' || addedFilter !== 'all';

  const currentFolderName =
    breadcrumbs.length > 0 ? breadcrumbs[breadcrumbs.length - 1].name : 'Cloud drive';

  const dropOverlay = draggingOver && mode === 'drive' && (
    <div className="pointer-events-none absolute inset-0 z-40 border-[1.5px] border-dashed border-[#A3A3A3] bg-black/75 flex flex-col items-center justify-center p-6 text-center">
      <svg width="74" height="62" viewBox="0 0 74 62" fill="none" className="mb-3 drop-shadow-xl">
        <path
          d="M57 48H18.5C11.6 48 6 42.4 6 35.5C6 29.4 10.4 24.3 16.2 23.2C18.3 14.5 26.1 8 35.5 8C46.5 8 55.4 16.9 55.5 27.9C61.4 28.6 66 33.6 66 39.7C66 44.3 62 48 57 48Z"
          fill="#262626"
          stroke="#9E9E9E"
          strokeWidth="1.4"
        />
        <path
          d="M36 51V24M36 24L27.5 32.5M36 24L44.5 32.5"
          stroke="#EE3237"
          strokeWidth="5.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <p className="text-[19px] font-bold text-white tracking-tight">Drop to upload</p>
      <span className="mt-3 px-6 py-2 rounded-full bg-[#EE3237] text-white text-[14px] font-bold shadow-lg">
        {currentFolderName}
      </span>
    </div>
  );

  return (
    <div
      className="flex-1 flex flex-col min-h-0 px-4 md:px-6 pt-2 pb-6 relative"
      onDragEnter={(e) => {
        if (mode === 'drive' && isFileDragEvent(e)) {
          e.preventDefault();
          dragDepthRef.current += 1;
          setDraggingOver(true);
        }
      }}
      onDragOver={(e) => {
        if (mode === 'drive' && isFileDragEvent(e)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          if (!draggingOver) setDraggingOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (mode !== 'drive') return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
          setDraggingOver(false);
        }
      }}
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

      {/* Mobile Native View (< md) matching reference screenshots */}
      <div className="md:hidden -mx-4 flex-1 flex flex-col min-h-0 relative">
        {dropOverlay}
        {/* Top Sliders Row + Page Heading */}
        <div className="px-4 pt-0.5 pb-2 shrink-0">
          <div className="flex items-center justify-between gap-2 min-h-[36px]">
            {breadcrumbs.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  const parentId =
                    breadcrumbs.length >= 2 ? breadcrumbs[breadcrumbs.length - 2].id : null;
                  onOpenFolder(parentId);
                }}
                aria-label="Go back"
                className="min-h-[40px] -ml-1.5 px-1.5 inline-flex items-center gap-2 text-[#D4D4D4] active:text-white"
              >
                <ChevronRight size={18} className="rotate-180" />
                <span className="text-[13px] font-medium">
                  {breadcrumbs.length >= 2 ? breadcrumbs[breadcrumbs.length - 2].name : title}
                </span>
              </button>
            ) : (
              <span />
            )}

            <button
              type="button"
              onClick={() => {
                setPendingMobileView(viewMode);
                setPendingMobileSort(mobileSortMode);
                setPendingMobileDir(sortDir);
                setMobileViewSortOpen(true);
              }}
              aria-label="View and sort options"
              className="w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-white active:bg-[#242424] transition-colors"
            >
              <SlidersHorizontal size={20} strokeWidth={1.9} />
            </button>
          </div>

          <h1 className="text-[22px] font-bold text-white tracking-tight leading-tight truncate">
            {breadcrumbs.length > 0 ? breadcrumbs[breadcrumbs.length - 1].name : title}
          </h1>
        </div>

        {/* Scrollable Mobile Content */}
        <div className="flex-1 overflow-y-auto pb-24">
          {loading ? (
            <div className="px-4 divide-y divide-[#1E1E1E]">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="h-[64px] flex items-center gap-3.5 animate-pulse">
                  <div className="w-8 h-8 bg-[#262626] rounded-[6px]" />
                  <div className="flex-1 space-y-2">
                    <div className="h-4 bg-[#262626] rounded w-40" />
                    <div className="h-3 bg-[#202020] rounded w-24" />
                  </div>
                </div>
              ))}
            </div>
          ) : mode === 'recents' && !showRecentActivity ? (
            <div className="py-14 px-6 flex flex-col items-center justify-center text-center">
              <div className="w-20 h-20 rounded-2xl bg-[#1E1E1E] border border-[#323232] flex items-center justify-center mb-4 text-[#E5E5E5]">
                <Lock size={38} strokeWidth={1.6} />
              </div>
              <p className="text-[18px] font-bold text-white mb-1.5">Recent activity hidden</p>
              <p className="text-[13.5px] text-[#8E8E8E] mb-6 max-w-xs">
                All your recent file and folder activity will appear here when enabled in Settings.
              </p>
              {onEnableRecentActivity && (
                <button
                  type="button"
                  disabled={enablingRecents}
                  onClick={async () => {
                    setEnablingRecents(true);
                    try {
                      await onEnableRecentActivity();
                    } finally {
                      setEnablingRecents(false);
                    }
                  }}
                  className="h-[44px] px-5 rounded-[8px] bg-white active:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] font-semibold text-[14px]"
                >
                  {enablingRecents ? 'Enabling...' : 'Enable recent activity'}
                </button>
              )}
            </div>
          ) : visibleFolders.length === 0 && visibleFiles.length === 0 ? (
            mode === 'favourites' && !searchQuery && !hasFilters ? (
              <div className="py-16 px-6 flex flex-col items-center justify-center text-center">
                <div className="w-24 h-24 rounded-full bg-[#1C1C1C] flex items-center justify-center mb-5">
                  <HeartCrack size={48} className="text-[#F26D7D]" strokeWidth={1.75} />
                </div>
                <p className="text-[18px] font-bold text-white">No favourites</p>
                <p className="text-[13px] text-[#8E8E8E] mt-1.5">
                  Favourite files and folders in Cloud drive to find them quickly here.
                </p>
              </div>
            ) : (
              <div className="mx-4 mt-2 py-12 px-5 text-center border border-dashed border-[#2B2B2B] rounded-[10px]">
                <p className="text-[16px] font-semibold text-white mb-1">
                  {searchQuery || hasFilters || locationFilter !== 'all'
                    ? 'No matching items found'
                    : mode === 'recents'
                      ? 'No recent files yet'
                      : 'This folder is empty'}
                </p>
                <p className="text-[13px] text-[#8E8E8E] mb-5">
                  {searchQuery || hasFilters || locationFilter !== 'all'
                    ? 'Try clearing your search or filter criteria.'
                    : mode === 'drive'
                      ? 'Tap + below to upload files or create a new folder.'
                      : 'Files you add or star in Cloud drive will appear here.'}
                </p>
                {mode === 'drive' && !searchQuery && !hasFilters && (
                  <div className="flex flex-col gap-2.5">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="w-full h-[44px] rounded-[8px] bg-white active:bg-[#E5E5E5] text-[#141414] font-semibold text-[14px] inline-flex items-center justify-center gap-2"
                    >
                      <Upload size={16} />
                      <span>Upload files</span>
                    </button>
                    <button
                      type="button"
                      onClick={onOpenNewFolder}
                      className="w-full h-[44px] rounded-[8px] bg-[#262626] active:bg-[#323232] text-white font-semibold text-[14px] inline-flex items-center justify-center gap-2"
                    >
                      <FolderPlus size={16} />
                      <span>New folder</span>
                    </button>
                  </div>
                )}
              </div>
            )
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-2 gap-3 px-4 pt-1">
              {visibleFolders.map((folder) => (
                <div
                  key={folder.id}
                  onClick={() => onOpenFolder(folder.id)}
                  className="rounded-[8px] bg-[#1B1B1B] border border-[#282828] overflow-hidden active:bg-[#222222]"
                >
                  <div className="relative aspect-[4/3] bg-[#181818] flex items-center justify-center">
                    <FolderGraphic variant={folder.iconVariant} size={46} />
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMobileActionTarget({ kind: 'folder', folder });
                      }}
                      aria-label={`More actions for ${folder.name}`}
                      className="absolute top-1 right-1 w-9 h-9 rounded-full bg-black/40 text-white flex items-center justify-center"
                    >
                      <MoreHorizontal size={18} />
                    </button>
                  </div>
                  <div className="px-2.5 py-2">
                    <p className="text-[13.5px] font-medium text-white truncate">{folder.name}</p>
                    <p className="text-[11.5px] text-[#8E8E8E] truncate mt-0.5 tabular-nums">
                      {formatFolderCountText(folder.id)}
                    </p>
                  </div>
                </div>
              ))}

              {visibleFiles.map((file) => (
                <div
                  key={file.id}
                  onClick={() => onPreviewFile(file, visibleFiles)}
                  className="rounded-[8px] bg-[#1B1B1B] border border-[#282828] overflow-hidden active:bg-[#222222]"
                >
                  <div className="relative aspect-[4/3] bg-[#181818] overflow-hidden">
                    <ThumbnailPreview file={file} />
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMobileActionTarget({ kind: 'file', file });
                      }}
                      aria-label={`More actions for ${file.name}`}
                      className="absolute top-1 right-1 w-9 h-9 rounded-full bg-black/55 text-white flex items-center justify-center"
                    >
                      <MoreHorizontal size={18} />
                    </button>
                  </div>
                  <div className="px-2.5 py-2">
                    <p className="text-[13.5px] font-medium text-white truncate">{file.name}</p>
                    <p className="text-[11.5px] text-[#8E8E8E] truncate mt-0.5 tabular-nums">
                      {formatBytes(file.sizeBytes)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="px-4">
              {visibleFolders.map((folder) => (
                <div
                  key={folder.id}
                  className="min-h-[64px] py-2 flex items-center gap-3.5 active:bg-[#1D1D1D] rounded-[8px] -mx-2 px-2 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => onOpenFolder(folder.id)}
                    className="flex-1 min-w-0 flex items-center gap-3.5 text-left"
                  >
                    <div className="w-8 h-8 flex items-center justify-center shrink-0">
                      <FolderGraphic variant={folder.iconVariant} size={28} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[15.5px] font-semibold text-white truncate leading-snug">
                        {folder.name}
                      </p>
                      <p className="text-[13px] text-[#9A9A9A] mt-0.5 flex items-center gap-1.5 truncate tabular-nums">
                        <span>{formatFolderCountText(folder.id)}</span>
                        {folder.isFavorite && (
                          <Heart size={13} className="fill-[#9A9A9A] text-[#9A9A9A] shrink-0" />
                        )}
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setMobileActionTarget({ kind: 'folder', folder })}
                    aria-label={`Actions for ${folder.name}`}
                    className="w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-[#E5E5E5] active:bg-[#2A2A2A] shrink-0"
                  >
                    <MoreHorizontal size={20} />
                  </button>
                </div>
              ))}

              {visibleFiles.map((file) => (
                <div
                  key={file.id}
                  className="min-h-[64px] py-2 flex items-center gap-3.5 active:bg-[#1D1D1D] rounded-[8px] -mx-2 px-2 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => onPreviewFile(file, visibleFiles)}
                    className="flex-1 min-w-0 flex items-center gap-3.5 text-left"
                  >
                    <div className="w-8 h-8 rounded-[5px] overflow-hidden flex items-center justify-center shrink-0 bg-[#1B1B1B]">
                      {file.category === 'image' ? (
                        <ThumbnailPreview file={file} small />
                      ) : (
                        <FileTypeIcon category={file.category} name={file.name} size={24} />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[15.5px] font-semibold text-white truncate leading-snug">
                        {file.name}
                      </p>
                      <p className="text-[13px] text-[#9A9A9A] mt-0.5 flex items-center gap-1.5 truncate tabular-nums">
                        <span>
                          {formatBytes(file.sizeBytes)}, {formatDateTime(file.createdAt)}
                        </span>
                        {file.isFavorite && (
                          <Heart size={13} className="fill-[#9A9A9A] text-[#9A9A9A] shrink-0" />
                        )}
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setMobileActionTarget({ kind: 'file', file })}
                    aria-label={`Actions for ${file.name}`}
                    className="w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-[#E5E5E5] active:bg-[#2A2A2A] shrink-0"
                  >
                    <MoreHorizontal size={20} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Floating + FAB in Cloud Drive matching reference */}
        {mode === 'drive' && (
          <button
            type="button"
            onClick={() => setMobilePlusOpen(true)}
            aria-label="Add file or folder"
            className="fixed right-4 bottom-5 z-20 w-12 h-12 rounded-[12px] bg-white active:bg-[#E5E5E5] text-[#141414] shadow-2xl flex items-center justify-center transition-transform active:scale-95"
          >
            <Plus size={24} strokeWidth={2.2} />
          </button>
        )}

        {/* Mobile + Action Sheet */}
        <MobileBottomSheet open={mobilePlusOpen} onClose={() => setMobilePlusOpen(false)}>
          <div className="space-y-1 pb-2">
            <button
              type="button"
              onClick={() => {
                setMobilePlusOpen(false);
                fileInputRef.current?.click();
              }}
              className="w-full min-h-[54px] flex items-center gap-4 text-left text-[16px] text-white active:bg-[#292929] rounded-[10px] px-2 -mx-2"
            >
              <Upload size={21} strokeWidth={1.8} className="text-[#E5E5E5]" />
              <span>Upload file</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMobilePlusOpen(false);
                onOpenNewFolder();
              }}
              className="w-full min-h-[54px] flex items-center gap-4 text-left text-[16px] text-white active:bg-[#292929] rounded-[10px] px-2 -mx-2"
            >
              <FolderPlus size={21} strokeWidth={1.8} className="text-[#E5E5E5]" />
              <span>New folder</span>
            </button>
            {onOpenRemoteImport && (
              <button
                type="button"
                onClick={() => {
                  setMobilePlusOpen(false);
                  onOpenRemoteImport();
                }}
                className="w-full min-h-[54px] flex items-center gap-4 text-left text-[16px] text-white active:bg-[#292929] rounded-[10px] px-2 -mx-2"
              >
                <CloudDownload size={21} strokeWidth={1.8} className="text-[#E5E5E5]" />
                <span>Remote Import</span>
              </button>
            )}
          </div>
        </MobileBottomSheet>

        {/* Mobile View & Sort Bottom Sheet matching reference 632bcfdf */}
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
              {(
                [
                  ['name', 'Name'],
                  ['size_bytes', 'Size'],
                  ['type', 'Type'],
                  ['created_at', 'Date added'],
                  ['updated_at', 'Last modified'],
                  ['favorite', 'Favourite'],
                ] as const
              ).map(([fieldId, label]) => {
                const selected = pendingMobileSort === fieldId;
                return (
                  <button
                    key={fieldId}
                    type="button"
                    onClick={() => {
                      if (selected) {
                        setPendingMobileDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                      } else {
                        setPendingMobileSort(fieldId);
                        setPendingMobileDir(fieldId === 'name' ? 'asc' : 'desc');
                      }
                    }}
                    className="w-full min-h-[48px] flex items-center justify-between text-left text-[16px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <span>{label}</span>
                      {selected &&
                        (pendingMobileDir === 'asc' ? (
                          <ArrowDown size={17} className="text-[#E5E5E5]" />
                        ) : (
                          <ArrowUp size={17} className="text-[#E5E5E5]" />
                        ))}
                    </span>
                    <MobileRadioCircle selected={selected} />
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                onChangeViewMode(pendingMobileView);
                setMobileSortMode(pendingMobileSort);
                if (pendingMobileSort !== 'favorite') {
                  setSortField(pendingMobileSort);
                }
                setSortDir(pendingMobileDir);
                setMobileViewSortOpen(false);
              }}
              className="w-full h-[46px] rounded-[8px] bg-white active:bg-[#E5E5E5] text-[#141414] font-semibold text-[15.5px]"
            >
              Apply
            </button>
          </div>
        </MobileBottomSheet>

        {/* Mobile Item Actions Bottom Sheet */}
        <MobileBottomSheet
          open={mobileActionTarget !== null}
          onClose={() => setMobileActionTarget(null)}
          title={
            mobileActionTarget?.kind === 'folder'
              ? mobileActionTarget.folder.name
              : mobileActionTarget?.file.name
          }
        >
          {mobileActionTarget?.kind === 'folder' && (() => {
            const folder = mobileActionTarget.folder;
            return (
              <div className="space-y-0.5 pb-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileActionTarget(null);
                    onOpenFolder(folder.id);
                  }}
                  className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <Folder size={20} className="text-[#D4D4D4]" />
                  <span>Open folder</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileActionTarget(null);
                    onShareFolder(folder);
                  }}
                  className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <Share2 size={20} className="text-[#D4D4D4]" />
                  <span>Share link</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileActionTarget(null);
                    onToggleFolderFavorite(folder);
                  }}
                  className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <Heart
                    size={20}
                    className={folder.isFavorite ? 'fill-white text-white' : 'text-[#D4D4D4]'}
                  />
                  <span>{folder.isFavorite ? 'Remove from favourites' : 'Add to favourites'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileActionTarget(null);
                    onRenameFolder(folder);
                  }}
                  className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <Pencil size={20} className="text-[#D4D4D4]" />
                  <span>Rename</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileActionTarget(null);
                    setSelectedIds(new Set([`folder:${folder.id}`]));
                    setDestinationModalMode('move');
                  }}
                  className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <Move size={20} className="text-[#D4D4D4]" />
                  <span>Move</span>
                </button>
                <div className="my-1.5 border-t border-[#2C2C2C]" />
                <button
                  type="button"
                  onClick={() => {
                    setMobileActionTarget(null);
                    onTrashFolder(folder);
                  }}
                  className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-[#F87171] active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <Trash2 size={20} />
                  <span>Move to Rubbish bin</span>
                </button>
              </div>
            );
          })()}

          {mobileActionTarget?.kind === 'file' && (() => {
            const file = mobileActionTarget.file;
            return (
              <div className="space-y-0.5 pb-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileActionTarget(null);
                    onPreviewFile(file, visibleFiles);
                  }}
                  className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <File size={20} className="text-[#D4D4D4]" />
                  <span>Preview</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileActionTarget(null);
                    onDownloadFile(file);
                  }}
                  className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <Download size={20} className="text-[#D4D4D4]" />
                  <span>Download</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileActionTarget(null);
                    onShareFile(file);
                  }}
                  className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <Share2 size={20} className="text-[#D4D4D4]" />
                  <span>Share link</span>
                </button>
                {file.category === 'image' && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileActionTarget(null);
                      onAddToAlbum(file);
                    }}
                    className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                  >
                    <ImagePlus size={20} className="text-[#D4D4D4]" />
                    <span>Add to album</span>
                  </button>
                )}
                {(file.category === 'video' || file.category === 'audio') && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileActionTarget(null);
                      onAddToPlaylist(file);
                    }}
                    className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                  >
                    <ListPlus size={20} className="text-[#D4D4D4]" />
                    <span>Add to playlist</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMobileActionTarget(null);
                    onToggleFileFavorite(file);
                  }}
                  className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <Heart
                    size={20}
                    className={file.isFavorite ? 'fill-white text-white' : 'text-[#D4D4D4]'}
                  />
                  <span>{file.isFavorite ? 'Remove from favourites' : 'Add to favourites'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileActionTarget(null);
                    onRenameFile(file);
                  }}
                  className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <Pencil size={20} className="text-[#D4D4D4]" />
                  <span>Rename</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileActionTarget(null);
                    setSelectedIds(new Set([`file:${file.id}`]));
                    setDestinationModalMode('move');
                  }}
                  className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <Move size={20} className="text-[#D4D4D4]" />
                  <span>Move</span>
                </button>
                <div className="my-1.5 border-t border-[#2C2C2C]" />
                <button
                  type="button"
                  onClick={() => {
                    setMobileActionTarget(null);
                    onTrashFile(file);
                  }}
                  className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-[#F87171] active:bg-[#292929] rounded-[8px] px-2 -mx-2"
                >
                  <Trash2 size={20} />
                  <span>Move to Rubbish bin</span>
                </button>
              </div>
            );
          })()}
        </MobileBottomSheet>
      </div>

      {/* Desktop View (>= md) — Untouched */}
      <div className="hidden md:flex flex-1 flex-col min-h-0">
      {/* Primary Action Buttons matching exact screenshot */}
      {!toolbarCollapsed && mode === 'drive' && (
        <div className="flex items-center gap-3 mb-5 flex-wrap">
          <button
            type="button"
            data-kc-primary-btn="true"
            onClick={() => fileInputRef.current?.click()}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <Upload size={16} strokeWidth={2.2} />
            <span>Upload</span>
          </button>

          <button
            type="button"
            data-kc-secondary-btn="true"
            onClick={onOpenNewFolder}
            className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <FolderPlus size={16} strokeWidth={2} />
            <span>New folder</span>
          </button>

          {onOpenRemoteImport && (
            <button
              type="button"
              data-kc-secondary-btn="true"
              onClick={onOpenRemoteImport}
              className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <CloudDownload size={16} strokeWidth={2} />
              <span>Remote Import</span>
            </button>
          )}
        </div>
      )}

      {/* Title / Breadcrumb Row */}
      <div className="flex items-center justify-between gap-2 mb-4 min-h-[24px]">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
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

        {(toolbarCollapsed || mode === 'favourites') && onToggleToolbarCollapsed && (
          <button
            type="button"
            onClick={onToggleToolbarCollapsed}
            title={toolbarCollapsed ? 'Expand toolbar' : 'Collapse toolbar'}
            aria-label={toolbarCollapsed ? 'Expand toolbar' : 'Collapse toolbar'}
            className="p-1.5 rounded text-[#D4D4D4] hover:bg-[#242424] hover:text-white transition-colors shrink-0"
          >
            {toolbarCollapsed ? <ChevronsDown size={18} /> : <ChevronsUp size={18} />}
          </button>
        )}
      </div>

      {/* Filter Pills / Selection Toolbar + Right View Controls */}
      {!(mode === 'recents' && !showRecentActivity) &&
        !(mode === 'favourites' && visibleFolders.length === 0 && visibleFiles.length === 0 && !searchQuery && typeFilter === 'all' && modifiedFilter === 'all' && addedFilter === 'all') &&
        (!toolbarCollapsed || selectedIds.size > 0 || mode === 'recents') && (
      <div className="flex items-center justify-between gap-3 mb-3 flex-wrap" ref={filterBarRef}>
        {selectedIds.size > 0 ? (
          <div className="flex items-center gap-1.5 flex-wrap">
            <div className="h-[30px] pl-3 pr-2 rounded-full bg-[#7A1B22] text-white text-[12.5px] font-semibold inline-flex items-center gap-2 tabular-nums whitespace-nowrap">
              <span>
                {selectedIds.size} selected · {formatBytes(selectedTotalBytes)}
              </span>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                aria-label="Clear selection"
                title="Clear selection"
                className="p-0.5 rounded-full hover:bg-black/25 text-white/90 hover:text-white transition-colors"
              >
                <X size={13} />
              </button>
            </div>

            <div className="w-px h-5 bg-[#2E2E2E] mx-1.5" />

            <button
              type="button"
              onClick={handleDownloadSelection}
              title="Download selected"
              aria-label="Download selected"
              className="p-1.5 rounded text-[#D4D4D4] hover:bg-[#242424] hover:text-white transition-colors"
            >
              <CircleArrowDown size={18} strokeWidth={1.75} />
            </button>

            <button
              type="button"
              onClick={handleShareSelection}
              title="Share link"
              aria-label="Share link"
              className="p-1.5 rounded text-[#D4D4D4] hover:bg-[#242424] hover:text-white transition-colors"
            >
              <Link2 size={18} strokeWidth={1.75} />
            </button>

            <button
              type="button"
              onClick={() => setDestinationModalMode('move')}
              title="Move selected"
              aria-label="Move selected"
              className="p-1.5 rounded text-[#D4D4D4] hover:bg-[#242424] hover:text-white transition-colors"
            >
              <Move size={18} strokeWidth={1.75} />
            </button>

            <button
              type="button"
              onClick={handleTrashSelection}
              title="Move to Recycle bin"
              aria-label="Move to Recycle bin"
              className="p-1.5 rounded text-[#D4D4D4] hover:bg-[#242424] hover:text-[#F87171] transition-colors"
            >
              <Trash2 size={18} strokeWidth={1.75} />
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() =>
                  setOpenDropdown((v) => (v === 'selection-more' ? null : 'selection-more'))
                }
                title="More actions"
                aria-label="More selection actions"
                className={`p-1.5 rounded transition-colors ${
                  openDropdown === 'selection-more'
                    ? 'bg-[#2B2B2B] text-white'
                    : 'text-[#D4D4D4] hover:bg-[#242424] hover:text-white'
                }`}
              >
                <MoreVertical size={18} strokeWidth={1.75} />
              </button>

              {openDropdown === 'selection-more' && (
                <div className="absolute left-0 mt-1.5 w-60 bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-1.5 z-40">
                  <button
                    type="button"
                    onClick={() => {
                      setInspectorOpen(true);
                      setOpenDropdown(null);
                    }}
                    className="w-full px-3.5 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-3 text-left"
                  >
                    <Info size={16} className="text-[#A3A3A3]" />
                    <span>Info</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setOpenDropdown(null);
                      setDestinationModalMode('copy');
                    }}
                    className="w-full px-3.5 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-3 text-left"
                  >
                    <Copy size={16} className="text-[#A3A3A3]" />
                    <span>Copy</span>
                  </button>

                  {selectedIds.size === 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpenDropdown(null);
                        if (selectedFolders.length === 1) onRenameFolder(selectedFolders[0]);
                        else if (selectedFiles.length === 1) onRenameFile(selectedFiles[0]);
                      }}
                      className="w-full px-3.5 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-3 text-left"
                    >
                      <Pencil size={16} className="text-[#A3A3A3]" />
                      <span>Rename</span>
                    </button>
                  )}

                  <div className="my-1.5 border-t border-[#2E2E2E]" />

                  <div className="px-3.5 py-1.5">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[12px] text-[#A3A3A3] font-medium">Label</span>
                      {selectedRowKeys.some((k) => Boolean(itemLabels[k])) && (
                        <button
                          type="button"
                          onClick={() => {
                            applyLabelToSelection(null);
                            setOpenDropdown(null);
                          }}
                          className="text-[11px] text-[#8E8E8E] hover:text-white"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-1.5 py-1">
                      {LABEL_COLORS.map((color) => {
                        const isActive =
                          selectedRowKeys.length > 0 &&
                          selectedRowKeys.every((k) => itemLabels[k] === color.hex);
                        return (
                          <button
                            key={color.id}
                            type="button"
                            title={color.name}
                            aria-label={`Label ${color.name}`}
                            onClick={() => {
                              applyLabelToSelection(color.hex);
                              setOpenDropdown(null);
                            }}
                            className={`w-4 h-4 rounded-full transition-transform hover:scale-125 ${
                              isActive ? 'ring-2 ring-white ring-offset-2 ring-offset-[#1E1E1E]' : ''
                            }`}
                            style={{ backgroundColor: color.hex }}
                          />
                        );
                      })}
                    </div>
                  </div>

                  <div className="my-1.5 border-t border-[#2E2E2E]" />

                  <button
                    type="button"
                    onClick={handleToggleFavoriteSelection}
                    className="w-full px-3.5 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-3 text-left"
                  >
                    <Heart
                      size={16}
                      className={allSelectedFavorites ? 'fill-white text-white' : 'text-[#A3A3A3]'}
                    />
                    <span>{allSelectedFavorites ? 'Remove from favourites' : 'Favourite'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
        <div className="flex items-center gap-2 flex-wrap">
          {mode === 'recents' && (
            <div className="relative">
              <button
                type="button"
                data-kc-chip="true"
                data-kc-chip-active={locationFilter !== 'all' ? 'true' : undefined}
                onClick={() => setOpenDropdown((v) => (v === 'location' ? null : 'location'))}
                className={`h-[30px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                  locationFilter !== 'all'
                    ? 'bg-[#3A3A3A] text-white'
                    : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
                }`}
              >
                <span>
                  {locationFilter === 'all'
                    ? 'Location'
                    : locationFilter === 'root'
                      ? 'Cloud drive'
                      : folderMap.get(locationFilter)?.name || 'Location'}
                </span>
                <ChevronDown size={14} className="text-[#A3A3A3]" />
              </button>
              {openDropdown === 'location' && (
                <div className="absolute left-0 mt-1.5 w-52 bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-2 z-40">
                  <p className="px-4 py-1.5 text-[12.5px] font-semibold text-white">Location</p>
                  <button
                    type="button"
                    onClick={() => {
                      setLocationFilter('all');
                      setOpenDropdown(null);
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
                      setOpenDropdown(null);
                    }}
                    className={`w-full px-4 py-2 text-left text-[13px] hover:bg-[#2A2A2A] flex items-center justify-between ${
                      locationFilter === 'root' ? 'text-white font-semibold bg-[#252525]' : 'text-[#D4D4D4]'
                    }`}
                  >
                    <span>Cloud drive</span>
                    {locationFilter === 'root' && <Check size={14} />}
                  </button>
                  {recentLocationOptions.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setLocationFilter(f.id);
                        setOpenDropdown(null);
                      }}
                      className={`w-full px-4 py-2 text-left text-[13px] hover:bg-[#2A2A2A] flex items-center justify-between gap-2 ${
                        locationFilter === f.id ? 'text-white font-semibold bg-[#252525]' : 'text-[#D4D4D4]'
                      }`}
                    >
                      <span className="truncate">{f.name}</span>
                      {locationFilter === f.id && <Check size={14} className="shrink-0" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Type Filter */}
          <div className="relative">
            <button
              type="button"
              data-kc-chip="true"
              data-kc-chip-active={typeFilter !== 'all' ? 'true' : undefined}
              onClick={() => setOpenDropdown((v) => (v === 'type' ? null : 'type'))}
              className={`h-[30px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                typeFilter !== 'all'
                  ? 'bg-[#3A3A3A] text-white'
                  : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
              }`}
            >
              <span>{getTypeFilterButtonLabel(typeFilter)}</span>
              <ChevronDown size={14} className="text-[#A3A3A3]" />
            </button>
            {openDropdown === 'type' && (
              <div className="absolute left-0 mt-1.5 w-52 bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-2 z-40">
                <p className="px-4 py-1.5 text-[12.5px] font-semibold text-white">Type</p>
                {TYPE_FILTER_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = typeFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setTypeFilter((prev) => (prev === opt.id ? 'all' : opt.id));
                        setOpenDropdown(null);
                      }}
                      className={`w-full px-4 py-2 text-left text-[13px] hover:bg-[#2A2A2A] flex items-center justify-between gap-2.5 ${
                        active ? 'text-white font-semibold bg-[#252525]' : 'text-[#D4D4D4]'
                      }`}
                    >
                      <span className="flex items-center gap-3">
                        <Icon size={16} className={active ? 'text-white' : 'text-[#B3B3B3]'} />
                        <span>{opt.label}</span>
                      </span>
                      {active && <Check size={14} className="text-white" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Last modified Filter (shown in drive & favourites; hidden in recents per 215420) */}
          {mode !== 'recents' && (
          <div className="relative">
            <button
              type="button"
              data-kc-chip="true"
              data-kc-chip-active={modifiedFilter !== 'all' ? 'true' : undefined}
              onClick={() => setOpenDropdown((v) => (v === 'modified' ? null : 'modified'))}
              className={`h-[30px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                modifiedFilter !== 'all'
                  ? 'bg-[#3A3A3A] text-white'
                  : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
              }`}
            >
              <span>{getDateFilterButtonLabel('Last modified', modifiedFilter)}</span>
              <ChevronDown size={14} className="text-[#A3A3A3]" />
            </button>
            {openDropdown === 'modified' && (
              <div className="absolute left-0 mt-1.5 w-48 bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-2 z-40">
                <p className="px-4 py-1.5 text-[12.5px] font-semibold text-white">Last modified</p>
                {DATE_FILTER_OPTIONS.map((opt) => {
                  const active = modifiedFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setModifiedFilter((prev) => (prev === opt.id ? 'all' : opt.id));
                        setOpenDropdown(null);
                      }}
                      className={`w-full px-4 py-2 text-left text-[13px] hover:bg-[#2A2A2A] flex items-center justify-between gap-2 ${
                        active ? 'text-white font-semibold bg-[#252525]' : 'text-[#D4D4D4]'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {active && <Check size={14} className="text-white" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          )}

          {/* Date added Filter */}
          <div className="relative">
            <button
              type="button"
              data-kc-chip="true"
              data-kc-chip-active={addedFilter !== 'all' ? 'true' : undefined}
              onClick={() => setOpenDropdown((v) => (v === 'added' ? null : 'added'))}
              className={`h-[30px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                addedFilter !== 'all'
                  ? 'bg-[#3A3A3A] text-white'
                  : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
              }`}
            >
              <span>{getDateFilterButtonLabel('Date added', addedFilter)}</span>
              <ChevronDown size={14} className="text-[#A3A3A3]" />
            </button>
            {openDropdown === 'added' && (
              <div className="absolute left-0 mt-1.5 w-48 bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-2 z-40">
                <p className="px-4 py-1.5 text-[12.5px] font-semibold text-white">Date added</p>
                {DATE_FILTER_OPTIONS.map((opt) => {
                  const active = addedFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setAddedFilter((prev) => (prev === opt.id ? 'all' : opt.id));
                        setOpenDropdown(null);
                      }}
                      className={`w-full px-4 py-2 text-left text-[13px] hover:bg-[#2A2A2A] flex items-center justify-between gap-2 ${
                        active ? 'text-white font-semibold bg-[#252525]' : 'text-[#D4D4D4]'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {active && <Check size={14} className="text-white" />}
                    </button>
                  );
                })}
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
        )}

        {/* Right Toolbar Icons matching screenshot */}
        <div className="flex items-center gap-1 text-[#D4D4D4] ml-auto">
          {mode !== 'recents' && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenDropdown((v) => (v === 'layout' ? null : 'layout'))}
              title="Layout"
              aria-label="Switch view layout"
              className={`p-1.5 rounded transition-colors ${
                openDropdown === 'layout'
                  ? 'bg-[#2B2B2B] text-white'
                  : 'hover:bg-[#242424] hover:text-white'
              }`}
            >
              {viewMode === 'grid' ? (
                <LayoutGrid size={18} />
              ) : listDensity === 'compact' ? (
                <List size={18} />
              ) : (
                <Rows3 size={18} />
              )}
            </button>

            {openDropdown === 'layout' && (
              <div className="absolute right-0 mt-1.5 w-48 bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-2 z-40">
                <p className="px-3.5 pb-1.5 text-[11.5px] font-medium text-[#9A9A9A]">Layout</p>
                {(
                  [
                    { id: 'compact', label: 'Compact list', icon: List },
                    { id: 'list', label: 'List', icon: Rows3 },
                    { id: 'grid', label: 'Grid', icon: LayoutGrid },
                  ] as const
                ).map((opt) => {
                  const Icon = opt.icon;
                  const active =
                    opt.id === 'grid'
                      ? viewMode === 'grid'
                      : viewMode === 'list' && listDensity === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleSelectDensity(opt.id)}
                      className="w-full px-3.5 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center justify-between gap-2 text-left"
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon size={15} className="text-[#B3B3B3]" />
                        <span>{opt.label}</span>
                      </span>
                      {active && <Check size={14} className="text-white" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          )}

          <button
            type="button"
            onClick={() => setInspectorOpen((v) => !v)}
            title="Info"
            aria-label="Toggle info panel"
            className={`p-1.5 rounded transition-colors ${
              inspectorOpen
                ? 'bg-[#2B2B2B] text-white'
                : 'hover:bg-[#242424] hover:text-white'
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
              className="p-1.5 rounded hover:bg-[#242424] hover:text-white transition-colors"
            >
              {toolbarCollapsed ? <ChevronsDown size={18} /> : <ChevronsUp size={18} />}
            </button>
          )}
        </div>
      </div>
      )}

      {/* Main Content + Optional Right Details Drawer */}
      <div className="flex-1 flex gap-5 min-h-0 overflow-hidden relative">
        {dropOverlay}
        <div className="flex-1 overflow-y-auto min-w-0">
          <div
            ref={desktopContentRef}
            onMouseDown={handleDesktopMarqueeMouseDown}
            className={`relative min-h-full ${marqueeBox ? 'select-none' : ''}`}
          >
            {marqueeBox && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute z-30 border border-dotted border-[#8E8E8E] bg-white/[0.04]"
                style={{
                  left: marqueeBox.left,
                  top: marqueeBox.top,
                  width: marqueeBox.width,
                  height: marqueeBox.height,
                }}
              />
            )}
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
          ) : mode === 'recents' && !showRecentActivity ? (
            <div className="h-full flex flex-col items-center justify-center py-16 px-4 text-center">
              <div className="w-24 h-24 rounded-2xl bg-[#1E1E1E] border border-[#323232] flex items-center justify-center mb-5 text-[#E5E5E5]">
                <Lock size={44} strokeWidth={1.6} />
              </div>
              <p className="text-[18px] font-bold text-white mb-1.5">Recent activity hidden</p>
              <p className="text-[13px] text-[#8E8E8E] mb-6 max-w-md">
                All your recent file and folder activity will appear here when it&apos;s enabled in
                Settings
              </p>
              {onEnableRecentActivity && (
                <button
                  type="button"
                  disabled={enablingRecents}
                  onClick={async () => {
                    setEnablingRecents(true);
                    try {
                      await onEnableRecentActivity();
                    } finally {
                      setEnablingRecents(false);
                    }
                  }}
                  className="h-[38px] px-5 rounded-[4px] bg-white hover:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] font-semibold text-[13.5px]"
                >
                  {enablingRecents ? 'Enabling...' : 'Enable recent activity'}
                </button>
              )}
            </div>
          ) : visibleFolders.length === 0 && visibleFiles.length === 0 ? (
            mode === 'favourites' && !searchQuery && !hasFilters ? (
              <div className="h-full flex flex-col items-center justify-center py-16 px-4 text-center">
                <div className="w-28 h-28 rounded-full bg-[#1C1C1C] flex items-center justify-center mb-5">
                  <HeartCrack size={54} className="text-[#F26D7D]" strokeWidth={1.75} />
                </div>
                <p className="text-[19px] font-bold text-white">No favourites</p>
              </div>
            ) : (
            <div className="py-16 px-4 text-center border border-dashed border-[#2B2B2B] rounded-[6px] mt-2">
              <p className="text-[15px] font-semibold text-white mb-1">
                {searchQuery || hasFilters || locationFilter !== 'all'
                  ? 'No matching items found'
                  : mode === 'favourites'
                    ? 'No favourites yet'
                    : mode === 'recents'
                      ? 'No recent files yet'
                      : 'This folder is empty'}
              </p>
              <p className="text-[13px] text-[#8E8E8E] mb-5 max-w-md mx-auto">
                {searchQuery || hasFilters || locationFilter !== 'all'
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
            )
          ) : mode === 'recents' ? (
            <div className="w-full overflow-x-auto">
              <div className="min-w-[640px]">
                <div
                  data-kc-recents-head="true"
                  className="grid grid-cols-12 h-[38px] border-b border-[#262626] text-[12px] font-medium text-[#A3A3A3] items-center px-2"
                >
                  <div className="col-span-6">Name</div>
                  <div className="col-span-4">Activity</div>
                  <div className="col-span-2">Location</div>
                </div>

                <div className="space-y-4 pt-3">
                  {recentDayGroups.map((day) => (
                    <div key={day.dayKey} className="space-y-1">
                      <p
                        data-kc-recents-day="true"
                        className="px-2 py-1 text-[12.5px] font-medium text-[#A3A3A3]"
                      >
                        {day.dayLabel}
                      </p>
                      {day.folderGroups.map((grp) => {
                        const isCollapsed = Boolean(collapsedRecentGroups[grp.groupKey]);
                        return (
                          <div key={grp.groupKey}>
                            <div
                              data-kc-recents-row="true"
                              className="grid grid-cols-12 h-[42px] items-center px-2 rounded-[4px] hover:bg-[#1C1C1C]"
                            >
                              <div className="col-span-6 flex items-center gap-2.5 min-w-0 pr-3">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCollapsedRecentGroups((prev) => ({
                                      ...prev,
                                      [grp.groupKey]: !prev[grp.groupKey],
                                    }))
                                  }
                                  aria-label={`Toggle ${grp.folderName}`}
                                  className="p-0.5 text-[#8E8E8E] hover:text-white shrink-0"
                                >
                                  {isCollapsed ? (
                                    <ChevronRight size={14} />
                                  ) : (
                                    <ChevronDown size={14} />
                                  )}
                                </button>
                                <FolderGraphic variant={grp.variant} size={18} />
                                <button
                                  type="button"
                                  onClick={() => onNavigateToDriveFolder?.(grp.folderId)}
                                  className="text-[13.5px] font-medium text-white truncate hover:underline text-left"
                                >
                                  {grp.folderName}
                                </button>
                              </div>
                              <div className="col-span-4 text-[13px] text-[#B3B3B3]">
                                {grp.files.length}{' '}
                                {grp.files.length === 1 ? 'item' : 'items'} added
                              </div>
                              <div className="col-span-2 text-[13px]">
                                <button
                                  type="button"
                                  data-kc-recents-link="true"
                                  onClick={() =>
                                    onNavigateToDriveFolder?.(
                                      grp.folderId ? grp.parentFolderId : null
                                    )
                                  }
                                  className="text-[#4A90E2] hover:underline truncate max-w-full text-left"
                                >
                                  {grp.parentLocationLabel}
                                </button>
                              </div>
                            </div>

                            {!isCollapsed &&
                              grp.files.map((file) => {
                                const rowKey = `file:${file.id}`;
                                const isMenuOpen = menuRowId === rowKey;
                                const isModified =
                                  file.updatedAt &&
                                  file.createdAt &&
                                  Math.abs(
                                    new Date(file.updatedAt).getTime() -
                                      new Date(file.createdAt).getTime()
                                  ) > 60000;
                                return (
                                  <div
                                    key={file.id}
                                    data-kc-recents-row="true"
                                    onClick={() => setActiveItemId(rowKey)}
                                    className="group grid grid-cols-12 h-[42px] items-center px-2 border-b border-[#1A1A1A] hover:bg-[#1C1C1C]"
                                  >
                                    <div className="col-span-6 pl-7 pr-3 min-w-0">
                                      <button
                                        type="button"
                                        onClick={() => onPreviewFile(file, visibleFiles)}
                                        className="flex items-center gap-2.5 w-full text-left"
                                      >
                                        <span
                                          data-kc-recents-icon="true"
                                          className="w-[22px] h-[22px] rounded-[3px] overflow-hidden shrink-0 bg-[#1B1B1B] flex items-center justify-center"
                                        >
                                          <ThumbnailPreview file={file} small />
                                        </span>
                                        <span className="text-[13.5px] text-[#F2F2F2] truncate">
                                          {file.name}
                                        </span>
                                      </button>
                                    </div>
                                    <div className="col-span-4 text-[13px] text-[#B3B3B3] truncate pr-2">
                                      {isModified ? 'Modified' : 'Added'} by {recentActorName} (Me)
                                    </div>
                                    <div className="col-span-2 flex items-center justify-end pr-1 relative">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setMenuRowId(isMenuOpen ? null : rowKey);
                                        }}
                                        aria-label={`Actions for ${file.name}`}
                                        className="p-1.5 rounded text-[#8E8E8E] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-white hover:bg-[#2B2B2B]"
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
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setMenuRowId(null);
                                              onToggleFileFavorite(file);
                                            }}
                                            className="w-full px-3.5 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                          >
                                            <Heart size={14} />
                                            <span>
                                              {file.isFavorite
                                                ? 'Remove from favourites'
                                                : 'Favourite'}
                                            </span>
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
                                            <span>Move to Rubbish bin</span>
                                          </button>
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5 pt-1">
              {visibleFolders.map((folder) => {
                const rowKey = `folder:${folder.id}`;
                const selected = selectedIds.has(rowKey);
                const labelColor = itemLabels[rowKey];
                return (
                  <div
                    key={folder.id}
                    data-select-key={rowKey}
                    tabIndex={0}
                    aria-selected={selected}
                    onClick={(e) => handleFolderClick(e, rowKey)}
                    onDoubleClick={() => onOpenFolder(folder.id)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        onOpenFolder(folder.id);
                      } else if (e.key === ' ') {
                        e.preventDefault();
                        toggleSelectRow(rowKey);
                      }
                    }}
                    className={`group rounded-[6px] border p-3.5 transition-colors cursor-pointer select-none relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D91B23] ${
                      selected
                        ? 'bg-[#211A1A] border-[#D91B23]'
                        : 'bg-[#1B1B1B] border-[#2A2A2A] hover:border-[#404040]'
                    }`}
                  >
                    <div className="flex items-start justify-between mb-3">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={selected}
                          aria-label={`Select ${folder.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSelectRow(rowKey);
                          }}
                          onDoubleClick={(e) => e.stopPropagation()}
                          className={`w-4 h-4 rounded-[2px] border flex items-center justify-center transition-opacity ${
                            selected
                              ? 'bg-white border-white text-[#141414] opacity-100'
                              : selectedIds.size > 0
                                ? 'border-[#666666] opacity-100 hover:border-white'
                                : 'border-[#666666] opacity-0 group-hover:opacity-100 focus:opacity-100'
                          }`}
                        >
                          {selected && <Check size={11} strokeWidth={3} />}
                        </button>
                        <FolderGraphic variant={folder.iconVariant} size={30} />
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleFolderFavorite(folder);
                          }}
                          onDoubleClick={(e) => e.stopPropagation()}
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
                          onDoubleClick={(e) => e.stopPropagation()}
                          aria-label="Move folder to bin"
                          className="p-1 text-[#888888] hover:text-[#F87171]"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-left min-w-0 flex-1 text-[13.5px] font-medium text-white truncate">
                        {folder.name}
                      </span>
                      {labelColor && (
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: labelColor }}
                        />
                      )}
                    </div>
                    <p className="text-[12px] text-[#8A8A8A] mt-0.5 tabular-nums">
                      Folder · {formatBytes(folder.computedSizeBytes || 0)}
                    </p>
                  </div>
                );
              })}

              {visibleFiles.map((file) => {
                const rowKey = `file:${file.id}`;
                const selected = selectedIds.has(rowKey);
                const labelColor = itemLabels[rowKey];
                return (
                  <div
                    key={file.id}
                    data-select-key={rowKey}
                    onClick={() => setActiveItemId(rowKey)}
                    onDoubleClick={() => onPreviewFile(file, visibleFiles)}
                    className={`group rounded-[6px] border overflow-hidden transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[#211A1A] border-[#D91B23]'
                        : 'bg-[#1B1B1B] border-[#2A2A2A] hover:border-[#404040]'
                    }`}
                  >
                    <div className="aspect-[4/3] bg-[#171717] relative overflow-hidden">
                      <ThumbnailPreview file={file} />
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={selected}
                        aria-label={`Select ${file.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSelectRow(rowKey);
                        }}
                        className={`absolute top-2 left-2 w-4 h-4 rounded-[2px] border flex items-center justify-center transition-opacity ${
                          selected
                            ? 'bg-white border-white text-[#141414] opacity-100'
                            : selectedIds.size > 0
                              ? 'bg-black/65 border-[#A3A3A3] opacity-100 hover:border-white'
                              : 'bg-black/65 border-[#A3A3A3] opacity-0 group-hover:opacity-100 focus:opacity-100'
                        }`}
                      >
                        {selected && <Check size={11} strokeWidth={3} />}
                      </button>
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
                        <div className="flex items-center gap-1.5 min-w-0 flex-1">
                          <p className="text-[13px] font-medium text-white truncate">{file.name}</p>
                          {labelColor && (
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: labelColor }}
                            />
                          )}
                        </div>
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
                  <tr
                    data-kc-table-head="true"
                    className="h-[40px] border-b border-[#262626] text-[12px] font-medium text-[#A3A3A3] select-none"
                  >
                    <th className="w-10 pl-2 pr-2">
                      <button
                        type="button"
                        role="checkbox"
                        data-kc-checkbox="true"
                        aria-checked={allSelected ? true : someSelected ? 'mixed' : false}
                        aria-label="Select all items"
                        onClick={toggleSelectAll}
                        className={`w-4 h-4 rounded-[2px] border flex items-center justify-center transition-colors ${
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
                    {visibleColumns.label && (
                      <th className="w-28 py-2 pr-4">Label</th>
                    )}
                    {visibleColumns.dateAdded && (
                      <th className="w-44 py-2 pr-4">
                        <button
                          type="button"
                          onClick={() => handleSort('created_at')}
                          className="hover:text-white transition-colors"
                        >
                          Date added
                        </button>
                      </th>
                    )}
                    {visibleColumns.lastModified && (
                      <th className="w-44 py-2 pr-4">
                        <button
                          type="button"
                          onClick={() => handleSort('updated_at')}
                          className="hover:text-white transition-colors"
                        >
                          Last modified
                        </button>
                      </th>
                    )}
                    {visibleColumns.type && (
                      <th className="w-28 py-2 pr-4">
                        <button
                          type="button"
                          onClick={() => handleSort('type')}
                          className="hover:text-white transition-colors"
                        >
                          Type
                        </button>
                      </th>
                    )}
                    {visibleColumns.size && (
                      <th className="w-28 py-2 pr-4">
                        <button
                          type="button"
                          onClick={() => handleSort('size_bytes')}
                          className="hover:text-white transition-colors"
                        >
                          Size
                        </button>
                      </th>
                    )}
                    {visibleColumns.versions && (
                      <th className="w-24 py-2 pr-4">Versions</th>
                    )}
                    {visibleColumns.duration && (
                      <th className="w-24 py-2 pr-4">Duration</th>
                    )}
                    {visibleColumns.location && (
                      <th className="w-44 py-2 pr-4">Location</th>
                    )}
                    <th className="w-10 text-right pr-2 relative">
                      <div ref={columnsMenuRef} className="inline-block relative">
                        <button
                          type="button"
                          onClick={() =>
                            setOpenDropdown((v) => (v === 'columns' ? null : 'columns'))
                          }
                          title="Columns"
                          aria-label="Toggle columns"
                          className={`p-1 rounded inline-flex items-center justify-center transition-colors ${
                            openDropdown === 'columns'
                              ? 'bg-[#2B2B2B] text-white'
                              : 'text-[#A3A3A3] hover:text-white hover:bg-[#242424]'
                          }`}
                        >
                          <Columns3 size={14} />
                        </button>
                        {openDropdown === 'columns' && (
                          <div className="absolute right-0 mt-1.5 w-48 bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl py-2 z-40 text-left font-normal">
                            <p className="px-4 py-1.5 text-[12px] font-semibold text-white">
                              Columns
                            </p>
                            {(
                              [
                                ['label', 'Label'],
                                ['dateAdded', 'Date added'],
                                ['lastModified', 'Last modified'],
                                ['type', 'Type'],
                                ['size', 'Size'],
                                ['versions', 'Versions'],
                                ['duration', 'Duration'],
                                ['location', 'Location'],
                              ] as const
                            ).map(([colKey, label]) => (
                              <button
                                key={colKey}
                                type="button"
                                onClick={() => toggleColumn(colKey)}
                                className="w-full px-4 py-2 text-[13px] text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center justify-between"
                              >
                                <span>{label}</span>
                                {visibleColumns[colKey] && (
                                  <Check size={14} className="text-white" />
                                )}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </th>
                  </tr>
                </thead>

                <tbody>
                  {visibleFolders.map((folder) => {
                    const rowKey = `folder:${folder.id}`;
                    const checked = selectedIds.has(rowKey);
                    const isMenuOpen = menuRowId === rowKey;
                    const labelColor = itemLabels[rowKey];
                    return (
                      <tr
                        key={folder.id}
                        data-select-key={rowKey}
                        tabIndex={0}
                        aria-selected={checked}
                        onClick={(e) => handleFolderClick(e, rowKey)}
                        onDoubleClick={() => onOpenFolder(folder.id)}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            onOpenFolder(folder.id);
                          } else if (e.key === ' ') {
                            e.preventDefault();
                            toggleSelectRow(rowKey);
                          }
                        }}
                        className={`group ${
                          listDensity === 'compact' ? 'h-[36px]' : 'h-[44px]'
                        } border-b border-[#1E1E1E] transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#D91B23] ${
                          checked
                            ? 'bg-[#211A1A] shadow-[inset_2px_0_0_#D91B23]'
                            : 'hover:bg-[#1C1C1C]'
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
                            onDoubleClick={(e) => e.stopPropagation()}
                            className={`w-4 h-4 rounded-[2px] border flex items-center justify-center transition-opacity ${
                              checked
                                ? 'bg-white border-white text-[#141414] opacity-100'
                                : selectedIds.size > 0
                                  ? 'border-[#666666] opacity-100 hover:border-white'
                                  : 'border-[#666666] opacity-0 group-hover:opacity-100 focus:opacity-100'
                            }`}
                          >
                            {checked && <Check size={11} strokeWidth={3} />}
                          </button>
                        </td>

                        <td className="pr-4 max-w-[320px]">
                          <div className="flex items-center gap-3 w-full text-left py-1">
                            <FolderGraphic variant={folder.iconVariant} size={19} />
                            <span className="text-[13.5px] text-[#F2F2F2] truncate">
                              {folder.name}
                            </span>
                            {labelColor && (
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: labelColor }}
                              />
                            )}
                          </div>
                        </td>

                        <td className="text-center">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleFolderFavorite(folder);
                            }}
                            onDoubleClick={(e) => e.stopPropagation()}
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

                        {visibleColumns.label && (
                          <td className="pr-4 text-[13px] text-[#B3B3B3] whitespace-nowrap">
                            {labelColor ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0"
                                  style={{ backgroundColor: labelColor }}
                                />
                                <span>
                                  {LABEL_COLORS.find((c) => c.hex === labelColor)?.name || 'Label'}
                                </span>
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                        )}

                        {visibleColumns.dateAdded && (
                          <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums whitespace-nowrap">
                            {formatDateTime(folder.createdAt)}
                          </td>
                        )}

                        {visibleColumns.lastModified && (
                          <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums whitespace-nowrap">
                            {formatDateTime(folder.updatedAt)}
                          </td>
                        )}

                        {visibleColumns.type && (
                          <td className="pr-4 text-[13px] text-[#B3B3B3] whitespace-nowrap">
                            Folder
                          </td>
                        )}

                        {visibleColumns.size && (
                          <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums whitespace-nowrap">
                            {formatBytes(folder.computedSizeBytes || 0)}
                          </td>
                        )}

                        {visibleColumns.versions && (
                          <td className="pr-4 text-[13px] text-[#8E8E8E] whitespace-nowrap">—</td>
                        )}

                        {visibleColumns.duration && (
                          <td className="pr-4 text-[13px] text-[#8E8E8E] whitespace-nowrap">—</td>
                        )}

                        {visibleColumns.location && (
                          <td className="pr-4 text-[13px] text-[#B3B3B3] max-w-[200px] truncate">
                            {getItemLocationPath(folder.parentId, folderMap)}
                          </td>
                        )}

                        <td className="text-right pr-2 relative">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMenuRowId(isMenuOpen ? null : rowKey);
                            }}
                            onDoubleClick={(e) => e.stopPropagation()}
                            aria-label={`Actions for ${folder.name}`}
                            className={`p-1.5 rounded transition-colors ${
                              checked
                                ? 'bg-[#2A2A2A] text-white'
                                : 'text-[#8E8E8E] hover:text-white hover:bg-[#2B2B2B]'
                            }`}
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
                    const labelColor = itemLabels[rowKey];
                    return (
                      <tr
                        key={file.id}
                        data-select-key={rowKey}
                        onClick={() => setActiveItemId(rowKey)}
                        className={`group ${
                          listDensity === 'compact' ? 'h-[36px]' : 'h-[44px]'
                        } border-b border-[#1E1E1E] transition-colors ${
                          checked
                            ? 'bg-[#211A1A] shadow-[inset_2px_0_0_#D91B23]'
                            : 'hover:bg-[#1C1C1C]'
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
                                : selectedIds.size > 0
                                  ? 'border-[#666666] opacity-100 hover:border-white'
                                  : 'border-[#666666] opacity-0 group-hover:opacity-100 focus:opacity-100'
                            }`}
                          >
                            {checked && <Check size={11} strokeWidth={3} />}
                          </button>
                        </td>

                        <td className="pr-4 max-w-[320px]">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onPreviewFile(file, visibleFiles);
                            }}
                            className="flex items-center gap-3 w-full text-left py-1 focus-visible:outline-none focus-visible:underline"
                          >
                            <FileTypeIcon category={file.category} name={file.name} size={18} />
                            <span className="text-[13.5px] text-[#F2F2F2] truncate">
                              {file.name}
                            </span>
                            {labelColor && (
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: labelColor }}
                              />
                            )}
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

                        {visibleColumns.label && (
                          <td className="pr-4 text-[13px] text-[#B3B3B3] whitespace-nowrap">
                            {labelColor ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0"
                                  style={{ backgroundColor: labelColor }}
                                />
                                <span>
                                  {LABEL_COLORS.find((c) => c.hex === labelColor)?.name || 'Label'}
                                </span>
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                        )}

                        {visibleColumns.dateAdded && (
                          <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums whitespace-nowrap">
                            {formatDateTime(file.createdAt)}
                          </td>
                        )}

                        {visibleColumns.lastModified && (
                          <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums whitespace-nowrap">
                            {formatDateTime(file.updatedAt)}
                          </td>
                        )}

                        {visibleColumns.type && (
                          <td className="pr-4 text-[13px] text-[#B3B3B3] whitespace-nowrap">
                            {formatCategoryLabel(file.category)}
                          </td>
                        )}

                        {visibleColumns.size && (
                          <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums whitespace-nowrap">
                            {formatBytes(file.sizeBytes)}
                          </td>
                        )}

                        {visibleColumns.versions && (
                          <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums whitespace-nowrap">
                            1
                          </td>
                        )}

                        {visibleColumns.duration && (
                          <td className="pr-4 text-[13px] text-[#8E8E8E] whitespace-nowrap">—</td>
                        )}

                        {visibleColumns.location && (
                          <td className="pr-4 text-[13px] text-[#B3B3B3] max-w-[200px] truncate">
                            {getItemLocationPath(file.folderId, folderMap)}
                          </td>
                        )}

                        <td className="text-right pr-2 relative">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMenuRowId(isMenuOpen ? null : rowKey);
                            }}
                            aria-label={`Actions for ${file.name}`}
                            className={`p-1.5 rounded transition-colors ${
                              checked
                                ? 'bg-[#2A2A2A] text-white'
                                : 'text-[#8E8E8E] hover:text-white hover:bg-[#2B2B2B]'
                            }`}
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
        </div>

        {/* Optional Right Info Inspector Drawer matching screenshot */}
        {inspectorOpen && (
          <aside className="fixed inset-y-0 right-0 z-40 md:static flex flex-col w-72 bg-[#161616] border-l border-[#262626] pl-5 pr-3 md:pr-1 py-4 md:py-1 shrink-0 overflow-y-auto shadow-2xl md:shadow-none">
            <div className="flex items-center justify-between mb-4">
              <span className="text-[15px] font-bold text-white">Info</span>
              <button
                type="button"
                onClick={() => setInspectorOpen(false)}
                aria-label="Close info panel"
                className="text-[#A3A3A3] hover:text-white p-1"
              >
                <X size={16} />
              </button>
            </div>

            {selectedIds.size > 1 ? (
              <div className="space-y-4">
                <div className="h-[140px] rounded-[8px] bg-[#222222] flex items-center justify-center">
                  <div className="flex items-center -space-x-2">
                    <FolderGraphic variant="folder" size={34} />
                    <FolderGraphic variant="camera" size={34} />
                  </div>
                </div>

                <p className="text-[14px] font-semibold text-white">
                  {selectedFolders.length > 0 && selectedFiles.length === 0
                    ? `${selectedFolders.length} folders selected`
                    : selectedFiles.length > 0 && selectedFolders.length === 0
                      ? `${selectedFiles.length} files selected`
                      : `${selectedIds.size} items selected`}
                </p>

                <div>
                  <p className="text-[12.5px] font-medium text-[#D4D4D4]">Total size</p>
                  <p className="text-[12.5px] text-[#A3A3A3] tabular-nums mt-0.5">
                    {formatBytes(selectedTotalBytes)}
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="multi-item-tags-input"
                    className="block text-[12.5px] font-medium text-[#D4D4D4] mb-2"
                  >
                    Tags <span className="text-[#8E8E8E] font-normal">(Optional)</span>
                  </label>
                  <input
                    id="multi-item-tags-input"
                    type="text"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ',') {
                        e.preventDefault();
                        handleAddTag(tagInput);
                      }
                    }}
                    placeholder="#Add tags"
                    className="w-full h-[36px] px-3 rounded-[4px] bg-[#141414] border border-[#383838] focus:border-[#737373] text-[13px] text-white placeholder:text-[#737373] outline-none"
                  />
                  {commonTags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2.5">
                      {commonTags.map((tag) => (
                        <span
                          key={tag}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#262626] text-[11.5px] text-[#E5E5E5]"
                        >
                          <span>{tag}</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveTag(tag)}
                            aria-label={`Remove ${tag}`}
                            className="text-[#8E8E8E] hover:text-white"
                          >
                            <X size={11} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : !inspectedItem ? (
              <p className="text-[13px] text-[#8A8A8A]">
                Select any file or folder row to inspect its properties.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="h-[140px] rounded-[8px] bg-[#222222] overflow-hidden flex items-center justify-center">
                  {inspectedItem.kind === 'folder' ? (
                    <FolderGraphic variant={inspectedItem.item.iconVariant} size={44} />
                  ) : inspectedItem.item.category === 'image' ? (
                    <ThumbnailPreview file={inspectedItem.item} />
                  ) : (
                    <FileTypeIcon
                      category={inspectedItem.item.category}
                      name={inspectedItem.item.name}
                      size={40}
                    />
                  )}
                </div>

                <p className="text-[14px] font-semibold text-white break-all">
                  {inspectedItem.item.name}
                </p>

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

                <div>
                  <label
                    htmlFor="single-item-tags-input"
                    className="block text-[12.5px] font-medium text-[#D4D4D4] mb-2"
                  >
                    Tags <span className="text-[#8E8E8E] font-normal">(Optional)</span>
                  </label>
                  <input
                    id="single-item-tags-input"
                    type="text"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ',') {
                        e.preventDefault();
                        handleAddTag(tagInput);
                      }
                    }}
                    placeholder="#Add tags"
                    className="w-full h-[36px] px-3 rounded-[4px] bg-[#141414] border border-[#383838] focus:border-[#737373] text-[13px] text-white placeholder:text-[#737373] outline-none"
                  />
                  {commonTags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2.5">
                      {commonTags.map((tag) => (
                        <span
                          key={tag}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#262626] text-[11.5px] text-[#E5E5E5]"
                        >
                          <span>{tag}</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveTag(tag)}
                            aria-label={`Remove ${tag}`}
                            className="text-[#8E8E8E] hover:text-white"
                          >
                            <X size={11} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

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

      <FolderDestinationModal
        open={destinationModalMode !== null}
        mode={destinationModalMode || 'move'}
        itemCount={selectedIds.size}
        folders={activeFolders}
        disabledFolderIds={disabledMoveFolderIds}
        currentFolderId={currentFolderId}
        onClose={() => setDestinationModalMode(null)}
        onSubmit={async (targetFolderId) => {
          if (destinationModalMode === 'move' && onMoveItems) {
            await onMoveItems(selectedFolders, selectedFiles, targetFolderId);
            setSelectedIds(new Set());
          } else if (destinationModalMode === 'copy' && onCopyItems) {
            await onCopyItems(selectedFolders, selectedFiles, targetFolderId);
            setSelectedIds(new Set());
          }
        }}
      />
    </div>
  );
}
