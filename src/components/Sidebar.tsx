import { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Clock,
  Cloud,
  Crown,
  FolderSymlink,
  Film,
  Globe,
  Heart,
  Home,
  Image as ImageIcon,
  MonitorSmartphone,
  Rocket,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { AppPage, CloudFolder, UserProfile } from '../types/cloud';
import { formatBytes } from '../lib/format';
import { getLanguageOption, trLabel, UiLabelKey } from '../lib/i18n';
import { FolderGraphic } from './FileIcon';
import { buildFolderMap, getDisplayFolderName, isFolderTrashed } from '../lib/trashUtils';

interface SidebarProps {
  activePage: AppPage;
  onNavigate: (page: AppPage) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  profile: UserProfile;
  usedBytes: number;
  onOpenUpgrade: () => void;
  onOpenLanguage?: () => void;
  hideDesktop?: boolean;
  folders?: CloudFolder[];
  currentFolderId?: string | null;
  onSelectFolder?: (folderId: string | null) => void;
}

function ObjectStorageIcon({ size = 18, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M12.6 3.6 19.6 10.6a2 2 0 0 1 0 2.8l-6.2 6.2a2 2 0 0 1-2.8 0l-7-7V5.6a2 2 0 0 1 2-2h7z" />
      <circle cx="8.5" cy="8.5" r="1" fill="currentColor" stroke="none" />
      <path d="M3 3l18 18" />
    </svg>
  );
}

interface NavItem {
  id: AppPage;
  label: string;
  icon: typeof Cloud | typeof ObjectStorageIcon | typeof Film;
  hasChevron?: boolean;
}

const PRIMARY_NAV: NavItem[] = [
  { id: 'drive', label: 'Cloud drive', icon: Cloud, hasChevron: true },
  { id: 'media', label: 'Media', icon: ImageIcon },
  { id: 'movie-search', label: 'Movie Search', icon: Film },
  { id: 'shared', label: 'Shared items', icon: FolderSymlink },
  { id: 'devices', label: 'Device centre', icon: MonitorSmartphone },
  { id: 'object-storage', label: 'Object storage', icon: ObjectStorageIcon },
];

const SECONDARY_NAV: NavItem[] = [
  { id: 'recents', label: 'Recents', icon: Clock },
  { id: 'favourites', label: 'Favourites', icon: Heart },
  { id: 'bin', label: 'Rubbish bin', icon: Trash2 },
];

const MEDIA_PAGES = new Set<AppPage>(['media', 'photos', 'videos', 'albums', 'playlists']);

export function Sidebar({
  activePage,
  onNavigate,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  profile,
  usedBytes,
  onOpenUpgrade,
  onOpenLanguage,
  hideDesktop = false,
  folders = [],
  currentFolderId = null,
  onSelectFolder,
}: SidebarProps) {
  const [driveTreeExpanded, setDriveTreeExpanded] = useState(false);
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(() => new Set());

  const selectedLang = profile.preferences?.language || 'en';
  const activeLangOption = getLanguageOption(selectedLang);

  const navLabelMap: Partial<Record<AppPage, UiLabelKey>> = {
    home: 'home',
    drive: 'drive',
    media: 'media',
    shared: 'shared',
    devices: 'devices',
    'object-storage': 'objectStorage',
    recents: 'recents',
    favourites: 'favourites',
    bin: 'bin',
    settings: 'settings',
  };
  const getNavLabel = (page: AppPage, fallback: string) => {
    const key = navLabelMap[page];
    return key ? trLabel(selectedLang, key) : fallback;
  };

  const limitBytes = profile.storageLimitBytes || 20 * 1024 * 1024 * 1024;
  const pct = Math.min(100, Math.max(0, (usedBytes / limitBytes) * 100));

  const folderMap = useMemo(() => buildFolderMap(folders), [folders]);

  const childrenByParent = useMemo(() => {
    const map = new Map<string, CloudFolder[]>();
    for (const folder of folders) {
      if (isFolderTrashed(folder, folderMap)) continue;
      const key = folder.parentId ?? '__root__';
      const bucket = map.get(key) || [];
      bucket.push(folder);
      map.set(key, bucket);
    }
    for (const [key, list] of map.entries()) {
      list.sort((a, b) =>
        getDisplayFolderName(a).localeCompare(getDisplayFolderName(b), undefined, {
          sensitivity: 'base',
        })
      );
      map.set(key, list);
    }
    return map;
  }, [folders, folderMap]);

  const rootFolders = childrenByParent.get('__root__') || [];

  useEffect(() => {
    if (activePage !== 'drive' || !currentFolderId) return;
    const ancestors: string[] = [];
    let cursor = folderMap.get(currentFolderId)?.parentId ?? null;
    const guard = new Set<string>();
    while (cursor && !guard.has(cursor)) {
      guard.add(cursor);
      ancestors.push(cursor);
      cursor = folderMap.get(cursor)?.parentId ?? null;
    }
    if (ancestors.length > 0) {
      setDriveTreeExpanded(true);
      setExpandedFolderIds((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const id of ancestors) {
          if (!next.has(id)) {
            next.add(id);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, [activePage, currentFolderId, folderMap]);

  const handleSelect = (page: AppPage) => {
    if (page === 'drive' && onSelectFolder) {
      onSelectFolder(null);
    } else {
      onNavigate(page);
    }
    onCloseMobile();
  };

  const toggleFolderNode = (folderId: string) => {
    setExpandedFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  };

  const renderFolderTree = (parentId: string, depth: number) => {
    const items = childrenByParent.get(parentId) || [];
    if (items.length === 0) return null;

    return items.map((folder) => {
      const displayName = getDisplayFolderName(folder);
      const childList = childrenByParent.get(folder.id) || [];
      const hasChildren = childList.length > 0;
      const isExpanded = expandedFolderIds.has(folder.id);
      const isSelected = activePage === 'drive' && currentFolderId === folder.id;
      const isCamera =
        folder.iconVariant === 'camera' || /\bcamera(\s+uploads?)?\b/i.test(displayName);

      const depthPaddingClass =
        depth === 0
          ? 'pl-5'
          : depth === 1
            ? 'pl-9'
            : depth === 2
              ? 'pl-13'
              : depth === 3
                ? 'pl-17'
                : depth === 4
                  ? 'pl-21'
                  : 'pl-25';

      return (
        <div key={folder.id}>
          <div
            className={`relative h-[34px] pr-3 flex items-center gap-1.5 text-[13px] transition-colors whitespace-nowrap ${depthPaddingClass} ${
              isSelected
                ? 'bg-[#2C2D2E] text-white font-medium'
                : 'text-[#DFDFDF] hover:bg-[#2A2B2C] hover:text-white'
            }`}
          >
            {isSelected && (
              <span
                aria-hidden="true"
                className="absolute left-0 top-0 bottom-0 w-[3px] bg-[#D91B23]"
              />
            )}

            {hasChildren ? (
              <button
                type="button"
                onClick={() => toggleFolderNode(folder.id)}
                aria-label={isExpanded ? `Collapse ${displayName}` : `Expand ${displayName}`}
                className="w-4 h-4 flex items-center justify-center text-[#A3A3A3] hover:text-white shrink-0"
              >
                {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
            ) : (
              <span className="w-4 shrink-0" aria-hidden="true" />
            )}

            <button
              type="button"
              onClick={() => {
                if (onSelectFolder) {
                  onSelectFolder(folder.id);
                } else {
                  onNavigate('drive');
                }
                onCloseMobile();
              }}
              className="flex items-center gap-2.5 flex-1 min-w-0 text-left py-1 whitespace-nowrap"
            >
              <FolderGraphic variant={isCamera ? 'camera' : 'folder'} size={17} />
              <span className="whitespace-nowrap">{displayName}</span>
            </button>
          </div>

          {hasChildren && isExpanded && renderFolderTree(folder.id, depth + 1)}
        </div>
      );
    });
  };

  const sidebarContent = (isMobile: boolean) => {
    const isCollapsedDesktop = !isMobile && collapsed;
    return (
      <aside
        data-kc-sidebar="true"
        className={`relative flex flex-col h-full bg-[#222324] border-r border-[#2E2E2E] select-none transition-all duration-200 ${
          isCollapsedDesktop ? 'w-[60px]' : 'w-[244px] lg:w-[260px] min-[1600px]:w-[443px]'
        }`}
      >
        {/* Brand Row */}
        {isCollapsedDesktop ? (
          <div className="pt-3.5 pb-2 flex flex-col items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => handleSelect('drive')}
              title="Kadam Cloud"
              className="flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D91B23] rounded-full"
            >
              <img src="https://raw.githubusercontent.com/ajaykadam510510-web/Kadam-Cloud/main/public/assets/aistudio/Glossy_White_Cloud-K_Logo_on_Crimson_Waves_3ed9ddec.png" alt="Kadam Cloud" className="w-7 h-7 rounded-[7px] object-cover shrink-0" />
            </button>
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="p-1.5 text-[#A3A3A3] hover:text-white rounded hover:bg-[#2A2A2A] transition-colors"
            >
              <ChevronsRight size={17} />
            </button>
          </div>
        ) : (
          <div className="h-[60px] px-4 flex items-center justify-between shrink-0">
            <button
              type="button"
              onClick={() => handleSelect('drive')}
              className="flex items-center gap-2.5 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D91B23] rounded"
            >
              <img src="https://raw.githubusercontent.com/ajaykadam510510-web/Kadam-Cloud/main/public/assets/aistudio/Glossy_White_Cloud-K_Logo_on_Crimson_Waves_3ed9ddec.png" alt="Kadam Cloud" className="w-7 h-7 rounded-[7px] object-cover shrink-0" />
              <span className="text-[16px] font-bold text-white tracking-tight whitespace-nowrap truncate">
                Kadam Cloud
              </span>
            </button>

            {isMobile ? (
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="Close navigation"
                className="p-1.5 text-[#A3A3A3] hover:text-white rounded hover:bg-[#2A2A2A] transition-colors"
              >
                <X size={18} />
              </button>
            ) : (
              <button
                type="button"
                onClick={onToggleCollapse}
                aria-label="Collapse sidebar"
                title="Collapse sidebar"
                className="p-1.5 text-[#A3A3A3] hover:text-white rounded hover:bg-[#2A2A2A] transition-colors shrink-0"
              >
                <ChevronsLeft size={17} />
              </button>
            )}
          </div>
        )}

        {/* Navigation Lists */}
        <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto overflow-x-auto py-1">
          <ul className="space-y-0.5 min-w-full w-max">
            {PRIMARY_NAV.map((item) => {
              const Icon = item.icon;
              const isDriveItem = item.id === 'drive';
              const active = isDriveItem
                ? activePage === 'drive' && !currentFolderId
                : item.id === 'media'
                  ? MEDIA_PAGES.has(activePage)
                  : activePage === item.id;
              return (
                <li key={item.id}>
                  <div
                    data-kc-nav-item="true"
                    data-kc-nav-active={active ? 'true' : undefined}
                    className={`relative w-full h-[42px] flex items-center text-[13.5px] transition-colors ${
                      isCollapsedDesktop ? 'justify-center px-0' : 'px-4'
                    } ${
                      active
                        ? 'bg-[#2C2D2E] text-white font-medium'
                        : 'text-[#DFDFDF] hover:bg-[#2A2B2C] hover:text-white font-normal'
                    }`}
                  >
                    {active && (
                      <span
                        data-kc-nav-indicator="true"
                        aria-hidden="true"
                        className="absolute left-0 top-0 bottom-0 w-[3px] bg-[#D91B23]"
                      />
                    )}
                    {item.hasChevron && !isCollapsedDesktop ? (
                      <button
                        type="button"
                        onClick={() => setDriveTreeExpanded((v) => !v)}
                        aria-label={
                          driveTreeExpanded
                            ? 'Collapse Cloud drive folders'
                            : 'Expand Cloud drive folders'
                        }
                        className="text-[#A3A3A3] hover:text-white -ml-2 mr-1 p-0.5 shrink-0"
                      >
                        {driveTreeExpanded ? (
                          <ChevronDown size={13} />
                        ) : (
                          <ChevronRight size={13} />
                        )}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => handleSelect(item.id)}
                      title={isCollapsedDesktop ? getNavLabel(item.id, item.label) : undefined}
                      className={`flex items-center gap-3 flex-1 min-w-0 h-full text-left ${
                        isCollapsedDesktop ? 'justify-center' : ''
                      }`}
                    >
                      <Icon
                        size={18}
                        className={`shrink-0 ${active ? 'text-white' : 'text-[#C8C8C8]'}`}
                      />
                      {!isCollapsedDesktop && (
                        <span className="truncate whitespace-nowrap">
                          {getNavLabel(item.id, item.label)}
                        </span>
                      )}
                    </button>
                  </div>

                  {isDriveItem && driveTreeExpanded && !isCollapsedDesktop && rootFolders.length > 0 && (
                    <div className="py-0.5">{renderFolderTree('__root__', 0)}</div>
                  )}
                </li>
              );
            })}
          </ul>

          <ul className="space-y-0.5 mt-5 pt-2 min-w-full w-max">
            {SECONDARY_NAV.map((item) => {
              const Icon = item.icon;
              const active = activePage === item.id;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    data-kc-nav-item="true"
                    data-kc-nav-active={active ? 'true' : undefined}
                    onClick={() => handleSelect(item.id)}
                    title={isCollapsedDesktop ? getNavLabel(item.id, item.label) : undefined}
                    className={`relative w-full h-[40px] flex items-center text-[13.5px] transition-colors ${
                      isCollapsedDesktop ? 'justify-center px-0' : 'px-4 gap-3'
                    } ${
                      active
                        ? 'bg-[#2B2B2B] text-white font-medium'
                        : 'text-[#DFDFDF] hover:bg-[#262626] hover:text-white font-normal'
                    }`}
                  >
                    {active && (
                      <span
                        data-kc-nav-indicator="true"
                        aria-hidden="true"
                        className="absolute left-0 top-0 bottom-0 w-[3px] bg-[#D91B23]"
                      />
                    )}
                    <Icon
                      size={18}
                      className={`shrink-0 ${active ? 'text-white' : 'text-[#C8C8C8]'}`}
                    />
                    {!isCollapsedDesktop && (
                      <span className="truncate whitespace-nowrap">
                        {getNavLabel(item.id, item.label)}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        {/* Subtle vertical handle indicator on right border like reference */}
        {!isMobile && (
          <div
            aria-hidden="true"
            className="hidden lg:flex items-center justify-center absolute -right-[5px] top-1/2 -translate-y-1/2 w-[9px] h-5 text-[#666666] pointer-events-none select-none text-[10px] tracking-tighter"
          >
            ||
          </div>
        )}

        {/* Storage Quota & Upgrade Footer */}
        {isCollapsedDesktop ? (
          <div className="py-3.5 flex items-center justify-center shrink-0">
            <button
              type="button"
              onClick={onOpenUpgrade}
              title={`Upgrade (${formatBytes(usedBytes)} of ${formatBytes(limitBytes)} used)`}
              aria-label="Upgrade storage plan"
              className="w-9 h-9 rounded-[4px] border border-[#808080] bg-[#191919] hover:bg-[#2A2A2A] text-white flex items-center justify-center transition-colors"
            >
              <Crown size={17} />
            </button>
          </div>
        ) : (
          <div className="px-4 pt-3 pb-4 shrink-0">
            <div className="flex items-center justify-between text-[12px] mb-1.5 gap-2">
              <span className="text-[#A3A3A3] truncate">{profile.planName || 'Free'}</span>
              <span className="text-[#D4D4D4] tabular-nums whitespace-nowrap">
                {formatBytes(usedBytes)} of {formatBytes(limitBytes)} used
              </span>
            </div>
            <div
              data-kc-quota-track="true"
              className="w-full h-[4px] bg-[#3A3A3A] rounded-full overflow-hidden mb-3.5"
            >
              <div
                data-kc-quota-fill="true"
                data-high-usage={pct >= 80 ? 'true' : undefined}
                className="h-full bg-white rounded-full transition-all duration-300"
                style={{ width: `${Math.max(usedBytes > 0 ? 2 : 0, pct)}%` }}
              />
            </div>
            <button
              type="button"
              data-kc-upgrade-outline="true"
              onClick={onOpenUpgrade}
              className="w-full h-[38px] rounded-[6px] border border-[#9E9E9E] bg-[#18191A] hover:bg-[#2A2B2D] text-white text-[13.5px] font-semibold transition-colors whitespace-nowrap"
            >
              {trLabel(selectedLang, 'upgrade')}
            </button>
            <button
              type="button"
              data-kc-bonus-link="true"
              onClick={onOpenUpgrade}
              className="w-full mt-3 flex items-center justify-center gap-2 text-[#4A90E2] hover:text-[#66A3EA] text-[13px] font-medium transition-colors whitespace-nowrap"
            >
              <Rocket size={15} />
              <span>Unlock bonus storage</span>
            </button>
          </div>
        )}
      </aside>
    );
  };

  const mobileNavItems: Array<{
    id: AppPage;
    label: string;
    icon: typeof Cloud | typeof ObjectStorageIcon;
    active: boolean;
  }> = [
    { id: 'home', label: 'Home', icon: Home, active: activePage === 'home' },
    { id: 'drive', label: 'Cloud drive', icon: Cloud, active: activePage === 'drive' },
    { id: 'media', label: 'Media', icon: ImageIcon, active: MEDIA_PAGES.has(activePage) },
    { id: 'shared', label: 'Shared items', icon: FolderSymlink, active: activePage === 'shared' },
    { id: 'devices', label: 'Device centre', icon: MonitorSmartphone, active: activePage === 'devices' },
    {
      id: 'object-storage',
      label: 'Object storage',
      icon: ObjectStorageIcon,
      active: activePage === 'object-storage',
    },
  ];

  const mobileSecondaryItems: Array<{
    id: AppPage;
    label: string;
    icon: typeof Cloud;
    active: boolean;
  }> = [
    { id: 'recents', label: 'Recents', icon: Clock, active: activePage === 'recents' },
    { id: 'favourites', label: 'Favourites', icon: Heart, active: activePage === 'favourites' },
    { id: 'bin', label: 'Rubbish bin', icon: Trash2, active: activePage === 'bin' },
  ];

  return (
    <>
      {/* Desktop persistent sidebar — Untouched */}
      {!hideDesktop && (
        <div className="hidden md:flex h-full shrink-0">{sidebarContent(false)}</div>
      )}

      {/* Mobile full-screen navigation drawer (< md) */}
      {mobileOpen && (
        <div
          data-kc-mobile-drawer="true"
          className="fixed inset-0 z-50 md:hidden bg-[#1B1B1B] flex flex-col h-[100dvh] w-full select-none"
          role="dialog"
          aria-modal="true"
          aria-label="Mobile navigation drawer"
        >
          {/* Top Brand Row */}
          <div className="h-[56px] px-4 flex items-center justify-between shrink-0 border-b border-transparent">
            <button
              type="button"
              onClick={() => handleSelect('drive')}
              className="flex items-center gap-2.5 text-left"
            >
              <img src="https://raw.githubusercontent.com/ajaykadam510510-web/Kadam-Cloud/main/public/assets/aistudio/Glossy_White_Cloud-K_Logo_on_Crimson_Waves_3ed9ddec.png" alt="Kadam Cloud" className="w-7 h-7 rounded-[7px] object-cover shrink-0" />
              <span className="text-[16px] font-bold text-white tracking-tight">Kadam Cloud</span>
            </button>
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close menu"
              className="w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-[#E5E5E5] active:bg-[#2A2A2A] transition-colors"
            >
              <X size={24} strokeWidth={1.75} />
            </button>
          </div>

          {/* Primary + Secondary Drawer Links */}
          <nav aria-label="Mobile drawer navigation" className="flex-1 overflow-y-auto py-1">
            <ul className="space-y-0.5">
              {mobileNavItems.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      data-kc-mobile-nav-item="true"
                      data-kc-nav-active={item.active ? 'true' : undefined}
                      onClick={() => handleSelect(item.id)}
                      className={`relative w-full min-h-[54px] px-5 flex items-center gap-4 text-[16px] text-left transition-colors ${
                        item.active
                          ? 'bg-[#262626] text-white font-medium'
                          : 'text-[#EAEAEA] active:bg-[#242424] font-normal'
                      }`}
                    >
                      {item.active && (
                        <span
                          aria-hidden="true"
                          data-kc-nav-indicator="true"
                          className="absolute left-0 top-0 bottom-0 w-[3.5px] bg-[#D91B23]"
                        />
                      )}
                      <Icon
                        size={22}
                        strokeWidth={1.75}
                        className={item.active ? 'text-white shrink-0' : 'text-[#D4D4D4] shrink-0'}
                      />
                      <span>{getNavLabel(item.id, item.label)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>

            <div className="my-2 border-t border-[#272727]" />

            <ul className="space-y-0.5">
              {mobileSecondaryItems.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      data-kc-mobile-nav-item="true"
                      data-kc-nav-active={item.active ? 'true' : undefined}
                      onClick={() => handleSelect(item.id)}
                      className={`relative w-full min-h-[52px] px-5 flex items-center gap-4 text-[16px] text-left transition-colors ${
                        item.active
                          ? 'bg-[#262626] text-white font-medium'
                          : 'text-[#EAEAEA] active:bg-[#242424] font-normal'
                      }`}
                    >
                      {item.active && (
                        <span
                          aria-hidden="true"
                          data-kc-nav-indicator="true"
                          className="absolute left-0 top-0 bottom-0 w-[3.5px] bg-[#D91B23]"
                        />
                      )}
                      <Icon
                        size={22}
                        strokeWidth={1.75}
                        className={item.active ? 'text-white shrink-0' : 'text-[#D4D4D4] shrink-0'}
                      />
                      <span>{getNavLabel(item.id, item.label)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>

            {/* Compact Storage Row */}
            <div
              data-kc-drawer-quota="true"
              className="mx-5 mt-4 p-3.5 rounded-[10px] bg-[#222222] border border-[#2E2E2E]"
            >
              <div className="flex items-center justify-between text-[12.5px] mb-2">
                <span className="text-[#A3A3A3] font-medium">{profile.planName || 'Free'}</span>
                <span className="text-white tabular-nums font-medium">
                  {formatBytes(usedBytes)} / {formatBytes(limitBytes)}
                </span>
              </div>
              <div
                data-kc-quota-track="true"
                className="w-full h-[5px] bg-[#363636] rounded-full overflow-hidden mb-3"
              >
                <div
                  data-kc-quota-fill="true"
                  data-high-usage={pct >= 80 ? 'true' : undefined}
                  className="h-full bg-[#16C79A] rounded-full"
                  style={{ width: `${Math.max(usedBytes > 0 ? 3 : 0, pct)}%` }}
                />
              </div>
              <button
                type="button"
                data-kc-upgrade-outline="true"
                onClick={() => {
                  onCloseMobile();
                  onOpenUpgrade();
                }}
                className="w-full h-[38px] rounded-[6px] border border-[#737373] bg-[#181818] active:bg-[#2A2A2A] text-white text-[13.5px] font-semibold"
              >
                {trLabel(selectedLang, 'upgrade')}
              </button>
            </div>
          </nav>

          {/* Bottom-pinned Language & Settings */}
          <div className="border-t border-[#262626] py-1 shrink-0 pb-[max(10px,env(safe-area-inset-bottom))]">
            <button
              type="button"
              data-kc-mobile-nav-item="true"
              onClick={() => {
                onCloseMobile();
                if (onOpenLanguage) {
                  onOpenLanguage();
                } else {
                  handleSelect('settings');
                }
              }}
              className="w-full min-h-[54px] px-5 flex items-center gap-4 text-left active:bg-[#242424] transition-colors"
            >
              <Globe size={22} strokeWidth={1.75} className="text-[#D4D4D4] shrink-0" />
              <div className="min-w-0">
                <p className="text-[15.5px] text-white leading-tight">
                  {trLabel(selectedLang, 'language')}
                </p>
                <p className="text-[13px] text-[#9A9A9A] mt-0.5 truncate">
                  {activeLangOption.nativeName}
                </p>
              </div>
            </button>
            <button
              type="button"
              data-kc-mobile-nav-item="true"
              data-kc-nav-active={activePage === 'settings' ? 'true' : undefined}
              onClick={() => handleSelect('settings')}
              className={`relative w-full min-h-[54px] px-5 flex items-center gap-4 text-left transition-colors ${
                activePage === 'settings'
                  ? 'bg-[#262626] text-white font-medium'
                  : 'text-[#EAEAEA] active:bg-[#242424]'
              }`}
            >
              <Settings size={22} strokeWidth={1.75} className="text-[#D4D4D4] shrink-0" />
              <span className="text-[15.5px]">{trLabel(selectedLang, 'settings')}</span>
            </button>
          </div>
        </div>
      )}
    </>
  );
}
