export type AppPage =
  | 'home'
  | 'drive'
  | 'media'
  | 'photos'
  | 'videos'
  | 'albums'
  | 'playlists'
  | 'shared'
  | 'devices'
  | 'object-storage'
  | 'movie-search'
  | 'recents'
  | 'favourites'
  | 'bin'
  | 'profile'
  | 'settings';

export type FileCategory =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'document'
  | 'archive'
  | 'other';

export type ViewMode = 'list' | 'grid';
export type SortField = 'name' | 'created_at' | 'updated_at' | 'size_bytes' | 'type';
export type SortDirection = 'asc' | 'desc';

export interface CloudContact {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

export interface CloudNote {
  id: string;
  text: string;
  createdAt: string;
}

export interface DeviceBackupConfig {
  sourceFolders: string[];
  customFolders: string[];
  targetFolderId: string | null;
  autoBackup: boolean;
  wifiOnly: boolean;
  includePhotos: boolean;
  includeVideos: boolean;
  includeDocuments: boolean;
  paused?: boolean;
}

export interface DeviceSyncConfig {
  id: string;
  localFolder: string;
  cloudFolderId: string | null;
  direction: 'device_to_cloud' | 'cloud_to_device' | 'two_way';
  autoSync: boolean;
  wifiOnly: boolean;
  conflictPolicy: 'keep_both' | 'ask' | 'skip';
  status: 'active' | 'paused' | 'error';
  filesSynced: number;
  lastSyncAt?: string;
  errorMessage?: string;
}

export interface DeviceBackupRun {
  id: string;
  startedAt: string;
  completedAt?: string;
  durationSec?: number;
  filesUploaded: number;
  foldersScanned: number;
  totalBytes: number;
  status: 'completed' | 'failed' | 'cancelled' | 'in_progress';
  errorDetails?: string;
}

export interface CloudDeviceEntry {
  id: string;
  name: string;
  platform: 'android' | 'desktop' | 'ios' | 'tablet';
  kind: 'backup' | 'sync';
  folderId: string | null;
  folderIds?: string[];
  folderStatuses?: Record<string, 'active' | 'offline' | 'disabled'>;
  folderKinds?: Record<string, 'backup' | 'sync' | 'camera'>;
  status: 'active' | 'attention' | 'paused' | 'disconnected';
  attentionNote?: string;
  deviceModel?: string;
  androidVersion?: string;
  deviceIdentifier?: string;
  pairedAt?: string;
  lastSeenAt?: string;
  lastBackupAt?: string;
  lastSyncAt?: string;
  backupConfig?: DeviceBackupConfig;
  syncConfigs?: DeviceSyncConfig[];
  backupHistory?: DeviceBackupRun[];
  createdAt: string;
  updatedAt: string;
}

export interface UserPreferences {
  firstName: string;
  lastName: string;
  birthDay: string;
  birthMonth: string;
  birthYear: string;
  country: string;
  qrEnabled: boolean;
  qrAutoAccept: boolean;
  qrToken: string;
  appearance: 'system' | 'light' | 'dark';
  dateFormat: 'locale' | 'iso';
  language?: string;
  homePage: AppPage;
  notifyUploads: boolean;
  notifyShares: boolean;
  notifyQuota: boolean;
  notifyTrash?: boolean;
  notifyDesktop?: boolean;
  emailAll?: boolean;
  emailShares?: boolean;
  emailActivity?: boolean;
  emailQuota?: boolean;
  binRetentionDays?: number;
  sortScope?: 'folder' | 'all';
  subfolderGalleryView?: boolean;
  showRecentActivity?: boolean;
  folderColorLabels?: boolean;
  confirmDragUpload?: boolean;
  confirmTrashMove?: boolean;
  confirmEmptyBin?: boolean;
  confirmRemoveShare?: boolean;
  enableVersioning?: boolean;
  parallelUploads?: number;
  parallelDownloads?: number;
  desktopTransferSync?: boolean;
  presenceStatus?: 'online' | 'away' | 'busy' | 'offline';
  alwaysShowStatus?: boolean;
  showLastSeen?: boolean;
  autoAwayEnabled?: boolean;
  autoAwayHours?: number;
  autoAwayMinutes?: number;
  notesListView?: 'preview' | 'compact';
  enableLinkPreviews?: boolean;
  doNotDisturb?: boolean;
  contactVerification?: boolean;
  soundNotifications?: boolean;
  contacts?: CloudContact[];
  notes?: CloudNote[];
  devices?: CloudDeviceEntry[];
  dismissedDeviceFolderIds?: string[];
}

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  avatarPath: string | null;
  avatarUrl?: string | null;
  avatarCleanupWarning?: string | null;
  planName: string;
  storageLimitBytes: number;
  defaultView: ViewMode;
  createdAt: string;
  preferences?: UserPreferences;
}

