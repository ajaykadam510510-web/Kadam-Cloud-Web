import { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Cloud,
  ArrowUp,
  ArrowDown,
  Search,
  Users,
  Check,
} from 'lucide-react';
import { CloudFolder } from '../types/cloud';
import { FolderGraphic } from './FileIcon';
import { buildFolderMap, isFolderTrashed } from '../lib/trashUtils';

export const ALWAYS_UPLOAD_DROP_LOCATION_KEY = 'kadam_always_upload_drop_location_v1';

export function shouldSkipDropDestinationPrompt(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(ALWAYS_UPLOAD_DROP_LOCATION_KEY) === '1';
  } catch {
    return false;
  }
}

interface UploadDestinationModalProps {
  open: boolean;
  files: File[];
  folders: CloudFolder[];
  initialFolderId: string | null;
  onClose: () => void;
  onCreateFolder: (name: string, parentId: string | null) => Promise<CloudFolder | void>;
  onConfirmUpload: (files: File[], targetFolderId: string | null) => void;
  mode?: 'upload' | 'select-folder';
  titleOverride?: string;
  confirmLabel?: string;
  onSelectFolder?: (targetFolderId: string | null) => void;
}

export function UploadDestinationModal({
  open,
  files,
  folders,
  initialFolderId,
  onClose,
  onCreateFolder,
  onConfirmUpload,
  mode = 'upload',
  titleOverride,
  confirmLabel,
  onSelectFolder,
}: UploadDestinationModalProps) {
  const [navSection, setNavSection] = useState<'drive' | 'frequent'>('drive');
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(initialFolderId);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [sortAsc, setSortAsc] = useState(true);
  const [alwaysUseDropLocation, setAlwaysUseDropLocation] = useState(() =>
    shouldSkipDropDestinationPrompt()
  );

  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setNavSection('drive');
      setSelectedFolderId(initialFolderId);
      setSearchQuery('');
      setCreatingFolder(false);
      setNewFolderName('');
      setCreateError(null);
      setAlwaysUseDropLocation(shouldSkipDropDestinationPrompt());
    }
  }, [open, initialFolderId]);

  const activeFolders = useMemo(() => {
    const allMap = buildFolderMap(folders);
    return folders.filter((f) => !isFolderTrashed(f, allMap));
  }, [folders]);

  const folderMap = useMemo(() => {
    const map = new Map<string, CloudFolder>();
    for (const f of activeFolders) map.set(f.id, f);
    return map;
  }, [activeFolders]);

  const childrenMap = useMemo(() => {
    const map = new Map<string | null, CloudFolder[]>();
    for (const f of activeFolders) {
      const pid = f.parentId && folderMap.has(f.parentId) ? f.parentId : null;
      const list = map.get(pid) || [];
      list.push(f);
      map.set(pid, list);
    }
    for (const [pid, list] of map.entries()) {
      list.sort((a, b) =>
        sortAsc ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name)
      );
      map.set(pid, list);
    }
    return map;
  }, [activeFolders, folderMap, sortAsc]);

  const destinationPath = useMemo(() => {
    if (!selectedFolderId) return 'Cloud drive';
    const parts: string[] = [];
    let cur: string | null = selectedFolderId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const found = folderMap.get(cur);
      if (!found) break;
      parts.unshift(found.name);
      cur = found.parentId;
    }
    return parts.length > 0 ? `Cloud drive / ${parts.join(' / ')}` : 'Cloud drive';
  }, [selectedFolderId, folderMap]);

  if (!open || (mode === 'upload' && files.length === 0)) return null;

  const titleLabel =
    titleOverride ||
    (files.length === 1 ? `Upload ${files[0].name}` : `Upload ${files.length} files`);

  const toggleAlwaysPreference = (next: boolean) => {
    setAlwaysUseDropLocation(next);
    try {
      window.localStorage.setItem(ALWAYS_UPLOAD_DROP_LOCATION_KEY, next ? '1' : '0');
    } catch {
      // ignore
    }
  };

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCreateFolderSubmit = async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) {
      setCreateError('Please enter a folder name.');
      return;
    }
    setCreateBusy(true);
    setCreateError(null);
    try {
      const created = await onCreateFolder(trimmed, selectedFolderId);
      if (created && created.id) {
        if (selectedFolderId) {
          setExpandedIds((prev) => new Set(prev).add(selectedFolderId));
        }
        setSelectedFolderId(created.id);
      }
      setCreatingFolder(false);
      setNewFolderName('');
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Unable to create folder');
    } finally {
      setCreateBusy(false);
    }
  };

  const renderTreeRows = (parentId: string | null, depth: number) => {
    const list = childrenMap.get(parentId) || [];
    return list.map((folder) => {
      const subFolders = childrenMap.get(folder.id) || [];
      const hasChildren = subFolders.length > 0;
      const isExpanded = expandedIds.has(folder.id);
      const isSelected = selectedFolderId === folder.id;

      return (
        <div key={folder.id}>
          <div
            onClick={() => setSelectedFolderId(folder.id)}
            className={`h-[40px] px-2 flex items-center gap-2 border-b border-[#272727] cursor-pointer transition-colors ${
              isSelected ? 'bg-[#2C2C2C] text-white' : 'hover:bg-[#242424] text-[#E5E5E5]'
            }`}
            style={{ paddingLeft: `${8 + depth * 18}px` }}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (hasChildren) toggleExpand(folder.id);
              }}
              aria-label={isExpanded ? 'Collapse folder' : 'Expand folder'}
              className={`w-5 h-5 flex items-center justify-center rounded text-[#8E8E8E] ${
                hasChildren ? 'hover:text-white' : 'opacity-0 pointer-events-none'
              }`}
            >
              {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
            <FolderGraphic size={18} />
            <span className="text-[13.5px] font-medium truncate">{folder.name}</span>
          </div>
          {hasChildren && isExpanded && renderTreeRows(folder.id, depth + 1)}
        </div>
      );
    });
  };

  const trimmedSearch = searchQuery.trim().toLowerCase();
  const filteredFlatFolders = trimmedSearch
    ? activeFolders
        .filter((f) => f.name.toLowerCase().includes(trimmedSearch))
        .sort((a, b) => (sortAsc ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name)))
    : null;

  const frequentFolders = [...activeFolders]
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 12);

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-[780px] h-[min(90dvh,550px)] bg-[#1D1D1D] border border-[#323232] rounded-[10px] shadow-2xl overflow-hidden flex flex-col sm:flex-row">
        {/* Left Navigation Column matching screenshot */}
        <aside className="sm:w-[225px] bg-[#181818] border-b sm:border-b-0 sm:border-r border-[#2B2B2B] flex flex-col justify-between py-4 sm:py-6 shrink-0">
          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => setNavSection('frequent')}
              className={`relative w-full h-[42px] px-5 flex items-center gap-3 text-[13.5px] font-medium transition-colors ${
                navSection === 'frequent'
                  ? 'bg-[#252525] text-white'
                  : 'text-[#CCCCCC] hover:bg-[#202020] hover:text-white'
              }`}
            >
              {navSection === 'frequent' && (
                <span className="absolute left-0 top-0 bottom-0 w-[3px] bg-[#EE3237]" />
              )}
              <Clock size={16} className="text-[#B5B5B5]" />
              <span>Frequently accessed</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setNavSection('drive');
                setSelectedFolderId(null);
              }}
              className={`relative w-full h-[42px] px-5 flex items-center gap-3 text-[13.5px] font-medium transition-colors ${
                navSection === 'drive'
                  ? 'bg-[#252525] text-white'
                  : 'text-[#CCCCCC] hover:bg-[#202020] hover:text-white'
              }`}
            >
              {navSection === 'drive' && (
                <span className="absolute left-0 top-0 bottom-0 w-[3px] bg-[#EE3237]" />
              )}
              <Cloud size={16} className={navSection === 'drive' ? 'text-white' : 'text-[#B5B5B5]'} />
              <span>Cloud drive</span>
            </button>

            <div className="h-[42px] px-5 flex items-center gap-3 text-[13.5px] text-[#737373] select-none">
              <Users size={16} />
              <span>Incoming shares</span>
            </div>
          </div>

          {mode === 'upload' && (
            <label className="hidden sm:flex items-start gap-2.5 px-5 pt-4 cursor-pointer select-none">
              <button
                type="button"
                role="checkbox"
                aria-checked={alwaysUseDropLocation}
                onClick={() => toggleAlwaysPreference(!alwaysUseDropLocation)}
                className={`mt-0.5 w-4 h-4 rounded-[3px] border flex items-center justify-center shrink-0 transition-colors ${
                  alwaysUseDropLocation
                    ? 'bg-white border-white text-[#141414]'
                    : 'border-[#737373] bg-transparent hover:border-[#A3A3A3]'
                }`}
              >
                {alwaysUseDropLocation && <Check size={12} strokeWidth={3} />}
              </button>
              <span
                onClick={() => toggleAlwaysPreference(!alwaysUseDropLocation)}
                className="text-[12.5px] text-[#CCCCCC] leading-snug"
              >
                Always upload to where I drop files
              </span>
            </label>
          )}
        </aside>

        {/* Right Folder Picker & Footer */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3 flex-wrap shrink-0">
            <h2
              className="text-[16.5px] font-bold text-white truncate max-w-[300px]"
              title={titleLabel}
            >
              {titleLabel}
            </h2>

            <div className="relative w-full sm:w-[215px]">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-[#9A9A9A] pointer-events-none"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Cloud drive"
                className="w-full h-[34px] pl-8 pr-3 rounded-[6px] bg-[#141414] border border-[#3A3A3A] text-[12.5px] text-white placeholder-[#7A7A7A] outline-none focus:border-white"
              />
            </div>
          </div>

          {/* Sort Header */}
          <button
            type="button"
            onClick={() => setSortAsc((s) => !s)}
            className="mt-4 pb-2 border-b border-[#2D2D2D] flex items-center gap-1.5 text-[12px] font-medium text-[#A3A3A3] hover:text-white w-full text-left shrink-0"
          >
            {sortAsc ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
            <span>Name</span>
          </button>

          {/* Folder Tree List */}
          <div className="flex-1 overflow-y-auto min-h-0">
            {filteredFlatFolders ? (
              filteredFlatFolders.length === 0 ? (
                <div className="py-10 text-center text-[13px] text-[#8E8E8E]">
                  No folders matching &ldquo;{searchQuery}&rdquo;
                </div>
              ) : (
                filteredFlatFolders.map((folder) => {
                  const isSelected = selectedFolderId === folder.id;
                  return (
                    <div
                      key={folder.id}
                      onClick={() => setSelectedFolderId(folder.id)}
                      className={`h-[40px] px-3 flex items-center gap-2.5 border-b border-[#272727] cursor-pointer ${
                        isSelected ? 'bg-[#2C2C2C] text-white' : 'hover:bg-[#242424] text-[#E5E5E5]'
                      }`}
                    >
                      <FolderGraphic size={18} />
                      <span className="text-[13.5px] font-medium truncate">{folder.name}</span>
                    </div>
                  );
                })
              )
            ) : navSection === 'frequent' ? (
              frequentFolders.length === 0 ? (
                <div className="py-10 text-center text-[13px] text-[#8E8E8E]">
                  No recently accessed folders
                </div>
              ) : (
                frequentFolders.map((folder) => {
                  const isSelected = selectedFolderId === folder.id;
                  return (
                    <div
                      key={folder.id}
                      onClick={() => setSelectedFolderId(folder.id)}
                      className={`h-[40px] px-3 flex items-center gap-2.5 border-b border-[#272727] cursor-pointer ${
                        isSelected ? 'bg-[#2C2C2C] text-white' : 'hover:bg-[#242424] text-[#E5E5E5]'
                      }`}
                    >
                      <FolderGraphic size={18} />
                      <span className="text-[13.5px] font-medium truncate">{folder.name}</span>
                    </div>
                  );
                })
              )
            ) : (childrenMap.get(null) || []).length === 0 ? (
              <div className="py-10 text-center text-[13px] text-[#8E8E8E]">
                No folders yet. Files will upload directly to Cloud drive.
              </div>
            ) : (
              renderTreeRows(null, 0)
            )}
          </div>

          {/* Inline Create Folder Box when toggled */}
          {creatingFolder && (
            <div className="mt-3 p-3 rounded-[6px] bg-[#161616] border border-[#343434] space-y-2 shrink-0">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  autoFocus
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCreateFolderSubmit();
                    if (e.key === 'Escape') setCreatingFolder(false);
                  }}
                  placeholder="New folder name"
                  className="flex-1 h-[32px] px-2.5 rounded bg-[#222222] border border-[#3E3E3E] text-[13px] text-white outline-none focus:border-white"
                />
                <button
                  type="button"
                  disabled={createBusy}
                  onClick={() => void handleCreateFolderSubmit()}
                  className="h-[32px] px-3 rounded bg-white hover:bg-[#E5E5E5] text-[#141414] text-[12.5px] font-semibold disabled:opacity-50"
                >
                  {createBusy ? 'Creating...' : 'Create'}
                </button>
                <button
                  type="button"
                  onClick={() => setCreatingFolder(false)}
                  className="h-[32px] px-2.5 rounded bg-[#2A2A2A] hover:bg-[#353535] text-[#D4D4D4] text-[12.5px]"
                >
                  Cancel
                </button>
              </div>
              {createError && <p className="text-[11.5px] text-[#FCA5A5]">{createError}</p>}
            </div>
          )}

          {/* Destination Readout Card matching screenshot */}
          <div className="mt-3 bg-[#282828] rounded-[6px] px-4 py-3 shrink-0">
            <p className="text-[12px] font-bold text-white">Destination:</p>
            <p className="text-[13px] text-[#E5E5E5] mt-0.5 truncate" title={destinationPath}>
              {destinationPath}
            </p>
          </div>

          {/* Footer Buttons */}
          <div className="mt-4 flex items-center justify-between gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                setCreatingFolder((v) => !v);
                setCreateError(null);
              }}
              className="text-[13px] font-medium text-[#E5E5E5] underline hover:text-white"
            >
              Create folder
            </button>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="h-[38px] px-5 rounded-[6px] bg-[#2C2C2C] hover:bg-[#383838] text-white text-[13.5px] font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (mode === 'select-folder' && onSelectFolder) {
                    onSelectFolder(selectedFolderId);
                  } else {
                    onConfirmUpload(files, selectedFolderId);
                  }
                  onClose();
                }}
                className="h-[38px] px-6 rounded-[6px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13.5px] font-semibold"
              >
                {confirmLabel || (mode === 'select-folder' ? 'Select folder' : 'Upload')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
