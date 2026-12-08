import type { CloudFile, CloudFolder, TrashMetaFields } from '../types/cloud.ts';

const TRASHED_NAME_REGEX = /^\.trashed-\d+-(.+)$/;
const TRASHED_STATUS_VALUES = new Set(['trashed', 'deleted', 'trash', 'bin']);

export function hasTrashedNamePrefix(name: string | null | undefined): boolean {
  if (typeof name !== 'string') return false;
  return TRASHED_NAME_REGEX.test(name);
}

export function stripTrashedNamePrefix(name: string): string {
  if (typeof name !== 'string') return '';
  let current = name;
  for (let i = 0; i < 3; i += 1) {
    const match = TRASHED_NAME_REGEX.exec(current);
    if (!match || !match[1]) break;
    current = match[1];
  }
  return current;
}

export function extractOriginalFileName(
  rawName: string | null | undefined,
  explicitOriginalName?: unknown
): string {
  if (typeof explicitOriginalName === 'string' && explicitOriginalName.trim().length > 0) {
    return stripTrashedNamePrefix(explicitOriginalName.trim());
  }
  return stripTrashedNamePrefix(typeof rawName === 'string' ? rawName : '');
}

export function makeTrashedName(rawName: string): string {
  const clean = stripTrashedNamePrefix(rawName || 'untitled');
  const epochSeconds = Math.floor(Date.now() / 1000);
  return `.trashed-${epochSeconds}-${clean || 'untitled'}`;
}

function isTruthyTrashFlag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === '1';
  }
  return false;
}

function isTrashedStatus(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return TRASHED_STATUS_VALUES.has(value.trim().toLowerCase());
}

export interface DetectedRowTrashMetadata {
  deletedAt: string | null;
  isTrashed: boolean;
  originalName: string;
  trashMetaFields: TrashMetaFields;
}

export function detectRowTrashMetadata(row: Record<string, unknown>): DetectedRowTrashMetadata {
  const trashMetaFields: TrashMetaFields = {
    hasUpdatedAt: 'updated_at' in row,
    hasDeletedAt: 'deleted_at' in row,
    hasTrashedAt: 'trashed_at' in row,
    hasIsTrashed: 'is_trashed' in row,
    hasTrashed: 'trashed' in row,
    hasIsDeleted: 'is_deleted' in row,
    hasDeleted: 'deleted' in row,
    hasStatus: 'status' in row,
    hasOriginalName: 'original_name' in row,
    hasOriginalFilename: 'original_filename' in row,
  };

  const deletedAtRaw =
    typeof row.deleted_at === 'string' && row.deleted_at.trim()
      ? row.deleted_at
      : typeof row.trashed_at === 'string' && row.trashed_at.trim()
        ? row.trashed_at
        : null;

  const rawName = typeof row.name === 'string' ? row.name : '';
  const explicitOriginal =
    typeof row.original_name === 'string' && row.original_name.trim()
      ? row.original_name
      : typeof row.original_filename === 'string' && row.original_filename.trim()
        ? row.original_filename
        : undefined;

  const originalName = extractOriginalFileName(rawName, explicitOriginal);

  const isTrashed = Boolean(
    deletedAtRaw ||
      isTruthyTrashFlag(row.is_trashed) ||
      isTruthyTrashFlag(row.trashed) ||
      isTruthyTrashFlag(row.is_deleted) ||
      isTruthyTrashFlag(row.deleted) ||
      isTrashedStatus(row.status) ||
      hasTrashedNamePrefix(rawName)
  );

  return {
    deletedAt: deletedAtRaw,
    isTrashed,
    originalName,
    trashMetaFields,
  };
}

export function buildFolderMap(folders: CloudFolder[]): Map<string, CloudFolder> {
  return new Map(folders.map((folder) => [folder.id, folder]));
}

export function isDirectlyTrashedFolder(
  folder: Pick<CloudFolder, 'name' | 'deletedAt' | 'isTrashed'>
): boolean {
  return Boolean(folder.isTrashed || folder.deletedAt || hasTrashedNamePrefix(folder.name));
}

export function isFolderIdTrashed(
  folderId: string | null | undefined,
  folderMap: Map<string, CloudFolder>
): boolean {
  let cursor = folderId ?? null;
  const visited = new Set<string>();
  while (cursor) {
    if (visited.has(cursor)) break;
    visited.add(cursor);
    const folder = folderMap.get(cursor);
    if (!folder) break;
    if (isDirectlyTrashedFolder(folder)) return true;
    cursor = folder.parentId;
  }
  return false;
}

export function isFolderTrashed(
  folder: CloudFolder,
  folderMap?: Map<string, CloudFolder>
): boolean {
  if (isDirectlyTrashedFolder(folder)) return true;
  if (!folderMap) return false;
  return isFolderIdTrashed(folder.parentId, folderMap);
}

export function isFileTrashed(
  file: Pick<CloudFile, 'name' | 'deletedAt' | 'isTrashed'>
): boolean {
  return Boolean(file.isTrashed || file.deletedAt || hasTrashedNamePrefix(file.name));
}

export function isFileEffectivelyTrashed(
  file: CloudFile,
  folderMap: Map<string, CloudFolder>
): boolean {
  return isFileTrashed(file) || isFolderIdTrashed(file.folderId, folderMap);
}

export function getDisplayFileName(
  file: Pick<CloudFile, 'name' | 'originalName'>
): string {
  return extractOriginalFileName(file.name, file.originalName);
}

export function getDisplayFolderName(folder: Pick<CloudFolder, 'name'>): string {
  return stripTrashedNamePrefix(folder.name);
}

export function normalizeStoragePath(storagePath: string, bucket: string): string {
  const trimmed = (storagePath || '').trim().replace(/^\/+/, '');
  if (!trimmed) return '';
  if (bucket && trimmed.startsWith(`${bucket}/`)) {
    return trimmed.slice(bucket.length + 1);
  }
  return trimmed;
}

export function collectDescendantFolderIds(
  rootIds: string[],
  folders: CloudFolder[]
): Set<string> {
  const result = new Set<string>(rootIds.filter(Boolean));
  let added = true;
  while (added) {
    added = false;
    for (const folder of folders) {
      if (folder.parentId && result.has(folder.parentId) && !result.has(folder.id)) {
        result.add(folder.id);
        added = true;
      }
    }
  }
  return result;
}
