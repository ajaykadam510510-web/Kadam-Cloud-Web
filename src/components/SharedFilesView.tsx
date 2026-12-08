import { useMemo, useState } from 'react';
import { Check, Copy, ExternalLink, Globe, Lock, Trash2 } from 'lucide-react';
import { CloudFile, CloudFolder, SharedLink } from '../types/cloud';
import { formatDateTime } from '../lib/format';
import { getDisplayFileName, getDisplayFolderName } from '../lib/trashUtils';
import { FileTypeIcon, FolderGraphic } from './FileIcon';

interface SharedFilesViewProps {
  shares: SharedLink[];
  files: CloudFile[];
  folders: CloudFolder[];
  searchQuery: string;
  onTogglePublic: (share: SharedLink) => Promise<void>;
  onRevokeShare: (id: string) => Promise<void>;
}

export function SharedFilesView({
  shares,
  files,
  folders,
  searchQuery,
  onTogglePublic,
  onRevokeShare,
}: SharedFilesViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const fileMap = useMemo(() => new Map(files.map((f) => [f.id, f])), [files]);
  const folderMap = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);

  const enriched = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return shares
      .map((s) => {
        const file = s.fileId ? fileMap.get(s.fileId) : undefined;
        const folder = s.folderId ? folderMap.get(s.folderId) : undefined;
        return {
          share: s,
          name: folder
            ? getDisplayFolderName(folder)
            : file
              ? getDisplayFileName(file)
              : 'Removed item',
          isFolder: Boolean(s.folderId),
          category: file?.category || 'other',
          variant: folder?.iconVariant || 'folder',
        };
      })
      .filter((item) => (!q ? true : item.name.toLowerCase().includes(q)));
  }, [shares, fileMap, folderMap, searchQuery]);

  const copyShareUrl = async (share: SharedLink) => {
    const url = `${window.location.origin}/?share=${encodeURIComponent(share.token)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(share.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 px-4 md:px-6 pt-2 pb-6">
      <div className="flex items-center justify-between mb-4 pt-1">
        <h1 className="text-[15px] font-bold text-white">Shared files</h1>
        <span className="text-[12.5px] text-[#8E8E8E] tabular-nums">
          {enriched.length} links
        </span>
      </div>

      <div className="flex-1 overflow-y-auto">
        {enriched.length === 0 ? (
          <div className="py-16 px-4 text-center border border-dashed border-[#2B2B2B] rounded-[6px]">
            <p className="text-[15px] font-semibold text-white mb-1">No shared links yet</p>
            <p className="text-[13px] text-[#8E8E8E] max-w-md mx-auto">
              Use the menu on any file or folder in Cloud drive and select Share link to create a
              secure public link.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left min-w-[680px]">
              <thead>
                <tr className="h-[40px] border-b border-[#262626] text-[12px] font-medium text-[#A3A3A3]">
                  <th className="py-2 pr-4">Shared item</th>
                  <th className="w-32 py-2 pr-4">Access</th>
                  <th className="w-24 py-2 pr-4">Views</th>
                  <th className="w-40 py-2 pr-4">Created</th>
                  <th className="w-40 text-right py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {enriched.map(({ share, name, isFolder, category, variant }) => {
                  const shareUrl = `${window.location.origin}/?share=${encodeURIComponent(share.token)}`;
                  return (
                    <tr
                      key={share.id}
                      className="h-[46px] border-b border-[#1E1E1E] hover:bg-[#1C1C1C] transition-colors"
                    >
                      <td className="pr-4 max-w-[280px]">
                        <div className="flex items-center gap-3">
                          {isFolder ? (
                            <FolderGraphic variant={variant} size={19} />
                          ) : (
                            <FileTypeIcon category={category} name={name} size={18} />
                          )}
                          <span className="text-[13.5px] text-[#F2F2F2] truncate">{name}</span>
                        </div>
                      </td>
                      <td className="pr-4">
                        <button
                          type="button"
                          onClick={() => onTogglePublic(share)}
                          className="inline-flex items-center gap-1.5 text-[12.5px] text-[#D4D4D4] hover:text-white"
                        >
                          {share.isPublic ? (
                            <>
                              <Globe size={14} className="text-[#22C55E]" />
                              <span>Public link</span>
                            </>
                          ) : (
                            <>
                              <Lock size={14} className="text-[#9A9A9A]" />
                              <span>Paused</span>
                            </>
                          )}
                        </button>
                      </td>
                      <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums">
                        {share.viewCount}
                      </td>
                      <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums">
                        {formatDateTime(share.createdAt)}
                      </td>
                      <td className="text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => copyShareUrl(share)}
                            className="h-[28px] px-2.5 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-[12px] text-white inline-flex items-center gap-1.5"
                          >
                            {copiedId === share.id ? (
                              <>
                                <Check size={13} className="text-[#22C55E]" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy size={13} />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                          <a
                            href={shareUrl}
                            title="Open shared view"
                            className="p-1.5 text-[#A3A3A3] hover:text-white rounded hover:bg-[#2A2A2A]"
                          >
                            <ExternalLink size={14} />
                          </a>
                          <button
                            type="button"
                            onClick={() => onRevokeShare(share.id)}
                            title="Revoke link"
                            aria-label="Revoke share link"
                            className="p-1.5 text-[#8E8E8E] hover:text-[#F87171] rounded hover:bg-[#2A2A2A]"
                          >
                            <Trash2 size={14} />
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
    </div>
  );
}
