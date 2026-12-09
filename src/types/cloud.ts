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

export interface CloudDeviceEntry {
  id: string;
  name: string;
  platform: 'android' | 'desktop' | 'ios' | 'tablet';
  kind: 'backup' | 'sync';
  folderId: string | null;
  folderIds?: string[];
  folderStatuses?: Record<string, 'active' | 'offline' | 'disabled'>;
  folderKinds?: Record<string, 'backup' | 'sync' | 'camera'>;
  status: 'active' | 'attention' | 'paused';
  attentionNote?: string;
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
  missingVars: string[];
}

export interface NotificationItem {
  id: string;
  title: string;
  detail: string;
  createdAt: string;
}
