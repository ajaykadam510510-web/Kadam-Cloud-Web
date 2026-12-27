import { useState, useRef, useEffect } from 'react';
import {
  Bell,
  BellOff,
  ChevronDown,
  Cloud,
  FolderPlus,
  Grip,
  HardDriveUpload,
  Home,
  Image as ImageIcon,
  Inbox,
  Menu,
  MessageSquare,
  MonitorSmartphone,
  RefreshCw,
  Search,
  Settings,
  Share2,
  Upload,
  UserSquare2,
  X,
} from 'lucide-react';
import { AppPage, NotificationItem, UserProfile } from '../types/cloud';
import { formatBytes, formatDateTime } from '../lib/format';
import { RightPanelKind } from './RightPanel';
import { KadamCloudMark } from './BrandMark';
import { UserAvatar } from './UserAvatar';

interface TopHeaderProps {
  activePage: AppPage;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  scopeActive: boolean;
  onToggleScope: () => void;
  onOpenMobileMenu: () => void;
  onNavigate: (page: AppPage) => void;
  activeRightPanel: RightPanelKind;
  onToggleRightPanel: (panel: Exclude<RightPanelKind, null>) => void;
  profile: UserProfile;
  usedBytes: number;
  notifications: NotificationItem[];
  onOpenUpgrade: () => void;
  onRefreshWorkspace: () => void;
  onOpenNotificationSettings: () => void;
  onSignOut: () => void;
  showCompactDriveActions?: boolean;
  showCompactNewFolder?: boolean;
  onCompactUpload?: () => void;
  onCompactNewFolder?: () => void;
  showCompactEmptyBin?: boolean;
  onCompactEmptyBin?: () => void;
  showCompactDeviceActions?: boolean;
  onCompactAddBackup?: () => void;
  onCompactAddSync?: () => void;
  deviceScopeName?: string | null;
}

const PAGE_SCOPE_LABELS: Record<AppPage, string> = {
  home: 'Home',
  drive: 'Cloud drive',
  media: 'Media',
  photos: 'Photos',
  videos: 'Videos',
  albums: 'Albums',
  playlists: 'Playlists',
  shared: 'Shared items',
  devices: 'Device centre',
  'object-storage': 'Object storage',
  'movie-search': 'Movie Search',
  recents: 'Recents',
  favourites: 'Favourites',
  bin: 'Rubbish bin',
  profile: 'Profile',
  settings: 'Settings',
};

const APP_LAUNCHER_ITEMS: { id: AppPage; label: string; icon: typeof Cloud }[] = [
  { id: 'drive', label: 'Drive', icon: Cloud },
  { id: 'media', label: 'Media', icon: ImageIcon },
  { id: 'shared', label: 'Shared items', icon: Share2 },
  { id: 'home', label: 'Dashboard', icon: Home },
];

