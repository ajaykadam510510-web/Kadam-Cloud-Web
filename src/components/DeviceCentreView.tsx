import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  Ban,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  ChevronsUp,
  Clock,
  CloudOff,
  Copy,
  FolderOpen,
  HardDriveUpload,
  History,
  Info,
  Laptop,
  MonitorSmartphone,
  MoreVertical,
  Pause,
  Pencil,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Tablet,
  Trash2,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import {
  CloudDeviceEntry,
  CloudFile,
  CloudFolder,
  DeviceBackupConfig,
  DeviceBackupRun,
  DeviceSyncConfig,
} from '../types/cloud';
import { formatBytes, formatDateTime } from '../lib/format';
import { cloudClient } from '../lib/cloudClient';
import { FolderGraphic } from './FileIcon';
import {
  buildFolderMap,
  collectDescendantFolderIds,
  getDisplayFolderName,
  isFileEffectivelyTrashed,
  isFolderTrashed,
} from '../lib/trashUtils';

type StatusFilter = 'all' | 'active' | 'attention' | 'disconnected';
type DeviceSortField = 'name' | 'contains' | 'size' | 'lastSync';
type DetailSortField = 'name' | 'label' | 'type' | 'size' | 'createdAt' | 'updatedAt';
type DateAddedFilter = 'all' | 'today' | '7d' | '30d' | '90d' | 'year';
type DetailTab = 'folders' | 'sync' | 'history';

interface DeviceCentreViewProps {
  devices: CloudDeviceEntry[];
  dismissedFolderIds: string[];
  folders: CloudFolder[];
  files: CloudFile[];
  searchQuery: string;
  toolbarCollapsed: boolean;
  onToggleToolbarCollapsed: () => void;
  modalKind: 'backup' | 'sync' | null;
  onOpenModal: (kind: 'backup' | 'sync' | null) => void;
  onSaveDevices: (next: CloudDeviceEntry[]) => Promise<void>;
  onDismissDetectedFolder: (folderId: string) => Promise<void>;
  onCreateFolder: (name: string, parentId: string | null) => Promise<CloudFolder>;
  onOpenFolderInDrive: (folderId: string | null) => void;
  onUploadToFolder: (pickedFiles: File[], folderId: string | null) => Promise<void>;
  onActiveDeviceNameChange?: (name: string | null) => void;
}

type ResolvedDeviceEntry = CloudDeviceEntry & {
  isAutoDetected?: boolean;
};

const DEVICE_NAME_PATTERN =
  /\b(camera|camera\s+uploads?|phone(\s+photos?)?|mobile|dcim|device(\s+(backup|sync))?|backups?|sync|android|vivo|xiaomi|redmi|poco|samsung|galaxy|oneplus|realme|oppo|pixel|motorola|moto|nokia|iqoo|tecno|infinix|iphone|ipad|ios|desktop|laptop|windows|macbook|pc|call(\s+recordings?)?|whatsapp|screenshots?)\b/i;

const CAMERA_FILE_PATTERN = /^(IMG|VID|PXL|MVIMG|Screenshot|Call|REC)[_-]|\.(heic|heif)$/i;
const LABELS_STORAGE_KEY = 'kadam_drive_labels_v1';

const DEFAULT_ANDROID_BACKUP_FOLDERS = [
  'DCIM / Camera',
  'Pictures',
  'Videos',
  'Documents',
  'Downloads',
];

const DATE_FILTER_OPTIONS: { id: DateAddedFilter; label: string }[] = [
  { id: 'all', label: 'Date added' },
  { id: 'today', label: 'Today' },
  { id: '7d', label: 'Last 7 days' },
  { id: '30d', label: 'Last 30 days' },
  { id: '90d', label: 'Last 90 days' },
  { id: 'year', label: 'This year' },
];

const LABEL_NAMES: Record<string, string> = {
  '#EF4444': 'Red',
  '#F97316': 'Orange',
  '#EAB308': 'Yellow',
  '#22C55E': 'Green',
  '#3B82F6': 'Blue',
  '#A855F7': 'Purple',
  '#EC4899': 'Pink',
};

const STATUS_LABELS: Record<StatusFilter, string> = {
  all: 'All devices',
  active: 'Active devices',
  attention: 'Attention needed',
  disconnected: 'Disconnected devices',
};

const PLATFORM_LABELS: Record<CloudDeviceEntry['platform'], string> = {
  android: 'Android',
  desktop: 'Desktop',
  ios: 'iPhone / iOS',
  tablet: 'Tablet',
};

function inferDevicePlatform(folderName: string): CloudDeviceEntry['platform'] {
  if (/\b(desktop|laptop|windows|macbook|pc)\b/i.test(folderName)) return 'desktop';
  if (/\b(ipad|tablet)\b/i.test(folderName)) return 'tablet';
  if (/\b(iphone|ios)\b/i.test(folderName)) return 'ios';
  return 'android';
}

function getPlatformIcon(platform: CloudDeviceEntry['platform']) {
  if (platform === 'desktop') return Laptop;
  if (platform === 'tablet') return Tablet;
  return Smartphone;
}

function getDeviceFolderIds(device: CloudDeviceEntry): string[] {
  if (Array.isArray(device.folderIds) && device.folderIds.length > 0) {
    return Array.from(new Set(device.folderIds.filter(Boolean)));
  }
  return device.folderId ? [device.folderId] : [];
}

function matchesDateFilter(iso: string, filter: DateAddedFilter): boolean {
  if (filter === 'all') return true;
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return true;
  const now = new Date();
  if (filter === 'today') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    return ts >= start;
  }
  if (filter === '7d') return ts >= Date.now() - 7 * 86400000;
  if (filter === '30d') return ts >= Date.now() - 30 * 86400000;
  if (filter === '90d') return ts >= Date.now() - 90 * 86400000;
  if (filter === 'year') {
    return ts >= new Date(now.getFullYear(), 0, 1).getTime();
  }
  return true;
}

