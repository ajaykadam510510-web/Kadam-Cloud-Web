import { FormEvent, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowLeft,
  ArrowUpDown,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Folder,
  Globe,
  Headphones,
  Info,
  Lock,
  LogOut,
  MessageSquare,
  Monitor,
  Palette,
  RefreshCw,
  Shield,
  Trash2,
  UserCircle2,
  X,
} from 'lucide-react';
import { MobileBottomSheet, MobileRadioCircle } from './MobileBottomSheet';
import { KadamCloudMark } from './BrandMark';
import {
  AppPage,
  CloudFile,
  CloudFolder,
  SharedLink,
  UserPreferences,
  UserProfile,
  ViewMode,
} from '../types/cloud';
import { formatBytes, formatDateTime, setAppDateFormatMode, setAppLanguageMode } from '../lib/format';
import { getLanguageOption, INTERNATIONAL_LANGUAGES, trLabel } from '../lib/i18n';
import { LanguageModal } from './LanguageModal';
import { cloudClient } from '../lib/cloudClient';
import { applyAppearance } from '../lib/appearance';
import {
  buildFolderMap,
  isFileEffectivelyTrashed,
  isFolderTrashed,
} from '../lib/trashUtils';
import { UserAvatar } from './UserAvatar';
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLICY_HINT,
  validateStrongPassword,
} from '../lib/passwordPolicy';

export type SettingsSectionId =
  | 'account'
  | 'plan'
  | 'notifications'
  | 'security'
  | 'files'
  | 'transfers'
  | 'contacts';

const SETTINGS_NAV: {
  id: SettingsSectionId;
  label: string;
  icon: typeof UserCircle2;
  subItems: { label: string; anchorId: string }[];
}[] = [
  {
    id: 'account',
    label: 'Account',
    icon: UserCircle2,
    subItems: [
      { label: 'Profile', anchorId: 'settings-profile' },
      { label: 'QR code', anchorId: 'settings-qr' },
      { label: 'Preferences', anchorId: 'settings-preferences' },
      { label: 'Delete account', anchorId: 'settings-delete-account' },
    ],
  },
  {
    id: 'plan',
    label: 'Plan',
    icon: Shield,
    subItems: [
      { label: 'Account type', anchorId: 'settings-plan-type' },
      { label: 'Available plans', anchorId: 'settings-plan-tiers' },
      { label: 'Usage breakdown', anchorId: 'settings-plan-history' },
    ],
  },
  {
    id: 'notifications',
    label: 'Notifications',
    icon: Bell,
    subItems: [
      { label: 'Account notifications', anchorId: 'settings-account-notifications' },
      { label: 'Email notifications', anchorId: 'settings-email-notifications' },
    ],
  },
  {
    id: 'security',
    label: 'Security',
    icon: Lock,
    subItems: [
      { label: 'Change password', anchorId: 'settings-change-password' },
      { label: 'Change email address', anchorId: 'settings-change-email' },
      { label: 'Personal data', anchorId: 'settings-personal-data' },
      { label: 'Session history', anchorId: 'settings-session-history' },
    ],
  },
  {
    id: 'files',
    label: 'File management',
    icon: Folder,
    subItems: [
      { label: 'File versioning', anchorId: 'settings-versioning' },
      { label: 'Rewind', anchorId: 'settings-rewind' },
      { label: 'Recycle bin settings', anchorId: 'settings-bin' },
      { label: 'Customisation', anchorId: 'settings-customisation' },
      { label: 'Dialogues', anchorId: 'settings-dialogues' },
    ],
  },
  {
    id: 'transfers',
    label: 'Transfers',
    icon: ArrowUpDown,
    subItems: [
      { label: 'Upload and download', anchorId: 'settings-transfers-ud' },
      { label: 'Transfer tools', anchorId: 'settings-transfers-tools' },
      { label: 'Import history', anchorId: 'settings-transfers-history' },
    ],
  },
  {
    id: 'contacts',
    label: 'Contacts and notes',
    icon: MessageSquare,
    subItems: [
      { label: 'Status settings', anchorId: 'settings-status' },
      { label: 'Notes list view', anchorId: 'settings-notes-view' },
      { label: 'Enable sent link previews', anchorId: 'settings-link-previews' },
      { label: 'Do not disturb', anchorId: 'settings-dnd' },
      { label: 'Contact verification', anchorId: 'settings-contact-verify' },
      { label: 'Sound notifications', anchorId: 'settings-sound-notifications' },
    ],
  },
];

const COUNTRIES = [
  'India',
  'United States',
  'United Kingdom',
  'Canada',
  'Australia',
  'Germany',
  'France',
  'Japan',
  'Singapore',
  'United Arab Emirates',
];

