import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronsDown,
  ChevronsUp,
  Copy,
  ExternalLink,
  FolderInput,
  FolderOutput,
  FolderPlus,
  FolderUp,
  Globe,
  LayoutGrid,
  Link2,
  List,
  Lock,
  Minus,
  MoreHorizontal,
  Plus,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { CloudFile, CloudFolder, SharedLink } from '../types/cloud';
import { formatBytes, formatDateTime } from '../lib/format';
import { getDisplayFileName, getDisplayFolderName } from '../lib/trashUtils';
import { FileTypeIcon, FolderGraphic } from './FileIcon';
import { SharePickerModal } from './Modals';
import { MobileBottomSheet, MobileRadioCircle } from './MobileBottomSheet';
import { useResolvedImageUrl } from '../lib/heicPreview';
import { copyTextToClipboard } from '../lib/clipboard';
import { cloudClient } from '../lib/cloudClient';
import { getPublicShareUrl, isPrivatePreviewOrigin } from '../lib/shareUrl';

type SharedTab = 'incoming' | 'outgoing' | 'links' | 'requests';
type LinkTypeFilter = 'all' | 'folder' | 'image' | 'video' | 'audio' | 'document' | 'pdf' | 'other';
type DateFilter = 'all' | 'today' | '7d' | '30d' | 'year' | 'older';

interface SharedFilesViewProps {
  shares: SharedLink[];
  files: CloudFile[];
  folders: CloudFolder[];
  searchQuery: string;
  publicAppUrl?: string | null;
  onTogglePublic: (share: SharedLink) => Promise<void>;
  onRevokeShare: (id: string) => Promise<void>;
  onRotateShare?: (share: SharedLink) => Promise<string | void>;
  onShareFolder?: (folder: CloudFolder) => Promise<void>;
  onShareFile?: (file: CloudFile) => Promise<void>;
  onOpenShare?: (token: string) => void;
}

