import { useMemo, useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import { CloudFile, CloudFolder } from '../types/cloud';
import { formatBytes, formatCategoryLabel, formatDateTime } from '../lib/format';
import {
  getDisplayFileName,
  getDisplayFolderName,
  isDirectlyTrashedFolder,
  isFileTrashed,
} from '../lib/trashUtils';
import { FileTypeIcon, FolderGraphic } from './FileIcon';

interface RecycleBinViewProps {
  folders: CloudFolder[];
  files: CloudFile[];
  searchQuery: string;
  onRestoreFolder: (folder: CloudFolder) => Promise<void>;
  onRestoreFile: (file: CloudFile) => Promise<void>;
  onDeleteFolderPermanently: (folder: CloudFolder) => Promise<void>;
  onDeleteFilePermanently: (file: CloudFile) => Promise<void>;
  onEmptyBin: () => Promise<void>;
}

export function RecycleBinView({
  folders,
  files,
  searchQuery,
  onRestoreFolder,
  onRestoreFile,
  onDeleteFolderPermanently,
  onDeleteFilePermanently,
  onEmptyBin,
}: RecycleBinViewProps) {
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [busy, setBusy] = useState(false);

  const trashedFolders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return folders
      .filter((f) => isDirectlyTrashedFolder(f))
      .filter((f) => (!q ? true : getDisplayFolderName(f).toLowerCase().includes(q)));
  }, [folders, searchQuery]);

  const trashedFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return files
      .filter((f) => isFileTrashed(f))
      .filter((f) => (!q ? true : getDisplayFileName(f).toLowerCase().includes(q)));
  }, [files, searchQuery]);

  const totalItems = trashedFolders.length + trashedFiles.length;

  const handleEmpty = async () => {
    setBusy(true);
    try {
      await onEmptyBin();
      setConfirmEmpty(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 px-4 md:px-6 pt-2 pb-6">
      <div className="flex items-center justify-between gap-3 mb-5 flex-wrap">
        <div className="flex items-center gap-3">
          <h1 className="text-[15px] font-bold text-white">Recycle bin</h1>
          <span className="text-[12.5px] text-[#8E8E8E] tabular-nums">
            {totalItems} {totalItems === 1 ? 'item' : 'items'}
          </span>
        </div>

        {totalItems > 0 && (
          <button
            type="button"
            onClick={() => setConfirmEmpty(true)}
            className="h-[34px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#D91B23] text-white font-semibold text-[13px] inline-flex items-center gap-2 transition-colors whitespace-nowrap"
          >
            <Trash2 size={14} />
            <span>Empty Recycle bin</span>
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto">
        {totalItems === 0 ? (
          <div className="py-16 px-4 text-center border border-dashed border-[#2B2B2B] rounded-[6px]">
            <p className="text-[15px] font-semibold text-white mb-1">Recycle bin is empty</p>
            <p className="text-[13px] text-[#8E8E8E] max-w-md mx-auto">
              Deleted files and folders are held here so you can restore them or delete them
              permanently.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left min-w-[650px]">
              <thead>
                <tr className="h-[40px] border-b border-[#262626] text-[12px] font-medium text-[#A3A3A3]">
                  <th className="py-2 pr-4">Name</th>
                  <th className="w-40 py-2 pr-4">Deleted on</th>
                  <th className="w-24 py-2 pr-4">Type</th>
                  <th className="w-24 py-2 pr-4">Size</th>
                  <th className="w-44 text-right py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {trashedFolders.map((folder) => (
                  <tr
                    key={folder.id}
                    className="h-[44px] border-b border-[#1E1E1E] hover:bg-[#1C1C1C] transition-colors"
                  >
                    <td className="pr-4 max-w-[300px]">
                      <div className="flex items-center gap-3">
                        <FolderGraphic variant={folder.iconVariant} size={19} />
                        <span className="text-[13.5px] text-[#F2F2F2] truncate">
                          {getDisplayFolderName(folder)}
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
                ))}

                {trashedFiles.map((file) => {
                  const displayName = getDisplayFileName(file);
                  return (
                  <tr
                    key={file.id}
                    className="h-[44px] border-b border-[#1E1E1E] hover:bg-[#1C1C1C] transition-colors"
                  >
                    <td className="pr-4 max-w-[300px]">
                      <div className="flex items-center gap-3">
                        <FileTypeIcon category={file.category} name={displayName} size={18} />
                        <span className="text-[13.5px] text-[#F2F2F2] truncate">{displayName}</span>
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

      {confirmEmpty && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5">
            <h2 className="text-[15px] font-bold text-white mb-2">Empty Recycle bin?</h2>
            <p className="text-[13.5px] text-[#A3A3A3] mb-5">
              This will permanently delete all {totalItems} items from storage and cannot be undone.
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