const HOME_PAGE_OPTIONS: { value: AppPage; label: string }[] = [
  { value: 'drive', label: 'Cloud drive' },
  { value: 'home', label: 'Home' },
  { value: 'photos', label: 'Photos' },
  { value: 'videos', label: 'Videos' },
  { value: 'recents', label: 'Recents' },
  { value: 'favourites', label: 'Favourites' },
];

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
          data-kc-gauge-track="true"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="#2E2E2E"
          strokeWidth={strokeWidth}
        />
        {percent !== null && clamped > 0 && (
          <circle
            data-kc-gauge-fill="true"
            data-high-usage={clamped >= 80 ? 'true' : undefined}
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

function TealSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      data-kc-switch="true"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative w-[44px] h-[24px] rounded-full transition-colors shrink-0 ${
        checked ? 'bg-[#16C79A]' : 'bg-[#3C3C3C]'
      }`}
    >
      <span
        data-kc-switch-thumb="true"
        className={`absolute top-[3px] w-[18px] h-[18px] rounded-full bg-white flex items-center justify-center transition-all ${
          checked ? 'left-[23px]' : 'left-[3px]'
        }`}
      >
        {checked && <Check size={11} className="text-[#16C79A] stroke-[3]" />}
      </span>
    </button>
  );
}

function TealRadio({
  selected,
  onSelect,
  label,
}: {
  selected: boolean;
  onSelect: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className="flex items-start gap-2.5 text-left group"
    >
      <span
        data-kc-radio="true"
        data-checked={selected ? 'true' : undefined}
        className={`mt-0.5 w-[17px] h-[17px] rounded-full flex items-center justify-center shrink-0 transition-colors ${
          selected
            ? 'border-[2px] border-[#16C79A] bg-[#141414]'
            : 'border-[2px] border-[#6B6B6B] bg-[#303030] group-hover:border-[#8C8C8C]'
        }`}
      >
        {selected && <span className="w-[7px] h-[7px] rounded-full bg-[#16C79A]" />}
      </span>
      <span className="text-[13px] text-[#E5E5E5] leading-snug">{label}</span>
    </button>
  );
}

function SteppedSlider({
  ticks,
  value,
  fillColor,
  onChange,
  ariaLabel,
}: {
  ticks: number[];
  value: number;
  fillColor: string;
  onChange: (next: number) => void;
  ariaLabel: string;
}) {
  const min = ticks[0];
  const max = ticks[ticks.length - 1];
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;

  return (
    <div className="pt-2 select-none">
      <div className="relative h-6 flex items-center">
        <div className="w-full h-[6px] rounded-full bg-[#4A4A4A] overflow-hidden">
          <div
            className="h-full rounded-full transition-all"
            style={{ width: `${pct}%`, backgroundColor: fillColor }}
          />
        </div>
        <div
          className="absolute -translate-x-1/2 w-8 h-5 rounded-[4px] bg-[#626262] border border-[#7A7A7A] text-white text-[10px] font-bold flex items-center justify-center pointer-events-none shadow"
          style={{ left: `${pct}%` }}
          aria-hidden="true"
        >
          &lt; &gt;
        </div>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-label={ariaLabel}
          onChange={(e) => onChange(Number(e.target.value))}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
      </div>
      <div className="flex items-start justify-between mt-1">
        {ticks.map((tick) => {
          const active = tick === value;
          return (
            <button
              key={tick}
              type="button"
              onClick={() => onChange(tick)}
              className="flex flex-col items-center group"
            >
              <span className="w-[1px] h-2 bg-[#4A4A4A] mb-1 group-hover:bg-[#8C8C8C]" />
              <span
                className={`text-[11.5px] tabular-nums ${
                  active ? 'text-white font-bold' : 'text-[#A8A8A8] group-hover:text-white'
                }`}
              >
                {tick}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function SettingsSidebar({
  activeSection,
  onSelectSection,
  onBack,
}: {
  activeSection: SettingsSectionId;
  onSelectSection: (section: SettingsSectionId) => void;
  onBack: () => void;
}) {
  const [activeAnchor, setActiveAnchor] = useState<string>('');

  const handleSubClick = (sectionId: SettingsSectionId, anchorId: string) => {
    setActiveAnchor(anchorId);
    if (activeSection !== sectionId) {
      onSelectSection(sectionId);
    }
    setTimeout(() => {
      document.getElementById(anchorId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  };

  return (
    <aside data-kc-sidebar="true" className="hidden md:flex flex-col w-[244px] h-full bg-[#1E1E1E] border-r border-[#2A2A2A] shrink-0 relative select-none">
      <div className="h-[60px] px-4 flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to Cloud drive"
          className="inline-flex items-center gap-3 text-white hover:text-[#D4D4D4] transition-colors"
        >
          <ArrowLeft size={18} />
          <span className="text-[17px] font-semibold tracking-tight">Settings</span>
        </button>
      </div>

      <nav aria-label="Settings categories" className="flex-1 overflow-y-auto py-1">
        <ul className="space-y-0.5">
          {SETTINGS_NAV.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  data-kc-settings-nav-item="true"
                  data-kc-nav-active={active ? 'true' : undefined}
                  onClick={() => {
                    onSelectSection(item.id);
                    setActiveAnchor(item.subItems[0]?.anchorId || '');
                  }}
                  className={`w-full h-[38px] px-4 flex items-center gap-2.5 text-[13.5px] transition-colors ${
                    active
                      ? 'bg-[#262626] text-white font-medium'
                      : 'text-[#CFCFCF] hover:bg-[#242424] hover:text-white font-normal'
                  }`}
                >
                  {active ? (
                    <ChevronDown size={12} className="text-[#CFCFCF] shrink-0" />
                  ) : (
                    <ChevronRight size={12} className="text-[#8E8E8E] shrink-0" />
                  )}
                  <Icon
                    size={16}
                    className={`shrink-0 ${active ? 'text-white' : 'text-[#A8A8A8]'}`}
                  />
                  <span className="truncate">{item.label}</span>
                </button>

                {active && (
                  <ul className="mt-0.5 mb-1.5 space-y-0.5">
                    {item.subItems.map((sub) => {
                      const subSelected = activeAnchor === sub.anchorId;
                      return (
                        <li key={sub.anchorId}>
                          <button
                            type="button"
                            onClick={() => handleSubClick(item.id, sub.anchorId)}
                            className={`w-full h-[32px] pl-11 pr-4 text-left text-[12.5px] transition-colors ${
                              subSelected
                                ? 'text-white font-medium'
                                : 'text-[#B0B0B0] hover:text-white'
                            }`}
                          >
                            {sub.label}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </nav>

      <div
        aria-hidden="true"
        className="hidden lg:flex items-center justify-center absolute -right-[5px] top-1/2 -translate-y-1/2 w-[9px] h-5 text-[#666666] pointer-events-none select-none text-[10px] tracking-tighter"
      >
        ||
      </div>
    </aside>
  );
}

interface SettingsViewProps {
  profile: UserProfile;
  files: CloudFile[];
  folders: CloudFolder[];
  shares?: SharedLink[];
  usedBytes: number;
  storageBucket: string;
  activeSection: SettingsSectionId;
  directSectionKey?: number;
  onSelectSection: (section: SettingsSectionId) => void;
  onBackToDrive: () => void;
  onNavigate: (page: AppPage) => void;
  onOpenUpgrade: () => void;
  onProfileUpdated: (profile: UserProfile) => void;
  onSignOut: () => void;
}

export function SettingsView({
  profile,
  files,
  folders,
  shares = [],
  usedBytes,
  storageBucket,
  activeSection,
  directSectionKey = 0,
  onSelectSection,
  onBackToDrive,
  onNavigate,
  onOpenUpgrade,
  onProfileUpdated,
  onSignOut,
}: SettingsViewProps) {
  const defaultPrefs: UserPreferences = {
    firstName:
      profile.preferences?.firstName ??
      (profile.fullName || profile.email.split('@')[0] || '').split(/\s+/)[0] ??
      '',
    lastName:
      profile.preferences?.lastName ??
      (profile.fullName || '').split(/\s+/).slice(1).join(' '),
    birthDay: profile.preferences?.birthDay ?? '',
    birthMonth: profile.preferences?.birthMonth ?? '',
    birthYear: profile.preferences?.birthYear ?? '',
    country: profile.preferences?.country ?? 'India',
    qrEnabled: profile.preferences?.qrEnabled ?? true,
    qrAutoAccept: profile.preferences?.qrAutoAccept ?? true,
    qrToken: profile.preferences?.qrToken ?? profile.id.replace(/-/g, '').slice(0, 12),
    appearance: profile.preferences?.appearance ?? 'system',
    dateFormat: profile.preferences?.dateFormat ?? 'locale',
    language: profile.preferences?.language ?? 'en',
    homePage: profile.preferences?.homePage ?? 'drive',
    notifyUploads: profile.preferences?.notifyUploads ?? true,
    notifyShares: profile.preferences?.notifyShares ?? true,
    notifyQuota: profile.preferences?.notifyQuota ?? true,
  };

  // Account state
  const [firstName, setFirstName] = useState(defaultPrefs.firstName);
  const [lastName, setLastName] = useState(defaultPrefs.lastName);
  const [birthDay, setBirthDay] = useState(defaultPrefs.birthDay);
  const [birthMonth, setBirthMonth] = useState(defaultPrefs.birthMonth);
  const [birthYear, setBirthYear] = useState(defaultPrefs.birthYear);
  const [country, setCountry] = useState(defaultPrefs.country);
  const [qrEnabled, setQrEnabled] = useState(defaultPrefs.qrEnabled);
  const [qrAutoAccept, setQrAutoAccept] = useState(defaultPrefs.qrAutoAccept);
  const [qrToken, setQrToken] = useState(defaultPrefs.qrToken);
  const [appearance, setAppearance] = useState<UserPreferences['appearance']>(
    defaultPrefs.appearance
  );
  const [dateFormat, setDateFormat] = useState<UserPreferences['dateFormat']>(
    defaultPrefs.dateFormat
  );
  const [language, setLanguage] = useState<string>(defaultPrefs.language || 'en');
  const [homePage, setHomePage] = useState<AppPage>(defaultPrefs.homePage);

  // Notifications state
  const [notifyUploads, setNotifyUploads] = useState(defaultPrefs.notifyUploads);
  const [notifyShares, setNotifyShares] = useState(defaultPrefs.notifyShares);
  const [notifyQuota, setNotifyQuota] = useState(defaultPrefs.notifyQuota);
  const [notifyTrash, setNotifyTrash] = useState(profile.preferences?.notifyTrash ?? true);
  const [notifyDesktop, setNotifyDesktop] = useState(profile.preferences?.notifyDesktop ?? false);
  const [emailAll, setEmailAll] = useState(profile.preferences?.emailAll ?? true);
  const [emailShares, setEmailShares] = useState(profile.preferences?.emailShares ?? true);
  const [emailActivity, setEmailActivity] = useState(profile.preferences?.emailActivity ?? true);
  const [emailQuota, setEmailQuota] = useState(profile.preferences?.emailQuota ?? true);

  // Security state
  const [currentPasswordForPw, setCurrentPasswordForPw] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [pwLoading, setPwLoading] = useState(false);
  const [pwMessage, setPwMessage] = useState<string | null>(null);
  const [pwError, setPwError] = useState<string | null>(null);

  const [currentPasswordForEmail, setCurrentPasswordForEmail] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [emailLoading, setEmailLoading] = useState(false);
  const [emailMsg, setEmailMsg] = useState<string | null>(null);
  const [emailErr, setEmailErr] = useState<string | null>(null);

  // File management state
  const [defaultView, setDefaultView] = useState<ViewMode>(profile.defaultView);
  const [binRetentionDays, setBinRetentionDays] = useState<number>(
    profile.preferences?.binRetentionDays ?? 7
  );
  const [sortScope, setSortScope] = useState<'folder' | 'all'>(
    profile.preferences?.sortScope ?? 'folder'
  );
  const [subfolderGalleryView, setSubfolderGalleryView] = useState<boolean>(
    profile.preferences?.subfolderGalleryView ?? true
  );
  const [showRecentActivity, setShowRecentActivity] = useState<boolean>(
    profile.preferences?.showRecentActivity ?? true
  );
  const [folderColorLabels, setFolderColorLabels] = useState<boolean>(
    profile.preferences?.folderColorLabels ?? true
  );
  const [confirmDragUpload, setConfirmDragUpload] = useState<boolean>(
    profile.preferences?.confirmDragUpload ?? true
  );
  const [confirmTrashMove, setConfirmTrashMove] = useState<boolean>(
    profile.preferences?.confirmTrashMove ?? false
  );
  const [confirmEmptyBin, setConfirmEmptyBin] = useState<boolean>(
    profile.preferences?.confirmEmptyBin ?? true
  );
  const [confirmRemoveShare, setConfirmRemoveShare] = useState<boolean>(
    profile.preferences?.confirmRemoveShare ?? true
  );
  const [enableVersioning, setEnableVersioning] = useState<boolean>(
    profile.preferences?.enableVersioning ?? true
  );

  // Transfers state
  const [parallelUploads, setParallelUploads] = useState<number>(
    profile.preferences?.parallelUploads ?? 6
  );
  const [parallelDownloads, setParallelDownloads] = useState<number>(
    profile.preferences?.parallelDownloads ?? 4
  );
  const [desktopTransferSync, setDesktopTransferSync] = useState<boolean>(
    profile.preferences?.desktopTransferSync ?? false
  );

  // Contacts & Notes state
  const [presenceStatus, setPresenceStatus] = useState<
    NonNullable<UserPreferences['presenceStatus']>
  >(profile.preferences?.presenceStatus ?? 'online');
  const [alwaysShowStatus, setAlwaysShowStatus] = useState<boolean>(
    profile.preferences?.alwaysShowStatus ?? false
  );
  const [showLastSeen, setShowLastSeen] = useState<boolean>(
    profile.preferences?.showLastSeen ?? true
  );
  const [autoAwayEnabled, setAutoAwayEnabled] = useState<boolean>(
    profile.preferences?.autoAwayEnabled ?? true
  );
  const [autoAwayHours, setAutoAwayHours] = useState<number>(
    profile.preferences?.autoAwayHours ?? 0
  );
  const [autoAwayMinutes, setAutoAwayMinutes] = useState<number>(
    profile.preferences?.autoAwayMinutes ?? 5
  );
  const [notesListView, setNotesListView] = useState<'preview' | 'compact'>(
    profile.preferences?.notesListView ?? 'preview'
  );
  const [enableLinkPreviews, setEnableLinkPreviews] = useState<boolean>(
    profile.preferences?.enableLinkPreviews ?? true
  );
  const [doNotDisturb, setDoNotDisturb] = useState<boolean>(
    profile.preferences?.doNotDisturb ?? false
  );
  const [contactVerification, setContactVerification] = useState<boolean>(
    profile.preferences?.contactVerification ?? false
  );
  const [soundNotifications, setSoundNotifications] = useState<boolean>(
    profile.preferences?.soundNotifications ?? true
  );

  // General UI state
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [savedToast, setSavedToast] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [planUpdating, setPlanUpdating] = useState<string | null>(null);

  // Delete account modal
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletingAccount, setDeletingAccount] = useState(false);

  // Mobile drilldown state & bottom sheets
  const [mobileSubView, setMobileSubView] = useState<'menu' | 'section'>(() =>
    directSectionKey > 0 ? 'section' : 'menu'
  );
  const [appearanceSheetOpen, setAppearanceSheetOpen] = useState(false);
  const [languageSheetOpen, setLanguageSheetOpen] = useState(false);
  const [aboutSheetOpen, setAboutSheetOpen] = useState(false);
  const [supportSheetOpen, setSupportSheetOpen] = useState(false);
  const [copiedDiagnostics, setCopiedDiagnostics] = useState(false);

  useEffect(() => applyAppearance(appearance), [appearance]);

  useEffect(() => {
    if (profile.preferences?.language) {
      setLanguage(profile.preferences.language);
    }
  }, [profile.preferences?.language]);

  useEffect(() => {
    if (directSectionKey > 0) {
      setMobileSubView('section');
    } else {
      setMobileSubView('menu');
    }
  }, [directSectionKey]);

  const avatarInputRef = useRef<HTMLInputElement>(null);

  const folderMap = buildFolderMap(folders);
  const activeFiles = files.filter((f) => !isFileEffectivelyTrashed(f, folderMap));
  const activeFolders = folders.filter((f) => !isFolderTrashed(f, folderMap));
  const trashedFiles = files.filter((f) => isFileEffectivelyTrashed(f, folderMap));
  const binBytes = trashedFiles.reduce((sum, f) => sum + f.sizeBytes, 0);
  const totalOccupiedBytes = usedBytes + binBytes;
  const limitBytes = profile.storageLimitBytes || 20 * 1024 * 1024 * 1024;
  const usedPct = Math.round((totalOccupiedBytes / limitBytes) * 100);

  const photoBytes = activeFiles
    .filter((f) => f.category === 'image')
    .reduce((s, f) => s + f.sizeBytes, 0);
  const videoBytes = activeFiles
    .filter((f) => f.category === 'video')
    .reduce((s, f) => s + f.sizeBytes, 0);
  const docsBytes = Math.max(0, usedBytes - photoBytes - videoBytes);

  const initials = (profile.fullName || profile.email || 'K')
    .split(/\s+/)
    .map((s) => s[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const qrLink = `${window.location.origin}/?connect=${qrToken}`;

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(qrLink, {
      width: 160,
      margin: 1,
      color: { dark: '#111111', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [qrLink]);

  const showSaved = (msg = 'Saved') => {
    setSavedToast(msg);
    setTimeout(() => setSavedToast(null), 2000);
  };

  const persistPreferences = async (patch: Partial<UserPreferences>, toastMsg = 'Saved') => {
    setErrorMsg(null);
    try {
      const updated = await cloudClient.updatePreferences(profile.id, patch, profile.email);
      onProfileUpdated(updated);
      showSaved(toastMsg);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save settings');
    }
  };

  const handleSaveProfileDetails = async (e: FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setErrorMsg(null);
    try {
      const updated = await cloudClient.updatePreferences(
        profile.id,
        {
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          birthDay: birthDay.trim(),
          birthMonth: birthMonth.trim(),
          birthYear: birthYear.trim(),
          country,
        },
        profile.email
      );
      onProfileUpdated(updated);
      showSaved('Profile saved');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save profile');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAvatarSelected = async (file: File) => {
    setErrorMsg(null);
    setUploadingAvatar(true);
    try {
      const updated = await cloudClient.uploadAvatar(profile.id, file);
      onProfileUpdated(updated);
      if (updated.avatarCleanupWarning) {
        setErrorMsg(
          `Profile image updated, but previous avatar cleanup failed: ${updated.avatarCleanupWarning}`
        );
      } else {
        showSaved('Profile image updated');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Avatar upload failed');
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleResetQr = async () => {
    const nextToken = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    setQrToken(nextToken);
    await persistPreferences({ qrToken: nextToken }, 'QR code reset');
  };

  const handleCopyQrLink = async () => {
    try {
      await navigator.clipboard.writeText(qrLink);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      setErrorMsg('Unable to copy link to clipboard');
    }
  };

  const handleSaveView = async (mode: ViewMode) => {
    setDefaultView(mode);
    try {
      const updated = await cloudClient.updateProfile(profile.id, { defaultView: mode });
      onProfileUpdated(updated);
      showSaved('Layout updated');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update layout');
    }
  };

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setPwError(null);
    setPwMessage(null);
    if (!currentPasswordForPw) {
      setPwError('Current password is required.');
      return;
    }
    const pwCheck = validateStrongPassword(newPassword, { email: profile.email });
    if (!pwCheck.valid) {
      setPwError(pwCheck.reason || PASSWORD_POLICY_HINT);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError('New passwords do not match.');
      return;
    }
    setPwLoading(true);
    try {
      await cloudClient.updatePassword(newPassword, currentPasswordForPw);
      setCurrentPasswordForPw('');
      setNewPassword('');
      setConfirmPassword('');
      setPwMessage('Password updated successfully.');
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Unable to update password');
    } finally {
      setPwLoading(false);
    }
  };

  const handleEmailSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!newEmail.trim()) return;
    if (!currentPasswordForEmail) {
      setEmailErr('Current password is required to change your email address.');
      return;
    }
    setEmailErr(null);
    setEmailMsg(null);
    setEmailLoading(true);
    try {
      await cloudClient.updateEmail(newEmail.trim(), currentPasswordForEmail);
      setCurrentPasswordForEmail('');
      setNewEmail('');
      setEmailMsg('Confirmation email sent to your new email address.');
    } catch (err) {
      setEmailErr(err instanceof Error ? err.message : 'Unable to update email');
    } finally {
      setEmailLoading(false);
    }
  };

  const handleDownloadPersonalData = () => {
    const payload = {
      account: {
        id: profile.id,
        fullName: profile.fullName,
        email: profile.email,
        plan: profile.planName,
        storageLimitBytes: limitBytes,
        storageBucket,
        memberSince: profile.createdAt,
      },
      summary: {
        activeFiles: activeFiles.length,
        activeFolders: activeFolders.length,
        recycleBinFiles: trashedFiles.length,
        sharedLinks: shares.length,
        usedBytes: totalOccupiedBytes,
      },
      folders: folders.map((f) => ({ id: f.id, name: f.name, createdAt: f.createdAt })),
      files: files.map((f) => ({
        id: f.id,
        name: f.name,
        category: f.category,
        sizeBytes: f.sizeBytes,
        createdAt: f.createdAt,
      })),
      exportedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'kadam-cloud-personal-data.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showSaved('Personal metadata downloaded');
  };

  const handleSelectPlan = async (planName: string) => {
    setPlanUpdating(planName);
    setErrorMsg(null);
    try {
      const updated = await cloudClient.updateProfile(profile.id, { planName });
      onProfileUpdated(updated);
      showSaved(`Switched to ${planName} plan`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update plan');
    } finally {
      setPlanUpdating(null);
    }
  };

  const handleConfirmDeleteAccount = async () => {
    if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') {
      setDeleteError('Type DELETE to confirm permanent account deletion.');
      return;
    }
    if (!deletePassword) {
      setDeleteError('Enter your current password to confirm account deletion.');
      return;
    }
    setDeletingAccount(true);
    setDeleteError(null);
    setErrorMsg(null);
    try {
      await cloudClient.deleteOwnAccountData(profile.id, deleteConfirmText, deletePassword);
      setDeleteOpen(false);
      onSignOut();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Unable to delete account');
      setDeletingAccount(false);
    }
  };

  const browserLabel =
    typeof navigator !== 'undefined' && navigator.userAgent.includes('Edg')
      ? 'Edge on Desktop'
      : typeof navigator !== 'undefined' && navigator.userAgent.includes('Chrome')
        ? 'Chrome on Desktop'
        : 'Web Browser Session';

  const activeSectionMeta = SETTINGS_NAV.find((item) => item.id === activeSection);

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 pt-2 pb-8 md:pb-12 bg-[#141414]">
      <div className="max-w-[780px] mx-auto">
        {/* Mobile Settings Root Menu (matching cc2d1463.jpg) */}
        {mobileSubView === 'menu' && (
          <div className="md:hidden pb-8">
            <div className="h-[52px] flex items-center -ml-2">
              <button
                type="button"
                onClick={onBackToDrive}
                aria-label="Back"
                className="w-11 h-11 rounded-full flex items-center justify-center text-white active:bg-[#242424] transition-colors"
              >
                <ArrowLeft size={22} strokeWidth={1.8} />
              </button>
            </div>

            <h1 className="text-[22px] font-bold text-white tracking-tight mt-1 mb-4">
              {trLabel(language, 'settings')}
            </h1>

            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  onSelectSection('notifications');
                  setMobileSubView('section');
                }}
                className="w-full min-h-[52px] flex items-center justify-between py-2 text-left active:bg-[#1E1E1E] rounded-[8px] px-1 -mx-1 transition-colors"
              >
                <span className="flex items-center gap-4 text-[15.5px] font-normal text-[#F3F3F3]">
                  <Bell size={20} strokeWidth={1.75} className="text-[#E5E5E5] shrink-0" />
                  <span>{trLabel(language, 'notifications')}</span>
                </span>
                <ChevronRight size={19} className="text-[#B3B3B3] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => {
                  onSelectSection('security');
                  setMobileSubView('section');
                }}
                className="w-full min-h-[52px] flex items-center justify-between py-2 text-left active:bg-[#1E1E1E] rounded-[8px] px-1 -mx-1 transition-colors"
              >
                <span className="flex items-center gap-4 text-[15.5px] font-normal text-[#F3F3F3]">
                  <Lock size={20} strokeWidth={1.75} className="text-[#E5E5E5] shrink-0" />
                  <span>{trLabel(language, 'security')}</span>
                </span>
                <ChevronRight size={19} className="text-[#B3B3B3] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => {
                  onSelectSection('files');
                  setMobileSubView('section');
                }}
                className="w-full min-h-[52px] flex items-center justify-between py-2 text-left active:bg-[#1E1E1E] rounded-[8px] px-1 -mx-1 transition-colors"
              >
                <span className="flex items-center gap-4 text-[15.5px] font-normal text-[#F3F3F3]">
                  <Folder size={20} strokeWidth={1.75} className="text-[#E5E5E5] shrink-0" />
                  <span>{trLabel(language, 'fileManagement')}</span>
                </span>
                <ChevronRight size={19} className="text-[#B3B3B3] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => setAppearanceSheetOpen(true)}
                className="w-full min-h-[52px] flex items-center justify-between py-2 text-left active:bg-[#1E1E1E] rounded-[8px] px-1 -mx-1 transition-colors"
              >
                <span className="flex items-center gap-4 text-[15.5px] font-normal text-[#F3F3F3]">
                  <Palette size={20} strokeWidth={1.75} className="text-[#E5E5E5] shrink-0" />
                  <span>{trLabel(language, 'appearance')}</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => setLanguageSheetOpen(true)}
                className="w-full min-h-[52px] flex items-center justify-between py-2 text-left active:bg-[#1E1E1E] rounded-[8px] px-1 -mx-1 transition-colors"
              >
                <span className="flex items-center gap-4 text-[15.5px] font-normal text-[#F3F3F3]">
                  <Globe size={20} strokeWidth={1.75} className="text-[#E5E5E5] shrink-0" />
                  <span>{trLabel(language, 'language')}</span>
                </span>
                <span className="flex items-center gap-1.5 text-[13.5px] text-[#9A9A9A] shrink-0">
                  <span>{getLanguageOption(language).nativeName}</span>
                  <ChevronRight size={19} className="text-[#B3B3B3] shrink-0" />
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onSelectSection('plan');
                  setMobileSubView('section');
                }}
                className="w-full min-h-[52px] flex items-center justify-between py-2 text-left active:bg-[#1E1E1E] rounded-[8px] px-1 -mx-1 transition-colors"
              >
                <span className="flex items-center gap-4 text-[15.5px] font-normal text-[#F3F3F3]">
                  <Shield size={20} strokeWidth={1.75} className="text-[#E5E5E5] shrink-0" />
                  <span>{trLabel(language, 'planAndStorage')}</span>
                </span>
                <ChevronRight size={19} className="text-[#B3B3B3] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => {
                  onSelectSection('transfers');
                  setMobileSubView('section');
                }}
                className="w-full min-h-[52px] flex items-center justify-between py-2 text-left active:bg-[#1E1E1E] rounded-[8px] px-1 -mx-1 transition-colors"
              >
                <span className="flex items-center gap-4 text-[15.5px] font-normal text-[#F3F3F3]">
                  <ArrowUpDown size={20} strokeWidth={1.75} className="text-[#E5E5E5] shrink-0" />
                  <span>{trLabel(language, 'transfers')}</span>
                </span>
                <ChevronRight size={19} className="text-[#B3B3B3] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => {
                  onSelectSection('contacts');
                  setMobileSubView('section');
                }}
                className="w-full min-h-[52px] flex items-center justify-between py-2 text-left active:bg-[#1E1E1E] rounded-[8px] px-1 -mx-1 transition-colors"
              >
                <span className="flex items-center gap-4 text-[15.5px] font-normal text-[#F3F3F3]">
                  <MessageSquare size={20} strokeWidth={1.75} className="text-[#E5E5E5] shrink-0" />
                  <span>{trLabel(language, 'contactsAndNotes')}</span>
                </span>
                <ChevronRight size={19} className="text-[#B3B3B3] shrink-0" />
              </button>
            </div>

            <h2 className="text-[18px] font-bold text-white mt-6 mb-2">
              {trLabel(language, 'moreInfo')}
            </h2>

            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => setAboutSheetOpen(true)}
                className="w-full min-h-[52px] flex items-center justify-between py-2 text-left active:bg-[#1E1E1E] rounded-[8px] px-1 -mx-1 transition-colors"
              >
                <span className="flex items-center gap-4 text-[15.5px] font-normal text-[#F3F3F3]">
                  <span className="w-[22px] h-[22px] rounded-full border-[1.75px] border-[#E5E5E5] flex items-center justify-center text-[11px] font-bold text-[#E5E5E5] shrink-0">
                    K
                  </span>
                  <span>{trLabel(language, 'aboutKadamCloud')}</span>
                </span>
                <ChevronRight size={19} className="text-[#B3B3B3] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => setSupportSheetOpen(true)}
                className="w-full min-h-[52px] flex items-center justify-between py-2 text-left active:bg-[#1E1E1E] rounded-[8px] px-1 -mx-1 transition-colors"
              >
                <span className="flex items-center gap-4 text-[15.5px] font-normal text-[#F3F3F3]">
                  <Headphones size={20} strokeWidth={1.75} className="text-[#E5E5E5] shrink-0" />
                  <span>{trLabel(language, 'support')}</span>
                </span>
                <ChevronRight size={19} className="text-[#B3B3B3] shrink-0" />
              </button>
            </div>
          </div>
        )}

        {/* Mobile Section Drilldown Sticky Top Bar */}
        {mobileSubView === 'section' && (
          <div className="md:hidden h-[52px] flex items-center gap-2 -mx-4 px-2 mb-4 border-b border-[#242424] sticky top-0 bg-[#141414]/95 backdrop-blur z-20">
            <button
              type="button"
              onClick={() => setMobileSubView('menu')}
              aria-label="Back to Settings"
              className="w-11 h-11 rounded-full flex items-center justify-center text-white active:bg-[#242424] transition-colors shrink-0"
            >
              <ArrowLeft size={22} strokeWidth={1.8} />
            </button>
            <h1 className="text-[18px] font-bold text-white truncate">
              {activeSectionMeta?.label || 'Settings'}
            </h1>
          </div>
        )}

        <div className={mobileSubView === 'menu' ? 'hidden md:block' : 'block'}>
        {/* Status / Error Banner */}
        {errorMsg && (
          <div className="mb-4 px-4 py-2.5 rounded-[4px] bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[13px] flex items-center justify-between">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-white/80 hover:text-white text-xs"
            >
              Dismiss
            </button>
          </div>
        )}

        {savedToast && (
          <div
            data-kc-toast="true"
            className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-[6px] bg-[#1E1E1E] border border-[#16C79A]/50 text-[#17C9A5] text-[13px] font-medium shadow-2xl flex items-center gap-2"
          >
            <Check size={15} />
            <span>{savedToast}</span>
          </div>
        )}

        {/* ACCOUNT SECTION */}
        {activeSection === 'account' && (
          <div>
            {/* Top Storage Summary Card */}
            <section
              data-kc-summary-card="true"
              className="bg-[#1B1B1B] border border-[#2A2A2A] rounded-[8px] px-6 py-5 flex items-center justify-between gap-6 flex-wrap"
            >
              <div className="flex items-center gap-4">
                <CircularGauge percent={usedPct} label={`${usedPct}%`} />
                <div>
                  <p className="text-[13.5px] font-semibold text-white">Storage</p>
                  <p
                    data-kc-usage-text="true"
                    data-high-usage={usedPct >= 80 ? 'true' : undefined}
                    className="text-[13px] text-[#17C9A5] tabular-nums mt-0.5"
                  >
                    {formatBytes(totalOccupiedBytes)} / {formatBytes(limitBytes)}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-4">
                <CircularGauge percent={null} label={String(activeFiles.length)} />
                <div>
                  <p className="text-[13.5px] font-semibold text-white">Active items</p>
                  <p className="text-[13px] text-[#17C9A5] tabular-nums mt-0.5">
                    {activeFiles.length} files · {activeFolders.length} folders
                  </p>
                </div>
              </div>

              <button
                type="button"
                data-kc-upgrade-cta="true"
                onClick={onOpenUpgrade}
                className="h-[40px] px-6 rounded-[4px] bg-[#16C79A] hover:bg-[#13B38A] text-[#09221B] font-bold text-[13.5px] transition-colors whitespace-nowrap"
              >
                Upgrade account
              </button>
            </section>

            {/* Profile Block */}
            <section
              id="settings-profile"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pt-8 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[190px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Profile</h2>
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-4 flex-wrap">
                  <span className="text-[13.5px] font-medium text-white w-28">Profile image</span>

                  <UserAvatar
                    src={profile.avatarUrl}
                    alt={profile.fullName || 'Avatar'}
                    initials={initials}
                    className="w-[68px] h-[68px] text-[20px]"
                  />

                  <input
                    ref={avatarInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleAvatarSelected(f);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    data-kc-subtle-btn="true"
                    disabled={uploadingAvatar}
                    onClick={() => avatarInputRef.current?.click()}
                    className="h-[34px] px-4 rounded-[4px] bg-[#8C8C8C] hover:bg-[#A0A0A0] disabled:opacity-50 text-white text-[13px] font-medium transition-colors whitespace-nowrap"
                  >
                    {uploadingAvatar ? 'Uploading...' : 'Change profile image'}
                  </button>
                </div>

                <div className="border-t border-[#282828] my-5" />

                <form onSubmit={handleSaveProfileDetails} className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
                    <div>
                      <label className="block text-[11.5px] text-[#8A8A8A] mb-1">
                        First name <span className="text-[#EF4444]">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        value={firstName}
                        onChange={(e) => setFirstName(e.target.value)}
                        className="w-full bg-transparent border-b border-[#404040] focus:border-white py-1.5 text-[14px] text-white outline-none transition-colors"
                      />
                    </div>

                    <div>
                      <label className="block text-[11.5px] text-[#8A8A8A] mb-1">
                        Last name <span className="text-[#EF4444]">*</span>
                      </label>
                      <input
                        type="text"
                        value={lastName}
                        onChange={(e) => setLastName(e.target.value)}
                        className="w-full bg-transparent border-b border-[#404040] focus:border-white py-1.5 text-[14px] text-white outline-none transition-colors"
                      />
                    </div>

                    <div>
                      <label className="block text-[11.5px] text-[#8A8A8A] mb-1">Birth date</label>
                      <div className="grid grid-cols-3 gap-2">
                        <input
                          type="number"
                          min={1}
                          max={31}
                          placeholder="DD"
                          value={birthDay}
                          onChange={(e) => setBirthDay(e.target.value.slice(0, 2))}
                          className="w-full bg-transparent border-b border-[#404040] focus:border-white py-1.5 text-[14px] text-white placeholder-[#666666] outline-none tabular-nums"
                        />
                        <input
                          type="number"
                          min={1}
                          max={12}
                          placeholder="MM"
                          value={birthMonth}
                          onChange={(e) => setBirthMonth(e.target.value.slice(0, 2))}
                          className="w-full bg-transparent border-b border-[#404040] focus:border-white py-1.5 text-[14px] text-white placeholder-[#666666] outline-none tabular-nums"
                        />
                        <input
                          type="number"
                          min={1900}
                          max={2026}
                          placeholder="YYYY"
                          value={birthYear}
                          onChange={(e) => setBirthYear(e.target.value.slice(0, 4))}
                          className="w-full bg-transparent border-b border-[#404040] focus:border-white py-1.5 text-[14px] text-white placeholder-[#666666] outline-none tabular-nums"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11.5px] text-[#8A8A8A] mb-1">Country</label>
                      <select
                        value={country}
                        onChange={(e) => setCountry(e.target.value)}
                        className="w-full bg-[#141414] border-b border-[#404040] focus:border-white py-1.5 text-[14px] text-white outline-none transition-colors"
                      >
                        {COUNTRIES.map((c) => (
                          <option key={c} value={c} className="bg-[#1B1B1B] text-white">
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex justify-end pt-1">
                    <button
                      type="submit"
                      data-kc-subtle-btn="true"
                      disabled={savingProfile}
                      className="h-[34px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#3A3A3A] border border-[#3F3F3F] text-white text-[13px] font-medium transition-colors disabled:opacity-50"
                    >
                      {savingProfile ? 'Saving...' : 'Save changes'}
                    </button>
                  </div>
                </form>
              </div>
            </section>

            {/* QR Code Block */}
            <section
              id="settings-qr"
              className="flex flex-col md:flex-row gap-6 md:gap-10 py-8 border-b border-[#282828]"
            >
              <div className="md:w-[190px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white mb-4">QR code</h2>
                <div
                  className={`w-[132px] h-[132px] rounded-[8px] bg-white p-2 flex items-center justify-center overflow-hidden transition-opacity ${
                    qrEnabled ? 'opacity-100' : 'opacity-35 grayscale'
                  }`}
                >
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt="Kadam Cloud QR code"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <span className="text-[11px] text-[#555555]">Generating QR...</span>
                  )}
                </div>
                <p className="text-[12px] text-[#7A7A7A] leading-relaxed mt-3.5">
                  With your QR Code enabled you can share your unique Kadam Cloud link so
                  collaborators can quickly access your profile.
                </p>
              </div>

              <div className="flex-1 min-w-0 divide-y divide-[#282828]">
                <div className="pb-5 flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">Enable QR code</span>
                  <TealSwitch
                    checked={qrEnabled}
                    label="Enable QR code"
                    onChange={(next) => {
                      setQrEnabled(next);
                      persistPreferences({ qrEnabled: next });
                    }}
                  />
                </div>

                <div className="py-5">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[13.5px] font-medium text-white">
                      Automatically accept
                    </span>
                    <TealSwitch
                      checked={qrAutoAccept}
                      label="Automatically accept"
                      onChange={(next) => {
                        setQrAutoAccept(next);
                        persistPreferences({ qrAutoAccept: next });
                      }}
                    />
                  </div>
                  <p className="text-[12px] text-[#7A7A7A] mt-2">
                    Users who scan your QR code can automatically connect with your shared Kadam
                    Cloud profile.
                  </p>
                </div>

                <div className="py-5">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[13.5px] font-medium text-white">Reset QR code</span>
                    <button
                      type="button"
                      data-kc-subtle-btn="true"
                      onClick={handleResetQr}
                      className="h-[34px] px-5 rounded-[4px] bg-[#8C8C8C] hover:bg-[#A0A0A0] text-white text-[13px] font-medium transition-colors"
                    >
                      Reset
                    </button>
                  </div>
                  <p className="text-[12px] text-[#7A7A7A] mt-2">
                    Previous QR code will no longer be valid
                  </p>
                </div>

                <div className="pt-5">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[13.5px] font-medium text-white">QR code link</span>
                    <button
                      type="button"
                      onClick={handleCopyQrLink}
                      className="h-[34px] px-4 rounded-[4px] bg-[#8C8C8C] hover:bg-[#A0A0A0] text-white text-[13px] font-medium transition-colors whitespace-nowrap"
                    >
                      {copiedLink ? 'Copied!' : 'Copy Link'}
                    </button>
                  </div>
                  <p className="text-[12px] text-[#7A7A7A] mt-2 break-all">{qrLink}</p>
                </div>
              </div>
            </section>

            {/* Preferences Block */}
            <section
              id="settings-preferences"
              className="flex flex-col md:flex-row gap-6 md:gap-10 py-8 border-b border-[#282828]"
            >
              <div className="md:w-[190px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Preferences</h2>
              </div>

              <div className="flex-1 min-w-0 divide-y divide-[#282828]">
                <div className="pb-5">
                  <p className="text-[13.5px] font-medium text-white mb-3.5">Appearance</p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3" role="radiogroup">
                    <TealRadio
                      selected={appearance === 'system'}
                      label="System default"
                      onSelect={() => {
                        setAppearance('system');
                        persistPreferences({ appearance: 'system' });
                      }}
                    />
                    <TealRadio
                      selected={appearance === 'light'}
                      label="Light"
                      onSelect={() => {
                        setAppearance('light');
                        persistPreferences({ appearance: 'light' });
                      }}
                    />
                    <TealRadio
                      selected={appearance === 'dark'}
                      label="Dark"
                      onSelect={() => {
                        setAppearance('dark');
                        persistPreferences({ appearance: 'dark' });
                      }}
                    />
                  </div>
                </div>

                <div className="py-5">
                  <p className="text-[13.5px] font-medium text-white mb-3.5">
                    Date and time format
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4" role="radiogroup">
                    <TealRadio
                      selected={dateFormat === 'locale'}
                      label={`Format for my language and country (based on ${country})`}
                      onSelect={() => {
                        setDateFormat('locale');
                        setAppDateFormatMode('locale');
                        persistPreferences({ dateFormat: 'locale' });
                      }}
                    />
                    <TealRadio
                      selected={dateFormat === 'iso'}
                      label="Use the ISO date and time format"
                      onSelect={() => {
                        setDateFormat('iso');
                        setAppDateFormatMode('iso');
                        persistPreferences({ dateFormat: 'iso' });
                      }}
                    />
                  </div>
                </div>

                <div className="py-5">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[13.5px] font-medium text-white">Language</span>
                    <select
                      value={language}
                      aria-label="Language"
                      onChange={(e) => {
                        const next = e.target.value;
                        setLanguage(next);
                        setAppLanguageMode(next);
                        void persistPreferences({ language: next });
                      }}
                      className="bg-[#141414] text-[13.5px] text-white border border-transparent hover:border-[#3A3A3A] rounded px-2 py-1 outline-none cursor-pointer max-w-[220px]"
                    >
                      {INTERNATIONAL_LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code} className="bg-[#1E1E1E] text-white">
                          {lang.nativeName === lang.name
                            ? lang.name
                            : `${lang.nativeName} (${lang.name})`}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="text-[12px] text-[#7A7A7A] mt-2">
                    Choose your preferred display language for Kadam Cloud
                  </p>
                </div>

                <div className="pt-5">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[13.5px] font-medium text-white">Home page</span>
                    <select
                      value={homePage}
                      onChange={(e) => {
                        const next = e.target.value as AppPage;
                        setHomePage(next);
                        persistPreferences({ homePage: next });
                      }}
                      className="bg-[#141414] text-[13.5px] text-white border border-transparent hover:border-[#3A3A3A] rounded px-2 py-1 outline-none cursor-pointer"
                    >
                      {HOME_PAGE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value} className="bg-[#1E1E1E] text-white">
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="text-[12px] text-[#7A7A7A] mt-2">
                    Customise the first page that is shown upon opening Kadam Cloud
                  </p>
                </div>
              </div>
            </section>

            {/* Delete Account Block */}
            <section
              id="settings-delete-account"
              className="flex flex-col md:flex-row items-start justify-between gap-6 pt-8"
            >
              <div className="max-w-md">
                <h2 className="text-[16px] font-semibold text-white mb-2">Delete account</h2>
                <p className="text-[12px] text-[#7A7A7A] leading-relaxed">
                  <span className="text-[#EF4444]">Warning:</span> You will not be able to access
                  your stored cloud files, folders, albums, or shared links after you confirm this
                  action.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDeleteConfirmText('');
                  setDeletePassword('');
                  setDeleteError(null);
                  setDeleteOpen(true);
                }}
                className="h-[38px] px-5 rounded-[4px] bg-[#F87171] hover:bg-[#EF4444] text-white text-[13.5px] font-semibold transition-colors whitespace-nowrap"
              >
                Delete account
              </button>
            </section>
          </div>
        )}

        {/* PLAN SECTION */}
        {activeSection === 'plan' && (
          <div className="space-y-8">
            {/* Top Storage Summary Card */}
            <section className="bg-[#1B1B1B] border border-[#2A2A2A] rounded-[8px] px-6 py-5 flex items-center justify-between gap-6 flex-wrap">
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
                    {activeFiles.length} files · {activeFolders.length} folders
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={onOpenUpgrade}
                className="h-[40px] px-6 rounded-[4px] bg-[#16C79A] hover:bg-[#13B38A] text-[#09221B] font-bold text-[13.5px] transition-colors whitespace-nowrap"
              >
                Upgrade account
              </button>
            </section>

            {/* Account Type 2-column Block */}
            <section
              id="settings-plan-type"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[190px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Account type</h2>
              </div>

              <div className="flex-1 min-w-0 bg-[#1B1B1B] border border-[#2C2C2C] rounded-[8px] p-5 space-y-5">
                <div className="flex items-center justify-between text-[13.5px] pb-4 border-b border-[#2A2A2A]">
                  <span className="font-medium text-white">Plan</span>
                  <span className="text-white">{profile.planName || 'Free'}</span>
                </div>

                <div className="pb-4 border-b border-[#2A2A2A]">
                  <div className="flex items-center justify-between text-[13.5px] mb-3">
                    <span className="font-medium text-white">Storage space</span>
                    <span className="text-white tabular-nums">{formatBytes(limitBytes)}</span>
                  </div>
                  <div className="w-full h-[5px] bg-[#2D2D2D] rounded-full overflow-hidden mb-2.5">
                    <div
                      className="h-full bg-[#38BDF8] rounded-full transition-all"
                      style={{ width: `${Math.max(4, Math.min(100, usedPct))}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11.5px] text-[#8E8E8E] gap-4 flex-wrap">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-[#38BDF8]" />
                      <span className="tabular-nums">{formatBytes(limitBytes)} base quota</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-[#737373]" />
                      <span className="tabular-nums">{formatBytes(totalOccupiedBytes)} used</span>
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between text-[13.5px] pb-4 border-b border-[#2A2A2A]">
                  <span className="font-medium text-white">Renews on</span>
                  <span className="text-[#D4D4D4]">
                    {profile.planName === 'Free' ? 'No billing cycle' : 'Active workspace tier'}
                  </span>
                </div>

                <div className="flex items-center justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={() => onNavigate('home')}
                    className="h-[36px] px-4 rounded-[4px] bg-[#8C8C8C] hover:bg-[#A0A0A0] text-white text-[13px] font-medium transition-colors"
                  >
                    Dashboard
                  </button>
                  <button
                    type="button"
                    onClick={onOpenUpgrade}
                    className="h-[36px] px-4 rounded-[4px] bg-[#16C79A] hover:bg-[#13B38A] text-[#09221B] text-[13px] font-bold transition-colors"
                  >
                    Upgrade account
                  </button>
                </div>
              </div>
            </section>

            {/* Available Plans */}
            <section id="settings-plan-tiers" className="pb-8 border-b border-[#282828] space-y-4">
              <h2 className="text-[16px] font-semibold text-white">Available plans</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {[
                  {
                    name: 'Free',
                    storage: '20 GB',
                    desc: 'Personal cloud drive, photos, and file sharing.',
                  },
                  {
                    name: 'Pro',
                    storage: '200 GB',
                    desc: 'Expanded capacity for HD video playlists and photo archives.',
                  },
                  {
                    name: 'Business',
                    storage: '2 TB',
                    desc: 'High-volume encrypted storage for large document libraries.',
                  },
                ].map((tier) => {
                  const isCurrent = profile.planName === tier.name;
                  return (
                    <div
                      key={tier.name}
                      className={`rounded-[8px] border p-5 flex flex-col justify-between bg-[#1B1B1B] ${
                        isCurrent ? 'border-[#16C79A]' : 'border-[#2C2C2C]'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between">
                          <span className="text-[15px] font-bold text-white">{tier.name}</span>
                          {isCurrent && (
                            <span className="text-[11px] font-semibold text-[#17C9A5]">Current</span>
                          )}
                        </div>
                        <p className="text-[22px] font-bold text-white mt-2 tabular-nums">
                          {tier.storage}
                        </p>
                        <p className="text-[12.5px] text-[#9A9A9A] mt-2 leading-relaxed">
                          {tier.desc}
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={isCurrent || planUpdating === tier.name}
                        onClick={() => handleSelectPlan(tier.name)}
                        className={`mt-5 h-[36px] rounded-[4px] text-[13px] font-semibold transition-colors ${
                          isCurrent
                            ? 'bg-[#262626] text-[#888888] cursor-default'
                            : 'bg-[#16C79A] hover:bg-[#13B38A] text-[#09221B]'
                        }`}
                      >
                        {isCurrent
                          ? 'Active plan'
                          : planUpdating === tier.name
                            ? 'Updating...'
                            : `Select ${tier.name}`}
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Storage & Usage Table */}
            <section id="settings-plan-history" className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-[16px] font-semibold text-white">Storage breakdown</h2>
                <span className="text-[12.5px] text-[#8E8E8E] tabular-nums">
                  Bucket: {storageBucket}
                </span>
              </div>

              <div className="rounded-[8px] border border-[#2C2C2C] bg-[#181818] overflow-hidden">
                <div className="grid grid-cols-4 gap-2 px-3 sm:px-5 py-3 text-[11.5px] sm:text-[12px] text-[#9A9A9A] border-b border-[#262626]">
                  <span>Category</span>
                  <span>Items</span>
                  <span>Used size</span>
                  <span className="text-right">Status</span>
                </div>
                <div className="divide-y divide-[#242424] text-[12px] sm:text-[13px]">
                  {[
                    {
                      label: 'Photos',
                      count: `${activeFiles.filter((f) => f.category === 'image').length} files`,
                      size: formatBytes(photoBytes),
                      status: 'Active',
                    },
                    {
                      label: 'Videos',
                      count: `${activeFiles.filter((f) => f.category === 'video').length} files`,
                      size: formatBytes(videoBytes),
                      status: 'Active',
                    },
                    {
                      label: 'Documents & Other',
                      count: `${activeFiles.filter((f) => f.category !== 'image' && f.category !== 'video').length} files`,
                      size: formatBytes(docsBytes),
                      status: 'Active',
                    },
                    {
                      label: 'Recycle bin',
                      count: `${trashedFiles.length} files`,
                      size: formatBytes(binBytes),
                      status: 'Recoverable',
                    },
                  ].map((row) => (
                    <div key={row.label} className="grid grid-cols-4 gap-2 px-3 sm:px-5 py-3 items-center">
                      <span className="text-white font-medium truncate">{row.label}</span>
                      <span className="text-[#B3B3B3] tabular-nums truncate">{row.count}</span>
                      <span className="text-[#D4D4D4] tabular-nums truncate">{row.size}</span>
                      <span className="text-right text-[#17C9A5] text-[11.5px] sm:text-[12px]">
                        {row.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>
        )}

        {/* NOTIFICATIONS SECTION */}
        {activeSection === 'notifications' && (
          <div className="space-y-10">
            <section
              id="settings-account-notifications"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Account notifications</h2>
              </div>

              <div className="flex-1 min-w-0 space-y-6">
                <div className="pb-4 border-b border-[#282828] flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">
                    Enable all account notifications
                  </span>
                  <TealSwitch
                    checked={notifyUploads && notifyShares && notifyQuota && notifyTrash}
                    label="Enable all account notifications"
                    onChange={(next) => {
                      setNotifyUploads(next);
                      setNotifyShares(next);
                      setNotifyQuota(next);
                      setNotifyTrash(next);
                      persistPreferences({
                        notifyUploads: next,
                        notifyShares: next,
                        notifyQuota: next,
                        notifyTrash: next,
                      });
                    }}
                  />
                </div>

                <div>
                  <h3 className="text-[13.5px] font-semibold text-white mb-2">Cloud drive</h3>
                  <div className="divide-y divide-[#282828]">
                    <div className="py-3.5 flex items-center justify-between gap-4">
                      <span className="text-[13px] text-[#B8B8B8]">
                        File upload completions and progress
                      </span>
                      <TealSwitch
                        checked={notifyUploads}
                        label="File upload completions and progress"
                        onChange={(next) => {
                          setNotifyUploads(next);
                          persistPreferences({ notifyUploads: next });
                        }}
                      />
                    </div>

                    <div className="py-3.5 flex items-center justify-between gap-4">
                      <span className="text-[13px] text-[#B8B8B8]">
                        New shared link activity and views
                      </span>
                      <TealSwitch
                        checked={notifyShares}
                        label="New shared link activity and views"
                        onChange={(next) => {
                          setNotifyShares(next);
                          persistPreferences({ notifyShares: next });
                        }}
                      />
                    </div>

                    <div className="py-3.5 flex items-center justify-between gap-4">
                      <span className="text-[13px] text-[#B8B8B8]">
                        Items moved to Recycle bin
                      </span>
                      <TealSwitch
                        checked={notifyTrash}
                        label="Items moved to Recycle bin"
                        onChange={(next) => {
                          setNotifyTrash(next);
                          persistPreferences({ notifyTrash: next });
                        }}
                      />
                    </div>

                    <div className="py-3.5 flex items-center justify-between gap-4">
                      <span className="text-[13px] text-[#B8B8B8]">
                        Storage quota capacity alerts
                      </span>
                      <TealSwitch
                        checked={notifyQuota}
                        label="Storage quota capacity alerts"
                        onChange={(next) => {
                          setNotifyQuota(next);
                          persistPreferences({ notifyQuota: next });
                        }}
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <h3 className="text-[13.5px] font-semibold text-white mb-2">
                    Browser &amp; desktop
                  </h3>
                  <div className="py-3.5 flex items-center justify-between gap-4">
                    <span className="text-[13px] text-[#B8B8B8]">Desktop notifications</span>
                    <TealSwitch
                      checked={notifyDesktop}
                      label="Desktop notifications"
                      onChange={async (next) => {
                        if (next && 'Notification' in window && Notification.permission === 'default') {
                          await Notification.requestPermission().catch(() => {});
                        }
                        setNotifyDesktop(next);
                        persistPreferences({ notifyDesktop: next });
                      }}
                    />
                  </div>
                  <div className="mt-2 rounded-[6px] bg-[#104A73]/55 border border-[#1E6FA8] px-4 py-3 text-[12px] text-[#D8EEFF] leading-relaxed">
                    To receive desktop notifications from Kadam Cloud, make sure notifications are
                    enabled in your browser and system settings.
                  </div>
                </div>
              </div>
            </section>

            <section
              id="settings-email-notifications"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-6"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white mb-2.5">Email notifications</h2>
                <p className="text-[12px] text-[#7A7A7A] leading-relaxed mb-4">
                  Kadam Cloud occasionally sends emails to keep you informed about the status of your
                  account. You can choose which notification emails you receive.
                </p>
                <div className="rounded-[6px] bg-[#104A73]/60 border border-[#1E6FA8] px-3.5 py-2.5 flex items-start gap-2.5 text-[12px] text-[#E0F2FE] leading-snug">
                  <Info size={16} className="text-white shrink-0 mt-0.5" />
                  <span>Critical security emails cannot be disabled.</span>
                </div>
              </div>

              <div className="flex-1 min-w-0 space-y-6">
                <div className="pb-4 border-b border-[#282828] flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">
                    Enable all email notifications
                  </span>
                  <TealSwitch
                    checked={emailAll}
                    label="Enable all email notifications"
                    onChange={(next) => {
                      setEmailAll(next);
                      setEmailShares(next);
                      setEmailActivity(next);
                      setEmailQuota(next);
                      persistPreferences({
                        emailAll: next,
                        emailShares: next,
                        emailActivity: next,
                        emailQuota: next,
                      });
                    }}
                  />
                </div>

                <div>
                  <h3 className="text-[13.5px] font-semibold text-white mb-2">Shared items</h3>
                  <div className="py-3.5 border-b border-[#282828] flex items-center justify-between gap-4">
                    <span className="text-[13px] text-[#B8B8B8]">
                      Someone accesses a public shared folder or file link
                    </span>
                    <TealSwitch
                      checked={emailShares}
                      label="Shared link access emails"
                      onChange={(next) => {
                        setEmailShares(next);
                        persistPreferences({ emailShares: next });
                      }}
                    />
                  </div>
                </div>

                <div>
                  <h3 className="text-[13.5px] font-semibold text-white mb-2">Account activity</h3>
                  <div className="py-3.5 border-b border-[#282828] flex items-center justify-between gap-4">
                    <span className="text-[13px] text-[#B8B8B8]">
                      Weekly cloud storage and backup activity summary
                    </span>
                    <TealSwitch
                      checked={emailActivity}
                      label="Weekly activity summary emails"
                      onChange={(next) => {
                        setEmailActivity(next);
                        persistPreferences({ emailActivity: next });
                      }}
                    />
                  </div>
                </div>

                <div>
                  <h3 className="text-[13.5px] font-semibold text-white mb-2">
                    Storage quota warnings
                  </h3>
                  <div className="py-3.5 flex items-center justify-between gap-4">
                    <span className="text-[13px] text-[#B8B8B8]">Almost over quota warnings</span>
                    <TealSwitch
                      checked={emailQuota}
                      label="Almost over quota warnings"
                      onChange={(next) => {
                        setEmailQuota(next);
                        persistPreferences({ emailQuota: next });
                      }}
                    />
                  </div>
                  <div className="mt-2 rounded-[6px] bg-[#104A73]/60 border border-[#1E6FA8] px-3.5 py-2.5 flex items-center gap-2.5 text-[12px] text-[#E0F2FE]">
                    <Info size={16} className="text-white shrink-0" />
                    <span>Note: exceeding your quota will always generate a warning.</span>
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* SECURITY SECTION */}
        {activeSection === 'security' && (
          <div className="space-y-8">
            {/* Change password */}
            <section
              id="settings-change-password"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Change password</h2>
              </div>

              <form onSubmit={handlePasswordSubmit} className="flex-1 min-w-0 space-y-4">
                {pwError && (
                  <div className="px-3.5 py-2 rounded-[4px] bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[13px]">
                    {pwError}
                  </div>
                )}
                {pwMessage && (
                  <div className="px-3.5 py-2 rounded-[4px] bg-[#16A34A]/15 border border-[#16A34A]/40 text-[#86EFAC] text-[13px]">
                    {pwMessage}
                  </div>
                )}

                <div>
                  <input
                    type="password"
                    required
                    placeholder="Current password"
                    value={currentPasswordForPw}
                    onChange={(e) => setCurrentPasswordForPw(e.target.value)}
                    className="w-full bg-transparent border-b border-[#404040] focus:border-white py-2 text-[14px] text-white placeholder-[#777777] outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                  <div className="relative">
                    <input
                      type={showNewPw ? 'text' : 'password'}
                      required
                      minLength={PASSWORD_MIN_LENGTH}
                      placeholder="New password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full bg-transparent border-b border-[#404040] focus:border-white py-2 pr-8 text-[14px] text-white placeholder-[#777777] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPw((v) => !v)}
                      aria-label="Toggle password visibility"
                      className="absolute right-1 top-2 text-[#8E8E8E] hover:text-white"
                    >
                      {showNewPw ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>

                  <div className="relative">
                    <input
                      type={showConfirmPw ? 'text' : 'password'}
                      required
                      minLength={PASSWORD_MIN_LENGTH}
                      placeholder="Confirm new password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="w-full bg-transparent border-b border-[#404040] focus:border-white py-2 pr-8 text-[14px] text-white placeholder-[#777777] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPw((v) => !v)}
                      aria-label="Toggle confirm password visibility"
                      className="absolute right-1 top-2 text-[#8E8E8E] hover:text-white"
                    >
                      {showConfirmPw ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                <p className="text-[11.5px] text-[#8E8E8E]">{PASSWORD_POLICY_HINT}</p>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={pwLoading}
                    className="h-[34px] px-4 rounded-[4px] bg-[#8C8C8C] hover:bg-[#A0A0A0] disabled:opacity-50 text-white text-[13px] font-medium transition-colors"
                  >
                    {pwLoading ? 'Updating...' : 'Update password'}
                  </button>
                </div>
              </form>
            </section>

            {/* Change email address */}
            <section
              id="settings-change-email"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Change email address</h2>
              </div>

              <form onSubmit={handleEmailSubmit} className="flex-1 min-w-0 space-y-4">
                {emailErr && (
                  <div className="px-3.5 py-2 rounded-[4px] bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[13px]">
                    {emailErr}
                  </div>
                )}
                {emailMsg && (
                  <div className="px-3.5 py-2 rounded-[4px] bg-[#16A34A]/15 border border-[#16A34A]/40 text-[#86EFAC] text-[13px]">
                    {emailMsg}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 items-end">
                  <div>
                    <label className="block text-[11.5px] text-[#8A8A8A] mb-1">
                      Current email address
                    </label>
                    <input
                      type="email"
                      disabled
                      value={profile.email}
                      className="w-full bg-transparent border-b border-[#333333] py-1.5 text-[14px] text-[#D4D4D4] outline-none"
                    />
                  </div>

                  <div>
                    <input
                      type="email"
                      required
                      placeholder="New email address"
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      className="w-full bg-transparent border-b border-[#404040] focus:border-white py-1.5 text-[14px] text-white placeholder-[#777777] outline-none"
                    />
                  </div>
                </div>

                <div>
                  <input
                    type="password"
                    required
                    placeholder="Current password to confirm email change"
                    value={currentPasswordForEmail}
                    onChange={(e) => setCurrentPasswordForEmail(e.target.value)}
                    className="w-full bg-transparent border-b border-[#404040] focus:border-white py-1.5 text-[14px] text-white placeholder-[#777777] outline-none"
                  />
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={emailLoading || !currentPasswordForEmail}
                    className="h-[34px] px-4 rounded-[4px] bg-[#8C8C8C] hover:bg-[#A0A0A0] disabled:opacity-50 text-white text-[13px] font-medium transition-colors"
                  >
                    {emailLoading ? 'Sending...' : 'Update email'}
                  </button>
                </div>
              </form>
            </section>

            {/* Personal data & Metadata */}
            <section
              id="settings-personal-data"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Metadata &amp; Data</h2>
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">
                    Download your personal data
                  </span>
                  <button
                    type="button"
                    onClick={handleDownloadPersonalData}
                    className="h-[34px] px-4 rounded-[4px] bg-[#8C8C8C] hover:bg-[#A0A0A0] text-white text-[13px] font-medium transition-colors"
                  >
                    Download
                  </button>
                </div>
                <p className="text-[12px] text-[#7A7A7A] mt-2">
                  Note: This provides your Kadam Cloud account and file metadata JSON export.
                </p>
              </div>
            </section>

            {/* Session History */}
            <section id="settings-session-history" className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-[16px] font-semibold text-white">Session history</h2>
                <span className="text-[12.5px] text-[#B3B3B3]">Active session</span>
              </div>

              <div className="rounded-[8px] border border-[#2C2C2C] bg-[#181818] overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[540px]">
                  <thead>
                    <tr className="border-b border-[#262626] text-[12px] text-[#9A9A9A]">
                      <th className="py-3 px-4 font-medium">Client</th>
                      <th className="py-3 px-4 font-medium">Country</th>
                      <th className="py-3 px-4 font-medium">Most recent activity</th>
                      <th className="py-3 px-4 font-medium text-right">Session status</th>
                    </tr>
                  </thead>
                  <tbody className="text-[13px]">
                    <tr className="hover:bg-[#1F1F1F]">
                      <td className="py-3.5 px-4 flex items-center gap-2.5 text-white">
                        <Monitor size={15} className="text-[#38BDF8] shrink-0" />
                        <span>{browserLabel}</span>
                      </td>
                      <td className="py-3.5 px-4 text-[#D4D4D4]">
                        <span className="inline-flex items-center gap-1.5">
                          <Globe size={13} className="text-[#9A9A9A]" />
                          <span>{country}</span>
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-[#B3B3B3] tabular-nums">
                        {formatDateTime(new Date().toISOString())}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <div className="inline-flex items-center gap-2">
                          <span className="px-2.5 py-0.5 rounded-full bg-[#22C55E] text-white text-[11.5px] font-semibold">
                            Current
                          </span>
                          <button
                            type="button"
                            onClick={onSignOut}
                            className="px-2.5 py-1 rounded-[4px] bg-[#6B6B6B] hover:bg-[#828282] text-white text-[12px] font-medium inline-flex items-center gap-1"
                          >
                            <LogOut size={12} />
                            <span>Log out</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onSignOut}
                  className="h-[38px] px-5 rounded-[4px] bg-[#F87171] hover:bg-[#EF4444] text-white text-[13.5px] font-semibold transition-colors"
                >
                  Log out of session
                </button>
              </div>
            </section>
          </div>
        )}

        {/* FILE MANAGEMENT SECTION */}
        {activeSection === 'files' && (
          <div className="space-y-8">
            {/* File versioning */}
            <section
              id="settings-versioning"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">File versioning</h2>
              </div>

              <div className="flex-1 min-w-0 divide-y divide-[#282828]">
                <div className="pb-5">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[13.5px] font-medium text-white">
                      Enable file versioning
                    </span>
                    <TealSwitch
                      checked={enableVersioning}
                      label="Enable file versioning"
                      onChange={(next) => {
                        setEnableVersioning(next);
                        persistPreferences({ enableVersioning: next });
                      }}
                    />
                  </div>
                  <p className="text-[12px] text-[#7A7A7A] mt-2">
                    Disabling file versioning does not prevent contacts from adding new versions in
                    shared folders.
                  </p>
                </div>

                <div className="pt-5 space-y-3">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[13.5px] font-medium text-white">
                      Delete all older versions of my files
                    </span>
                    <button
                      type="button"
                      disabled
                      className="h-[34px] px-4 rounded-[4px] bg-[#262626] text-[#666666] text-[13px] font-medium cursor-not-allowed"
                    >
                      Delete
                    </button>
                  </div>
                  <div className="rounded-[6px] bg-[#104A73]/80 border border-[#1E6FA8] px-4 py-2.5 inline-flex items-center gap-2.5 text-[12.5px] text-white">
                    <Info size={16} className="text-white shrink-0" />
                    <span>You have 0 file versions, taking up a total of 0 B.</span>
                  </div>
                  <p className="text-[12px] text-[#7A7A7A]">
                    All current files will remain. Only historic versions of your files will be
                    deleted.
                  </p>
                </div>
              </div>
            </section>

            {/* Rewind */}
            <section
              id="settings-rewind"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Rewind</h2>
              </div>

              <div className="flex-1 min-w-0 space-y-3.5">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">Enable Rewind</span>
                  <span className="px-2 py-0.5 rounded-[4px] border border-[#F43F5E]/60 text-[#FB7185] text-[11px] font-semibold">
                    Pro only
                  </span>
                </div>
                <p className="text-[12px] text-[#7A7A7A]">
                  Rewind lets you restore deleted files and folders from a previous date.{' '}
                  <button
                    type="button"
                    onClick={() => onNavigate('bin')}
                    className="text-[#38BDF8] hover:underline"
                  >
                    Open Recycle bin
                  </button>
                </p>
                <div className="rounded-[6px] bg-[#104A73]/80 border border-[#1E6FA8] px-4 py-3 inline-flex items-center gap-4 flex-wrap">
                  <div className="flex items-center gap-2.5 text-[12.5px] text-white">
                    <Info size={16} className="text-white shrink-0" />
                    <span>Want to use Rewind to restore data?</span>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenUpgrade}
                    className="h-[34px] px-4 rounded-[4px] bg-[#16C79A] hover:bg-[#13B38A] text-[#09221B] text-[13px] font-bold transition-colors whitespace-nowrap"
                  >
                    Upgrade to Pro
                  </button>
                </div>
              </div>
            </section>

            {/* Recycle bin settings */}
            <section
              id="settings-bin"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Recycle bin settings</h2>
              </div>

              <div className="flex-1 min-w-0 space-y-4">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-[13.5px] font-medium text-white">
                    Remove files older than
                  </span>
                  <input
                    type="number"
                    min={7}
                    max={30}
                    value={binRetentionDays}
                    onChange={(e) => {
                      const val = Math.max(7, Math.min(30, Number(e.target.value) || 7));
                      setBinRetentionDays(val);
                    }}
                    onBlur={() => persistPreferences({ binRetentionDays })}
                    className="w-16 h-[34px] px-2 bg-[#4A4A4A] rounded-[4px] text-center text-[13.5px] text-white font-semibold outline-none tabular-nums"
                  />
                  <span className="text-[13.5px] font-medium text-white">days</span>
                </div>

                <p className="text-[12px] text-[#7A7A7A] leading-relaxed">
                  Currently holding {trashedFiles.length} items ({formatBytes(binBytes)}). The
                  minimum retention period is 7 days and the maximum period is 30 days.
                </p>

                <div className="rounded-[6px] bg-[#104A73]/55 border border-[#1E6FA8] px-4 py-3 flex items-center justify-between gap-4 flex-wrap">
                  <div className="flex items-center gap-2.5 text-[12.5px] text-[#E0F2FE]">
                    <Info size={16} className="text-white shrink-0" />
                    <span>Manage or restore deleted files in your Recycle bin.</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('bin')}
                    className="h-[34px] px-4 rounded-[4px] bg-[#16C79A] hover:bg-[#13B38A] text-[#09221B] text-[13px] font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <Trash2 size={14} />
                    <span>Open Recycle bin</span>
                  </button>
                </div>
              </div>
            </section>

            {/* Customisation */}
            <section
              id="settings-customisation"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Customisation</h2>
              </div>

              <div className="flex-1 min-w-0 divide-y divide-[#282828]">
                <div className="pb-5 space-y-3">
                  <div>
                    <p className="text-[13.5px] font-medium text-white">Sorting preferences</p>
                    <p className="text-[12px] text-[#7A7A7A] mt-0.5">
                      Choose how folder sorting is applied
                    </p>
                  </div>
                  <div className="space-y-2.5" role="radiogroup">
                    <TealRadio
                      selected={sortScope === 'folder'}
                      label="Individual folder — apply the sorting (name, date added) to that folder only"
                      onSelect={() => {
                        setSortScope('folder');
                        persistPreferences({ sortScope: 'folder' });
                      }}
                    />
                    <TealRadio
                      selected={sortScope === 'all'}
                      label="All folders — apply the sorting across all folders"
                      onSelect={() => {
                        setSortScope('all');
                        persistPreferences({ sortScope: 'all' });
                      }}
                    />
                  </div>
                </div>

                <div className="py-5 space-y-3">
                  <div>
                    <p className="text-[13.5px] font-medium text-white">Layout preferences</p>
                    <p className="text-[12px] text-[#7A7A7A] mt-0.5">
                      Choose how files and folders are displayed across Cloud drive
                    </p>
                  </div>
                  <div className="space-y-2.5" role="radiogroup">
                    <TealRadio
                      selected={defaultView === 'list'}
                      label="List view — show detailed Name, Date added, Type, and Size columns"
                      onSelect={() => handleSaveView('list')}
                    />
                    <TealRadio
                      selected={defaultView === 'grid'}
                      label="Grid view — show large thumbnail cards across folders and media"
                      onSelect={() => handleSaveView('grid')}
                    />
                  </div>
                </div>

                <div className="py-5">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                      <span className="text-[13.5px] font-medium text-white">
                        Subfolder gallery view
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-[#E5E5E5] text-[#141414] text-[10.5px] font-semibold">
                        New
                      </span>
                    </div>
                    <TealSwitch
                      checked={subfolderGalleryView}
                      label="Subfolder gallery view"
                      onChange={(next) => {
                        setSubfolderGalleryView(next);
                        persistPreferences({ subfolderGalleryView: next });
                      }}
                    />
                  </div>
                  <p className="text-[12px] text-[#7A7A7A] mt-1.5">
                    Images and videos from subfolders will also be included when in Photos &amp;
                    Videos view
                  </p>
                </div>

                <div className="py-5">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[13.5px] font-medium text-white">
                      Show recent activity
                    </span>
                    <TealSwitch
                      checked={showRecentActivity}
                      label="Show recent activity"
                      onChange={(next) => {
                        setShowRecentActivity(next);
                        persistPreferences({ showRecentActivity: next });
                      }}
                    />
                  </div>
                  <p className="text-[12px] text-[#7A7A7A] mt-1.5">
                    Display recent file edits inside Recents view
                  </p>
                </div>

                <div className="pt-5">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[13.5px] font-medium text-white">
                      Show label colour on folders
                    </span>
                    <TealSwitch
                      checked={folderColorLabels}
                      label="Show label colour on folders"
                      onChange={(next) => {
                        setFolderColorLabels(next);
                        persistPreferences({ folderColorLabels: next });
                      }}
                    />
                  </div>
                  <p className="text-[12px] text-[#7A7A7A] mt-1.5">
                    Folders display classic amber &amp; camera badge colors in Cloud drive
                  </p>
                </div>
              </div>
            </section>

            {/* Confirmation or warning dialogues */}
            <section
              id="settings-dialogues"
              className="flex flex-col md:flex-row gap-6 md:gap-10"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white mb-2">
                  Confirmation or warning dialogues
                </h2>
                <p className="text-[12px] text-[#7A7A7A] leading-relaxed">
                  Kadam Cloud warns or asks you to confirm some actions, such as deleting a file,
                  before completing them.
                </p>
              </div>

              <div className="flex-1 min-w-0 divide-y divide-[#282828]">
                <div className="pb-4 flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">
                    Drag and drop to upload
                  </span>
                  <TealSwitch
                    checked={confirmDragUpload}
                    label="Drag and drop to upload"
                    onChange={(next) => {
                      setConfirmDragUpload(next);
                      persistPreferences({ confirmDragUpload: next });
                    }}
                  />
                </div>

                <div className="py-4 flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">
                    Moving items to the Recycle bin
                  </span>
                  <TealSwitch
                    checked={confirmTrashMove}
                    label="Moving items to the Recycle bin"
                    onChange={(next) => {
                      setConfirmTrashMove(next);
                      persistPreferences({ confirmTrashMove: next });
                    }}
                  />
                </div>

                <div className="py-4 flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">
                    Confirming before emptying Recycle bin
                  </span>
                  <TealSwitch
                    checked={confirmEmptyBin}
                    label="Confirming before emptying Recycle bin"
                    onChange={(next) => {
                      setConfirmEmptyBin(next);
                      persistPreferences({ confirmEmptyBin: next });
                    }}
                  />
                </div>

                <div className="pt-4 flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">Removing a link</span>
                  <TealSwitch
                    checked={confirmRemoveShare}
                    label="Removing a link"
                    onChange={(next) => {
                      setConfirmRemoveShare(next);
                      persistPreferences({ confirmRemoveShare: next });
                    }}
                  />
                </div>
              </div>
            </section>
          </div>
        )}

        {/* TRANSFERS SECTION */}
        {activeSection === 'transfers' && (
          <div className="space-y-8">
            {/* Top Storage & Transfer Summary Card */}
            <section className="bg-[#1B1B1B] border border-[#2A2A2A] rounded-[8px] px-6 py-5 flex items-center justify-between gap-6 flex-wrap">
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
                <CircularGauge percent={null} label="---" />
                <div>
                  <p className="text-[13.5px] font-semibold text-white">Transfer</p>
                  <p className="text-[13px] text-[#17C9A5] tabular-nums mt-0.5">
                    {formatBytes(usedBytes)} active
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={onOpenUpgrade}
                className="h-[40px] px-6 rounded-[4px] bg-[#16C79A] hover:bg-[#13B38A] text-[#09221B] font-bold text-[13.5px] transition-colors whitespace-nowrap"
              >
                Upgrade account
              </button>
            </section>

            {/* Upload and download */}
            <section
              id="settings-transfers-ud"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Upload and download</h2>
              </div>

              <div className="flex-1 min-w-0 divide-y divide-[#282828]">
                <div className="pb-6 space-y-3">
                  <p className="text-[13.5px] font-medium text-white">
                    Grant your transfer quota to users downloading your links:
                  </p>
                  <div>
                    <div className="w-full h-[6px] rounded-full bg-[#3A3A3A]" />
                    <div className="flex items-center justify-between text-[11.5px] text-[#8E8E8E] mt-1.5 tabular-nums">
                      <span>0%</span>
                      <span>100%</span>
                    </div>
                  </div>
                  <div className="rounded-[6px] bg-[#104A73]/80 border border-[#1E6FA8] px-4 py-2.5 inline-flex items-center gap-4 flex-wrap">
                    <div className="flex items-center gap-2.5 text-[12.5px] text-white">
                      <Info size={16} className="text-white shrink-0" />
                      <span>Do you want this feature?</span>
                    </div>
                    <button
                      type="button"
                      onClick={onOpenUpgrade}
                      className="h-[34px] px-4 rounded-[4px] bg-[#16C79A] hover:bg-[#13B38A] text-[#09221B] text-[13px] font-bold transition-colors whitespace-nowrap"
                    >
                      Upgrade to Pro
                    </button>
                  </div>
                </div>

                <div className="py-6 space-y-2">
                  <p className="text-[13.5px] font-medium text-white">
                    Number of parallel upload connections
                  </p>
                  <p className="text-[12px] text-[#7A7A7A]">
                    Sets the number of connections used for uploading batches of files.
                  </p>
                  <SteppedSlider
                    ariaLabel="Number of parallel upload connections"
                    ticks={[4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32]}
                    value={parallelUploads}
                    fillColor="#38BDF8"
                    onChange={(next) => {
                      setParallelUploads(next);
                      persistPreferences({ parallelUploads: next });
                    }}
                  />
                </div>

                <div className="pt-6 space-y-2">
                  <p className="text-[13.5px] font-medium text-white">
                    Number of parallel download connections
                  </p>
                  <p className="text-[12px] text-[#7A7A7A]">
                    Sets the number of connections used for downloading. Doesn&apos;t affect how
                    many transfers run in parallel.
                  </p>
                  <SteppedSlider
                    ariaLabel="Number of parallel download connections"
                    ticks={[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]}
                    value={parallelDownloads}
                    fillColor="#16C79A"
                    onChange={(next) => {
                      setParallelDownloads(next);
                      persistPreferences({ parallelDownloads: next });
                    }}
                  />
                </div>
              </div>
            </section>

            {/* Transfer tools */}
            <section
              id="settings-transfers-tools"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Transfer tools</h2>
              </div>

              <div className="flex-1 min-w-0 space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">
                    Kadam Cloud Web Batching
                  </span>
                  <TealSwitch
                    checked={desktopTransferSync}
                    label="Kadam Cloud Web Batching"
                    onChange={(next) => {
                      setDesktopTransferSync(next);
                      persistPreferences({ desktopTransferSync: next });
                    }}
                  />
                </div>
                <p className="text-[12px] text-[#7A7A7A]">
                  Transfer multi-file selections concurrently in Kadam Cloud Web.
                </p>
                <div className="rounded-[6px] bg-[#104A73]/80 border border-[#1E6FA8] px-4 py-3 inline-flex items-center gap-4 flex-wrap">
                  <div className="flex items-center gap-2.5 text-[12.5px] text-white">
                    <RefreshCw size={16} className="text-white shrink-0" />
                    <span>Drag and drop files directly in Cloud drive for quick transfers.</span>
                  </div>
                  <button
                    type="button"
                    onClick={onBackToDrive}
                    className="h-[34px] px-4 rounded-[4px] bg-[#16C79A] hover:bg-[#13B38A] text-[#09221B] text-[13px] font-bold transition-colors whitespace-nowrap"
                  >
                    Open Drive
                  </button>
                </div>
              </div>
            </section>

            {/* Import history */}
            <section id="settings-transfers-history" className="space-y-4">
              <div>
                <h2 className="text-[16px] font-semibold text-white">Import history</h2>
                <p className="text-[12px] text-[#7A7A7A] mt-1">
                  View your recent file uploads and storage imports
                </p>
              </div>

              <div className="rounded-[8px] border border-[#2C2C2C] bg-[#181818] overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[460px]">
                  <thead>
                    <tr className="border-b border-[#262626] text-[12px] text-[#E5E5E5]">
                      <th className="py-3 px-5 font-medium">File</th>
                      <th className="py-3 px-5 font-medium">Start date</th>
                      <th className="py-3 px-5 font-medium text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#242424] text-[12.5px]">
                    {activeFiles.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="py-5 text-center text-[#A3A3A3]">
                          No history
                        </td>
                      </tr>
                    ) : (
                      activeFiles.slice(0, 6).map((file) => (
                        <tr key={file.id} className="hover:bg-[#1F1F1F]">
                          <td className="py-3 px-5 text-white font-medium truncate max-w-[260px]">
                            {file.name}
                          </td>
                          <td className="py-3 px-5 text-[#B3B3B3] tabular-nums">
                            {formatDateTime(file.createdAt)}
                          </td>
                          <td className="py-3 px-5 text-right text-[#17C9A5]">Completed</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* CONTACTS AND NOTES SECTION */}
        {activeSection === 'contacts' && (
          <div className="space-y-8">
            {/* Status settings */}
            <section
              id="settings-status"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Status settings</h2>
              </div>

              <div className="flex-1 min-w-0 divide-y divide-[#282828]">
                <div className="pb-5 space-y-3.5">
                  <p className="text-[13.5px] font-medium text-white">Status appearance</p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4" role="radiogroup">
                    {(
                      [
                        { id: 'online', label: 'Online' },
                        { id: 'away', label: 'Away' },
                        { id: 'busy', label: 'Busy' },
                        { id: 'offline', label: 'Offline' },
                      ] as const
                    ).map((opt) => (
                      <TealRadio
                        key={opt.id}
                        selected={presenceStatus === opt.id}
                        label={opt.label}
                        onSelect={() => {
                          setPresenceStatus(opt.id);
                          persistPreferences({ presenceStatus: opt.id });
                        }}
                      />
                    ))}
                  </div>
                </div>

                <div className="py-5 flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">
                    Always show selected status appearance, even when I disconnect.
                  </span>
                  <TealSwitch
                    checked={alwaysShowStatus}
                    label="Always show selected status appearance"
                    onChange={(next) => {
                      setAlwaysShowStatus(next);
                      persistPreferences({ alwaysShowStatus: next });
                    }}
                  />
                </div>

                <div className="py-5">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[13.5px] font-medium text-white">Show last seen</span>
                    <TealSwitch
                      checked={showLastSeen}
                      label="Show last seen"
                      onChange={(next) => {
                        setShowLastSeen(next);
                        persistPreferences({ showLastSeen: next });
                      }}
                    />
                  </div>
                  <p className="text-[12px] text-[#7A7A7A] mt-2">
                    Allow your contacts to see the last time you were active on Kadam Cloud.
                  </p>
                </div>

                <div className="pt-5">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[13.5px] font-medium text-white">Auto-away</span>
                    <TealSwitch
                      checked={autoAwayEnabled}
                      label="Auto-away"
                      onChange={(next) => {
                        setAutoAwayEnabled(next);
                        persistPreferences({ autoAwayEnabled: next });
                      }}
                    />
                  </div>
                  <div className="flex items-center gap-2.5 flex-wrap mt-2.5 text-[12.5px] text-[#B3B3B3]">
                    <span>Set status as Away after</span>
                    <input
                      type="number"
                      min={0}
                      max={23}
                      value={autoAwayHours}
                      onChange={(e) =>
                        setAutoAwayHours(Math.max(0, Math.min(23, Number(e.target.value) || 0)))
                      }
                      onBlur={() => persistPreferences({ autoAwayHours })}
                      className="w-11 h-7 bg-[#2C2C2C] rounded-[4px] text-center text-white font-semibold tabular-nums outline-none"
                    />
                    <span>hours</span>
                    <input
                      type="number"
                      min={1}
                      max={59}
                      value={autoAwayMinutes}
                      onChange={(e) =>
                        setAutoAwayMinutes(
                          Math.max(1, Math.min(59, Number(e.target.value) || 5))
                        )
                      }
                      onBlur={() => persistPreferences({ autoAwayMinutes })}
                      className="w-11 h-7 bg-[#424242] rounded-[4px] text-center text-white font-semibold tabular-nums outline-none"
                    />
                    <span>minutes of inactivity.</span>
                  </div>
                </div>
              </div>
            </section>

            {/* Notes list view */}
            <section
              id="settings-notes-view"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Notes list view</h2>
              </div>

              <div className="flex-1 min-w-0 space-y-3">
                <p className="text-[13.5px] font-medium text-white">Display mode</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <button
                    type="button"
                    onClick={() => {
                      setNotesListView('preview');
                      persistPreferences({ notesListView: 'preview' });
                    }}
                    className="text-left group"
                  >
                    <div
                      className={`relative rounded-[6px] p-3 bg-[#1B1B1B] border transition-colors space-y-2.5 ${
                        notesListView === 'preview'
                          ? 'border-[#16C79A]'
                          : 'border-[#333333] group-hover:border-[#555555]'
                      }`}
                    >
                      {notesListView === 'preview' && (
                        <span className="absolute top-2.5 right-2.5 w-4 h-4 rounded-full bg-[#16C79A] text-[#09221B] flex items-center justify-center">
                          <Check size={11} className="stroke-[3]" />
                        </span>
                      )}
                      <div className="flex items-center gap-2.5">
                        <span className="w-7 h-7 rounded-[4px] bg-[#38BDF8] text-[#082F49] text-[12px] font-bold flex items-center justify-center">
                          B
                        </span>
                        <div className="min-w-0">
                          <p className="text-[12.5px] font-semibold text-white leading-tight">
                            Project checklist
                          </p>
                          <p className="text-[11px] text-[#9A9A9A] truncate">
                            Review Q4 assets in Cloud drive
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="w-7 h-7 rounded-[4px] bg-[#22D3EE] text-[#083344] text-[12px] font-bold flex items-center justify-center">
                          K
                        </span>
                        <div className="min-w-0">
                          <p className="text-[12.5px] font-semibold text-white leading-tight">
                            Shared folder link
                          </p>
                          <p className="text-[11px] text-[#9A9A9A] truncate">
                            Share trip photos album tonight
                          </p>
                        </div>
                      </div>
                    </div>
                    <span className="block text-[12px] text-[#9A9A9A] mt-2">
                      Show note preview
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setNotesListView('compact');
                      persistPreferences({ notesListView: 'compact' });
                    }}
                    className="text-left group"
                  >
                    <div
                      className={`relative rounded-[6px] p-3 bg-[#1B1B1B] border transition-colors space-y-2.5 ${
                        notesListView === 'compact'
                          ? 'border-[#16C79A]'
                          : 'border-[#333333] group-hover:border-[#555555]'
                      }`}
                    >
                      {notesListView === 'compact' && (
                        <span className="absolute top-2.5 right-2.5 w-4 h-4 rounded-full bg-[#16C79A] text-[#09221B] flex items-center justify-center">
                          <Check size={11} className="stroke-[3]" />
                        </span>
                      )}
                      <div className="flex items-center gap-2.5">
                        <span className="w-7 h-7 rounded-[4px] bg-[#38BDF8] text-[#082F49] text-[12px] font-bold flex items-center justify-center">
                          B
                        </span>
                        <p className="text-[12.5px] font-semibold text-white">Project checklist</p>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="w-7 h-7 rounded-[4px] bg-[#22D3EE] text-[#083344] text-[12px] font-bold flex items-center justify-center">
                          K
                        </span>
                        <p className="text-[12.5px] font-semibold text-white">Shared folder link</p>
                      </div>
                    </div>
                    <span className="block text-[12px] text-[#9A9A9A] mt-2">
                      Compact view
                    </span>
                  </button>
                </div>
              </div>
            </section>

            {/* Enable sent link previews */}
            <section
              id="settings-link-previews"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Enable sent link previews</h2>
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">
                    Enable sent link previews
                  </span>
                  <TealSwitch
                    checked={enableLinkPreviews}
                    label="Enable sent link previews"
                    onChange={(next) => {
                      setEnableLinkPreviews(next);
                      persistPreferences({ enableLinkPreviews: next });
                    }}
                  />
                </div>
                <p className="text-[12px] text-[#7A7A7A] mt-2 leading-relaxed">
                  Displays clickable link chips for URLs saved inside your Notes panel.
                </p>
              </div>
            </section>

            {/* Do not disturb */}
            <section
              id="settings-dnd"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Do not disturb</h2>
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">
                    Enable &ldquo;Do not disturb&rdquo;
                  </span>
                  <TealSwitch
                    checked={doNotDisturb}
                    label="Enable Do not disturb"
                    onChange={(next) => {
                      setDoNotDisturb(next);
                      persistPreferences({ doNotDisturb: next });
                    }}
                  />
                </div>
                <p className="text-[12px] text-[#7A7A7A] mt-2 leading-relaxed">
                  Enabling &ldquo;Do not disturb&rdquo; mutes activity alerts until disabled.
                </p>
              </div>
            </section>

            {/* Contact verification */}
            <section
              id="settings-contact-verify"
              className="flex flex-col md:flex-row gap-6 md:gap-10 pb-8 border-b border-[#282828]"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Contact verification</h2>
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">
                    Receive reminders to verify contacts
                  </span>
                  <TealSwitch
                    checked={contactVerification}
                    label="Receive reminders to verify contacts"
                    onChange={(next) => {
                      setContactVerification(next);
                      persistPreferences({ contactVerification: next });
                    }}
                  />
                </div>
                <p className="text-[12px] text-[#7A7A7A] mt-2">
                  Show verification status indicators alongside saved contacts in your Contacts
                  panel.
                </p>
              </div>
            </section>

            {/* Sound notifications */}
            <section
              id="settings-sound-notifications"
              className="flex flex-col md:flex-row gap-6 md:gap-10"
            >
              <div className="md:w-[200px] shrink-0">
                <h2 className="text-[16px] font-semibold text-white">Sound notifications</h2>
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-[13.5px] font-medium text-white">
                    Play a subtle sound when workspace notifications arrive
                  </span>
                  <TealSwitch
                    checked={soundNotifications}
                    label="Sound notifications"
                    onChange={(next) => {
                      setSoundNotifications(next);
                      persistPreferences({ soundNotifications: next });
                    }}
                  />
                </div>
              </div>
            </section>
          </div>
        )}
        </div>
      </div>

      {/* Mobile Appearance Bottom Sheet */}
      <MobileBottomSheet
        open={appearanceSheetOpen}
        onClose={() => setAppearanceSheetOpen(false)}
        title="Appearance"
      >
        <div className="py-2 space-y-1">
          {(
            [
              { id: 'system', label: 'System default' },
              { id: 'dark', label: 'Dark' },
              { id: 'light', label: 'Light' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                setAppearance(opt.id);
                void persistPreferences({ appearance: opt.id });
                setAppearanceSheetOpen(false);
              }}
              className="w-full min-h-[48px] flex items-center justify-between text-left py-2"
            >
              <span className="text-[15px] text-white">{opt.label}</span>
              <MobileRadioCircle selected={appearance === opt.id} />
            </button>
          ))}
        </div>
      </MobileBottomSheet>

      <LanguageModal
        open={languageSheetOpen}
        selectedLanguage={language}
        onSelectLanguage={async (code) => {
          setLanguage(code);
          setAppLanguageMode(code);
          await persistPreferences({ language: code });
        }}
        onClose={() => setLanguageSheetOpen(false)}
      />

      {/* Mobile About Kadam Cloud Bottom Sheet */}
      <MobileBottomSheet
        open={aboutSheetOpen}
        onClose={() => setAboutSheetOpen(false)}
        title="About Kadam Cloud"
      >
        <div className="py-3 space-y-4">
          <div className="flex items-center gap-3.5">
            <KadamCloudMark size="md" ring={false} />
            <div>
              <p className="text-[16px] font-bold text-white">Kadam Cloud Web</p>
              <p className="text-[12.5px] text-[#9A9A9A]">Personal encrypted cloud storage</p>
            </div>
          </div>

          <dl className="space-y-2.5 text-[13px] border-t border-[#2E2E2E] pt-3">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-[#9A9A9A]">Plan</dt>
              <dd className="text-white font-medium">{profile.planName || 'Free'}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-[#9A9A9A]">Storage used</dt>
              <dd className="text-[#17C9A5] font-medium tabular-nums">
                {formatBytes(totalOccupiedBytes)} / {formatBytes(limitBytes)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-[#9A9A9A]">Storage bucket</dt>
              <dd className="text-[#E5E5E5] font-mono text-[12px] truncate max-w-[180px]">
                {storageBucket}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-[#9A9A9A]">Active items</dt>
              <dd className="text-[#E5E5E5] tabular-nums">
                {activeFiles.length} files · {activeFolders.length} folders
              </dd>
            </div>
          </dl>
        </div>
      </MobileBottomSheet>

      {/* Mobile Support Bottom Sheet */}
      <MobileBottomSheet
        open={supportSheetOpen}
        onClose={() => setSupportSheetOpen(false)}
        title="Support"
      >
        <div className="py-3 space-y-4">
          <p className="text-[13.5px] text-[#B3B3B3] leading-relaxed">
            Need help with uploads, syncing devices, or storage quota? Export or copy your account
            diagnostics below.
          </p>
          <div className="rounded-[8px] bg-[#141414] border border-[#2C2C2C] p-3.5 text-[12.5px] space-y-1.5">
            <p className="text-[#9A9A9A]">
              Account: <span className="text-white">{profile.email}</span>
            </p>
            <p className="text-[#9A9A9A]">
              Bucket: <span className="text-white font-mono">{storageBucket}</span>
            </p>
            <p className="text-[#9A9A9A]">
              Usage:{' '}
              <span className="text-white tabular-nums">
                {formatBytes(totalOccupiedBytes)} / {formatBytes(limitBytes)}
              </span>
            </p>
          </div>
          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(
                    `Kadam Cloud Support\nEmail: ${profile.email}\nBucket: ${storageBucket}\nPlan: ${profile.planName}\nUsed: ${formatBytes(totalOccupiedBytes)} / ${formatBytes(limitBytes)}`
                  );
                  setCopiedDiagnostics(true);
                  setTimeout(() => setCopiedDiagnostics(false), 1800);
                } catch {
                  // ignore
                }
              }}
              className="w-full h-[44px] rounded-[6px] bg-white text-[#141414] text-[14px] font-semibold"
            >
              {copiedDiagnostics ? 'Diagnostics copied' : 'Copy diagnostics'}
            </button>
            <button
              type="button"
              onClick={() => {
                handleDownloadPersonalData();
                setSupportSheetOpen(false);
              }}
              className="w-full h-[44px] rounded-[6px] bg-[#262626] text-white text-[14px] font-medium"
            >
              Download account metadata
            </button>
          </div>
        </div>
      </MobileBottomSheet>

      {/* Delete Account Confirmation Modal */}
      {deleteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-[#1F1F1F] border border-[#343434] rounded-[8px] p-5 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[16px] font-bold text-white">Confirm permanent account deletion</h3>
              <button
                type="button"
                onClick={() => {
                  setDeleteOpen(false);
                  setDeletePassword('');
                  setDeleteConfirmText('');
                  setDeleteError(null);
                }}
                className="p-1 text-[#A3A3A3] hover:text-white rounded"
              >
                <X size={18} />
              </button>
            </div>
            <p className="text-[13px] text-[#B3B3B3] leading-relaxed mb-4">
              This will permanently delete your Kadam Cloud account along with all stored files,
              folders, shared links, albums, playlists, contacts, notes, and paired devices. Verify
              your current password and type{' '}
              <span className="font-mono text-white font-semibold">DELETE</span> to confirm.
            </p>
            {deleteError && (
              <div className="mb-3 px-3 py-2 rounded-[4px] bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[12.5px]">
                {deleteError}
              </div>
            )}
            <input
              type="password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              placeholder="Current password"
              className="w-full h-[38px] px-3 bg-[#141414] border border-[#383838] focus:border-[#EF4444] rounded-[4px] text-[13.5px] text-white outline-none mb-3"
            />
            <input
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="Type DELETE"
              className="w-full h-[38px] px-3 bg-[#141414] border border-[#383838] focus:border-[#EF4444] rounded-[4px] text-[13.5px] text-white outline-none mb-4"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setDeleteOpen(false);
                  setDeletePassword('');
                  setDeleteConfirmText('');
                  setDeleteError(null);
                }}
                className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  deletingAccount ||
                  !deletePassword ||
                  deleteConfirmText.trim().toUpperCase() !== 'DELETE'
                }
                onClick={handleConfirmDeleteAccount}
                className="h-[36px] px-4 rounded-[4px] bg-[#EF4444] hover:bg-[#DC2626] disabled:opacity-40 text-white text-[13px] font-semibold"
              >
                {deletingAccount ? 'Deleting...' : 'Delete permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