function SharedThumbnail({
  file,
  isFolder,
  variant,
  category,
  name,
}: {
  file?: CloudFile;
  isFolder: boolean;
  variant: 'folder' | 'camera';
  category: CloudFile['category'];
  name: string;
}) {
  const { targetRef, url, imgFailed, onImgError } = useResolvedImageUrl(file, {
    enabled: Boolean(!isFolder && file && file.category === 'image'),
    variant: 'thumb',
    lazy: true,
  });

  if (isFolder) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-[#181818]">
        <FolderGraphic variant={variant} size={52} />
      </div>
    );
  }

  if (url && !imgFailed) {
    return (
      <div ref={targetRef} className="w-full h-full">
        <img
          src={url}
          alt={name}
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
      <FileTypeIcon category={category} name={name} size={42} />
    </div>
  );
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

export function SharedFilesView({
  shares,
  files,
  folders,
  searchQuery,
  publicAppUrl,
  onTogglePublic,
  onRevokeShare,
  onRotateShare,
  onShareFolder,
  onShareFile,
  onOpenShare,
}: SharedFilesViewProps) {
  const [activeTab, setActiveTab] = useState<SharedTab>('links');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [linksViewMode, setLinksViewMode] = useState<'grid' | 'list'>('grid');
  const [typeFilter, setTypeFilter] = useState<LinkTypeFilter>('all');
  const [modifiedFilter, setModifiedFilter] = useState<DateFilter>('all');
  const [addedFilter, setAddedFilter] = useState<DateFilter>('all');
  const [openMenu, setOpenMenu] = useState<'type' | 'modified' | 'added' | null>(null);
  const [sortAsc, setSortAsc] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [headerCollapsed, setHeaderCollapsed] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [mobileViewSortOpen, setMobileViewSortOpen] = useState(false);
  const [pendingMobileSortAsc, setPendingMobileSortAsc] = useState(true);
  const [mobileShareTarget, setMobileShareTarget] = useState<(typeof enriched)[number] | null>(null);
  const [unrecoverableSharePrompt, setUnrecoverableSharePrompt] = useState<SharedLink | null>(null);
  const [rotatingPromptId, setRotatingPromptId] = useState<string | null>(null);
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

  const fileMap = useMemo(() => new Map(files.map((f) => [f.id, f])), [files]);
  const folderMap = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);

  const enriched = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return shares
      .map((s) => {
        const file = s.fileId ? fileMap.get(s.fileId) : undefined;
        const folder = s.folderId ? folderMap.get(s.folderId) : undefined;
        const isFolder = Boolean(s.folderId);
        const category = file?.category || 'other';
        return {
          share: s,
          file,
          folder,
          name: folder
            ? getDisplayFolderName(folder)
            : file
              ? getDisplayFileName(file)
              : s.itemName || 'Removed item',
          isFolder,
          category,
          variant: folder?.iconVariant || 'folder',
          updatedAt: folder?.updatedAt || file?.updatedAt || s.createdAt,
        };
      })
      .filter((item) => (!q ? true : item.name.toLowerCase().includes(q)))
      .filter((item) => {
        if (typeFilter === 'all') return true;
        if (typeFilter === 'folder') return item.isFolder;
        if (item.isFolder) return false;
        return item.category === typeFilter;
      })
      .filter((item) => matchesDateFilter(item.updatedAt, modifiedFilter))
      .filter((item) => matchesDateFilter(item.share.createdAt, addedFilter))
      .sort((a, b) =>
        sortAsc ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name)
      );
  }, [shares, fileMap, folderMap, searchQuery, typeFilter, modifiedFilter, addedFilter, sortAsc]);

  const allSelected =
    enriched.length > 0 && enriched.every((item) => selectedIds.has(item.share.id));
  const someSelected = selectedIds.size > 0 && !allSelected;

  const resolveShareToken = async (share: SharedLink): Promise<SharedLink | null> => {
    if (share.token) return share;
    const recovered = await cloudClient.resolveExistingShareToken(share.id, share.userId);
    if (!recovered) return null;
    return { ...share, token: recovered };
  };

  const openShareItem = async (share: SharedLink) => {
    const resolved = await resolveShareToken(share);
    if (!resolved || !resolved.token) {
      setUnrecoverableSharePrompt(share);
      return;
    }
    onOpenShare?.(resolved.token);
  };

  const copyShareUrl = async (share: SharedLink, file?: CloudFile) => {
    const resolved = await resolveShareToken(share);
    let effectiveShare = resolved || share;
    const currentIsPrivate =
      !effectiveShare.signedUrl ||
      isPrivatePreviewOrigin(effectiveShare.signedUrl.replace(/^https?:\/\//i, '').split('/')[0]);
    if (file && isPrivatePreviewOrigin() && currentIsPrivate) {
      const freshSigned = await cloudClient.getFileShareSignedUrl(file.storagePath);
      if (freshSigned) {
        effectiveShare = { ...effectiveShare, signedUrl: freshSigned };
      }
    }
    const { url } = getPublicShareUrl(effectiveShare, publicAppUrl);
    if (!url) {
      setUnrecoverableSharePrompt(share);
      return;
    }
    const ok = await copyTextToClipboard(url);
    if (ok) {
      setCopiedId(share.id);
      setTimeout(() => setCopiedId((prev) => (prev === share.id ? null : prev)), 2200);
    }
  };

  const mobileTab: 'incoming' | 'outgoing' | 'links' =
    activeTab === 'incoming' || activeTab === 'outgoing' ? activeTab : 'links';

  return (
    <div className="flex-1 flex flex-col min-h-0 px-4 md:px-6 pt-1 pb-6">
      {/* Mobile Native Shared Items (< md) matching screenshots eee0e299, bc6bd4da, e64d82dd */}
      <div className="md:hidden -mx-4 flex-1 flex flex-col min-h-0">
        <div className="px-4 pt-0.5 pb-3 shrink-0">
          <div className="flex items-center justify-end gap-1 min-h-[36px]">
            {onShareFile && onShareFolder && (
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                aria-label="Create new share link"
                className="w-11 h-11 rounded-full flex items-center justify-center text-white active:bg-[#242424]"
              >
                <Plus size={22} strokeWidth={2} />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setPendingMobileSortAsc(sortAsc);
                setMobileViewSortOpen(true);
              }}
              aria-label="Sort shared items"
              className="w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-white active:bg-[#242424]"
            >
              <SlidersHorizontal size={20} strokeWidth={1.9} />
            </button>
          </div>

          <h1 className="text-[22px] font-bold text-white tracking-tight mb-4">Shared items</h1>

          {/* 3-Tab Segmented Pill Container */}
          <div className="p-1 rounded-[10px] bg-[#222222] grid grid-cols-3 gap-1">
            {(
              [
                ['incoming', 'Incoming'],
                ['outgoing', 'Outgoing'],
                ['links', 'Links'],
              ] as const
            ).map(([tabId, label]) => {
              const active = mobileTab === tabId;
              return (
                <button
                  key={tabId}
                  type="button"
                  onClick={() => setActiveTab(tabId)}
                  className={`h-[40px] rounded-[8px] text-[14.5px] transition-colors ${
                    active
                      ? 'bg-white text-[#141414] font-semibold shadow-sm'
                      : 'text-[#D4D4D4] font-medium active:text-white'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto pb-6">
          {mobileTab === 'incoming' && (
            <div className="px-6 py-16 flex flex-col items-center justify-center text-center">
              <div className="w-20 h-20 rounded-2xl bg-[#1E1E1E] border border-[#2F2F2F] flex items-center justify-center mb-5 text-[#EF4444]">
                <FolderInput size={40} strokeWidth={1.7} />
              </div>
              <p className="text-[18px] font-bold text-white">No incoming shared items</p>
              <p className="text-[14px] text-[#9A9A9A] mt-2 max-w-[270px] leading-relaxed">
                Your contacts are not sharing any items with you at the moment.
              </p>
            </div>
          )}

          {mobileTab === 'outgoing' && (
            <div className="px-6 py-16 flex flex-col items-center justify-center text-center">
              <div className="w-20 h-20 rounded-2xl bg-[#1E1E1E] border border-[#2F2F2F] flex items-center justify-center mb-5 text-[#EF4444]">
                <FolderOutput size={40} strokeWidth={1.7} />
              </div>
              <p className="text-[18px] font-bold text-white">No outgoing shared items</p>
              <p className="text-[14px] text-[#9A9A9A] mt-2 max-w-[270px] leading-relaxed">
                Share folders or create public links under the Links tab.
              </p>
            </div>
          )}

          {mobileTab === 'links' && (
            <div className="px-4">
              {enriched.length === 0 ? (
                <div className="mt-2 py-12 px-5 text-center border border-dashed border-[#2B2B2B] rounded-[10px]">
                  <p className="text-[16px] font-semibold text-white mb-1">No shared links yet</p>
                  <p className="text-[13px] text-[#8E8E8E] mb-4">
                    Create a public link for any file or folder in your Kadam Cloud drive.
                  </p>
                  {onShareFile && onShareFolder && (
                    <button
                      type="button"
                      onClick={() => setPickerOpen(true)}
                      className="w-full h-[44px] rounded-[8px] bg-white active:bg-[#E5E5E5] text-[#141414] font-semibold text-[14px]"
                    >
                      Create new link
                    </button>
                  )}
                </div>
              ) : (
                enriched.map((item) => {
                  const { share, file, name, isFolder, category, variant } = item;
                  const metaLine = isFolder
                    ? formatDateTime(share.createdAt)
                    : `${formatBytes(file?.sizeBytes || 0)}, ${formatDateTime(share.createdAt)}`;
                  return (
                    <div
                      key={share.id}
                      className="min-h-[64px] py-2 flex items-center gap-3.5 active:bg-[#1D1D1D] rounded-[8px] -mx-2 px-2"
                    >
                      <button
                        type="button"
                        onClick={() => setMobileShareTarget(item)}
                        className="flex-1 min-w-0 flex items-center gap-3.5 text-left"
                      >
                        <div className="w-8 h-8 flex items-center justify-center shrink-0">
                          {isFolder ? (
                            <FolderGraphic variant={variant} size={28} />
                          ) : (
                            <FileTypeIcon category={category} name={name} size={25} />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-[15.5px] font-semibold text-white truncate leading-snug">
                            {name}
                          </p>
                          <p className="text-[13px] text-[#9A9A9A] mt-0.5 flex items-center gap-1.5 truncate tabular-nums">
                            <span>{metaLine}</span>
                            <Link2 size={13} className="text-[#9A9A9A] shrink-0" />
                            {!share.isPublic && (
                              <Lock size={12} className="text-[#9A9A9A] shrink-0" />
                            )}
                          </p>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setMobileShareTarget(item)}
                        aria-label={`Actions for ${name}`}
                        className="w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-[#E5E5E5] active:bg-[#2A2A2A] shrink-0"
                      >
                        <MoreHorizontal size={20} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Mobile Sort Bottom Sheet */}
        <MobileBottomSheet
          open={mobileViewSortOpen}
          onClose={() => setMobileViewSortOpen(false)}
          title="Sort links"
        >
          <div className="pb-2">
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
                setSortAsc(pendingMobileSortAsc);
                setMobileViewSortOpen(false);
              }}
              className="w-full h-[46px] rounded-[8px] bg-white active:bg-[#E5E5E5] text-[#141414] font-semibold text-[15.5px]"
            >
              Apply
            </button>
          </div>
        </MobileBottomSheet>

        {/* Mobile Share Link Action Sheet */}
        <MobileBottomSheet
          open={mobileShareTarget !== null}
          onClose={() => setMobileShareTarget(null)}
          title={mobileShareTarget?.name}
        >
          {mobileShareTarget && (
            <div className="space-y-0.5 pb-2">
              <button
                type="button"
                onClick={async () => {
                  const s = mobileShareTarget.share;
                  const f = mobileShareTarget.file;
                  setMobileShareTarget(null);
                  await copyShareUrl(s, f);
                }}
                className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
              >
                <Copy size={20} className="text-[#D4D4D4]" />
                <span>{copiedId === mobileShareTarget.share.id ? 'Copied link' : 'Copy link'}</span>
              </button>
              <a
                href={getPublicShareUrl(mobileShareTarget.share, publicAppUrl).url || undefined}
                onClick={(e) => {
                  const target = mobileShareTarget.share;
                  setMobileShareTarget(null);
                  if (onOpenShare || !getPublicShareUrl(target, publicAppUrl).url) {
                    e.preventDefault();
                    void openShareItem(target);
                  }
                }}
                className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
              >
                <ExternalLink size={20} className="text-[#D4D4D4]" />
                <span>Open shared link</span>
              </a>
              <button
                type="button"
                onClick={async () => {
                  const s = mobileShareTarget.share;
                  setMobileShareTarget(null);
                  await onTogglePublic(s);
                }}
                className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-white active:bg-[#292929] rounded-[8px] px-2 -mx-2"
              >
                {mobileShareTarget.share.isPublic ? (
                  <>
                    <Lock size={20} className="text-[#D4D4D4]" />
                    <span>Pause public link</span>
                  </>
                ) : (
                  <>
                    <Globe size={20} className="text-[#22C55E]" />
                    <span>Enable public link</span>
                  </>
                )}
              </button>
              <div className="my-1.5 border-t border-[#2C2C2C]" />
              <button
                type="button"
                onClick={async () => {
                  const id = mobileShareTarget.share.id;
                  setMobileShareTarget(null);
                  await onRevokeShare(id);
                }}
                className="w-full min-h-[50px] flex items-center gap-4 text-[15.5px] text-[#F87171] active:bg-[#292929] rounded-[8px] px-2 -mx-2"
              >
                <Trash2 size={20} />
                <span>Revoke link</span>
              </button>
            </div>
          )}
        </MobileBottomSheet>
      </div>

      {/* Desktop View (>= md) — Untouched */}
      <div className="hidden md:flex flex-1 flex-col min-h-0">
      {/* 4 Underline Tabs matching screenshots 215041-215109 */}
      <div className="flex items-center gap-6 border-b border-[#242424] mb-4 overflow-x-auto shrink-0">
        {(
          [
            ['incoming', 'Incoming shares'],
            ['outgoing', 'Outgoing shares'],
            ['links', 'Links'],
            ['requests', 'File requests'],
          ] as const
        ).map(([tabId, label]) => {
          const active = activeTab === tabId;
          return (
            <button
              key={tabId}
              type="button"
              onClick={() => setActiveTab(tabId)}
              className={`py-2.5 text-[13.5px] font-semibold border-b-2 transition-colors whitespace-nowrap ${
                active
                  ? 'border-[#D91B23] text-white'
                  : 'border-transparent text-[#A3A3A3] hover:text-white'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* INCOMING SHARES TAB */}
      {activeTab === 'incoming' && (
        <div className="flex-1 flex flex-col items-center justify-center py-16 px-4 text-center">
          <div className="w-24 h-20 rounded-2xl bg-[#D4D4D4]/10 border border-[#323232] flex items-center justify-center mb-5 text-[#CFCFCF]">
            <FolderInput size={44} strokeWidth={1.6} />
          </div>
          <p className="text-[19px] font-bold text-white">No incoming shares</p>
          <p className="text-[13px] text-[#8E8E8E] mt-1.5 max-w-md">
            Folders shared with you by other users will appear here.
          </p>
        </div>
      )}

      {/* OUTGOING SHARES TAB */}
      {activeTab === 'outgoing' && (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="flex items-center justify-between mb-4">
            {onShareFolder ? (
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors"
              >
                <FolderPlus size={16} />
                <span>New shared folder</span>
              </button>
            ) : (
              <div />
            )}
          </div>
          <div className="flex-1 flex flex-col items-center justify-center py-16 px-4 text-center">
            <div className="w-24 h-20 rounded-2xl bg-[#D4D4D4]/10 border border-[#323232] flex items-center justify-center mb-5 text-[#CFCFCF]">
              <FolderOutput size={44} strokeWidth={1.6} />
            </div>
            <p className="text-[19px] font-bold text-white">No outgoing shares</p>
            <p className="text-[13px] text-[#8E8E8E] mt-1.5 max-w-md">
              Share folders or create public links under the Links tab.
            </p>
          </div>
        </div>
      )}

      {/* FILE REQUESTS TAB */}
      {activeTab === 'requests' && (
        <div className="flex-1 flex flex-col items-center justify-center py-16 px-4 text-center">
          <div className="w-24 h-24 rounded-2xl bg-[#1E1E1E] border border-[#323232] flex items-center justify-center mb-5 text-[#F5A623]">
            <FolderUp size={44} strokeWidth={1.6} />
          </div>
          <p className="text-[18px] font-bold text-white">No file requests</p>
          <p className="text-[13px] text-[#8E8E8E] mt-2 max-w-md leading-relaxed mb-6">
            Share a folder link to collaborate or gather files cleanly inside your Kadam Cloud drive.
          </p>
          {onShareFolder && (
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="h-[38px] px-5 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px]"
            >
              Create link for folder
            </button>
          )}
        </div>
      )}

      {/* LINKS TAB (Matches screenshot 215100 + preserves existing Share table actions) */}
      {activeTab === 'links' && (
        <div className="flex-1 flex flex-col min-h-0">
          {!headerCollapsed && onShareFile && onShareFolder && (
            <div className="mb-4">
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors"
              >
                <Plus size={16} strokeWidth={2.2} />
                <span>Create new link</span>
              </button>
            </div>
          )}

          {/* Filters + Right Controls */}
          <div className="flex items-center justify-between gap-3 mb-3 flex-wrap" ref={menuRef}>
            {selectedIds.size > 0 ? (
              <div className="flex items-center gap-2">
                <span className="h-[28px] px-3 rounded-full bg-[#7A1B22] text-white text-[12px] font-semibold inline-flex items-center gap-2">
                  <span>{selectedIds.size} selected</span>
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    for (const id of selectedIds) {
                      await onRevokeShare(id);
                    }
                    setSelectedIds(new Set());
                  }}
                  className="h-[28px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#D91B23] text-white text-[12px] font-medium inline-flex items-center gap-1.5"
                >
                  <Trash2 size={13} />
                  <span>Revoke selected</span>
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 flex-wrap">
                {/* Type Filter */}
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

                {/* Last modified Filter */}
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

                {/* Date added Filter */}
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

            <div className="flex items-center gap-1.5 ml-auto text-[#D4D4D4]">
              <span className="text-[12px] text-[#8E8E8E] tabular-nums mr-1">
                {enriched.length} {enriched.length === 1 ? 'link' : 'links'}
              </span>
              <button
                type="button"
                onClick={() => setLinksViewMode((v) => (v === 'grid' ? 'list' : 'grid'))}
                aria-label="Toggle layout view"
                className="p-1.5 rounded hover:bg-[#242424] hover:text-white"
              >
                {linksViewMode === 'grid' ? <List size={18} /> : <LayoutGrid size={18} />}
              </button>
              <button
                type="button"
                onClick={() => setHeaderCollapsed((v) => !v)}
                aria-label={headerCollapsed ? 'Expand toolbar' : 'Collapse toolbar'}
                className="p-1.5 rounded hover:bg-[#242424] hover:text-white"
              >
                {headerCollapsed ? <ChevronsDown size={18} /> : <ChevronsUp size={18} />}
              </button>
            </div>
          </div>

          {/* Sort Header Row */}
          {enriched.length > 0 && (
            <div className="flex items-center gap-3 pb-2 mb-3 border-b border-[#242424]">
              <button
                type="button"
                role="checkbox"
                aria-checked={allSelected ? true : someSelected ? 'mixed' : false}
                aria-label="Select all shared links"
                onClick={() =>
                  setSelectedIds(
                    allSelected ? new Set() : new Set(enriched.map((i) => i.share.id))
                  )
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
          )}

          <div className="flex-1 overflow-y-auto">
            {enriched.length === 0 ? (
              <div className="py-16 px-4 text-center border border-dashed border-[#2B2B2B] rounded-[6px]">
                <p className="text-[15px] font-semibold text-white mb-1">No shared links yet</p>
                <p className="text-[13px] text-[#8E8E8E] max-w-md mx-auto">
                  Use Create new link above or the menu on any file or folder in Cloud drive to
                  create a secure public link.
                </p>
              </div>
            ) : linksViewMode === 'grid' ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
                {enriched.map(({ share, file, name, isFolder, category, variant }) => {
                  const selected = selectedIds.has(share.id);
                  const shareUrl = getPublicShareUrl(share, publicAppUrl).url;
                  const isCopied = copiedId === share.id;
                  return (
                    <div
                      key={share.id}
                      className={`group rounded-[6px] overflow-hidden border transition-colors ${
                        selected
                          ? 'bg-[#211A1A] border-[#D91B23]'
                          : 'bg-[#1B1B1B] border-[#262626] hover:border-[#404040]'
                      }`}
                    >
                      <div className="relative aspect-[4/3] bg-[#161616] overflow-hidden">
                        <button
                          type="button"
                          onClick={() => void openShareItem(share)}
                          className="w-full h-full block text-left"
                          title={`Open ${name}`}
                        >
                          <SharedThumbnail
                            file={file}
                            isFolder={isFolder}
                            variant={variant}
                            category={category}
                            name={name}
                          />
                        </button>

                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={selected}
                          aria-label={`Select ${name}`}
                          onClick={() =>
                            setSelectedIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(share.id)) next.delete(share.id);
                              else next.add(share.id);
                              return next;
                            })
                          }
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

                        {/* Top-right copy-link pill matching screenshot 215100 */}
                        <button
                          type="button"
                          onClick={() => copyShareUrl(share, file)}
                          title={isCopied ? 'Copied!' : 'Copy link'}
                          aria-label="Copy share link"
                          className="absolute top-2 right-2 w-7 h-7 rounded-[4px] bg-[#141414]/85 hover:bg-black text-white flex items-center justify-center shadow"
                        >
                          {isCopied ? (
                            <Check size={14} className="text-[#22C55E]" />
                          ) : (
                            <Link2 size={14} />
                          )}
                        </button>
                      </div>

                      <div className="p-2.5">
                        <p className="text-[13px] font-medium text-white truncate" title={name}>
                          {name}
                        </p>
                        <div className="flex items-center justify-between mt-1.5 gap-1">
                          <button
                            type="button"
                            onClick={() => onTogglePublic(share)}
                            className="inline-flex items-center gap-1 text-[11.5px] text-[#9A9A9A] hover:text-white"
                          >
                            {share.isPublic ? (
                              <>
                                <Globe size={12} className="text-[#22C55E]" />
                                <span>Public · {share.viewCount}</span>
                              </>
                            ) : (
                              <>
                                <Lock size={12} />
                                <span>Paused</span>
                              </>
                            )}
                          </button>

                          <div className="flex items-center gap-1">
                            <a
                              href={shareUrl || undefined}
                              onClick={(e) => {
                                if (onOpenShare || !shareUrl) {
                                  e.preventDefault();
                                  void openShareItem(share);
                                }
                              }}
                              title="Open shared view"
                              className="p-1 text-[#8E8E8E] hover:text-white rounded hover:bg-[#2A2A2A]"
                            >
                              <ExternalLink size={13} />
                            </a>
                            <button
                              type="button"
                              onClick={() => onRevokeShare(share.id)}
                              title="Revoke link"
                              aria-label="Revoke link"
                              className="p-1 text-[#8E8E8E] hover:text-[#F87171] rounded hover:bg-[#2A2A2A]"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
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
                    {enriched.map(({ share, file, name, isFolder, category, variant }) => {
                      const shareUrl = getPublicShareUrl(share, publicAppUrl).url;
                      return (
                        <tr
                          key={share.id}
                          className="h-[46px] border-b border-[#1E1E1E] hover:bg-[#1C1C1C] transition-colors"
                        >
                          <td className="pr-4 max-w-[280px]">
                            <button
                              type="button"
                              onClick={() => void openShareItem(share)}
                              className="flex items-center gap-3 text-left max-w-full hover:underline"
                            >
                              {isFolder ? (
                                <FolderGraphic variant={variant} size={19} />
                              ) : (
                                <FileTypeIcon category={category} name={name} size={18} />
                              )}
                              <span className="text-[13.5px] text-[#F2F2F2] truncate">{name}</span>
                            </button>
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
                                onClick={() => copyShareUrl(share, file)}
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
                                href={shareUrl || undefined}
                                onClick={(e) => {
                                  if (onOpenShare || !shareUrl) {
                                    e.preventDefault();
                                    void openShareItem(share);
                                  }
                                }}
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
      )}
      </div>

      {onShareFolder && onShareFile && (
        <SharePickerModal
          open={pickerOpen}
          folders={folders}
          files={files}
          onClose={() => setPickerOpen(false)}
          onShareFolder={onShareFolder}
          onShareFile={onShareFile}
        />
      )}

      {unrecoverableSharePrompt && (
        <div
          className="fixed inset-0 z-[75] bg-black/75 flex items-center justify-center p-4"
          onClick={() => setUnrecoverableSharePrompt(null)}
        >
          <div
            className="w-full max-w-[420px] bg-[#1F1F1F] border border-[#2E2E2E] rounded-[12px] p-5 shadow-2xl space-y-3.5"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-[16px] font-bold text-white">Original link URL not cached</h3>
            <p className="text-[13px] text-[#C4C4C4] leading-relaxed">
              This share link is still active for people who already have the URL, so Kadam Cloud never changes it automatically. If you need a new copyable link, generate a replacement below (the previous URL will stop working).
            </p>
            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setUnrecoverableSharePrompt(null)}
                className="h-[36px] px-4 rounded-[6px] bg-[#2B2B2B] hover:bg-[#363636] text-white text-[13px] font-medium"
              >
                Keep existing link
              </button>
              {onRotateShare && (
                <button
                  type="button"
                  disabled={rotatingPromptId === unrecoverableSharePrompt.id}
                  onClick={async () => {
                    const target = unrecoverableSharePrompt;
                    setRotatingPromptId(target.id);
                    try {
                      const nextToken = await onRotateShare(target);
                      setUnrecoverableSharePrompt(null);
                      if (typeof nextToken === 'string' && nextToken) {
                        const { url } = getPublicShareUrl({ ...target, token: nextToken }, publicAppUrl);
                        if (url) {
                          const ok = await copyTextToClipboard(url);
                          if (ok) {
                            setCopiedId(target.id);
                            setTimeout(() => setCopiedId((prev) => (prev === target.id ? null : prev)), 2200);
                          }
                        }
                      }
                    } finally {
                      setRotatingPromptId(null);
                    }
                  }}
                  className="h-[36px] px-4 rounded-[6px] bg-[#F59E0B] hover:bg-[#D97706] disabled:opacity-50 text-[#141414] text-[13px] font-semibold"
                >
                  {rotatingPromptId === unrecoverableSharePrompt.id ? 'Generating...' : 'Generate new link'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {copiedId && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-[6px] bg-[#262626] border border-[#3B3B3B] text-white text-[13px] font-medium shadow-xl flex items-center gap-2 pointer-events-none">
          <Check size={14} className="text-[#22C55E]" />
          <span>Share link copied</span>
        </div>
      )}
    </div>
  );
}