export interface TrashMetaFields {
  hasUpdatedAt: boolean;
  hasDeletedAt: boolean;
  hasTrashedAt: boolean;
  hasIsTrashed: boolean;
  hasTrashed: boolean;
  hasIsDeleted: boolean;
  hasDeleted: boolean;
  hasStatus: boolean;
  hasOriginalName: boolean;
  hasOriginalFilename: boolean;
}

export interface CloudFolder {
  id: string;
  userId: string;
  parentId: string | null;
  name: string;
  isFavorite: boolean;
  iconVariant: 'folder' | 'camera';
  deletedAt: string | null;
  isTrashed?: boolean;
  trashMetaFields?: TrashMetaFields;
  createdAt: string;
  updatedAt: string;
  computedSizeBytes?: number;
}

export interface CloudFile {
  id: string;
  userId: string;
  folderId: string | null;
  name: string;
  originalName?: string;
  storagePath: string;
  mimeType: string;
  sizeBytes: number;
  category: FileCategory;
  isFavorite: boolean;
  deletedAt: string | null;
  isTrashed?: boolean;
  trashMetaFields?: TrashMetaFields;
  createdAt: string;
  updatedAt: string;
}

export interface SharedLink {
  id: string;
  userId: string;
  fileId: string | null;
  folderId: string | null;
  token: string;
  isPublic: boolean;
  expiresAt: string | null;
  viewCount: number;
  createdAt: string;
  itemName?: string;
  itemType?: 'folder' | FileCategory;
  itemSizeBytes?: number;
  signedUrl?: string;
}

export interface PublicShareFileItem {
  id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  category: FileCategory;
  created_at: string;
  viewUrl?: string | null;
  downloadUrl?: string | null;
}

export interface PublicSharePayload {
  kind: 'file' | 'folder';
  name: string;
  mimeType?: string;
  sizeBytes?: number;
  category?: FileCategory;
  createdAt: string;
  viewUrl?: string | null;
  downloadUrl?: string | null;
  files?: PublicShareFileItem[];
}

export interface Album {
  id: string;
  userId: string;
  name: string;
  description: string;
  coverFileId: string | null;
  itemIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Playlist {
  id: string;
  userId: string;
  name: string;
  description: string;
  itemIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PublicConfig {
  configured: boolean;
  supabaseUrl: string;
  supabaseAnonKey: string;
  storageBucket: string;
  projectRef?: string;
  publicAppUrl?: string;
  missingVars: string[];
}

export interface NotificationItem {
  id: string;
  title: string;
  detail: string;
  createdAt: string;
}

export type RemoteImportStatus =
  | 'waiting'
  | 'connecting'
  | 'downloading'
  | 'uploading'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface RemoteImportJob {
  id: string;
  userId: string;
  sourceUrl: string;
  folderId: string | null;
  fileName: string;
  mimeType: string;
  storagePath: string | null;
  fileId: string | null;
  totalBytes: number | null;
  downloadedBytes: number;
  uploadedBytes: number;
  transferredBytes: number;
  remainingBytes: number | null;
  progressPct: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  status: RemoteImportStatus;
  supportsRange: boolean;
  errorMessage: string | null;
  retryCount: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface RemoteImportInspectData {
  valid: true;
  finalUrl: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number | null;
  supportsRange: boolean;
}

