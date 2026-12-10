import {
  ArrowLeft,
  Cloud,
  Download,
  File as FileIcon,
  Folder,
  FolderHeart,
  Link2,
  ListMusic,
  Rocket,
  Shield,
  Sun,
  Trash2,
} from 'lucide-react';
import {
  Album,
  AppPage,
  CloudFile,
  CloudFolder,
  Playlist,
  SharedLink,
  UserProfile,
} from '../types/cloud';
import { formatBytes } from '../lib/format';
import {
  buildFolderMap,
  isFileEffectivelyTrashed,
  isFolderTrashed,
} from '../lib/trashUtils';
import { UserAvatar } from './UserAvatar';

interface HomeDashboardViewProps {
  profile: UserProfile;
  folders: CloudFolder[];
  files: CloudFile[];
  shares: SharedLink[];
  albums: Album[];
  playlists: Playlist[];
  usedBytes: number;
  onNavigate: (page: AppPage) => void;
  onOpenUpgrade: () => void;
}

function formatLongDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function CircularGauge({
  percent,
  label,
}: {
  percent: number | null;
  label: string;
}) {
  const size = 54;
  const strokeWidth = 4;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = percent === null ? 0 : Math.min(100, Math.max(0, percent));
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <div className="relative w-[54px] h-[54px] flex items-center justify-center shrink-0">
      <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="#2E2E2E"
          strokeWidth={strokeWidth}
        />
        {percent !== null && clamped > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="#E5E5E5"
            strokeWidth={strokeWidth}
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            strokeLinecap="round"
          />
        )}
      </svg>
      <span className="absolute text-[12px] font-medium text-white tabular-nums">{label}</span>
    </div>
  );
}