function formatCountdown(msRemaining: number): string {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function DeviceCentreView({
  devices,
  dismissedFolderIds,
  folders,
  files,
  searchQuery,
  toolbarCollapsed,
  onToggleToolbarCollapsed,
  modalKind,
  onOpenModal,
  onSaveDevices,
  onDismissDetectedFolder,
  onCreateFolder,
  onOpenFolderInDrive,
  onUploadToFolder,
  onActiveDeviceNameChange,
}: DeviceCentreViewProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const [sortField, setSortField] = useState<DeviceSortField>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<Set<string>>(new Set());
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);

  // Detail view state
  const [detailTab, setDetailTab] = useState<DetailTab>('folders');
  const [detailDateFilter, setDetailDateFilter] = useState<DateAddedFilter>('all');
  const [detailDateMenuOpen, setDetailDateMenuOpen] = useState(false);
  const [deviceSwitcherOpen, setDeviceSwitcherOpen] = useState(false);
  const [detailSortField, setDetailSortField] = useState<DetailSortField>('name');
  const [detailSortDir, setDetailSortDir] = useState<'asc' | 'desc'>('asc');
  const [selectedDetailFolderIds, setSelectedDetailFolderIds] = useState<Set<string>>(new Set());
  const [menuDetailFolderId, setMenuDetailFolderId] = useState<string | null>(null);

  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<CloudDeviceEntry | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);
  const [menuDeviceId, setMenuDeviceId] = useState<string | null>(null);
  const [infoNoteDeviceId, setInfoNoteDeviceId] = useState<string | null>(null);
  const [uploadTargetFolderId, setUploadTargetFolderId] = useState<string | null>(null);

  // Pairing modal state
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingLoading, setPairingLoading] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [pairingData, setPairingData] = useState<{
    code: string;
    expiresAt: string;
    status: 'pending' | 'paired' | 'expired';
    qrPayload: string;
  } | null>(null);
  const [pairingQrDataUrl, setPairingQrDataUrl] = useState<string | null>(null);
  const [pairingRemainingMs, setPairingRemainingMs] = useState<number>(0);
  const [pairingCopied, setPairingCopied] = useState(false);

  // Add Backup / Add Sync Modal state
  const [selectedDeviceForModal, setSelectedDeviceForModal] = useState<string>('__new__');
  const [deviceNameInput, setDeviceNameInput] = useState('');
  const [platformInput, setPlatformInput] = useState<CloudDeviceEntry['platform']>('android');
  const [folderMode, setFolderMode] = useState<'existing' | 'new'>('new');
  const [selectedFolderId, setSelectedFolderId] = useState<string>('');
  const [newFolderName, setNewFolderName] = useState('');

  // Backup-specific configuration options
  const [backupFolders, setBackupFolders] = useState<string[]>(['DCIM / Camera', 'Pictures']);
  const [customBackupFolderInput, setCustomBackupFolderInput] = useState('');
  const [customBackupFolders, setCustomBackupFolders] = useState<string[]>([]);
  const [backupAuto, setBackupAuto] = useState(true);
  const [backupWifiOnly, setBackupWifiOnly] = useState(true);
  const [includePhotos, setIncludePhotos] = useState(true);
  const [includeVideos, setIncludeVideos] = useState(true);
  const [includeDocuments, setIncludeDocuments] = useState(false);

  // Sync-specific configuration options
  const [syncLocalFolder, setSyncLocalFolder] = useState('/storage/emulated/0/Documents');
  const [syncDirection, setSyncDirection] =
    useState<DeviceSyncConfig['direction']>('two_way');
  const [syncConflictPolicy, setSyncConflictPolicy] =
    useState<DeviceSyncConfig['conflictPolicy']>('keep_both');
  const [syncAuto, setSyncAuto] = useState(true);
  const [syncWifiOnly, setSyncWifiOnly] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const statusMenuRef = useRef<HTMLDivElement>(null);
  const dateMenuRef = useRef<HTMLDivElement>(null);
  const switcherRef = useRef<HTMLDivElement>(null);
  const rowMenuRef = useRef<HTMLDivElement>(null);
  const detailRowMenuRef = useRef<HTMLDivElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const itemLabels = useMemo<Record<string, string>>(() => {
    try {
      const raw = window.localStorage.getItem(LABELS_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  }, []);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (statusMenuRef.current && !statusMenuRef.current.contains(target)) {
        setStatusMenuOpen(false);
      }
      if (dateMenuRef.current && !dateMenuRef.current.contains(target)) {
        setDetailDateMenuOpen(false);
      }
      if (switcherRef.current && !switcherRef.current.contains(target)) {
        setDeviceSwitcherOpen(false);
      }
      if (rowMenuRef.current && !rowMenuRef.current.contains(target)) {
        setMenuDeviceId(null);
      }
      if (detailRowMenuRef.current && !detailRowMenuRef.current.contains(target)) {
        setMenuDetailFolderId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pairingOpen) {
          setPairingOpen(false);
        } else if (renameTarget) {
          setRenameTarget(null);
        } else if (inspectorOpen) {
          setInspectorOpen(false);
        } else if (activeDeviceId && selectedDetailFolderIds.size > 0) {
          setSelectedDetailFolderIds(new Set());
        } else if (selectedDeviceIds.size > 0) {
          setSelectedDeviceIds(new Set());
        }
      }
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    pairingOpen,
    renameTarget,
    inspectorOpen,
    activeDeviceId,
    selectedDetailFolderIds.size,
    selectedDeviceIds.size,
  ]);

  const folderMap = useMemo(() => buildFolderMap(folders), [folders]);

  const activeFolders = useMemo(
    () =>
      folders
        .filter((f) => !isFolderTrashed(f, folderMap))
        .sort((a, b) => getDisplayFolderName(a).localeCompare(getDisplayFolderName(b))),
    [folders, folderMap]
  );

  const activeFiles = useMemo(
    () => files.filter((f) => !isFileEffectivelyTrashed(f, folderMap)),
    [files, folderMap]
  );

  const detectedDevices = useMemo<ResolvedDeviceEntry[]>(() => {
    const linkedFolderIds = new Set<string>();
    for (const d of devices) {
      for (const fid of getDeviceFolderIds(d)) {
        linkedFolderIds.add(fid);
      }
    }
    const dismissedSet = new Set(dismissedFolderIds);
    const rootFolders = activeFolders.filter((f) => f.parentId === null);

    const detected: ResolvedDeviceEntry[] = [];
    for (const folder of rootFolders) {
      if (linkedFolderIds.has(folder.id) || dismissedSet.has(folder.id)) continue;

      const displayName = getDisplayFolderName(folder);
      const isCameraOrDeviceName =
        folder.iconVariant === 'camera' || DEVICE_NAME_PATTERN.test(displayName);

      let hasCameraMedia = false;
      if (!isCameraOrDeviceName) {
        const descendants = collectDescendantFolderIds([folder.id], activeFolders);
        hasCameraMedia = activeFiles.some(
          (f) => f.folderId && descendants.has(f.folderId) && CAMERA_FILE_PATTERN.test(f.name)
        );
      }

      if (!isCameraOrDeviceName && !hasCameraMedia) continue;

      detected.push({
        id: `detected:${folder.id}`,
        name: displayName,
        platform: inferDevicePlatform(displayName),
        kind: /\bsync\b/i.test(displayName) ? 'sync' : 'backup',
        folderId: folder.id,
        folderIds: [folder.id],
        status: 'active',
        createdAt: folder.createdAt,
        updatedAt: folder.updatedAt,
        isAutoDetected: true,
      });
    }
    return detected;
  }, [devices, dismissedFolderIds, activeFolders, activeFiles]);

  const combinedDevices = useMemo<ResolvedDeviceEntry[]>(
    () => [...devices, ...detectedDevices],
    [devices, detectedDevices]
  );

  const enrichedDevices = useMemo(() => {
    return combinedDevices.map((d) => {
      const fIds = getDeviceFolderIds(d);
      const linkedFolders = fIds
        .map((id) => folderMap.get(id) || null)
        .filter((f): f is CloudFolder => Boolean(f) && !isFolderTrashed(f!, folderMap));

      const isRootDevice = fIds.length === 0 && d.folderId === null && Boolean(d.pairedAt);
      const hasLinkedBackupFolder = fIds.length > 0;
      const folderUnavailable = hasLinkedBackupFolder && linkedFolders.length === 0;

      let subFolderCount = 0;
      let fileCount = 0;
      let totalBytes = 0;
      let latestFileUpdate: string | null = null;

      if (linkedFolders.length > 0) {
        const linkedIds = linkedFolders.map((f) => f.id);
        const descendants = collectDescendantFolderIds(linkedIds, activeFolders);
        const linkedSet = new Set(linkedIds);
        subFolderCount = Array.from(descendants).filter((id) => !linkedSet.has(id)).length;
        const insideFiles = activeFiles.filter((f) => f.folderId && descendants.has(f.folderId));
        fileCount = insideFiles.length;
        totalBytes = insideFiles.reduce((s, f) => s + f.sizeBytes, 0);
        for (const f of insideFiles) {
          if (!latestFileUpdate || new Date(f.updatedAt) > new Date(latestFileUpdate)) {
            latestFileUpdate = f.updatedAt;
          }
        }
      }

      const hasFailedSync = (d.syncConfigs || []).some((s) => s.status === 'error');
      const latestRun = d.backupHistory?.[0];
      const hasFailedBackup = latestRun?.status === 'failed';

      const effectiveStatus: CloudDeviceEntry['status'] =
        folderUnavailable || hasFailedSync || hasFailedBackup ? 'attention' : d.status;
      const effectiveNote = folderUnavailable
        ? 'Linked Cloud drive folder was moved to Rubbish bin or deleted.'
        : hasFailedBackup && latestRun?.errorDetails
          ? latestRun.errorDetails
          : hasFailedSync
            ? 'One or more sync configurations encountered an error.'
            : d.attentionNote ||
              (effectiveStatus === 'attention'
                ? 'Backup or sync requires your attention. Check folder permissions or device connectivity.'
                : undefined);

      const lastActivityAt =
        d.lastSyncAt || d.lastBackupAt || latestFileUpdate || d.lastSeenAt || d.updatedAt;

      return {
        device: d,
        linkedFolder: linkedFolders[0] || null,
        linkedFolders,
        isRootDevice,
        folderUnavailable,
        subFolderCount,
        fileCount,
        totalBytes,
        effectiveStatus,
        effectiveNote,
        lastActivityAt,
      };
    });
  }, [combinedDevices, folderMap, activeFolders, activeFiles]);

  const activeDeviceItem = useMemo(
    () => enrichedDevices.find((item) => item.device.id === activeDeviceId) || null,
    [enrichedDevices, activeDeviceId]
  );

  useEffect(() => {
    onActiveDeviceNameChange?.(activeDeviceItem ? activeDeviceItem.device.name : null);
    return () => {
      onActiveDeviceNameChange?.(null);
    };
  }, [activeDeviceItem, onActiveDeviceNameChange]);

  useEffect(() => {
    if (activeDeviceId && !activeDeviceItem) {
      setActiveDeviceId(null);
    }
  }, [activeDeviceId, activeDeviceItem]);

  useEffect(() => {
    setDetailTab('folders');
    setSelectedDetailFolderIds(new Set());
    setMenuDetailFolderId(null);
    setInfoNoteDeviceId(null);
  }, [activeDeviceId]);

  const modalFoldersRef = useRef(activeFolders);
  modalFoldersRef.current = activeFolders;
  const activeDeviceRef = useRef(activeDeviceItem);
  activeDeviceRef.current = activeDeviceItem;
  const combinedDevicesRef = useRef(combinedDevices);
  combinedDevicesRef.current = combinedDevices;

  useEffect(() => {
    if (!modalKind) return;
    const currentFolders = modalFoldersRef.current;
    const currentActiveDevice = activeDeviceRef.current;
    const allCurrentDevices = combinedDevicesRef.current;

    setFormError(null);
    if (currentActiveDevice) {
      setSelectedDeviceForModal(currentActiveDevice.device.id);
      setDeviceNameInput(currentActiveDevice.device.name);
      setPlatformInput(currentActiveDevice.device.platform);
      const cfg = currentActiveDevice.device.backupConfig;
      if (cfg) {
        setBackupFolders(cfg.sourceFolders);
        setCustomBackupFolders(cfg.customFolders);
        setBackupAuto(cfg.autoBackup);
        setBackupWifiOnly(cfg.wifiOnly);
        setIncludePhotos(cfg.includePhotos);
        setIncludeVideos(cfg.includeVideos);
        setIncludeDocuments(cfg.includeDocuments);
      }
    } else if (allCurrentDevices.length > 0) {
      setSelectedDeviceForModal(allCurrentDevices[0].id);
      setDeviceNameInput(allCurrentDevices[0].name);
      setPlatformInput(allCurrentDevices[0].platform);
    } else {
      setSelectedDeviceForModal('__new__');
      setDeviceNameInput('');
      setPlatformInput('android');
    }

    setFolderMode(currentFolders.length > 0 ? 'existing' : 'new');
    setSelectedFolderId(currentFolders[0]?.id || '');
    setNewFolderName(modalKind === 'backup' ? 'Device Backup' : 'Device Sync');
    setCustomBackupFolderInput('');
    setSyncLocalFolder('/storage/emulated/0/Documents');
    setSyncDirection('two_way');
    setSyncConflictPolicy('keep_both');
    setSyncAuto(true);
    setSyncWifiOnly(true);
  }, [modalKind]);

  useEffect(() => {
    if (renameTarget) {
      setRenameInput(renameTarget.name);
    }
  }, [renameTarget]);

  // Pairing code generator + live countdown + polling
  const generateNewPairing = async () => {
    setPairingLoading(true);
    setPairingError(null);
    try {
      const challenge = await cloudClient.createDevicePairing();
      setPairingData(challenge);
      const qrDataUrl = await QRCode.toDataURL(challenge.qrPayload, {
        width: 220,
        margin: 2,
        color: { dark: '#141414', light: '#FFFFFF' },
      });
      setPairingQrDataUrl(qrDataUrl);
      setPairingRemainingMs(Math.max(0, new Date(challenge.expiresAt).getTime() - Date.now()));
    } catch (err) {
      setPairingError(err instanceof Error ? err.message : 'Unable to start pairing.');
    } finally {
      setPairingLoading(false);
    }
  };

  useEffect(() => {
    if (!pairingOpen) return;
    void generateNewPairing();
  }, [pairingOpen]);

  const devicesRef = useRef(devices);
  devicesRef.current = devices;

  useEffect(() => {
    if (!pairingOpen || !pairingData || pairingData.status !== 'pending') return;

    const countdownTimer = window.setInterval(() => {
      const rem = new Date(pairingData.expiresAt).getTime() - Date.now();
      setPairingRemainingMs(Math.max(0, rem));
      if (rem <= 0) {
        setPairingData((prev) => (prev ? { ...prev, status: 'expired' } : prev));
      }
    }, 1000);

    const pollTimer = window.setInterval(async () => {
      try {
        const res = await cloudClient.pollDevicePairingStatus(pairingData.code);
        if (res.status === 'expired') {
          setPairingData((prev) => (prev ? { ...prev, status: 'expired' } : prev));
        } else if (res.status === 'paired' && res.pairedDevice) {
          setPairingData((prev) => (prev ? { ...prev, status: 'paired' } : prev));
          const paired = res.pairedDevice;
          const existing = devicesRef.current;
          if (!existing.some((d) => d.id === paired.id)) {
            await onSaveDevices([paired, ...existing]);
          }
          setTimeout(() => {
            setPairingOpen(false);
            setActiveDeviceId(paired.id);
          }, 900);
        }
      } catch {
        // Retry on next tick
      }
    }, 2500);

    return () => {
      window.clearInterval(countdownTimer);
      window.clearInterval(pollTimer);
    };
  }, [pairingOpen, pairingData, onSaveDevices]);

  const visibleDevices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = enrichedDevices
      .filter((item) => {
        if (statusFilter === 'active') {
          return item.effectiveStatus === 'active' || item.effectiveStatus === 'attention';
        }
        if (statusFilter === 'attention') {
          return item.effectiveStatus === 'attention';
        }
        if (statusFilter === 'disconnected') {
          return (
            item.effectiveStatus === 'disconnected' || item.effectiveStatus === 'paused'
          );
        }
        return true;
      })
      .filter((item) => (!q ? true : item.device.name.toLowerCase().includes(q)));

    list.sort((a, b) => {
      const dir = sortDir === 'asc' ? 1 : -1;
      if (sortField === 'contains') {
        return (a.fileCount - b.fileCount) * dir;
      }
      if (sortField === 'size') {
        return (a.totalBytes - b.totalBytes) * dir;
      }
      if (sortField === 'lastSync') {
        return (
          (new Date(a.lastActivityAt).getTime() - new Date(b.lastActivityAt).getTime()) * dir
        );
      }
      return a.device.name.localeCompare(b.device.name) * dir;
    });
    return list;
  }, [enrichedDevices, statusFilter, searchQuery, sortField, sortDir]);

  // Detail view rows for the currently opened device
  const detailFolderRows = useMemo(() => {
    if (!activeDeviceItem) return [];
    const { device, linkedFolders } = activeDeviceItem;

    const q = searchQuery.trim().toLowerCase();
    const rows = linkedFolders
      .map((folder) => {
        const displayName = getDisplayFolderName(folder);
        const descendants = collectDescendantFolderIds([folder.id], activeFolders);
        const insideFiles = activeFiles.filter((f) => f.folderId && descendants.has(f.folderId));
        const sizeBytes = insideFiles.reduce((s, f) => s + f.sizeBytes, 0);

        const explicitKind = device.folderKinds?.[folder.id];
        const isCameraFolder =
          explicitKind === 'camera' ||
          folder.iconVariant === 'camera' ||
          /\bcamera\b/i.test(displayName);
        const folderKind: 'backup' | 'sync' | 'camera' = isCameraFolder
          ? 'camera'
          : explicitKind || (device.kind === 'sync' ? 'sync' : 'backup');
        const typeLabel =
          folderKind === 'camera'
            ? 'Camera uploads'
            : folderKind === 'sync'
              ? 'Sync'
              : 'Backup';

        const folderStatus =
          device.folderStatuses?.[folder.id] ||
          (device.status === 'paused' || device.status === 'disconnected'
            ? 'offline'
            : 'active');

        const labelHex = itemLabels[`folder:${folder.id}`] || '';
        const labelName = labelHex ? LABEL_NAMES[labelHex] || 'Label' : '';

        return {
          folder,
          displayName,
          sizeBytes,
          fileCount: insideFiles.length,
          folderKind,
          typeLabel,
          folderStatus,
          labelHex,
          labelName,
        };
      })
      .filter((row) => matchesDateFilter(row.folder.createdAt, detailDateFilter))
      .filter((row) => (!q ? true : row.displayName.toLowerCase().includes(q)));

    rows.sort((a, b) => {
      const dir = detailSortDir === 'asc' ? 1 : -1;
      switch (detailSortField) {
        case 'label':
          return a.labelName.localeCompare(b.labelName) * dir;
        case 'type':
          return a.typeLabel.localeCompare(b.typeLabel) * dir;
        case 'size':
          return (a.sizeBytes - b.sizeBytes) * dir;
        case 'createdAt':
          return (
            (new Date(a.folder.createdAt).getTime() - new Date(b.folder.createdAt).getTime()) * dir
          );
        case 'updatedAt':
          return (
            (new Date(a.folder.updatedAt).getTime() - new Date(b.folder.updatedAt).getTime()) * dir
          );
        default:
          return a.displayName.localeCompare(b.displayName) * dir;
      }
    });
    return rows;
  }, [
    activeDeviceItem,
    activeFolders,
    activeFiles,
    searchQuery,
    detailDateFilter,
    detailSortField,
    detailSortDir,
    itemLabels,
  ]);

  const selectedDetailRows = useMemo(
    () => detailFolderRows.filter((row) => selectedDetailFolderIds.has(row.folder.id)),
    [detailFolderRows, selectedDetailFolderIds]
  );

  const selectedDetailBytes = useMemo(
    () => selectedDetailRows.reduce((sum, row) => sum + row.sizeBytes, 0),
    [selectedDetailRows]
  );

  const selectedItems = useMemo(
    () => visibleDevices.filter((item) => selectedDeviceIds.has(item.device.id)),
    [visibleDevices, selectedDeviceIds]
  );

  const selectedTotalBytes = useMemo(
    () => selectedItems.reduce((sum, item) => sum + item.totalBytes, 0),
    [selectedItems]
  );

  const primarySelected = selectedItems.length === 1 ? selectedItems[0] : null;

  useEffect(() => {
    if (!activeDeviceItem && selectedItems.length === 0 && inspectorOpen) {
      setInspectorOpen(false);
    }
  }, [activeDeviceItem, selectedItems.length, inspectorOpen]);

  const toggleSort = (field: DeviceSortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };

  const toggleDetailSort = (field: DetailSortField) => {
    if (detailSortField === field) {
      setDetailSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setDetailSortField(field);
      setDetailSortDir('asc');
    }
  };

  const handleRowClick = (e: React.MouseEvent, deviceId: string) => {
    setInfoNoteDeviceId(null);
    if (e.metaKey || e.ctrlKey) {
      setSelectedDeviceIds((prev) => {
        const next = new Set(prev);
        if (next.has(deviceId)) next.delete(deviceId);
        else next.add(deviceId);
        return next;
      });
      return;
    }

    setSelectedDeviceIds((prev) => {
      if (prev.size === 1 && prev.has(deviceId)) {
        return new Set();
      }
      return new Set([deviceId]);
    });
  };

  const handleDetailRowClick = (e: React.MouseEvent, folderId: string) => {
    if (e.metaKey || e.ctrlKey) {
      setSelectedDetailFolderIds((prev) => {
        const next = new Set(prev);
        if (next.has(folderId)) next.delete(folderId);
        else next.add(folderId);
        return next;
      });
      return;
    }
    setSelectedDetailFolderIds((prev) => {
      if (prev.size === 1 && prev.has(folderId)) {
        return new Set();
      }
      return new Set([folderId]);
    });
  };

  const upsertResolvedDevice = async (
    target: ResolvedDeviceEntry,
    patch: Partial<CloudDeviceEntry>
  ): Promise<CloudDeviceEntry> => {
    const now = new Date().toISOString();
    if (target.isAutoDetected) {
      const promoted: CloudDeviceEntry = {
        ...target,
        ...patch,
        id: crypto.randomUUID(),
        name: patch.name ?? target.name,
        folderId: patch.folderId !== undefined ? patch.folderId : target.folderId,
        folderIds: patch.folderIds ?? getDeviceFolderIds(target),
        updatedAt: now,
      };
      delete (promoted as ResolvedDeviceEntry).isAutoDetected;

      setSelectedDeviceIds((prev) => {
        if (!prev.has(target.id)) return prev;
        const nextSet = new Set(prev);
        nextSet.delete(target.id);
        nextSet.add(promoted.id);
        return nextSet;
      });
      if (activeDeviceId === target.id) {
        setActiveDeviceId(promoted.id);
      }
      await onSaveDevices([promoted, ...devices]);
      return promoted;
    }

    const updatedEntry: CloudDeviceEntry = {
      ...target,
      ...patch,
      updatedAt: now,
    };
    const next = devices.map((d) => (d.id === target.id ? updatedEntry : d));
    await onSaveDevices(next);
    return updatedEntry;
  };

  const handleUploadWithHistory = async (picked: File[], folderId: string | null) => {
    const startedAt = new Date().toISOString();
    const startMs = Date.now();
    const totalBytes = picked.reduce((s, f) => s + f.size, 0);
    try {
      await onUploadToFolder(picked, folderId);
      const completedAt = new Date().toISOString();
      if (activeDeviceItem) {
        const run: DeviceBackupRun = {
          id: crypto.randomUUID(),
          startedAt,
          completedAt,
          durationSec: Math.max(1, Math.round((Date.now() - startMs) / 1000)),
          filesUploaded: picked.length,
          foldersScanned: 1,
          totalBytes,
          status: 'completed',
        };
        const existingHistory = activeDeviceItem.device.backupHistory || [];
        await upsertResolvedDevice(activeDeviceItem.device, {
          lastBackupAt: completedAt,
          lastSyncAt: completedAt,
          lastSeenAt: completedAt,
          backupHistory: [run, ...existingHistory].slice(0, 50),
        });
      }
    } catch (err) {
      if (activeDeviceItem) {
        const run: DeviceBackupRun = {
          id: crypto.randomUUID(),
          startedAt,
          completedAt: new Date().toISOString(),
          durationSec: Math.max(1, Math.round((Date.now() - startMs) / 1000)),
          filesUploaded: 0,
          foldersScanned: 1,
          totalBytes,
          status: 'failed',
          errorDetails: err instanceof Error ? err.message : 'Upload failed',
        };
        const existingHistory = activeDeviceItem.device.backupHistory || [];
        await upsertResolvedDevice(activeDeviceItem.device, {
          status: 'attention',
          attentionNote: run.errorDetails,
          backupHistory: [run, ...existingHistory].slice(0, 50),
        });
      }
    }
  };

  const handleSubmitModal = async (e: FormEvent) => {
    e.preventDefault();
    const existingTarget =
      activeDeviceItem?.device ||
      combinedDevices.find((d) => d.id === selectedDeviceForModal) ||
      null;

    const trimmedName = deviceNameInput.trim();
    if (!existingTarget && !trimmedName) {
      setFormError('Enter a device name or select a paired device.');
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      let targetFolderId: string | null = null;
      if (folderMode === 'new') {
        const folderTitle = newFolderName.trim() || trimmedName || 'Device Folder';
        const created = await onCreateFolder(folderTitle, null);
        targetFolderId = created.id;
      } else {
        targetFolderId = selectedFolderId || null;
      }

      const now = new Date().toISOString();

      if (modalKind === 'backup') {
        const backupConfig: DeviceBackupConfig = {
          sourceFolders: backupFolders,
          customFolders: customBackupFolders,
          targetFolderId,
          autoBackup: backupAuto,
          wifiOnly: backupWifiOnly,
          includePhotos,
          includeVideos,
          includeDocuments,
          paused: false,
        };

        if (existingTarget) {
          const existingIds = getDeviceFolderIds(existingTarget);
          const mergedIds = targetFolderId
            ? Array.from(new Set([...existingIds, targetFolderId]))
            : existingIds;
          const nextKinds = targetFolderId
            ? { ...(existingTarget.folderKinds || {}), [targetFolderId]: 'backup' as const }
            : existingTarget.folderKinds;
          await upsertResolvedDevice(existingTarget, {
            folderId: existingIds[0] || targetFolderId,
            folderIds: mergedIds,
            folderKinds: nextKinds,
            backupConfig,
            status: 'active',
            lastSeenAt: now,
          });
          onOpenModal(null);
          return;
        }

        const entry: CloudDeviceEntry = {
          id: crypto.randomUUID(),
          name: trimmedName,
          platform: platformInput,
          kind: 'backup',
          folderId: targetFolderId,
          folderIds: targetFolderId ? [targetFolderId] : [],
          status: 'active',
          backupConfig,
          lastSeenAt: now,
          createdAt: now,
          updatedAt: now,
        };
        await onSaveDevices([entry, ...devices]);
        onOpenModal(null);
        return;
      }

      // Sync modal
      const newSyncRule: DeviceSyncConfig = {
        id: crypto.randomUUID(),
        localFolder: syncLocalFolder.trim() || '/storage/emulated/0/Documents',
        cloudFolderId: targetFolderId,
        direction: syncDirection,
        autoSync: syncAuto,
        wifiOnly: syncWifiOnly,
        conflictPolicy: syncConflictPolicy,
        status: 'active',
        filesSynced: 0,
      };

      if (existingTarget) {
        const existingIds = getDeviceFolderIds(existingTarget);
        const mergedIds = targetFolderId
          ? Array.from(new Set([...existingIds, targetFolderId]))
          : existingIds;
        const nextKinds = targetFolderId
          ? { ...(existingTarget.folderKinds || {}), [targetFolderId]: 'sync' as const }
          : existingTarget.folderKinds;
        await upsertResolvedDevice(existingTarget, {
          folderId: existingIds[0] || targetFolderId,
          folderIds: mergedIds,
          folderKinds: nextKinds,
          syncConfigs: [newSyncRule, ...(existingTarget.syncConfigs || [])],
          status: 'active',
          lastSeenAt: now,
        });
        onOpenModal(null);
        return;
      }

      const entry: CloudDeviceEntry = {
        id: crypto.randomUUID(),
        name: trimmedName,
        platform: platformInput,
        kind: 'sync',
        folderId: targetFolderId,
        folderIds: targetFolderId ? [targetFolderId] : [],
        status: 'active',
        syncConfigs: [newSyncRule],
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      };
      await onSaveDevices([entry, ...devices]);
      onOpenModal(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save configuration');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRenameSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!renameTarget) return;
    const trimmed = renameInput.trim();
    if (!trimmed) return;
    setRenameSaving(true);
    try {
      await upsertResolvedDevice(renameTarget as ResolvedDeviceEntry, { name: trimmed });
      setRenameTarget(null);
    } finally {
      setRenameSaving(false);
    }
  };

  const updateDeviceStatus = async (
    target: ResolvedDeviceEntry,
    status: CloudDeviceEntry['status'],
    attentionNote?: string
  ) => {
    await upsertResolvedDevice(target, { status, attentionNote });
  };

  const updateDeviceFolderStatus = async (
    target: ResolvedDeviceEntry,
    folderId: string,
    status: 'active' | 'offline' | 'disabled'
  ) => {
    const nextStatuses = { ...(target.folderStatuses || {}), [folderId]: status };
    await upsertResolvedDevice(target, { folderStatuses: nextStatuses });
  };

  const toggleSyncRuleStatus = async (target: ResolvedDeviceEntry, ruleId: string) => {
    const nextRules = (target.syncConfigs || []).map((r) =>
      r.id === ruleId
        ? { ...r, status: (r.status === 'paused' ? 'active' : 'paused') as DeviceSyncConfig['status'] }
        : r
    );
    await upsertResolvedDevice(target, { syncConfigs: nextRules });
  };

  const removeSyncRule = async (target: ResolvedDeviceEntry, ruleId: string) => {
    const nextRules = (target.syncConfigs || []).filter((r) => r.id !== ruleId);
    await upsertResolvedDevice(target, { syncConfigs: nextRules });
  };

  const removeFolderFromDevice = async (target: ResolvedDeviceEntry, folderId: string) => {
    const remaining = getDeviceFolderIds(target).filter((id) => id !== folderId);
    setSelectedDetailFolderIds((prev) => {
      if (!prev.has(folderId)) return prev;
      const next = new Set(prev);
      next.delete(folderId);
      return next;
    });
    if (remaining.length === 0 && !target.pairedAt) {
      await removeDevice(target);
      setActiveDeviceId(null);
      return;
    }
    await upsertResolvedDevice(target, {
      folderId: remaining[0] || null,
      folderIds: remaining,
    });
  };

  const removeDevice = async (target: ResolvedDeviceEntry) => {
    setSelectedDeviceIds((prev) => {
      if (!prev.has(target.id)) return prev;
      const copy = new Set(prev);
      copy.delete(target.id);
      return copy;
    });
    if (activeDeviceId === target.id) {
      setActiveDeviceId(null);
    }

    if (target.isAutoDetected && target.folderId) {
      await onDismissDetectedFolder(target.folderId);
      return;
    }

    const next = devices.filter((d) => d.id !== target.id);
    await onSaveDevices(next);
    for (const fid of getDeviceFolderIds(target)) {
      await onDismissDetectedFolder(fid);
    }
  };

  const handleQuickConnectFolder = async (folder: CloudFolder) => {
    const displayName = getDisplayFolderName(folder);
    const now = new Date().toISOString();
    const entry: CloudDeviceEntry = {
      id: crypto.randomUUID(),
      name: displayName,
      platform: inferDevicePlatform(displayName),
      kind: 'backup',
      folderId: folder.id,
      folderIds: [folder.id],
      status: 'active',
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    };
    await onSaveDevices([entry, ...devices]);
  };

  const statusPillClass =
    statusFilter === 'active'
      ? 'bg-[#0F4C3A] hover:bg-[#145C47] text-[#A7F3D0]'
      : statusFilter === 'attention'
        ? 'bg-[#4C1D1D] hover:bg-[#5E2424] text-[#FCA5A5]'
        : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]';

  // ==================== SHARED MODALS (Pairing + Backup/Sync + Rename) ====================
  const renderModals = () => (
    <>
      {/* Pair / Connect Android Device Modal */}
      {pairingOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <QrCode size={18} className="text-[#D91B23]" />
                <h2 className="text-[15.5px] font-bold text-white">Connect Android device</h2>
              </div>
              <button
                type="button"
                onClick={() => setPairingOpen(false)}
                className="text-[#8E8E8E] hover:text-white"
              >
                <X size={18} />
              </button>
            </div>

            <p className="text-[12.5px] text-[#A3A3A3] mb-4">
              Open Kadam Cloud on your Android phone, choose{' '}
              <span className="text-white font-medium">Connect to Device centre</span>, and scan
              this QR code or enter the single-use code below.
            </p>

            {pairingError && (
              <p className="mb-3 px-3 py-2 rounded bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[12.5px]">
                {pairingError}
              </p>
            )}

            {pairingLoading ? (
              <div className="py-12 text-center text-[13px] text-[#A3A3A3]">
                Generating secure pairing code...
              </div>
            ) : pairingData ? (
              <div className="flex flex-col items-center">
                {pairingQrDataUrl && (
                  <div className="p-3 bg-white rounded-[8px] mb-4 shadow">
                    <img
                      src={pairingQrDataUrl}
                      alt="Kadam Cloud device pairing QR code"
                      className="w-44 h-44 block"
                    />
                  </div>
                )}

                <div className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 bg-[#141414] border border-[#323232] rounded-[6px] mb-3">
                  <div>
                    <p className="text-[11px] uppercase tracking-wider text-[#8E8E8E]">
                      Single-use pairing code
                    </p>
                    <p className="text-[18px] font-bold tracking-[0.14em] text-white font-mono">
                      {pairingData.code}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(pairingData.code);
                      setPairingCopied(true);
                      setTimeout(() => setPairingCopied(false), 1800);
                    }}
                    className="h-[32px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-white text-[12px] font-medium inline-flex items-center gap-1.5"
                  >
                    {pairingCopied ? <Check size={13} /> : <Copy size={13} />}
                    <span>{pairingCopied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>

                <div className="w-full flex items-center justify-between text-[12px] mb-4">
                  <span className="inline-flex items-center gap-1.5">
                    {pairingData.status === 'paired' ? (
                      <span className="text-[#4ADE80] font-semibold inline-flex items-center gap-1">
                        <Check size={13} /> Paired with your account
                      </span>
                    ) : pairingData.status === 'expired' ? (
                      <span className="text-[#F87171] font-medium">Pairing code expired</span>
                    ) : (
                      <span className="text-[#A3A3A3] inline-flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-[#4ADE80] animate-pulse" />
                        Waiting for device...
                      </span>
                    )}
                  </span>

                  <span className="text-[#8E8E8E] tabular-nums inline-flex items-center gap-1">
                    <Clock size={12} />
                    {pairingData.status === 'expired'
                      ? '00:00'
                      : `Expires in ${formatCountdown(pairingRemainingMs)}`}
                  </span>
                </div>

                <div className="w-full flex items-center justify-between gap-2 text-[11.5px] text-[#7A7A7A] border-t border-[#2A2A2A] pt-3">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck size={13} className="text-[#4ADE80]" />
                    Owner-verified · Single-use
                  </span>
                  <button
                    type="button"
                    onClick={() => void generateNewPairing()}
                    className="text-white hover:underline font-medium"
                  >
                    Generate new code
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Rename Device Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <form
            onSubmit={handleRenameSubmit}
            className="w-full max-w-sm bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-[15.5px] font-bold text-white">Rename device</h2>
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="text-[#8E8E8E] hover:text-white"
              >
                <X size={18} />
              </button>
            </div>
            <input
              type="text"
              autoFocus
              required
              value={renameInput}
              onChange={(e) => setRenameInput(e.target.value)}
              className="w-full h-[38px] px-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13.5px] text-white outline-none mb-4"
            />
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!renameInput.trim() || renameSaving}
                className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[13px] font-semibold"
              >
                {renameSaving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Backup / Add Sync Configuration Modal */}
      {modalKind && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSubmitModal}
            className="w-full max-w-lg bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5 my-6"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-[15.5px] font-bold text-white">
                {modalKind === 'backup' ? 'Configure backup' : 'Configure sync'}
              </h2>
              <button
                type="button"
                onClick={() => onOpenModal(null)}
                className="text-[#8E8E8E] hover:text-white"
              >
                <X size={18} />
              </button>
            </div>

            {formError && (
              <p className="mb-3 px-3 py-2 rounded bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[12.5px]">
                {formError}
              </p>
            )}

            <div className="space-y-4">
              {/* Target Device Selection */}
              {!activeDeviceItem && (
                <div>
                  <label className="block text-[12px] font-medium text-[#B3B3B3] mb-1.5">
                    Device
                  </label>
                  {combinedDevices.length > 0 && (
                    <select
                      value={selectedDeviceForModal}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSelectedDeviceForModal(val);
                        const match = combinedDevices.find((d) => d.id === val);
                        if (match) {
                          setDeviceNameInput(match.name);
                          setPlatformInput(match.platform);
                        } else {
                          setDeviceNameInput('');
                        }
                      }}
                      className="w-full h-[38px] px-3 mb-2 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13px] text-white outline-none"
                    >
                      {combinedDevices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({PLATFORM_LABELS[d.platform]})
                        </option>
                      ))}
                      <option value="__new__">+ Register new device profile...</option>
                    </select>
                  )}

                  {(selectedDeviceForModal === '__new__' || combinedDevices.length === 0) && (
                    <div className="space-y-2.5 pt-1">
                      <input
                        type="text"
                        required
                        value={deviceNameInput}
                        onChange={(e) => setDeviceNameInput(e.target.value)}
                        placeholder="Device name (e.g. Pixel 8 or Work Laptop)"
                        className="w-full h-[38px] px-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13.5px] text-white outline-none"
                      />
                      <div className="grid grid-cols-4 gap-2">
                        {(
                          [
                            ['android', 'Android'],
                            ['desktop', 'Desktop'],
                            ['ios', 'iPhone'],
                            ['tablet', 'Tablet'],
                          ] as const
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setPlatformInput(id)}
                            className={`h-[32px] rounded-[4px] border text-[12px] font-medium transition-colors ${
                              platformInput === id
                                ? 'bg-white border-white text-[#141414]'
                                : 'bg-[#141414] border-[#353535] text-[#D4D4D4] hover:border-[#666666]'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Backup-specific settings */}
              {modalKind === 'backup' && (
                <>
                  <div>
                    <label className="block text-[12px] font-medium text-[#B3B3B3] mb-1.5">
                      Device source folders to back up
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      {DEFAULT_ANDROID_BACKUP_FOLDERS.map((folderLabel) => {
                        const checked = backupFolders.includes(folderLabel);
                        return (
                          <button
                            key={folderLabel}
                            type="button"
                            onClick={() =>
                              setBackupFolders((prev) =>
                                checked
                                  ? prev.filter((f) => f !== folderLabel)
                                  : [...prev, folderLabel]
                              )
                            }
                            className={`h-[34px] px-3 rounded-[4px] border text-[12.5px] flex items-center justify-between transition-colors ${
                              checked
                                ? 'bg-[#282828] border-[#737373] text-white'
                                : 'bg-[#141414] border-[#2E2E2E] text-[#A3A3A3] hover:border-[#4A4A4A]'
                            }`}
                          >
                            <span className="truncate">{folderLabel}</span>
                            {checked && <Check size={13} className="shrink-0 text-white" />}
                          </button>
                        );
                      })}
                    </div>

                    {/* Custom device folder path */}
                    <div className="flex gap-2 mt-2">
                      <input
                        type="text"
                        value={customBackupFolderInput}
                        onChange={(e) => setCustomBackupFolderInput(e.target.value)}
                        placeholder="Add custom folder (e.g. WhatsApp/Media)"
                        className="flex-1 h-[34px] px-3 bg-[#141414] border border-[#323232] rounded-[4px] text-[12.5px] text-white outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const v = customBackupFolderInput.trim();
                          if (!v) return;
                          if (!customBackupFolders.includes(v)) {
                            setCustomBackupFolders((prev) => [...prev, v]);
                          }
                          setCustomBackupFolderInput('');
                        }}
                        className="h-[34px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-white text-[12px] font-medium inline-flex items-center gap-1"
                      >
                        <Plus size={13} />
                        <span>Add</span>
                      </button>
                    </div>
                    {customBackupFolders.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        {customBackupFolders.map((cf) => (
                          <span
                            key={cf}
                            className="h-[24px] px-2.5 rounded-full bg-[#262626] text-[#E5E5E5] text-[11.5px] inline-flex items-center gap-1.5"
                          >
                            <span>{cf}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setCustomBackupFolders((prev) => prev.filter((x) => x !== cf))
                              }
                              className="text-[#8E8E8E] hover:text-white"
                            >
                              <X size={11} />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {(
                      [
                        ['Backup automatically', backupAuto, setBackupAuto],
                        ['Backup only on Wi-Fi', backupWifiOnly, setBackupWifiOnly],
                        ['Include photos', includePhotos, setIncludePhotos],
                        ['Include videos', includeVideos, setIncludeVideos],
                        ['Include documents', includeDocuments, setIncludeDocuments],
                      ] as const
                    ).map(([label, val, setter]) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => setter(!val)}
                        className="px-3 py-2 rounded-[4px] bg-[#141414] border border-[#2C2C2C] flex items-center justify-between text-[12px] text-[#E5E5E5]"
                      >
                        <span>{label}</span>
                        <span
                          className={`w-4 h-4 rounded-[3px] border flex items-center justify-center ${
                            val ? 'bg-white border-white text-[#141414]' : 'border-[#666666]'
                          }`}
                        >
                          {val && <Check size={11} strokeWidth={3} />}
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              )}

              {/* Sync-specific settings */}
              {modalKind === 'sync' && (
                <>
                  <div>
                    <label className="block text-[12px] font-medium text-[#B3B3B3] mb-1.5">
                      Local device source folder
                    </label>
                    <input
                      type="text"
                      required
                      value={syncLocalFolder}
                      onChange={(e) => setSyncLocalFolder(e.target.value)}
                      placeholder="/storage/emulated/0/Documents"
                      className="w-full h-[38px] px-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13px] text-white outline-none font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[12px] font-medium text-[#B3B3B3] mb-1.5">
                      Sync direction
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          ['device_to_cloud', 'Device to Cloud'],
                          ['cloud_to_device', 'Cloud to Device'],
                          ['two_way', 'Two-way Sync'],
                        ] as const
                      ).map(([dirId, dirLabel]) => (
                        <button
                          key={dirId}
                          type="button"
                          onClick={() => setSyncDirection(dirId)}
                          className={`h-[34px] px-2 rounded-[4px] border text-[12px] font-medium transition-colors ${
                            syncDirection === dirId
                              ? 'bg-white border-white text-[#141414]'
                              : 'bg-[#141414] border-[#353535] text-[#D4D4D4]'
                          }`}
                        >
                          {dirLabel}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-[12px] font-medium text-[#B3B3B3] mb-1.5">
                      Conflict handling (never silently overwrite)
                    </label>
                    <select
                      value={syncConflictPolicy}
                      onChange={(e) =>
                        setSyncConflictPolicy(e.target.value as DeviceSyncConfig['conflictPolicy'])
                      }
                      className="w-full h-[36px] px-3 bg-[#141414] border border-[#353535] rounded-[4px] text-[12.5px] text-white outline-none"
                    >
                      <option value="keep_both">Keep conflict copy (preserve original)</option>
                      <option value="ask">Ask user before resolving conflict</option>
                      <option value="skip">Skip conflicting files</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setSyncAuto((v) => !v)}
                      className="px-3 py-2 rounded-[4px] bg-[#141414] border border-[#2C2C2C] flex items-center justify-between text-[12px] text-[#E5E5E5]"
                    >
                      <span>Sync automatically</span>
                      <span
                        className={`w-4 h-4 rounded-[3px] border flex items-center justify-center ${
                          syncAuto ? 'bg-white border-white text-[#141414]' : 'border-[#666666]'
                        }`}
                      >
                        {syncAuto && <Check size={11} strokeWidth={3} />}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSyncWifiOnly((v) => !v)}
                      className="px-3 py-2 rounded-[4px] bg-[#141414] border border-[#2C2C2C] flex items-center justify-between text-[12px] text-[#E5E5E5]"
                    >
                      <span>Wi-Fi only</span>
                      <span
                        className={`w-4 h-4 rounded-[3px] border flex items-center justify-center ${
                          syncWifiOnly
                            ? 'bg-white border-white text-[#141414]'
                            : 'border-[#666666]'
                        }`}
                      >
                        {syncWifiOnly && <Check size={11} strokeWidth={3} />}
                      </span>
                    </button>
                  </div>
                </>
              )}

              {/* Cloud Drive Destination Folder */}
              <div>
                <label className="block text-[12px] font-medium text-[#B3B3B3] mb-1.5">
                  Cloud drive destination folder
                </label>
                <div className="flex gap-2 mb-2">
                  <button
                    type="button"
                    onClick={() => setFolderMode('existing')}
                    disabled={activeFolders.length === 0}
                    className={`flex-1 h-[32px] rounded-[4px] border text-[12px] font-medium transition-colors ${
                      folderMode === 'existing'
                        ? 'bg-[#2C2C2C] border-[#555555] text-white'
                        : 'bg-[#141414] border-[#323232] text-[#9A9A9A] disabled:opacity-40'
                    }`}
                  >
                    Use existing folder
                  </button>
                  <button
                    type="button"
                    onClick={() => setFolderMode('new')}
                    className={`flex-1 h-[32px] rounded-[4px] border text-[12px] font-medium transition-colors ${
                      folderMode === 'new'
                        ? 'bg-[#2C2C2C] border-[#555555] text-white'
                        : 'bg-[#141414] border-[#323232] text-[#9A9A9A]'
                    }`}
                  >
                    Create new folder
                  </button>
                </div>

                {folderMode === 'existing' ? (
                  <select
                    value={selectedFolderId}
                    onChange={(e) => setSelectedFolderId(e.target.value)}
                    className="w-full h-[38px] px-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13px] text-white outline-none"
                  >
                    <option value="">Cloud drive (Root)</option>
                    {activeFolders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {getDisplayFolderName(f)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    required
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    placeholder="New folder name in Cloud drive"
                    className="w-full h-[38px] px-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13.5px] text-white outline-none"
                  />
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2.5 mt-5">
              <button
                type="button"
                onClick={() => onOpenModal(null)}
                className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[13px] font-semibold"
              >
                {submitting
                  ? 'Saving...'
                  : modalKind === 'backup'
                    ? 'Start backup'
                    : 'Save sync'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );

  // ==================== DEVICE DETAIL VIEW ====================
  if (activeDeviceItem) {
    const { device, effectiveStatus, effectiveNote, lastActivityAt } = activeDeviceItem;
    const DeviceIcon = getPlatformIcon(device.platform);
    const noteOpen = infoNoteDeviceId === device.id;
    const activeDateOption =
      DATE_FILTER_OPTIONS.find((opt) => opt.id === detailDateFilter) || DATE_FILTER_OPTIONS[0];
    const syncRules = device.syncConfigs || [];
    const backupRuns = device.backupHistory || [];

    return (
      <div className="flex-1 flex flex-col min-h-0 px-4 md:px-6 pt-2 pb-6 relative">
        <input
          ref={uploadInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const picked = Array.from(e.target.files || []);
            if (picked.length > 0) {
              void handleUploadWithHistory(picked, uploadTargetFolderId);
            }
            e.target.value = '';
          }}
        />

        {/* Device Header Card */}
        {!toolbarCollapsed && (
          <div className="bg-[#1C1C1C] border border-[#262626] rounded-[6px] px-5 py-4 mb-4 flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-start gap-4 min-w-0">
              <div className="w-11 h-11 rounded-[6px] bg-[#242424] border border-[#323232] flex items-center justify-center text-[#D4D4D4] shrink-0">
                <DeviceIcon size={24} />
              </div>
              <div className="min-w-0">
                <h2 className="text-[17px] font-bold text-white truncate">{device.name}</h2>
                {effectiveStatus === 'attention' ? (
                  <div className="relative mt-1.5 inline-block">
                    <div className="h-[24px] px-2.5 rounded-[4px] bg-[#7A1B22] text-white text-[12px] font-medium inline-flex items-center gap-1.5">
                      <AlertTriangle size={12} className="shrink-0" />
                      <span>Attention needed</span>
                      <button
                        type="button"
                        onClick={() => setInfoNoteDeviceId(noteOpen ? null : device.id)}
                        aria-label="Attention details"
                        className="text-white/85 hover:text-white"
                      >
                        <Info size={12} />
                      </button>
                    </div>
                    {noteOpen && effectiveNote && (
                      <div className="absolute left-0 top-7 z-30 w-72 bg-[#242424] border border-[#383838] rounded-[6px] p-2.5 text-[12px] text-[#E5E5E5] shadow-xl">
                        {effectiveNote}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-[12.5px] text-[#8E8E8E] mt-1 flex items-center gap-2 flex-wrap">
                    <span
                      className={`inline-flex items-center gap-1.5 font-medium ${
                        effectiveStatus === 'active' ? 'text-[#4ADE80]' : 'text-[#A3A3A3]'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          effectiveStatus === 'active' ? 'bg-[#4ADE80]' : 'bg-[#737373]'
                        }`}
                      />
                      {effectiveStatus === 'paused'
                        ? 'Paused'
                        : effectiveStatus === 'disconnected'
                          ? 'Disconnected'
                          : 'Active'}
                    </span>
                    <span>·</span>
                    <span>
                      {device.deviceModel || PLATFORM_LABELS[device.platform]}
                      {device.androidVersion ? ` · Android ${device.androidVersion}` : ''}
                    </span>
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0 flex-wrap">
              <button
                type="button"
                onClick={() => onOpenModal('backup')}
                className="h-[38px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
              >
                <HardDriveUpload size={16} strokeWidth={2.1} />
                <span>Add backup</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenModal('sync')}
                className="h-[38px] px-4 rounded-[4px] bg-[#141414] hover:bg-[#242424] border border-[#525252] text-white font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw size={15} strokeWidth={2} />
                <span>Add sync</span>
              </button>
            </div>
          </div>
        )}

        {/* Breadcrumb Row: Device centre > {device.name} v */}
        <div className="flex items-center justify-between gap-3 mb-3 min-h-[24px] flex-wrap">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveDeviceId(null)}
              className="text-[14.5px] font-semibold text-[#A3A3A3] hover:text-white transition-colors"
            >
              Device centre
            </button>
            <ChevronRight size={15} className="text-[#737373]" />
            <div className="relative" ref={switcherRef}>
              <button
                type="button"
                onClick={() => setDeviceSwitcherOpen((v) => !v)}
                className="text-[14.5px] font-bold text-white inline-flex items-center gap-1 hover:text-[#E5E5E5] transition-colors"
              >
                <span>{device.name}</span>
                <ChevronDown size={14} className="text-[#A3A3A3]" />
              </button>

              {deviceSwitcherOpen && (
                <div className="absolute left-0 mt-1.5 w-60 bg-[#1E1E1E] border border-[#323232] rounded-[6px] shadow-2xl py-1 z-30">
                  {enrichedDevices.map((item) => (
                    <button
                      key={item.device.id}
                      type="button"
                      onClick={() => {
                        setActiveDeviceId(item.device.id);
                        setDeviceSwitcherOpen(false);
                      }}
                      className={`w-full px-3.5 py-2 text-left text-[13px] flex items-center justify-between gap-2 transition-colors ${
                        item.device.id === device.id
                          ? 'bg-[#2C2C2C] text-white font-semibold'
                          : 'text-[#D4D4D4] hover:bg-[#262626]'
                      }`}
                    >
                      <span className="truncate">{item.device.name}</span>
                      {item.device.id === device.id && <Check size={13} className="shrink-0" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Sub-section tabs: Folders | Sync rules | Backup history */}
          <div className="inline-flex items-center gap-1 bg-[#1B1B1B] border border-[#2A2A2A] rounded-full p-0.5">
            {(
              [
                ['folders', `Folders (${detailFolderRows.length})`],
                ['sync', `Sync rules (${syncRules.length})`],
                ['history', `Backup history (${backupRuns.length})`],
              ] as const
            ).map(([tabId, label]) => (
              <button
                key={tabId}
                type="button"
                onClick={() => setDetailTab(tabId)}
                className={`px-3 py-1 rounded-full text-[12px] transition-colors whitespace-nowrap ${
                  detailTab === tabId
                    ? 'bg-[#2E2E2E] text-white font-semibold'
                    : 'text-[#9E9E9E] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Filter Pill / Selection Bar + Right Controls */}
        <div className="flex items-center justify-between gap-3 pb-3 min-h-[42px]">
          {detailTab === 'folders' && selectedDetailRows.length > 0 ? (
            <div className="flex items-center gap-1.5 flex-wrap">
              <div className="h-[30px] pl-3 pr-2 rounded-full bg-[#7A1B22] text-white text-[12.5px] font-semibold inline-flex items-center gap-2 tabular-nums whitespace-nowrap">
                <span>
                  {selectedDetailRows.length} selected · {formatBytes(selectedDetailBytes)}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedDetailFolderIds(new Set())}
                  aria-label="Clear selection"
                  title="Clear selection"
                  className="p-0.5 rounded-full hover:bg-black/25 text-white/90 hover:text-white transition-colors"
                >
                  <X size={13} />
                </button>
              </div>

              <div className="w-px h-5 bg-[#2E2E2E] mx-1.5" />

              {selectedDetailRows.length === 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => onOpenFolderInDrive(selectedDetailRows[0].folder.id)}
                    title="Open in Cloud drive"
                    aria-label="Open in Cloud drive"
                    className="p-1.5 rounded text-[#D4D4D4] hover:bg-[#242424] hover:text-white transition-colors"
                  >
                    <FolderOpen size={17} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setUploadTargetFolderId(selectedDetailRows[0].folder.id);
                      uploadInputRef.current?.click();
                    }}
                    title="Upload files to folder"
                    aria-label="Upload files to folder"
                    className="p-1.5 rounded text-[#D4D4D4] hover:bg-[#242424] hover:text-white transition-colors"
                  >
                    <Upload size={17} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void removeFolderFromDevice(device, selectedDetailRows[0].folder.id);
                    }}
                    title="Remove folder from device"
                    aria-label="Remove folder from device"
                    className="p-1.5 rounded text-[#D4D4D4] hover:bg-[#242424] hover:text-[#F87171] transition-colors"
                  >
                    <Trash2 size={17} />
                  </button>
                </>
              )}
            </div>
          ) : detailTab === 'folders' ? (
            <div className="relative" ref={dateMenuRef}>
              <button
                type="button"
                onClick={() => setDetailDateMenuOpen((v) => !v)}
                className={`h-[30px] px-3.5 rounded-full text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                  detailDateFilter !== 'all'
                    ? 'bg-[#3A3A3A] text-white'
                    : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
                }`}
              >
                <span>
                  {detailDateFilter === 'all'
                    ? 'Date added'
                    : `Date added: ${activeDateOption.label}`}
                </span>
                <ChevronDown size={13} className="text-[#A3A3A3]" />
              </button>

              {detailDateMenuOpen && (
                <div className="absolute left-0 mt-1.5 w-48 bg-[#1E1E1E] border border-[#323232] rounded-[6px] shadow-2xl py-1 z-30">
                  {DATE_FILTER_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setDetailDateFilter(opt.id);
                        setDetailDateMenuOpen(false);
                      }}
                      className={`w-full px-3.5 py-2 text-left text-[12.5px] flex items-center justify-between transition-colors ${
                        detailDateFilter === opt.id
                          ? 'bg-[#2C2C2C] text-white font-semibold'
                          : 'text-[#D4D4D4] hover:bg-[#262626]'
                      }`}
                    >
                      <span>{opt.id === 'all' ? 'Any time' : opt.label}</span>
                      {detailDateFilter === opt.id && <Check size={13} className="text-white" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <span className="text-[12.5px] text-[#8E8E8E]">
              {detailTab === 'sync'
                ? 'Configured device-to-cloud and two-way folder sync rules'
                : 'Backup runs uploaded to Cloud drive for this device'}
            </span>
          )}

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setInspectorOpen((v) => !v)}
              title="Device details"
              aria-label="Device details"
              className={`p-1.5 rounded transition-colors ${
                inspectorOpen
                  ? 'bg-[#2B2B2B] text-white'
                  : 'text-[#B3B3B3] hover:text-white hover:bg-[#242424]'
              }`}
            >
              <Info size={17} />
            </button>
            <button
              type="button"
              onClick={onToggleToolbarCollapsed}
              title={toolbarCollapsed ? 'Expand device header' : 'Collapse device header'}
              aria-label={toolbarCollapsed ? 'Expand device header' : 'Collapse device header'}
              className="p-1.5 rounded text-[#B3B3B3] hover:text-white hover:bg-[#242424] transition-colors"
            >
              {toolbarCollapsed ? <ChevronsDown size={16} /> : <ChevronsUp size={16} />}
            </button>
          </div>
        </div>

        {/* Main Content + Optional Info Drawer */}
        <div className="flex-1 flex min-h-0 gap-4">
          <div className="flex-1 overflow-y-auto border-t border-[#262626]">
            {detailTab === 'folders' && (
              <>
                {detailFolderRows.length === 0 ? (
                  <div className="py-16 flex flex-col items-center justify-center text-center px-4">
                    <FolderOpen size={34} className="text-[#737373] mb-3" />
                    <p className="text-[15px] font-semibold text-white">No synced folders yet</p>
                    <p className="text-[13px] text-[#8E8E8E] mt-1">
                      Add a backup or sync folder to {device.name} using the buttons above.
                    </p>
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="h-[38px] border-b border-[#222222] text-[12px] text-[#8E8E8E]">
                        <th className="font-medium pr-4 pl-2">
                          <button
                            type="button"
                            onClick={() => toggleDetailSort('name')}
                            className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
                          >
                            {detailSortField === 'name' &&
                              (detailSortDir === 'asc' ? (
                                <ArrowUp size={12} />
                              ) : (
                                <ArrowDown size={12} />
                              ))}
                            <span>Name</span>
                          </button>
                        </th>
                        <th className="font-medium px-3 w-[110px] hidden lg:table-cell">
                          <button
                            type="button"
                            onClick={() => toggleDetailSort('label')}
                            className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
                          >
                            {detailSortField === 'label' &&
                              (detailSortDir === 'asc' ? (
                                <ArrowUp size={12} />
                              ) : (
                                <ArrowDown size={12} />
                              ))}
                            <span>Label</span>
                          </button>
                        </th>
                        <th className="font-medium px-3 w-[150px] hidden sm:table-cell">
                          <button
                            type="button"
                            onClick={() => toggleDetailSort('type')}
                            className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
                          >
                            {detailSortField === 'type' &&
                              (detailSortDir === 'asc' ? (
                                <ArrowUp size={12} />
                              ) : (
                                <ArrowDown size={12} />
                              ))}
                            <span>Type</span>
                          </button>
                        </th>
                        <th className="font-medium px-3 w-[110px]">
                          <button
                            type="button"
                            onClick={() => toggleDetailSort('size')}
                            className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
                          >
                            {detailSortField === 'size' &&
                              (detailSortDir === 'asc' ? (
                                <ArrowUp size={12} />
                              ) : (
                                <ArrowDown size={12} />
                              ))}
                            <span>Size</span>
                          </button>
                        </th>
                        <th className="font-medium px-3 w-[160px] hidden md:table-cell">
                          <button
                            type="button"
                            onClick={() => toggleDetailSort('createdAt')}
                            className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
                          >
                            {detailSortField === 'createdAt' &&
                              (detailSortDir === 'asc' ? (
                                <ArrowUp size={12} />
                              ) : (
                                <ArrowDown size={12} />
                              ))}
                            <span>Date added</span>
                          </button>
                        </th>
                        <th className="font-medium px-3 w-[160px] hidden xl:table-cell">
                          <button
                            type="button"
                            onClick={() => toggleDetailSort('updatedAt')}
                            className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
                          >
                            {detailSortField === 'updatedAt' &&
                              (detailSortDir === 'asc' ? (
                                <ArrowUp size={12} />
                              ) : (
                                <ArrowDown size={12} />
                              ))}
                            <span>Last updated</span>
                          </button>
                        </th>
                        <th className="w-11 pr-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {detailFolderRows.map(
                        ({
                          folder,
                          displayName,
                          sizeBytes,
                          folderKind,
                          typeLabel,
                          folderStatus,
                          labelHex,
                          labelName,
                        }) => {
                          const selected = selectedDetailFolderIds.has(folder.id);
                          const menuOpen = menuDetailFolderId === folder.id;

                          return (
                            <tr
                              key={folder.id}
                              onClick={(e) => handleDetailRowClick(e, folder.id)}
                              onDoubleClick={() => onOpenFolderInDrive(folder.id)}
                              className={`group border-b border-[#1E1E1E] transition-colors cursor-pointer ${
                                selected
                                  ? 'bg-[#212121] shadow-[inset_2px_0_0_#D91B23]'
                                  : 'hover:bg-[#1C1C1C]'
                              }`}
                            >
                              <td className="py-3 pr-4 pl-2">
                                <div className="flex items-center gap-3.5 min-w-0">
                                  <div className="relative shrink-0">
                                    <FolderGraphic
                                      variant={folderKind === 'camera' ? 'camera' : 'folder'}
                                      size={28}
                                    />
                                    {folderKind === 'sync' && (
                                      <span className="absolute left-1/2 top-[56%] -translate-x-1/2 -translate-y-1/2 text-[#1E1E1E]">
                                        <RefreshCw size={10} strokeWidth={2.5} />
                                      </span>
                                    )}
                                  </div>
                                  <div className="min-w-0">
                                    <p className="text-[13.5px] font-medium text-white truncate">
                                      {displayName}
                                    </p>
                                    <div className="flex items-center gap-1.5 mt-0.5 text-[11.5px]">
                                      {folderStatus === 'offline' ? (
                                        <>
                                          <CloudOff size={12} className="text-[#8E8E8E] shrink-0" />
                                          <span className="text-[#8E8E8E]">Offline</span>
                                        </>
                                      ) : folderStatus === 'disabled' ? (
                                        <>
                                          <Ban size={12} className="text-[#F59E0B] shrink-0" />
                                          <span className="text-[#A3A3A3]">Disabled</span>
                                        </>
                                      ) : (
                                        <span className="text-[#4ADE80]">Active</span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </td>

                              <td className="py-3 px-3 text-[12.5px] text-[#B3B3B3] hidden lg:table-cell">
                                {labelHex ? (
                                  <span className="inline-flex items-center gap-1.5">
                                    <span
                                      className="w-2.5 h-2.5 rounded-full"
                                      style={{ backgroundColor: labelHex }}
                                    />
                                    <span>{labelName}</span>
                                  </span>
                                ) : (
                                  ''
                                )}
                              </td>

                              <td className="py-3 px-3 text-[13px] text-[#D4D4D4] hidden sm:table-cell">
                                {typeLabel}
                              </td>

                              <td className="py-3 px-3 text-[13px] text-[#D4D4D4] tabular-nums whitespace-nowrap">
                                {formatBytes(sizeBytes)}
                              </td>

                              <td className="py-3 px-3 text-[13px] text-[#B3B3B3] tabular-nums whitespace-nowrap hidden md:table-cell">
                                {formatDateTime(folder.createdAt)}
                              </td>

                              <td className="py-3 px-3 text-[13px] text-[#B3B3B3] tabular-nums whitespace-nowrap hidden xl:table-cell">
                                {formatDateTime(folder.updatedAt)}
                              </td>

                              <td className="py-3 pr-2 text-right relative">
                                <div
                                  ref={menuOpen ? detailRowMenuRef : undefined}
                                  className="inline-block relative"
                                >
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setMenuDetailFolderId(menuOpen ? null : folder.id);
                                    }}
                                    aria-label={`Actions for ${displayName}`}
                                    className={`p-1.5 rounded-[4px] transition-opacity ${
                                      selected || menuOpen
                                        ? 'opacity-100 bg-[#2B2B2B] text-white'
                                        : 'opacity-0 group-hover:opacity-100 focus:opacity-100 text-[#8E8E8E] hover:text-white hover:bg-[#2B2B2B]'
                                    }`}
                                  >
                                    <MoreVertical size={15} />
                                  </button>

                                  {menuOpen && (
                                    <div
                                      onClick={(e) => e.stopPropagation()}
                                      className="absolute right-0 mt-1 w-52 bg-[#1E1E1E] border border-[#323232] rounded-[6px] shadow-2xl py-1.5 z-40 text-left text-[12.5px]"
                                    >
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setMenuDetailFolderId(null);
                                          onOpenFolderInDrive(folder.id);
                                        }}
                                        className="w-full px-3.5 py-2 text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                      >
                                        <FolderOpen size={14} />
                                        <span>Open in Cloud drive</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setMenuDetailFolderId(null);
                                          setUploadTargetFolderId(folder.id);
                                          uploadInputRef.current?.click();
                                        }}
                                        className="w-full px-3.5 py-2 text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                      >
                                        <Upload size={14} />
                                        <span>Upload files</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setMenuDetailFolderId(null);
                                          void updateDeviceFolderStatus(
                                            device,
                                            folder.id,
                                            folderStatus === 'active' ? 'offline' : 'active'
                                          );
                                        }}
                                        className="w-full px-3.5 py-2 text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                      >
                                        <CloudOff size={14} />
                                        <span>
                                          {folderStatus === 'active' ? 'Mark Offline' : 'Mark Active'}
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setMenuDetailFolderId(null);
                                          void updateDeviceFolderStatus(
                                            device,
                                            folder.id,
                                            folderStatus === 'disabled' ? 'active' : 'disabled'
                                          );
                                        }}
                                        className="w-full px-3.5 py-2 text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                      >
                                        <Ban size={14} />
                                        <span>
                                          {folderStatus === 'disabled' ? 'Enable sync' : 'Disable sync'}
                                        </span>
                                      </button>
                                      <div className="my-1 border-t border-[#2D2D2D]" />
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setMenuDetailFolderId(null);
                                          void removeFolderFromDevice(device, folder.id);
                                        }}
                                        className="w-full px-3.5 py-2 text-[#F87171] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                      >
                                        <Trash2 size={14} />
                                        <span>Remove from device</span>
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        }
                      )}
                    </tbody>
                  </table>
                )}
              </>
            )}

            {detailTab === 'sync' && (
              <>
                {syncRules.length === 0 ? (
                  <div className="py-16 flex flex-col items-center justify-center text-center px-4">
                    <RefreshCw size={32} className="text-[#737373] mb-3" />
                    <p className="text-[15px] font-semibold text-white">
                      No sync rules configured
                    </p>
                    <p className="text-[13px] text-[#8E8E8E] mt-1 mb-4">
                      Configure a sync rule to mirror folders between {device.name} and Cloud drive.
                    </p>
                    <button
                      type="button"
                      onClick={() => onOpenModal('sync')}
                      className="h-[34px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13px] font-semibold"
                    >
                      Add sync
                    </button>
                  </div>
                ) : (
                  <div className="divide-y divide-[#1E1E1E]">
                    {syncRules.map((rule) => {
                      const cloudFolder = rule.cloudFolderId
                        ? folderMap.get(rule.cloudFolderId)
                        : null;
                      return (
                        <div
                          key={rule.id}
                          className="py-3.5 px-2 flex items-center justify-between gap-4 flex-wrap"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 text-[13.5px] font-medium text-white flex-wrap">
                              <span className="font-mono text-[12.5px] text-[#E5E5E5]">
                                {rule.localFolder}
                              </span>
                              {rule.direction === 'two_way' ? (
                                <ArrowLeftRight size={14} className="text-[#8E8E8E]" />
                              ) : (
                                <ArrowRight size={14} className="text-[#8E8E8E]" />
                              )}
                              <span>
                                {cloudFolder ? getDisplayFolderName(cloudFolder) : 'Cloud drive'}
                              </span>
                            </div>
                            <div className="flex items-center gap-3 mt-1 text-[12px] text-[#8E8E8E] flex-wrap">
                              <span
                                className={
                                  rule.status === 'error'
                                    ? 'text-[#FCA5A5]'
                                    : rule.status === 'paused'
                                      ? 'text-[#A3A3A3]'
                                      : 'text-[#4ADE80]'
                                }
                              >
                                {rule.status === 'error'
                                  ? 'Attention needed'
                                  : rule.status === 'paused'
                                    ? 'Paused'
                                    : 'Active'}
                              </span>
                              <span>·</span>
                              <span>
                                {rule.direction === 'two_way'
                                  ? 'Two-way sync'
                                  : rule.direction === 'cloud_to_device'
                                    ? 'Cloud to Device'
                                    : 'Device to Cloud'}
                              </span>
                              {rule.wifiOnly && (
                                <span className="inline-flex items-center gap-1">
                                  <Wifi size={11} /> Wi-Fi only
                                </span>
                              )}
                              <span>
                                Conflict:{' '}
                                {rule.conflictPolicy === 'keep_both'
                                  ? 'Keep conflict copy'
                                  : rule.conflictPolicy === 'ask'
                                    ? 'Ask user'
                                    : 'Skip'}
                              </span>
                              <span>{rule.filesSynced} synced</span>
                              {rule.lastSyncAt && (
                                <span>Last sync: {formatDateTime(rule.lastSyncAt)}</span>
                              )}
                            </div>
                            {rule.errorMessage && (
                              <p className="text-[12px] text-[#FCA5A5] mt-1">{rule.errorMessage}</p>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => void toggleSyncRuleStatus(device, rule.id)}
                              className="h-[30px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-white text-[12px] inline-flex items-center gap-1.5"
                            >
                              {rule.status === 'paused' ? (
                                <>
                                  <Play size={12} /> Resume
                                </>
                              ) : (
                                <>
                                  <Pause size={12} /> Pause
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => void removeSyncRule(device, rule.id)}
                              className="h-[30px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#3B1D20] text-[#FCA5A5] text-[12px]"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            {detailTab === 'history' && (
              <>
                {backupRuns.length === 0 ? (
                  <div className="py-16 flex flex-col items-center justify-center text-center px-4">
                    <History size={32} className="text-[#737373] mb-3" />
                    <p className="text-[15px] font-semibold text-white">No backup runs recorded</p>
                    <p className="text-[13px] text-[#8E8E8E] mt-1 max-w-md">
                      Backup history will appear here when your paired Android device completes a
                      scheduled backup or when you upload files to this device&apos;s Cloud drive
                      folders.
                    </p>
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="h-[38px] border-b border-[#222222] text-[12px] text-[#8E8E8E]">
                        <th className="font-medium pr-4 pl-2">Date</th>
                        <th className="font-medium px-3">Files uploaded</th>
                        <th className="font-medium px-3 hidden sm:table-cell">Folders scanned</th>
                        <th className="font-medium px-3">Total size</th>
                        <th className="font-medium px-3 hidden md:table-cell">Duration</th>
                        <th className="font-medium px-3">Status</th>
                        <th className="font-medium px-3 hidden lg:table-cell">Details</th>
                      </tr>
                    </thead>
                    <tbody>
                      {backupRuns.map((run) => (
                        <tr key={run.id} className="border-b border-[#1E1E1E] text-[13px]">
                          <td className="py-3 pr-4 pl-2 text-[#E5E5E5] tabular-nums whitespace-nowrap">
                            {formatDateTime(run.startedAt)}
                          </td>
                          <td className="py-3 px-3 text-[#D4D4D4] tabular-nums">
                            {run.filesUploaded}
                          </td>
                          <td className="py-3 px-3 text-[#D4D4D4] tabular-nums hidden sm:table-cell">
                            {run.foldersScanned}
                          </td>
                          <td className="py-3 px-3 text-[#D4D4D4] tabular-nums whitespace-nowrap">
                            {formatBytes(run.totalBytes)}
                          </td>
                          <td className="py-3 px-3 text-[#B3B3B3] tabular-nums hidden md:table-cell">
                            {run.durationSec ? `${run.durationSec}s` : '—'}
                          </td>
                          <td className="py-3 px-3">
                            <span
                              className={`text-[12px] font-medium ${
                                run.status === 'completed'
                                  ? 'text-[#4ADE80]'
                                  : run.status === 'failed'
                                    ? 'text-[#FCA5A5]'
                                    : 'text-[#A3A3A3]'
                              }`}
                            >
                              {run.status === 'completed'
                                ? 'Completed'
                                : run.status === 'failed'
                                  ? 'Failed'
                                  : run.status === 'in_progress'
                                    ? 'In progress'
                                    : 'Cancelled'}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-[12px] text-[#8E8E8E] hidden lg:table-cell">
                            {run.errorDetails || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}
          </div>

          {inspectorOpen && (
            <aside className="w-[310px] shrink-0 bg-[#191919] border border-[#2A2A2A] rounded-[6px] p-4 flex flex-col gap-4 overflow-y-auto">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#262626]">
                <h2 className="text-[14px] font-semibold text-white truncate">{device.name}</h2>
                <button
                  type="button"
                  onClick={() => setInspectorOpen(false)}
                  aria-label="Close device details"
                  className="p-1 rounded text-[#8E8E8E] hover:text-white hover:bg-[#262626]"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="space-y-3 text-[12.5px]">
                <div className="flex justify-between gap-3">
                  <span className="text-[#8E8E8E]">Model</span>
                  <span className="text-[#E5E5E5] text-right">
                    {device.deviceModel || PLATFORM_LABELS[device.platform]}
                  </span>
                </div>
                {device.androidVersion && (
                  <div className="flex justify-between gap-3">
                    <span className="text-[#8E8E8E]">Android version</span>
                    <span className="text-[#E5E5E5]">{device.androidVersion}</span>
                  </div>
                )}
                {device.deviceIdentifier && (
                  <div className="flex justify-between gap-3">
                    <span className="text-[#8E8E8E]">Device ID</span>
                    <span className="text-[#B3B3B3] font-mono text-[11.5px]">
                      {device.deviceIdentifier}
                    </span>
                  </div>
                )}
                <div className="flex justify-between gap-3">
                  <span className="text-[#8E8E8E]">Status</span>
                  <span
                    className={
                      effectiveStatus === 'attention'
                        ? 'text-[#E06C75]'
                        : effectiveStatus === 'active'
                          ? 'text-[#4ADE80]'
                          : 'text-[#A3A3A3]'
                    }
                  >
                    {effectiveStatus === 'attention'
                      ? 'Attention needed'
                      : effectiveStatus === 'paused'
                        ? 'Paused'
                        : effectiveStatus === 'disconnected'
                          ? 'Disconnected'
                          : 'Active'}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#8E8E8E]">Last seen</span>
                  <span className="text-[#B3B3B3] tabular-nums text-right">
                    {formatDateTime(device.lastSeenAt || lastActivityAt)}
                  </span>
                </div>
                {device.lastBackupAt && (
                  <div className="flex justify-between gap-3">
                    <span className="text-[#8E8E8E]">Last backup</span>
                    <span className="text-[#B3B3B3] tabular-nums text-right">
                      {formatDateTime(device.lastBackupAt)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between gap-3">
                  <span className="text-[#8E8E8E]">Contains</span>
                  <span className="text-[#E5E5E5] tabular-nums text-right">
                    {activeDeviceItem.subFolderCount}{' '}
                    {activeDeviceItem.subFolderCount === 1 ? 'folder' : 'folders'},{' '}
                    {activeDeviceItem.fileCount}{' '}
                    {activeDeviceItem.fileCount === 1 ? 'file' : 'files'}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#8E8E8E]">Storage usage</span>
                  <span className="text-[#E5E5E5] tabular-nums">
                    {formatBytes(activeDeviceItem.totalBytes)}
                  </span>
                </div>
              </div>

              {device.backupConfig && (
                <div className="pt-2 border-t border-[#262626] space-y-1.5 text-[12px]">
                  <p className="font-semibold text-white">Backup policy</p>
                  <p className="text-[#A3A3A3]">
                    Sources:{' '}
                    {[
                      ...device.backupConfig.sourceFolders,
                      ...device.backupConfig.customFolders,
                    ].join(', ') || 'None selected'}
                  </p>
                  <p className="text-[#8E8E8E]">
                    {device.backupConfig.autoBackup ? 'Automatic' : 'Manual'} ·{' '}
                    {device.backupConfig.wifiOnly ? 'Wi-Fi only' : 'Any network'}
                  </p>
                </div>
              )}

              <div className="pt-2 border-t border-[#262626] flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => setRenameTarget(device)}
                  className="h-[34px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-white text-[12.5px] font-medium flex items-center gap-2"
                >
                  <Pencil size={14} />
                  <span>Rename device</span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenModal('backup')}
                  className="h-[34px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-white text-[12.5px] font-medium flex items-center gap-2"
                >
                  <HardDriveUpload size={14} />
                  <span>Configure backup</span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenModal('sync')}
                  className="h-[34px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-white text-[12.5px] font-medium flex items-center gap-2"
                >
                  <RefreshCw size={14} />
                  <span>Configure sync</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void updateDeviceStatus(
                      device,
                      device.status === 'paused' || device.status === 'disconnected'
                        ? 'active'
                        : 'paused'
                    )
                  }
                  className="h-[34px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-white text-[12.5px] font-medium flex items-center gap-2"
                >
                  {device.status === 'paused' || device.status === 'disconnected' ? (
                    <>
                      <Play size={14} />
                      <span>Resume backup</span>
                    </>
                  ) : (
                    <>
                      <Pause size={14} />
                      <span>Pause backup</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void removeDevice(device)}
                  className="h-[34px] px-3 rounded-[4px] bg-[#2A1A1C] hover:bg-[#3D2225] text-[#FCA5A5] text-[12.5px] font-medium flex items-center gap-2"
                >
                  <Trash2 size={14} />
                  <span>Disconnect device</span>
                </button>
              </div>
            </aside>
          )}
        </div>

        {renderModals()}
      </div>
    );
  }

  // ==================== MAIN DEVICE CENTRE LIST VIEW ====================
  return (
    <div className="flex-1 flex flex-col min-h-0 px-4 md:px-6 pt-2 pb-6 relative">
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files || []);
          if (picked.length > 0) {
            void handleUploadWithHistory(picked, uploadTargetFolderId);
          }
          e.target.value = '';
        }}
      />

      {/* Action Buttons matching screenshot + Connect Android device */}
      {!toolbarCollapsed && (
        <div className="flex items-center gap-3 mb-4 flex-wrap">
          <button
            type="button"
            onClick={() => onOpenModal('backup')}
            className="h-[38px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <HardDriveUpload size={16} strokeWidth={2.1} />
            <span>Add backup</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenModal('sync')}
            className="h-[38px] px-4 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-white font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw size={15} strokeWidth={2} />
            <span>Add sync</span>
          </button>
          <button
            type="button"
            onClick={() => setPairingOpen(true)}
            className="h-[38px] px-4 rounded-[4px] bg-[#141414] hover:bg-[#242424] border border-[#424242] text-white font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <QrCode size={15} strokeWidth={2} />
            <span>Connect device</span>
          </button>
        </div>
      )}

      {/* Heading */}
      <h1 className="text-[15.5px] font-bold text-white mb-3">Device centre</h1>

      {/* Filter Pill OR Selection Bar + Collapse Toggle Row */}
      <div className="flex items-center justify-between gap-3 pb-3 min-h-[42px]">
        {selectedItems.length > 0 ? (
          <div className="flex items-center gap-1.5 flex-wrap">
            <div className="h-[30px] pl-3 pr-2 rounded-full bg-[#7A1B22] text-white text-[12.5px] font-semibold inline-flex items-center gap-2 tabular-nums whitespace-nowrap">
              <span>
                {selectedItems.length} selected · {formatBytes(selectedTotalBytes)}
              </span>
              <button
                type="button"
                onClick={() => setSelectedDeviceIds(new Set())}
                aria-label="Clear selection"
                title="Clear selection"
                className="p-0.5 rounded-full hover:bg-black/25 text-white/90 hover:text-white transition-colors"
              >
                <X size={13} />
              </button>
            </div>

            <div className="w-px h-5 bg-[#2E2E2E] mx-1.5" />

            {primarySelected && (
              <button
                type="button"
                onClick={() => setRenameTarget(primarySelected.device)}
                title="Rename device"
                aria-label="Rename device"
                className="p-1.5 rounded text-[#D4D4D4] hover:bg-[#242424] hover:text-white transition-colors"
              >
                <Pencil size={18} strokeWidth={1.75} />
              </button>
            )}

            <button
              type="button"
              onClick={() => setInspectorOpen((v) => !v)}
              title="Device details"
              aria-label="Device details"
              className={`p-1.5 rounded transition-colors ${
                inspectorOpen
                  ? 'bg-[#2B2B2B] text-white'
                  : 'text-[#D4D4D4] hover:bg-[#242424] hover:text-white'
              }`}
            >
              <Info size={18} strokeWidth={1.75} />
            </button>
          </div>
        ) : (
          <div className="relative" ref={statusMenuRef}>
            <button
              type="button"
              onClick={() => setStatusMenuOpen((v) => !v)}
              className={`h-[28px] px-3 rounded-full text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${statusPillClass}`}
            >
              <span>Device status: {STATUS_LABELS[statusFilter]}</span>
              <ChevronDown size={13} />
            </button>

            {statusMenuOpen && (
              <div className="absolute left-0 mt-1.5 w-56 bg-[#1E1E1E] border border-[#323232] rounded-[6px] shadow-2xl py-1 z-30">
                {(['active', 'all', 'attention', 'disconnected'] as const).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => {
                      setStatusFilter(opt);
                      setStatusMenuOpen(false);
                    }}
                    className={`w-full px-3.5 py-2 text-left text-[12.5px] flex items-center justify-between transition-colors ${
                      statusFilter === opt
                        ? 'bg-[#2C2C2C] text-white font-semibold'
                        : 'text-[#D4D4D4] hover:bg-[#262626]'
                    }`}
                  >
                    <span>{STATUS_LABELS[opt]}</span>
                    {statusFilter === opt && <Check size={13} className="text-white" />}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onToggleToolbarCollapsed}
          title={toolbarCollapsed ? 'Show Add backup and Add sync' : 'Collapse toolbar'}
          aria-label={toolbarCollapsed ? 'Expand toolbar' : 'Collapse toolbar'}
          className="p-1.5 rounded text-[#B3B3B3] hover:text-white hover:bg-[#242424] transition-colors shrink-0"
        >
          {toolbarCollapsed ? <ChevronsDown size={16} /> : <ChevronsUp size={16} />}
        </button>
      </div>

      {/* Main Content + Optional Info Drawer */}
      <div className="flex-1 flex min-h-0 gap-4">
        <div className="flex-1 overflow-y-auto border-t border-[#262626]">
          {visibleDevices.length === 0 ? (
            <div className="py-16 flex flex-col items-center justify-center text-center px-4">
              <div className="w-16 h-16 rounded-2xl bg-[#1E1E1E] border border-[#2C2C2C] flex items-center justify-center mb-4 text-[#A3A3A3]">
                <MonitorSmartphone size={30} strokeWidth={1.6} />
              </div>
              <p className="text-[16px] font-bold text-white">
                {combinedDevices.length === 0 ? 'No devices connected' : 'No matching devices'}
              </p>
              <p className="text-[13px] text-[#8E8E8E] mt-1 max-w-md">
                {combinedDevices.length === 0
                  ? 'Connect your Android device to configure backups and synchronize files with Kadam Cloud.'
                  : 'Try changing the Device status filter or clearing your search query.'}
              </p>
              {combinedDevices.length === 0 && (
                <>
                  <div className="flex items-center gap-3 mt-5 flex-wrap justify-center">
                    <button
                      type="button"
                      onClick={() => setPairingOpen(true)}
                      className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13px] inline-flex items-center gap-2"
                    >
                      <QrCode size={15} />
                      <span>Connect Device</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenModal('backup')}
                      className="h-[36px] px-4 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-white font-semibold text-[13px] inline-flex items-center gap-2"
                    >
                      <HardDriveUpload size={15} />
                      <span>Add Backup</span>
                    </button>
                  </div>

                  {activeFolders.filter((f) => f.parentId === null).length > 0 && (
                    <div className="mt-7 w-full max-w-lg border-t border-[#262626] pt-5">
                      <p className="text-[12px] text-[#8E8E8E] mb-3">
                        Or connect an existing Cloud drive folder:
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {activeFolders
                          .filter((f) => f.parentId === null)
                          .slice(0, 8)
                          .map((folder) => (
                            <button
                              key={folder.id}
                              type="button"
                              onClick={() => void handleQuickConnectFolder(folder)}
                              className="h-[32px] px-3 rounded-[4px] bg-[#1F1F1F] hover:bg-[#2A2A2A] border border-[#323232] text-[12.5px] text-[#E5E5E5] inline-flex items-center gap-2 transition-colors"
                            >
                              <FolderOpen size={13} className="text-[#A3A3A3]" />
                              <span>{getDisplayFolderName(folder)}</span>
                            </button>
                          ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="h-[38px] border-b border-[#222222] text-[12px] text-[#8E8E8E]">
                  <th className="font-medium pr-4 pl-2">
                    <button
                      type="button"
                      onClick={() => toggleSort('name')}
                      className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
                    >
                      {sortField === 'name' &&
                        (sortDir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                      <span>Name</span>
                    </button>
                  </th>
                  <th className="font-medium px-3 w-[220px] hidden sm:table-cell">
                    <button
                      type="button"
                      onClick={() => toggleSort('contains')}
                      className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
                    >
                      {sortField === 'contains' &&
                        (sortDir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                      <span>Contains</span>
                    </button>
                  </th>
                  <th className="font-medium px-3 w-[110px]">
                    <button
                      type="button"
                      onClick={() => toggleSort('size')}
                      className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
                    >
                      {sortField === 'size' &&
                        (sortDir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                      <span>Size</span>
                    </button>
                  </th>
                  <th className="font-medium px-3 w-[165px] hidden lg:table-cell">
                    <button
                      type="button"
                      onClick={() => toggleSort('lastSync')}
                      className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
                    >
                      {sortField === 'lastSync' &&
                        (sortDir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                      <span>Last sync</span>
                    </button>
                  </th>
                  <th className="w-11 pr-2" />
                </tr>
              </thead>
              <tbody>
                {visibleDevices.map(
                  ({
                    device,
                    linkedFolder,
                    linkedFolders,
                    folderUnavailable,
                    subFolderCount,
                    fileCount,
                    totalBytes,
                    effectiveStatus,
                    effectiveNote,
                    lastActivityAt,
                  }) => {
                    const Icon = getPlatformIcon(device.platform);
                    const selected = selectedDeviceIds.has(device.id);
                    const menuOpen = menuDeviceId === device.id;
                    const noteOpen = infoNoteDeviceId === device.id;

                    return (
                      <tr
                        key={device.id}
                        onClick={(e) => handleRowClick(e, device.id)}
                        onDoubleClick={() => setActiveDeviceId(device.id)}
                        className={`group border-b border-[#1E1E1E] transition-colors cursor-pointer ${
                          selected
                            ? 'bg-[#212121] shadow-[inset_2px_0_0_#D91B23]'
                            : 'hover:bg-[#1C1C1C]'
                        }`}
                      >
                        <td className="py-3 pr-4 pl-2">
                          <div className="flex items-center gap-3.5 min-w-0">
                            <div className="w-9 h-9 rounded-[4px] bg-[#242424] border border-[#323232] flex items-center justify-center text-[#D4D4D4] shrink-0">
                              <Icon size={18} />
                            </div>
                            <div className="min-w-0">
                              <p className="text-[13.5px] font-medium text-white truncate">
                                {device.name}
                              </p>

                              {effectiveStatus === 'attention' ? (
                                <div className="flex items-center gap-1.5 mt-0.5 relative">
                                  <AlertTriangle size={12} className="text-[#E06C75] shrink-0" />
                                  <span className="text-[12px] text-[#E06C75]">
                                    Attention needed
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setInfoNoteDeviceId(noteOpen ? null : device.id);
                                    }}
                                    aria-label="Attention details"
                                    className="text-[#8E8E8E] hover:text-white"
                                  >
                                    <Info size={12} />
                                  </button>
                                  {noteOpen && effectiveNote && (
                                    <div
                                      onClick={(e) => e.stopPropagation()}
                                      className="absolute left-0 top-5 z-30 w-64 bg-[#242424] border border-[#383838] rounded-[6px] p-2.5 text-[11.5px] text-[#E5E5E5] shadow-xl"
                                    >
                                      {effectiveNote}
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <p className="text-[12px] text-[#8E8E8E] mt-0.5 truncate flex items-center gap-1.5">
                                  <span
                                    className={`inline-flex items-center gap-1 ${
                                      effectiveStatus === 'active'
                                        ? 'text-[#4ADE80]'
                                        : 'text-[#A3A3A3]'
                                    }`}
                                  >
                                    <span
                                      className={`w-1.5 h-1.5 rounded-full ${
                                        effectiveStatus === 'active'
                                          ? 'bg-[#4ADE80]'
                                          : 'bg-[#737373]'
                                      }`}
                                    />
                                    {effectiveStatus === 'paused'
                                      ? 'Paused'
                                      : effectiveStatus === 'disconnected'
                                        ? 'Disconnected'
                                        : 'Active'}
                                  </span>
                                  <span>·</span>
                                  <span>{PLATFORM_LABELS[device.platform]}</span>
                                  <span>·</span>
                                  <span>
                                    {linkedFolders.length > 1
                                      ? `${linkedFolders.length} folders`
                                      : linkedFolder
                                        ? getDisplayFolderName(linkedFolder)
                                        : 'Cloud drive'}
                                  </span>
                                </p>
                              )}
                            </div>
                          </div>
                        </td>

                        <td className="py-3 px-3 text-[13px] text-[#D4D4D4] tabular-nums hidden sm:table-cell">
                          {subFolderCount} {subFolderCount === 1 ? 'folder' : 'folders'},{' '}
                          {fileCount} {fileCount === 1 ? 'file' : 'files'}
                        </td>

                        <td className="py-3 px-3 text-[13px] text-[#D4D4D4] tabular-nums whitespace-nowrap">
                          {formatBytes(totalBytes)}
                        </td>

                        <td className="py-3 px-3 text-[12.5px] text-[#B3B3B3] tabular-nums whitespace-nowrap hidden lg:table-cell">
                          {formatDateTime(lastActivityAt)}
                        </td>

                        <td className="py-3 pr-2 text-right relative">
                          <div
                            ref={menuOpen ? rowMenuRef : undefined}
                            className="inline-block relative"
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setMenuDeviceId(menuOpen ? null : device.id);
                              }}
                              aria-label={`Actions for ${device.name}`}
                              className={`p-1.5 rounded-[4px] transition-opacity ${
                                selected || menuOpen
                                  ? 'opacity-100 bg-[#2B2B2B] text-white'
                                  : 'opacity-0 group-hover:opacity-100 focus:opacity-100 text-[#8E8E8E] hover:text-white hover:bg-[#2B2B2B]'
                              }`}
                            >
                              <MoreVertical size={15} />
                            </button>

                            {menuOpen && (
                              <div
                                onClick={(e) => e.stopPropagation()}
                                className="absolute right-0 mt-1 w-52 bg-[#1E1E1E] border border-[#323232] rounded-[6px] shadow-2xl py-1.5 z-40 text-left text-[12.5px]"
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMenuDeviceId(null);
                                    setActiveDeviceId(device.id);
                                  }}
                                  className="w-full px-3.5 py-2 text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                >
                                  <MonitorSmartphone size={14} />
                                  <span>Manage device</span>
                                </button>
                                {!folderUnavailable && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setMenuDeviceId(null);
                                      onOpenFolderInDrive(device.folderId);
                                    }}
                                    className="w-full px-3.5 py-2 text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                  >
                                    <FolderOpen size={14} />
                                    <span>Open in Cloud drive</span>
                                  </button>
                                )}
                                {!folderUnavailable && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setMenuDeviceId(null);
                                      setUploadTargetFolderId(device.folderId);
                                      uploadInputRef.current?.click();
                                    }}
                                    className="w-full px-3.5 py-2 text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                  >
                                    <Upload size={14} />
                                    <span>Upload files to device</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMenuDeviceId(null);
                                    setRenameTarget(device);
                                  }}
                                  className="w-full px-3.5 py-2 text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                >
                                  <Pencil size={14} />
                                  <span>Edit / Rename</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMenuDeviceId(null);
                                    void updateDeviceStatus(
                                      device,
                                      device.status === 'paused' ||
                                        device.status === 'disconnected'
                                        ? 'active'
                                        : 'paused'
                                    );
                                  }}
                                  className="w-full px-3.5 py-2 text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                >
                                  {device.status === 'paused' ||
                                  device.status === 'disconnected' ? (
                                    <>
                                      <Play size={14} />
                                      <span>Resume {device.kind}</span>
                                    </>
                                  ) : (
                                    <>
                                      <Pause size={14} />
                                      <span>Pause {device.kind}</span>
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMenuDeviceId(null);
                                    void updateDeviceStatus(
                                      device,
                                      device.status === 'attention' ? 'active' : 'attention',
                                      device.status === 'attention'
                                        ? undefined
                                        : 'Verification requested by user'
                                    );
                                  }}
                                  className="w-full px-3.5 py-2 text-[#E5E5E5] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                >
                                  <AlertTriangle size={14} />
                                  <span>
                                    {device.status === 'attention'
                                      ? 'Mark as healthy'
                                      : 'Flag attention needed'}
                                  </span>
                                </button>
                                <div className="my-1 border-t border-[#2D2D2D]" />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMenuDeviceId(null);
                                    void removeDevice(device);
                                  }}
                                  className="w-full px-3.5 py-2 text-[#F87171] hover:bg-[#2A2A2A] flex items-center gap-2.5"
                                >
                                  <Trash2 size={14} />
                                  <span>Remove device</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  }
                )}
              </tbody>
            </table>
          )}
        </div>

        {/* Device Details Side Panel */}
        {inspectorOpen && selectedItems.length > 0 && (
          <aside className="w-[300px] shrink-0 bg-[#191919] border border-[#2A2A2A] rounded-[6px] p-4 flex flex-col gap-4 overflow-y-auto">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#262626]">
              <h2 className="text-[14px] font-semibold text-white truncate">
                {primarySelected ? primarySelected.device.name : `${selectedItems.length} devices`}
              </h2>
              <button
                type="button"
                onClick={() => setInspectorOpen(false)}
                aria-label="Close device details"
                className="p-1 rounded text-[#8E8E8E] hover:text-white hover:bg-[#262626]"
              >
                <X size={16} />
              </button>
            </div>

            {primarySelected ? (
              <>
                <div className="space-y-3 text-[12.5px]">
                  <div className="flex justify-between gap-3">
                    <span className="text-[#8E8E8E]">Type</span>
                    <span className="text-[#E5E5E5] capitalize">{primarySelected.device.kind}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[#8E8E8E]">Platform</span>
                    <span className="text-[#E5E5E5]">
                      {PLATFORM_LABELS[primarySelected.device.platform]}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[#8E8E8E]">Status</span>
                    <span
                      className={
                        primarySelected.effectiveStatus === 'attention'
                          ? 'text-[#E06C75]'
                          : primarySelected.effectiveStatus === 'active'
                            ? 'text-[#4ADE80]'
                            : 'text-[#A3A3A3]'
                      }
                    >
                      {primarySelected.effectiveStatus === 'attention'
                        ? 'Attention needed'
                        : primarySelected.effectiveStatus === 'paused'
                          ? 'Paused'
                          : primarySelected.effectiveStatus === 'disconnected'
                            ? 'Disconnected'
                            : 'Active'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[#8E8E8E]">Last sync</span>
                    <span className="text-[#B3B3B3] tabular-nums text-right">
                      {formatDateTime(primarySelected.lastActivityAt)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[#8E8E8E]">Folders</span>
                    <span className="text-[#E5E5E5] truncate max-w-[160px] text-right">
                      {primarySelected.linkedFolders.length > 1
                        ? `${primarySelected.linkedFolders.length} folders`
                        : primarySelected.linkedFolder
                          ? getDisplayFolderName(primarySelected.linkedFolder)
                          : 'None'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[#8E8E8E]">Contains</span>
                    <span className="text-[#E5E5E5] tabular-nums">
                      {primarySelected.subFolderCount}{' '}
                      {primarySelected.subFolderCount === 1 ? 'folder' : 'folders'},{' '}
                      {primarySelected.fileCount}{' '}
                      {primarySelected.fileCount === 1 ? 'file' : 'files'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[#8E8E8E]">Total size</span>
                    <span className="text-[#E5E5E5] tabular-nums">
                      {formatBytes(primarySelected.totalBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[#8E8E8E]">Added</span>
                    <span className="text-[#B3B3B3] tabular-nums">
                      {formatDateTime(primarySelected.device.createdAt)}
                    </span>
                  </div>
                </div>

                {primarySelected.effectiveStatus === 'attention' &&
                  primarySelected.effectiveNote && (
                    <div className="p-2.5 rounded-[4px] bg-[#2B1B1D] border border-[#5B262B] text-[12px] text-[#FCA5A5]">
                      {primarySelected.effectiveNote}
                    </div>
                  )}

                <div className="pt-2 border-t border-[#262626] flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveDeviceId(primarySelected.device.id)}
                    className="h-[34px] px-3 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[12.5px] font-semibold flex items-center gap-2"
                  >
                    <MonitorSmartphone size={14} />
                    <span>Open device</span>
                  </button>
                  {!primarySelected.folderUnavailable && primarySelected.device.folderId && (
                    <button
                      type="button"
                      onClick={() => onOpenFolderInDrive(primarySelected.device.folderId)}
                      className="h-[34px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-white text-[12.5px] font-medium flex items-center gap-2"
                    >
                      <FolderOpen size={14} />
                      <span>Open in Cloud drive</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setRenameTarget(primarySelected.device)}
                    className="h-[34px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-white text-[12.5px] font-medium flex items-center gap-2"
                  >
                    <Pencil size={14} />
                    <span>Rename device</span>
                  </button>
                </div>
              </>
            ) : (
              <div className="space-y-3 text-[12.5px]">
                <div className="flex justify-between gap-3">
                  <span className="text-[#8E8E8E]">Selected devices</span>
                  <span className="text-[#E5E5E5] tabular-nums">{selectedItems.length}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#8E8E8E]">Combined size</span>
                  <span className="text-[#E5E5E5] tabular-nums">
                    {formatBytes(selectedTotalBytes)}
                  </span>
                </div>
              </div>
            )}
          </aside>
        )}
      </div>

      {renderModals()}
    </div>
  );
}