export function TopHeader({
  activePage,
  searchQuery,
  onSearchChange,
  scopeActive,
  onToggleScope,
  onOpenMobileMenu,
  onNavigate,
  activeRightPanel,
  onToggleRightPanel,
  profile,
  usedBytes,
  notifications,
  onOpenUpgrade,
  onRefreshWorkspace,
  onOpenNotificationSettings,
  onSignOut,
  showCompactDriveActions = false,
  showCompactNewFolder = false,
  onCompactUpload,
  onCompactNewFolder,
  showCompactEmptyBin = false,
  onCompactEmptyBin,
  showCompactDeviceActions = false,
  onCompactAddBackup,
  onCompactAddSync,
  deviceScopeName = null,
}: TopHeaderProps) {
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifFilter, setNotifFilter] = useState<'all' | 'files' | 'shares'>('all');
  const [notifFilterMenuOpen, setNotifFilterMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const launcherRef = useRef<HTMLDivElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);
  const userRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (launcherRef.current && !launcherRef.current.contains(e.target as Node)) {
        setLauncherOpen(false);
      }
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
      if (userRef.current && !userRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const initials = (profile.fullName || profile.email || 'K')
    .split(/\s+/)
    .map((s) => s[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const scopeLabel =
    activePage === 'devices' && deviceScopeName
      ? deviceScopeName
      : PAGE_SCOPE_LABELS[activePage] || 'Cloud drive';
  const limitBytes = profile.storageLimitBytes || 20 * 1024 * 1024 * 1024;
  const pct = Math.min(100, Math.max(0, (usedBytes / limitBytes) * 100));

  const filteredNotifications = notifications.filter((n) => {
    if (notifFilter === 'files') return n.id.startsWith('f-');
    if (notifFilter === 'shares') return n.id.startsWith('s-');
    return true;
  });

  const notifFilterLabels: Record<'all' | 'files' | 'shares', string> = {
    all: 'All notifications',
    files: 'Drive files',
    shares: 'Shared links',
  };

  const showMobileChrome = activePage !== 'profile' && activePage !== 'settings';
  const showMobileSearchBar =
    showMobileChrome && activePage !== 'home' && (mobileSearchOpen || searchQuery.length > 0);

  return (
    <>
      {/* Mobile Compact Header (< md) */}
      {showMobileChrome && (
        <div
          className={`md:hidden shrink-0 ${
            activePage === 'devices' ? 'bg-[#161616]' : 'bg-[#141414]'
          }`}
        >
          <header className="h-[52px] px-4 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => onNavigate('drive')}
              className="flex items-center gap-2.5 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D91B23] rounded"
            >
              <KadamCloudMark size="sm" />
              <span className="text-[16px] font-bold text-white tracking-tight truncate">
                Kadam Cloud
              </span>
            </button>

            <div className="flex items-center gap-0.5 shrink-0">
              {activePage !== 'home' && (
                <button
                  type="button"
                  onClick={() => setMobileSearchOpen((v) => !v)}
                  aria-label={mobileSearchOpen ? 'Close search' : 'Search files'}
                  className={`w-11 h-11 rounded-full flex items-center justify-center transition-colors ${
                    mobileSearchOpen || searchQuery
                      ? 'text-white bg-[#242424]'
                      : 'text-[#D4D4D4] active:bg-[#242424]'
                  }`}
                >
                  <Search size={19} strokeWidth={1.9} />
                </button>
              )}

              <button
                type="button"
                onClick={() => onNavigate('profile')}
                aria-label="Open Account"
                className="w-11 h-11 rounded-full flex items-center justify-center active:bg-[#242424] transition-colors"
              >
                <UserAvatar
                  src={profile.avatarUrl}
                  alt={profile.fullName || 'Profile'}
                  initials={initials}
                  className="w-8 h-8 text-[12px] font-semibold"
                />
              </button>

              <button
                type="button"
                onClick={onOpenMobileMenu}
                aria-label="Open menu"
                className="w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-white active:bg-[#242424] transition-colors"
              >
                <Menu size={22} strokeWidth={1.9} />
              </button>
            </div>
          </header>

          {showMobileSearchBar && (
            <div className="px-4 pb-2.5">
              <div className="h-[40px] bg-[#1B1B1B] border border-[#383838] focus-within:border-[#666666] rounded-[8px] flex items-center px-3 gap-2">
                <Search size={16} className="text-[#A3A3A3] shrink-0" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => onSearchChange(e.target.value)}
                  placeholder={`Search ${scopeLabel}`}
                  aria-label="Search files and folders"
                  className="flex-1 min-w-0 bg-transparent text-[14px] text-white placeholder-[#7A7A7A] outline-none"
                />
                {(searchQuery || mobileSearchOpen) && (
                  <button
                    type="button"
                    onClick={() => {
                      onSearchChange('');
                      setMobileSearchOpen(false);
                    }}
                    aria-label="Clear search"
                    className="w-8 h-8 -mr-1 rounded-full flex items-center justify-center text-[#A3A3A3] active:text-white"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Desktop Header (>= md) — Untouched */}
      <header
        data-kc-header="true"
        className={`hidden md:flex h-[60px] px-4 md:px-6 items-center justify-between gap-4 shrink-0 ${
          activePage === 'devices' ? 'bg-[#161616]' : 'bg-[#141414]'
        }`}
      >
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open menu"
            className="md:hidden p-2 -ml-1 text-[#D4D4D4] hover:text-white hover:bg-[#242424] rounded"
          >
            <Menu size={20} />
          </button>

        {/* Compact Upload / New Folder Buttons when Drive Toolbar is Collapsed */}
        {showCompactDriveActions && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-kc-primary-btn="true"
              onClick={onCompactUpload}
              title="Upload"
              aria-label="Upload files"
              className="w-[36px] h-[36px] rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] flex items-center justify-center transition-colors shrink-0"
            >
              <Upload size={16} strokeWidth={2.2} />
            </button>
            {showCompactNewFolder && (
              <button
                type="button"
                data-kc-secondary-btn="true"
                onClick={onCompactNewFolder}
                title="New folder"
                aria-label="New folder"
                className="w-[36px] h-[36px] rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white flex items-center justify-center transition-colors shrink-0"
              >
                <FolderPlus size={16} strokeWidth={2} />
              </button>
            )}
          </div>
        )}

        {/* Compact Empty Rubbish bin button when Rubbish bin toolbar is collapsed */}
        {showCompactEmptyBin && (
          <button
            type="button"
            onClick={onCompactEmptyBin}
            title="Empty Rubbish bin"
            aria-label="Empty Rubbish bin"
            className="w-[36px] h-[36px] rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] flex items-center justify-center transition-colors shrink-0"
          >
            <X size={16} strokeWidth={2.2} />
          </button>
        )}

        {/* Compact Add backup / Add sync buttons when Device centre toolbar is collapsed */}
        {showCompactDeviceActions && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-kc-primary-btn="true"
              onClick={onCompactAddBackup}
              title="Add backup"
              aria-label="Add backup"
              className="w-[36px] h-[36px] rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] flex items-center justify-center transition-colors shrink-0"
            >
              <HardDriveUpload size={16} strokeWidth={2.1} />
            </button>
            <button
              type="button"
              data-kc-secondary-btn="true"
              onClick={onCompactAddSync}
              title="Add sync"
              aria-label="Add sync"
              className="w-[36px] h-[36px] rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white flex items-center justify-center transition-colors shrink-0"
            >
              <RefreshCw size={15} strokeWidth={2} />
            </button>
          </div>
        )}

        {/* Search Input matching screenshot (hidden on Dashboard & Settings) */}
        {activePage !== 'home' && activePage !== 'settings' && (
          <div
            data-kc-search="true"
            className="flex-1 max-w-[680px] h-[38px] bg-[#1B1B1B] border border-[#383838] focus-within:border-[#666666] rounded-[6px] flex items-center px-3 gap-2"
          >
            <Search size={16} className="text-[#A3A3A3] shrink-0" />
            {scopeActive && (
              <span
                data-kc-scope-pill="true"
                className="bg-[#2B2B2B] text-[#E5E5E5] text-[12px] pl-2 pr-1.5 py-0.5 rounded-full inline-flex items-center gap-1.5 shrink-0"
              >
                {activePage === 'devices' ? (
                  <MonitorSmartphone size={12} className="text-[#D4D4D4]" />
                ) : (
                  <Cloud size={12} className="text-[#D4D4D4]" />
                )}
                <button
                  type="button"
                  onClick={onToggleScope}
                  aria-label="Search all cloud files"
                  className="text-[#A3A3A3] hover:text-white rounded-full p-0.5"
                >
                  <X size={11} />
                </button>
              </span>
            )}
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={scopeActive ? `Search ${scopeLabel}` : 'Search all Kadam Cloud'}
              aria-label="Search files and folders"
              className="flex-1 min-w-0 bg-transparent text-[13.5px] text-white placeholder-[#7A7A7A] outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="Clear search"
                className="text-[#888888] hover:text-white p-0.5"
              >
                <X size={14} />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Right Icon Cluster matching reference screenshots */}
      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
        {/* 9-dot App Launcher Grid */}
        <div className="relative" ref={launcherRef}>
          <button
            type="button"
            onClick={() => setLauncherOpen((v) => !v)}
            title="Apps"
            aria-label="Kadam Cloud apps"
            className={`p-2 rounded-[4px] transition-colors ${
              launcherOpen
                ? 'bg-[#262626] text-white'
                : 'text-[#D4D4D4] hover:text-white hover:bg-[#242424]'
            }`}
          >
            <Grip size={20} />
          </button>

          {launcherOpen && (
            <div className="absolute right-0 mt-1.5 w-[252px] bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl z-40 p-2.5 grid grid-cols-2 gap-2">
              {APP_LAUNCHER_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setLauncherOpen(false);
                      onNavigate(item.id);
                    }}
                    className={`rounded-[4px] border p-3 flex flex-col items-start gap-1.5 text-left transition-colors ${
                      active
                        ? 'bg-[#252525] border-[#383838]'
                        : 'bg-[#1A1A1A] border-[#2C2C2C] hover:bg-[#252525]'
                    }`}
                  >
                    <Icon
                      size={18}
                      className={active ? 'text-[#D91B23]' : 'text-[#CCCCCC]'}
                    />
                    <span
                      className={`text-[12.5px] font-medium ${
                        active ? 'text-[#D91B23]' : 'text-[#E5E5E5]'
                      }`}
                    >
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Notes / Messages Side Panel Toggle */}
        <button
          type="button"
          onClick={() => onToggleRightPanel('notes')}
          title="Notes"
          aria-label="Toggle Notes panel"
          className={`p-2 rounded-[4px] transition-colors ${
            activeRightPanel === 'notes'
              ? 'bg-[#262626] text-white'
              : 'text-[#D4D4D4] hover:text-white hover:bg-[#242424]'
          }`}
        >
          <MessageSquare size={19} />
        </button>

        {/* Contacts Side Panel Toggle */}
        <button
          type="button"
          onClick={() => onToggleRightPanel('contacts')}
          title="Contacts"
          aria-label="Toggle Contacts panel"
          className={`p-2 rounded-[4px] transition-colors ${
            activeRightPanel === 'contacts'
              ? 'bg-[#262626] text-white'
              : 'text-[#D4D4D4] hover:text-white hover:bg-[#242424]'
          }`}
        >
          <UserSquare2 size={19} />
        </button>

        {/* Notifications Popover */}
        <div className="relative" ref={notifRef}>
          <button
            type="button"
            onClick={() => setNotifOpen((v) => !v)}
            title={profile.preferences?.doNotDisturb ? 'Notifications muted (Do not disturb)' : 'Activity'}
            aria-label="Activity notifications"
            className={`p-2 rounded-[4px] transition-colors ${
              notifOpen
                ? 'bg-[#262626] text-white'
                : 'text-[#D4D4D4] hover:text-white hover:bg-[#242424]'
            }`}
          >
            {profile.preferences?.doNotDisturb ? <BellOff size={19} className="text-[#8E8E8E]" /> : <Bell size={19} />}
          </button>

          {notifOpen && (
            <div className="absolute right-0 mt-1.5 w-[328px] sm:w-[356px] bg-[#1E1E1E] border border-[#323232] rounded-[8px] shadow-2xl z-40 overflow-hidden">
              <div className="px-5 py-4 flex items-center justify-between gap-2 relative">
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setNotifFilterMenuOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-[15px] font-bold text-white hover:text-[#E5E5E5]"
                  >
                    <span>{notifFilterLabels[notifFilter]}</span>
                    <ChevronDown size={15} className="text-[#A3A3A3]" />
                  </button>
                  {notifFilterMenuOpen && (
                    <div className="absolute left-0 mt-1.5 w-44 bg-[#252525] border border-[#383838] rounded-[6px] shadow-xl py-1 z-50">
                      {(['all', 'files', 'shares'] as const).map((key) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => {
                            setNotifFilter(key);
                            setNotifFilterMenuOpen(false);
                          }}
                          className={`w-full px-3 py-1.5 text-left text-[12.5px] transition-colors ${
                            notifFilter === key
                              ? 'bg-[#323232] text-white font-semibold'
                              : 'text-[#D4D4D4] hover:bg-[#2E2E2E]'
                          }`}
                        >
                          {notifFilterLabels[key]}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setNotifOpen(false);
                    onOpenNotificationSettings();
                  }}
                  title="Notification settings"
                  aria-label="Notification settings"
                  className="p-1.5 text-[#D4D4D4] hover:text-white hover:bg-[#2B2B2B] rounded transition-colors"
                >
                  <Settings size={17} />
                </button>
              </div>

              {filteredNotifications.length === 0 ? (
                <div className="px-6 py-14 flex flex-col items-center justify-center text-center">
                  <div className="w-14 h-14 rounded-2xl bg-[#272727] border border-[#343434] flex items-center justify-center mb-4 text-[#F5A623]">
                    <Inbox size={26} />
                  </div>
                  <p className="text-[15.5px] font-bold text-white">All caught up</p>
                  <p className="text-[12.5px] text-[#8E8E8E] mt-1">
                    You don&apos;t have any new notifications right now
                  </p>
                </div>
              ) : (
                <div className="max-h-72 overflow-y-auto divide-y divide-[#262626] border-t border-[#2A2A2A]">
                  {filteredNotifications.slice(0, 10).map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => {
                        setNotifOpen(false);
                        onNavigate(n.id.startsWith('s-') ? 'shared' : 'drive');
                      }}
                      className="w-full px-5 py-3 text-left hover:bg-[#252525] transition-colors"
                    >
                      <p className="text-[13px] text-[#F0F0F0] truncate">{n.title}</p>
                      <p className="text-[11.5px] text-[#8A8A8A] mt-0.5 flex items-center justify-between gap-2">
                        <span className="truncate">{n.detail}</span>
                        <span className="tabular-nums shrink-0">
                          {formatDateTime(n.createdAt)}
                        </span>
                      </p>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* User Avatar Dropdown matching reference screenshot */}
        <div className="relative ml-0.5" ref={userRef}>
          <div className={`p-1 rounded-[4px] transition-colors ${userMenuOpen ? 'bg-[#262626]' : ''}`}>
            <button
              type="button"
              onClick={() => setUserMenuOpen((v) => !v)}
              aria-label="Account menu"
              className="rounded-full hover:ring-2 hover:ring-[#555555] transition-all"
            >
              <UserAvatar
                src={profile.avatarUrl}
                alt={profile.fullName || 'Profile'}
                initials={initials}
                className="w-8 h-8 text-[12px] font-semibold"
              />
            </button>
          </div>

          {userMenuOpen && (
            <div className="absolute right-0 mt-1.5 w-[272px] bg-[#1F1F1F] border border-[#323232] rounded-[8px] shadow-2xl z-40 overflow-hidden">
              {/* Top User Summary */}
              <div className="p-4 pb-3 flex items-start gap-3">
                <UserAvatar
                  src={profile.avatarUrl}
                  alt={profile.fullName || 'Profile'}
                  initials={initials}
                  className="w-11 h-11 text-[15px]"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[14.5px] font-bold text-white truncate leading-tight">
                    {profile.fullName || 'Kadam Cloud User'}
                  </p>
                  <p className="text-[12px] text-[#9A9A9A] truncate mt-0.5">{profile.email}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setUserMenuOpen(false);
                      onNavigate('home');
                    }}
                    className="mt-1 text-[13px] font-medium text-[#4A90E2] hover:text-[#66A3EA] hover:underline"
                  >
                    Dashboard
                  </button>
                </div>
              </div>

              {/* Storage Meter + Underlined Upgrade Link */}
              <div className="px-4 pb-3.5">
                <div className="flex items-center justify-between text-[12px] mb-1.5 gap-2">
                  <span className="text-[#A3A3A3]">{profile.planName || 'Free'}</span>
                  <span className="text-[#D4D4D4] tabular-nums whitespace-nowrap">
                    {formatBytes(usedBytes)} of {formatBytes(limitBytes)} used
                  </span>
                </div>
                <div className="w-full h-[4px] bg-[#3A3A3A] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-white rounded-full transition-all duration-300"
                    style={{ width: `${Math.max(usedBytes > 0 ? 2 : 0, pct)}%` }}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    onOpenUpgrade();
                  }}
                  className="mt-3 text-[13px] font-medium text-white underline underline-offset-4 hover:text-[#D4D4D4]"
                >
                  Upgrade
                </button>
              </div>

              <div className="border-t border-[#2E2E2E]" />

              {/* Navigation & Account Actions */}
              <div className="py-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    onNavigate('profile');
                  }}
                  className="w-full px-4 py-2 text-left text-[13.5px] text-[#E5E5E5] hover:bg-[#2A2A2A] transition-colors"
                >
                  Profile
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    onNavigate('settings');
                  }}
                  className="w-full px-4 py-2 text-left text-[13.5px] text-[#E5E5E5] hover:bg-[#2A2A2A] transition-colors"
                >
                  Settings
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    onRefreshWorkspace();
                  }}
                  className="w-full px-4 py-2 text-left text-[13.5px] text-[#E5E5E5] hover:bg-[#2A2A2A] transition-colors"
                >
                  Reload your account
                </button>
              </div>

              <div className="border-t border-[#2E2E2E]" />

              {/* Full-width Log out Button */}
              <div className="p-3.5">
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    onSignOut();
                  }}
                  className="w-full h-[38px] rounded-[4px] bg-[#2C2C2C] hover:bg-[#3A3A3A] text-white text-[13.5px] font-semibold transition-colors"
                >
                  Log out
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      </header>
    </>
  );
}