function exportAccountSummary({
  profile,
  usedBytes,
  binBytes,
  limitBytes,
  activeFilesCount,
  activeFoldersCount,
  trashedFilesCount,
  sharesCount,
  albumsCount,
  playlistsCount,
}: {
  profile: UserProfile;
  usedBytes: number;
  binBytes: number;
  limitBytes: number;
  activeFilesCount: number;
  activeFoldersCount: number;
  trashedFilesCount: number;
  sharesCount: number;
  albumsCount: number;
  playlistsCount: number;
}) {
  const summary = {
    account: {
      name: profile.fullName,
      email: profile.email,
      plan: profile.planName,
      memberSince: profile.createdAt,
    },
    storage: {
      usedBytes: usedBytes + binBytes,
      limitBytes,
      activeFiles: activeFilesCount,
      activeFolders: activeFoldersCount,
      recycleBinFiles: trashedFilesCount,
      sharedLinks: sharesCount,
      albums: albumsCount,
      playlists: playlistsCount,
    },
    exportedAt: new Date().toISOString(),
  };
  const blob = new Blob([JSON.stringify(summary, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `kadam-cloud-account-summary.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function DashboardProfileSidebar({
  profile,
  files,
  folders,
  shares,
  albums,
  playlists,
  usedBytes,
  onNavigate,
}: {
  profile: UserProfile;
  files: CloudFile[];
  folders: CloudFolder[];
  shares: SharedLink[];
  albums: Album[];
  playlists: Playlist[];
  usedBytes: number;
  onNavigate: (page: AppPage) => void;
}) {
  const folderMap = buildFolderMap(folders);
  const activeFolders = folders.filter((f) => !isFolderTrashed(f, folderMap));
  const activeFiles = files.filter((f) => !isFileEffectivelyTrashed(f, folderMap));
  const trashedFiles = files.filter((f) => isFileEffectivelyTrashed(f, folderMap));
  const limitBytes = profile.storageLimitBytes || 20 * 1024 * 1024 * 1024;
  const binBytes = trashedFiles.reduce((sum, f) => sum + f.sizeBytes, 0);

  const firstName = (profile.fullName || profile.email.split('@')[0] || 'User').split(/\s+/)[0];
  const initials = (profile.fullName || profile.email || 'K')
    .split(/\s+/)
    .map((s) => s[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const planBadgeLetter = (profile.planName || 'Free')[0].toUpperCase();

  const handleExportSummary = () => {
    exportAccountSummary({
      profile,
      usedBytes,
      binBytes,
      limitBytes,
      activeFilesCount: activeFiles.length,
      activeFoldersCount: activeFolders.length,
      trashedFilesCount: trashedFiles.length,
      sharesCount: shares.length,
      albumsCount: albums.length,
      playlistsCount: playlists.length,
    });
  };

  return (
    <aside className="hidden md:flex flex-col w-[244px] h-full bg-[#1E1E1E] border-r border-[#2A2A2A] shrink-0 relative">
      <div className="px-4 pt-4">
        <button
          type="button"
          onClick={() => onNavigate('drive')}
          className="inline-flex items-center gap-1.5 text-[12.5px] text-[#A3A3A3] hover:text-white transition-colors"
        >
          <ArrowLeft size={14} />
          <span>Back to Cloud drive</span>
        </button>
      </div>

      <div className="px-5 pt-6 pb-5 flex flex-col items-center text-center">
        <UserAvatar
          src={profile.avatarUrl}
          alt={profile.fullName || 'Avatar'}
          initials={initials}
          className="w-[82px] h-[82px] text-[26px] mb-3.5"
        />
        <p className="text-[16px] font-bold text-white truncate max-w-full">
          {profile.fullName || firstName}
        </p>
        <p className="text-[12.5px] text-[#9A9A9A] truncate max-w-full mt-0.5">{profile.email}</p>

        <div className="mt-3 flex flex-col items-center gap-1">
          <span className="relative w-6 h-6 rounded-[4px] bg-[#16A34A] text-white text-[12px] font-bold flex items-center justify-center">
            <Shield size={13} className="absolute opacity-20" />
            <span>{planBadgeLetter}</span>
          </span>
          <span className="text-[12.5px] text-[#D4D4D4]">{profile.planName || 'Free'}</span>
        </div>
      </div>

      <div className="border-t border-[#2E2E2E] mx-4" />

      <div className="px-5 py-4 flex items-center justify-between text-[12.5px] gap-2">
        <span className="text-[#9A9A9A]">Member since</span>
        <span className="text-[#E5E5E5] tabular-nums">{formatLongDate(profile.createdAt)}</span>
      </div>

      <div className="border-t border-[#2E2E2E] mx-4" />

      <div className="px-5 py-5">
        <button
          type="button"
          onClick={handleExportSummary}
          className="w-full flex items-center gap-3 text-[13.5px] text-[#E5E5E5] hover:text-white transition-colors text-left"
        >
          <Download size={16} className="text-[#F5A623] shrink-0" />
          <span>Export account summary</span>
        </button>
      </div>

      <div
        aria-hidden="true"
        className="hidden lg:flex items-center justify-center absolute -right-[5px] top-1/2 -translate-y-1/2 w-[9px] h-5 text-[#666666] pointer-events-none select-none text-[10px] tracking-tighter"
      >
        ||
      </div>
    </aside>
  );
}

export function HomeDashboardView({
  profile,
  folders,
  files,
  shares,
  albums,
  playlists,
  usedBytes,
  onNavigate,
  onOpenUpgrade,
}: HomeDashboardViewProps) {
  const folderMap = buildFolderMap(folders);
  const activeFolders = folders.filter((f) => !isFolderTrashed(f, folderMap));
  const activeFiles = files.filter((f) => !isFileEffectivelyTrashed(f, folderMap));
  const trashedFiles = files.filter((f) => isFileEffectivelyTrashed(f, folderMap));

  const limitBytes = profile.storageLimitBytes || 20 * 1024 * 1024 * 1024;
  const binBytes = trashedFiles.reduce((sum, f) => sum + f.sizeBytes, 0);
  const totalOccupiedBytes = usedBytes + binBytes;
  const availableBytes = Math.max(0, limitBytes - totalOccupiedBytes);

  const photosBytes = activeFiles
    .filter((f) => f.category === 'image')
    .reduce((sum, f) => sum + f.sizeBytes, 0);
  const videosBytes = activeFiles
    .filter((f) => f.category === 'video')
    .reduce((sum, f) => sum + f.sizeBytes, 0);
  const docsOtherBytes = Math.max(0, usedBytes - photosBytes - videosBytes);

  const usedPct = Math.round((totalOccupiedBytes / limitBytes) * 100);
  const drivePct = Math.round((docsOtherBytes / limitBytes) * 100);
  const photosPct = Math.round((photosBytes / limitBytes) * 100);
  const videosPct = Math.round((videosBytes / limitBytes) * 100);
  const binPct = Math.round((binBytes / limitBytes) * 100);
  const availPct = Math.max(0, 100 - drivePct - photosPct - videosPct - binPct);

  const fileMap = new Map(activeFiles.map((f) => [f.id, f]));
  const sharedBytes = shares.reduce((sum, s) => {
    if (!s.fileId) return sum;
    return sum + (fileMap.get(s.fileId)?.sizeBytes || 0);
  }, 0);

  const albumItemsCount = albums.reduce((sum, a) => sum + a.itemIds.length, 0);
  const playlistItemsCount = playlists.reduce((sum, p) => sum + p.itemIds.length, 0);

  const firstName = (profile.fullName || profile.email.split('@')[0] || 'User').split(/\s+/)[0];
  const initials = (profile.fullName || profile.email || 'K')
    .split(/\s+/)
    .map((s) => s[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 pb-24 md:pb-8 pt-3 md:pt-2">
      <div className="max-w-[780px] mx-auto space-y-4 sm:space-y-5">
        {/* Mobile Back Link */}
        <div className="md:hidden">
          <button
            type="button"
            onClick={() => onNavigate('drive')}
            className="inline-flex items-center gap-1.5 text-[13px] text-[#A3A3A3] hover:text-white"
          >
            <ArrowLeft size={14} />
            <span>Back to Cloud drive</span>
          </button>
        </div>

        {/* Mobile Account Header Card */}
        <section className="md:hidden bg-[#1B1B1B] border border-[#2C2C2C] rounded-[8px] p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <UserAvatar
              src={profile.avatarUrl}
              alt={profile.fullName || 'Avatar'}
              initials={initials}
              className="w-12 h-12 text-[16px] shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p className="text-[15px] font-bold text-white truncate">
                  {profile.fullName || firstName}
                </p>
                <span className="px-1.5 py-0.5 rounded-[4px] bg-[#16A34A]/20 text-[#4ADE80] text-[10.5px] font-semibold shrink-0">
                  {profile.planName || 'Free'}
                </span>
              </div>
              <p className="text-[12px] text-[#9A9A9A] truncate">{profile.email}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() =>
              exportAccountSummary({
                profile,
                usedBytes,
                binBytes,
                limitBytes,
                activeFilesCount: activeFiles.length,
                activeFoldersCount: activeFolders.length,
                trashedFilesCount: trashedFiles.length,
                sharesCount: shares.length,
                albumsCount: albums.length,
                playlistsCount: playlists.length,
              })
            }
            aria-label="Export account summary"
            title="Export account summary"
            className="h-9 px-3 rounded-[4px] bg-[#262626] hover:bg-[#323232] text-[#E5E5E5] text-[12px] font-medium inline-flex items-center gap-1.5 shrink-0"
          >
            <Download size={14} className="text-[#F5A623]" />
            <span>Export</span>
          </button>
        </section>

        {/* Greeting Header */}
        <div className="flex items-center gap-2.5">
          <Sun size={18} className="text-[#F5A623] shrink-0" />
          <h1 className="text-[18px] font-bold text-white">Hello {firstName}.</h1>
        </div>

        {/* Card 1: Storage + Activity Summary + Upgrade CTA */}
        <section className="bg-[#141414] border border-[#2C2C2C] rounded-[8px] px-4 sm:px-6 py-4 sm:py-5 flex items-center justify-between gap-4 sm:gap-6 flex-wrap">
          <div className="flex items-center gap-4">
            <CircularGauge percent={usedPct} label={`${usedPct}%`} />
            <div>
              <p className="text-[13.5px] font-semibold text-white">Storage</p>
              <p className="text-[13px] text-[#17C9A5] tabular-nums mt-0.5">
                {formatBytes(totalOccupiedBytes)} / {formatBytes(limitBytes)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <CircularGauge percent={null} label={String(activeFiles.length)} />
            <div>
              <p className="text-[13.5px] font-semibold text-white">Active items</p>
              <p className="text-[13px] text-[#17C9A5] tabular-nums mt-0.5">
                {activeFolders.length} folders · {shares.length} shares
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenUpgrade}
            className="w-full sm:w-auto h-[40px] px-6 rounded-[4px] bg-[#16C79A] hover:bg-[#13B38A] text-[#09221B] font-bold text-[13.5px] transition-colors whitespace-nowrap"
          >
            Upgrade account
          </button>
        </section>

        {/* Card 2: Used Storage Breakdown */}
        <section className="bg-[#141414] border border-[#2C2C2C] rounded-[8px] p-4 sm:p-6">
          <h2 className="text-[16px] font-semibold text-white mb-5">Used storage</h2>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 mb-5">
            <div>
              <div className="flex items-baseline gap-1">
                <span className="text-[28px] font-normal text-white leading-none tabular-nums">
                  {drivePct}
                </span>
                <span className="text-[12px] text-[#A3A3A3]">%</span>
                <span className="text-[11.5px] text-[#17C9A5] tabular-nums ml-1">
                  ({formatBytes(docsOtherBytes)})
                </span>
              </div>
              <div className="flex items-center gap-1.5 mt-2 text-[12px] text-[#B3B3B3]">
                <span className="w-2 h-2 rounded-full bg-[#3B82F6] shrink-0" />
                <span>Cloud drive</span>
              </div>
            </div>

            <div>
              <div className="flex items-baseline gap-1">
                <span className="text-[28px] font-normal text-white leading-none tabular-nums">
                  {photosPct}
                </span>
                <span className="text-[12px] text-[#A3A3A3]">%</span>
                <span className="text-[11.5px] text-[#17C9A5] tabular-nums ml-1">
                  ({formatBytes(photosBytes)})
                </span>
              </div>
              <div className="flex items-center gap-1.5 mt-2 text-[12px] text-[#B3B3B3]">
                <span className="w-2 h-2 rounded-full bg-[#22C55E] shrink-0" />
                <span>Photos</span>
              </div>
            </div>

            <div>
              <div className="flex items-baseline gap-1">
                <span className="text-[28px] font-normal text-white leading-none tabular-nums">
                  {videosPct}
                </span>
                <span className="text-[12px] text-[#A3A3A3]">%</span>
                <span className="text-[11.5px] text-[#17C9A5] tabular-nums ml-1">
                  ({formatBytes(videosBytes)})
                </span>
              </div>
              <div className="flex items-center gap-1.5 mt-2 text-[12px] text-[#B3B3B3]">
                <span className="w-2 h-2 rounded-full bg-[#F59E0B] shrink-0" />
                <span>Videos</span>
              </div>
            </div>

            <div>
              <div className="flex items-baseline gap-1">
                <span className="text-[28px] font-normal text-white leading-none tabular-nums">
                  {binPct}
                </span>
                <span className="text-[12px] text-[#A3A3A3]">%</span>
                <span className="text-[11.5px] text-[#17C9A5] tabular-nums ml-1">
                  ({formatBytes(binBytes)})
                </span>
              </div>
              <div className="flex items-center gap-1.5 mt-2 text-[12px] text-[#B3B3B3]">
                <span className="w-2 h-2 rounded-full bg-[#EF4444] shrink-0" />
                <span>Recycle bin</span>
              </div>
            </div>

            <div>
              <div className="flex items-baseline gap-1">
                <span className="text-[28px] font-normal text-white leading-none tabular-nums">
                  {availPct}
                </span>
                <span className="text-[12px] text-[#A3A3A3]">%</span>
                <span className="text-[11.5px] text-[#17C9A5] tabular-nums ml-1">
                  ({formatBytes(availableBytes)})
                </span>
              </div>
              <div className="flex items-center gap-1.5 mt-2 text-[12px] text-[#B3B3B3]">
                <span className="w-2 h-2 rounded-full bg-[#737373] shrink-0" />
                <span>Available</span>
              </div>
            </div>
          </div>

          <div className="w-full h-[5px] bg-[#2D2D2D] rounded-full overflow-hidden flex">
            <div
              className="bg-[#3B82F6] h-full"
              style={{ width: `${(docsOtherBytes / limitBytes) * 100}%` }}
            />
            <div
              className="bg-[#22C55E] h-full"
              style={{ width: `${(photosBytes / limitBytes) * 100}%` }}
            />
            <div
              className="bg-[#F59E0B] h-full"
              style={{ width: `${(videosBytes / limitBytes) * 100}%` }}
            />
            <div
              className="bg-[#EF4444] h-full"
              style={{ width: `${(binBytes / limitBytes) * 100}%` }}
            />
          </div>
        </section>

        {/* Card 3: Storage Quota & Plan Bonuses */}
        <section className="bg-[#141414] border border-[#2C2C2C] rounded-[8px] p-4 sm:p-6">
          <div className="flex items-center justify-between gap-4 mb-3 flex-wrap">
            <div className="flex items-center gap-2.5">
              <Rocket size={18} className="text-[#4A90E2] shrink-0" />
              <h2 className="text-[16px] font-semibold text-white">Storage quota</h2>
            </div>
            <button
              type="button"
              onClick={onOpenUpgrade}
              className="h-[34px] px-4 rounded-[4px] bg-[#8A8A8A] hover:bg-[#9E9E9E] text-[#141414] font-semibold text-[13px] transition-colors whitespace-nowrap"
            >
              Manage plans
            </button>
          </div>
          <p className="text-[13px] text-[#B3B3B3] mb-5">
            Expand your Kadam Cloud storage capacity or switch between Free, Pro, and Business tiers.
          </p>
          <div className="flex items-center gap-3">
            <span className="w-9 h-9 rounded-full bg-[#E11D48] flex items-center justify-center text-white shrink-0">
              <Cloud size={17} />
            </span>
            <div>
              <p className="text-[13px] font-semibold text-white">Storage quota</p>
              <p className="text-[13px] text-[#17C9A5] tabular-nums">{formatBytes(limitBytes)}</p>
            </div>
          </div>
        </section>

        {/* Card 4: Data Summary Table */}
        <section className="bg-[#141414] border border-[#2C2C2C] rounded-[8px] p-4 sm:p-6">
          <h2 className="text-[16px] font-semibold text-white mb-4">Data</h2>

          <div className="divide-y divide-[#222222]/80">
            <button
              type="button"
              onClick={() => onNavigate('drive')}
              className="w-full py-2.5 px-2 -mx-2 rounded hover:bg-[#1E1E1E] grid grid-cols-[1fr_auto_auto] gap-3 items-center text-left transition-colors"
            >
              <span className="flex items-center gap-3 text-[13.5px] text-[#E5E5E5]">
                <FileIcon size={16} className="text-[#A3A3A3] shrink-0" />
                <span>All files</span>
              </span>
              <span className="text-[13px] text-[#B3B3B3] tabular-nums">
                {activeFiles.length} files
              </span>
              <span className="text-[13px] text-[#B3B3B3] text-right tabular-nums">
                {formatBytes(usedBytes)}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('drive')}
              className="w-full py-2.5 px-2 -mx-2 rounded hover:bg-[#1E1E1E] grid grid-cols-[1fr_auto_auto] gap-3 items-center text-left transition-colors"
            >
              <span className="flex items-center gap-3 text-[13.5px] text-[#E5E5E5]">
                <Folder size={16} className="text-[#A3A3A3] shrink-0" />
                <span>All folders</span>
              </span>
              <span className="text-[13px] text-[#B3B3B3] tabular-nums">
                {activeFolders.length} folders
              </span>
              <span className="text-[13px] text-[#B3B3B3] text-right tabular-nums">
                {formatBytes(usedBytes)}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('bin')}
              className="w-full py-2.5 px-2 -mx-2 rounded hover:bg-[#1E1E1E] grid grid-cols-[1fr_auto_auto] gap-3 items-center text-left transition-colors"
            >
              <span className="flex items-center gap-3 text-[13.5px] text-[#E5E5E5]">
                <Trash2 size={16} className="text-[#A3A3A3] shrink-0" />
                <span>Recycle bin</span>
              </span>
              <span className="text-[13px] text-[#B3B3B3] tabular-nums">
                {trashedFiles.length} files
              </span>
              <span className="text-[13px] text-[#B3B3B3] text-right tabular-nums">
                {formatBytes(binBytes)}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('albums')}
              className="w-full py-2.5 px-2 -mx-2 rounded hover:bg-[#1E1E1E] grid grid-cols-[1fr_auto_auto] gap-3 items-center text-left transition-colors"
            >
              <span className="flex items-center gap-3 text-[13.5px] text-[#E5E5E5]">
                <FolderHeart size={16} className="text-[#A3A3A3] shrink-0" />
                <span>Albums</span>
              </span>
              <span className="text-[13px] text-[#B3B3B3] tabular-nums">
                {albums.length} albums
              </span>
              <span className="text-[13px] text-[#B3B3B3] text-right tabular-nums">
                {albumItemsCount} items
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('playlists')}
              className="w-full py-2.5 px-2 -mx-2 rounded hover:bg-[#1E1E1E] grid grid-cols-[1fr_auto_auto] gap-3 items-center text-left transition-colors"
            >
              <span className="flex items-center gap-3 text-[13.5px] text-[#E5E5E5]">
                <ListMusic size={16} className="text-[#A3A3A3] shrink-0" />
                <span>Playlists</span>
              </span>
              <span className="text-[13px] text-[#B3B3B3] tabular-nums">
                {playlists.length} playlists
              </span>
              <span className="text-[13px] text-[#B3B3B3] text-right tabular-nums">
                {playlistItemsCount} tracks
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('shared')}
              className="w-full py-2.5 px-2 -mx-2 rounded hover:bg-[#1E1E1E] grid grid-cols-[1fr_auto_auto] gap-3 items-center text-left transition-colors"
            >
              <span className="flex items-center gap-3 text-[13.5px] text-[#E5E5E5]">
                <Link2 size={16} className="text-[#A3A3A3] shrink-0" />
                <span>Links</span>
              </span>
              <span className="text-[13px] text-[#B3B3B3] tabular-nums">
                {shares.length} links
              </span>
              <span className="text-[13px] text-[#B3B3B3] text-right tabular-nums">
                {formatBytes(sharedBytes)}
              </span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
