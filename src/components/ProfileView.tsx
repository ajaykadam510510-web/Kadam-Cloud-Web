import { FormEvent, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  ChevronRight,
  Eye,
  EyeOff,
  Lock,
  Mail,
  Pencil,
  RefreshCw,
  Rocket,
  Shield,
  UserX,
} from 'lucide-react';
import { UserProfile } from '../types/cloud';
import { formatBytes, formatDateTime } from '../lib/format';
import { cloudClient } from '../lib/cloudClient';
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLICY_HINT,
  validateStrongPassword,
} from '../lib/passwordPolicy';
import { UserAvatar } from './UserAvatar';
import { MobileBottomSheet } from './MobileBottomSheet';

interface ProfileViewProps {
  profile: UserProfile;
  usedBytes: number;
  fileCount: number;
  folderCount: number;
  onProfileUpdated: (profile: UserProfile) => void;
  onBack?: () => void;
  onOpenUpgrade?: () => void;
  onRefreshWorkspace?: () => Promise<void>;
  onSignOut?: () => Promise<void> | void;
}

type MobileAccountSubView = 'root' | 'password' | 'email' | 'delete' | 'edit';

export function ProfileView({
  profile,
  usedBytes,
  fileCount,
  folderCount,
  onProfileUpdated,
  onBack,
  onOpenUpgrade,
  onRefreshWorkspace,
  onSignOut,
}: ProfileViewProps) {
  const [fullName, setFullName] = useState(profile.fullName);
  const [saving, setSaving] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  // Mobile Account subview states
  const [mobileSubView, setMobileSubView] = useState<MobileAccountSubView>('root');
  const [reloadSheetOpen, setReloadSheetOpen] = useState(false);
  const [reloading, setReloading] = useState(false);

  // Change password states
  const [currentPasswordForPw, setCurrentPasswordForPw] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [pwLoading, setPwLoading] = useState(false);
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<string | null>(null);

  // Change email states
  const [currentPasswordForEmail, setCurrentPasswordForEmail] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [emailLoading, setEmailLoading] = useState(false);
  const [emailMsg, setEmailMsg] = useState<string | null>(null);
  const [emailErr, setEmailErr] = useState<string | null>(null);

  // Delete account states
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);

  const initials = (profile.fullName || profile.email || 'K')
    .split(/\s+/)
    .map((s) => s[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const limitBytes = profile.storageLimitBytes || 20 * 1024 * 1024 * 1024;
  const pct = Math.min(100, (usedBytes / limitBytes) * 100);

  const handleSaveName = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const updated = await cloudClient.updateProfile(profile.id, { fullName: fullName.trim() });
      onProfileUpdated(updated);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
      if (mobileSubView === 'edit') {
        setMobileSubView('root');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update profile');
    } finally {
      setSaving(false);
    }
  };

  const handleAvatarSelected = async (file: File) => {
    setError(null);
    setUploadingAvatar(true);
    try {
      const updated = await cloudClient.uploadAvatar(profile.id, file);
      onProfileUpdated(updated);
      if (updated.avatarCleanupWarning) {
        setError(`Profile image updated, but previous avatar cleanup failed: ${updated.avatarCleanupWarning}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Avatar upload failed');
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setPwErr(null);
    setPwMsg(null);
    if (!currentPasswordForPw) {
      setPwErr('Current password is required.');
      return;
    }
    const pwCheck = validateStrongPassword(newPassword, { email: profile.email });
    if (!pwCheck.valid) {
      setPwErr(pwCheck.reason || PASSWORD_POLICY_HINT);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwErr('Passwords do not match.');
      return;
    }
    setPwLoading(true);
    try {
      await cloudClient.updatePassword(newPassword, currentPasswordForPw);
      setCurrentPasswordForPw('');
      setNewPassword('');
      setConfirmPassword('');
      setPwMsg('Password updated successfully.');
    } catch (err) {
      setPwErr(err instanceof Error ? err.message : 'Unable to update password');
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

  const handleDeleteAccount = async () => {
    if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') {
      setDeleteErr('Type DELETE to confirm account deletion.');
      return;
    }
    if (!deletePassword) {
      setDeleteErr('Enter your current password to confirm account deletion.');
      return;
    }
    setDeletingAccount(true);
    setDeleteErr(null);
    try {
      await cloudClient.deleteOwnAccountData(profile.id, deleteConfirmText, deletePassword);
      await onSignOut?.();
    } catch (err) {
      setDeleteErr(err instanceof Error ? err.message : 'Unable to delete account data');
      setDeletingAccount(false);
    }
  };

  const handleReloadAccount = async () => {
    if (!onRefreshWorkspace) {
      setReloadSheetOpen(false);
      return;
    }
    setReloading(true);
    try {
      await onRefreshWorkspace();
      setReloadSheetOpen(false);
    } finally {
      setReloading(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 md:px-6 pt-2 pb-12 md:pb-8 bg-[#141414]">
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

      {/* ==================== MOBILE ACCOUNT UI ==================== */}
      <div className="md:hidden pb-10">
        {mobileSubView === 'root' && (
          <div>
            {/* Top Back Bar */}
            <div className="flex items-center justify-between pt-1 pb-2 -ml-2">
              <button
                type="button"
                onClick={() => onBack?.()}
                aria-label="Back to Cloud drive"
                className="w-11 h-11 flex items-center justify-center rounded-full text-white active:bg-[#242424]"
              >
                <ArrowLeft size={21} />
              </button>
            </div>

            <h1 className="text-[22px] font-bold text-white tracking-tight mb-5">Account</h1>

            {error && (
              <div className="mb-4 px-3.5 py-2.5 rounded-[8px] bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[13px]">
                {error}
              </div>
            )}

            {/* Avatar & Name */}
            <div className="flex items-center gap-4 mb-5">
              <button
                type="button"
                disabled={uploadingAvatar}
                onClick={() => avatarInputRef.current?.click()}
                aria-label="Change profile photo"
                className="relative shrink-0 rounded-full focus:outline-none"
              >
                <UserAvatar
                  src={profile.avatarUrl}
                  alt={profile.fullName || 'Avatar'}
                  initials={initials}
                  className="w-14 h-14 text-[18px]"
                />
                <span
                  data-kc-avatar-badge="true"
                  className="absolute -bottom-0.5 -right-0.5 w-6 h-6 rounded-full bg-[#242424] border border-[#141414] flex items-center justify-center text-white"
                >
                  <Camera size={12} />
                </span>
              </button>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="text-[19px] font-bold text-white truncate">
                    {profile.fullName || 'Kadam Cloud User'}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setFullName(profile.fullName);
                      setMobileSubView('edit');
                    }}
                    aria-label="Edit profile name"
                    className="p-1.5 rounded-full text-[#9A9A9A] hover:text-white active:bg-[#242424]"
                  >
                    <Pencil size={14} />
                  </button>
                </div>
                <p className="text-[14px] text-[#B3B3B3] truncate">{profile.email}</p>
              </div>
            </div>

            {/* Outlined Upgrade Button */}
            <div className="flex justify-center mb-6">
              <button
                type="button"
                data-kc-upgrade-outline="true"
                onClick={() => onOpenUpgrade?.()}
                className="w-full max-w-[260px] h-[42px] rounded-[8px] border border-[#E5E5E5] bg-transparent active:bg-[#242424] text-white text-[14.5px] font-semibold transition-colors"
              >
                Upgrade
              </button>
            </div>

            {/* Menu List */}
            <div className="space-y-1">
              <div className="min-h-[56px] flex items-center gap-4 py-2">
                <Shield size={20} strokeWidth={1.75} className="text-[#D4D4D4] shrink-0" />
                <div className="min-w-0">
                  <p className="text-[15.5px] font-medium text-white leading-snug">
                    {profile.planName || 'Free'}
                  </p>
                  <p
                    data-kc-usage-text="true"
                    data-high-usage={pct >= 80 ? 'true' : undefined}
                    className="text-[13px] text-[#22C55E] tabular-nums mt-0.5"
                  >
                    {pct.toFixed(2)}% of {formatBytes(limitBytes)} used
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => onOpenUpgrade?.()}
                className="w-full min-h-[52px] flex items-center justify-between py-2.5 text-left active:bg-[#1D1D1D] rounded-[8px] -mx-2 px-2"
              >
                <span className="flex items-center gap-4 text-[15.5px] text-white font-normal">
                  <Rocket size={20} strokeWidth={1.75} className="text-[#D4D4D4] shrink-0" />
                  <span>Achievements</span>
                </span>
                <ChevronRight size={19} className="text-[#8E8E8E] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setPwErr(null);
                  setPwMsg(null);
                  setMobileSubView('password');
                }}
                className="w-full min-h-[52px] flex items-center justify-between py-2.5 text-left active:bg-[#1D1D1D] rounded-[8px] -mx-2 px-2"
              >
                <span className="flex items-center gap-4 text-[15.5px] text-white font-normal">
                  <Lock size={20} strokeWidth={1.75} className="text-[#D4D4D4] shrink-0" />
                  <span>Change password</span>
                </span>
                <ChevronRight size={19} className="text-[#8E8E8E] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setEmailErr(null);
                  setEmailMsg(null);
                  setMobileSubView('email');
                }}
                className="w-full min-h-[52px] flex items-center justify-between py-2.5 text-left active:bg-[#1D1D1D] rounded-[8px] -mx-2 px-2"
              >
                <span className="flex items-center gap-4 text-[15.5px] text-white font-normal">
                  <Mail size={20} strokeWidth={1.75} className="text-[#D4D4D4] shrink-0" />
                  <span>Change email address</span>
                </span>
                <ChevronRight size={19} className="text-[#8E8E8E] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setDeleteConfirmText('');
                  setDeletePassword('');
                  setDeleteErr(null);
                  setMobileSubView('delete');
                }}
                className="w-full min-h-[52px] flex items-center justify-between py-2.5 text-left active:bg-[#1D1D1D] rounded-[8px] -mx-2 px-2"
              >
                <span className="flex items-center gap-4 text-[15.5px] text-white font-normal">
                  <UserX size={20} strokeWidth={1.75} className="text-[#D4D4D4] shrink-0" />
                  <span>Delete account</span>
                </span>
                <ChevronRight size={19} className="text-[#8E8E8E] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => setReloadSheetOpen(true)}
                className="w-full min-h-[52px] flex items-center justify-between py-2.5 text-left active:bg-[#1D1D1D] rounded-[8px] -mx-2 px-2"
              >
                <span className="flex items-center gap-4 text-[15.5px] text-white font-normal">
                  <RefreshCw size={20} strokeWidth={1.75} className="text-[#D4D4D4] shrink-0" />
                  <span>Reload your account</span>
                </span>
              </button>
            </div>

            {/* Full-width Log out Button */}
            <button
              type="button"
              data-kc-primary-btn="true"
              onClick={() => onSignOut?.()}
              className="mt-6 w-full h-[46px] rounded-[8px] bg-white active:bg-[#E5E5E5] text-[#141414] text-[15px] font-semibold transition-colors"
            >
              Log out
            </button>

            <p className="mt-6 text-center text-[13px] text-[#8E8E8E]">Kadam Cloud Web</p>
          </div>
        )}

        {mobileSubView === 'edit' && (
          <form onSubmit={handleSaveName} className="space-y-4">
            <div className="flex items-center justify-between pt-1 pb-2 -ml-2">
              <button
                type="button"
                onClick={() => setMobileSubView('root')}
                aria-label="Back to Account"
                className="w-11 h-11 flex items-center justify-center rounded-full text-white active:bg-[#242424]"
              >
                <ArrowLeft size={21} />
              </button>
            </div>
            <h1 className="text-[22px] font-bold text-white tracking-tight mb-4">Edit profile</h1>
            <div>
              <label className="block text-[14px] font-medium text-white mb-2">Full name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full h-[48px] px-3.5 bg-[#161616] border border-[#323232] focus:border-white rounded-[8px] text-[15px] text-white outline-none"
              />
            </div>
            <button
              type="submit"
              data-kc-primary-btn="true"
              disabled={saving || !fullName.trim()}
              className="w-full h-[46px] rounded-[8px] bg-white active:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[15px] font-semibold"
            >
              {saving ? 'Saving...' : 'Save changes'}
            </button>
          </form>
        )}

        {mobileSubView === 'password' && (
          <form onSubmit={handlePasswordSubmit} className="space-y-4">
            <div className="flex items-center justify-between pt-1 pb-2 -ml-2">
              <button
                type="button"
                onClick={() => setMobileSubView('root')}
                aria-label="Back to Account"
                className="w-11 h-11 flex items-center justify-center rounded-full text-white active:bg-[#242424]"
              >
                <ArrowLeft size={21} />
              </button>
            </div>
            <h1 className="text-[22px] font-bold text-white tracking-tight mb-4">
              Change password
            </h1>

            {pwErr && (
              <div className="px-3.5 py-2.5 rounded-[8px] bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[13px]">
                {pwErr}
              </div>
            )}
            {pwMsg && (
              <div className="px-3.5 py-2.5 rounded-[8px] bg-[#16C79A]/15 border border-[#16C79A]/40 text-[#17C9A5] text-[13px]">
                {pwMsg}
              </div>
            )}

            <div>
              <label className="block text-[14px] font-medium text-white mb-2">
                Current password
              </label>
              <input
                type="password"
                required
                value={currentPasswordForPw}
                onChange={(e) => setCurrentPasswordForPw(e.target.value)}
                placeholder="Enter your current password"
                className="w-full h-[48px] px-3.5 bg-[#161616] border border-[#323232] focus:border-white rounded-[8px] text-[15px] text-white outline-none"
              />
            </div>

            <div>
              <label className="block text-[14px] font-medium text-white mb-2">New password</label>
              <div className="relative">
                <input
                  type={showNewPw ? 'text' : 'password'}
                  required
                  minLength={PASSWORD_MIN_LENGTH}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full h-[48px] px-3.5 pr-11 bg-[#161616] border border-[#323232] focus:border-white rounded-[8px] text-[15px] text-white outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPw((v) => !v)}
                  aria-label={showNewPw ? 'Hide password' : 'Show password'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center text-[#B3B3B3] hover:text-white"
                >
                  {showNewPw ? <EyeOff size={19} /> : <Eye size={19} />}
                </button>
              </div>
              <p className="mt-1.5 text-[12px] text-[#9A9A9A]">{PASSWORD_POLICY_HINT}</p>
            </div>

            <div>
              <label className="block text-[14px] font-medium text-white mb-2">
                Confirm new password
              </label>
              <div className="relative">
                <input
                  type={showConfirmPw ? 'text' : 'password'}
                  required
                  minLength={PASSWORD_MIN_LENGTH}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full h-[48px] px-3.5 pr-11 bg-[#161616] border border-[#323232] focus:border-white rounded-[8px] text-[15px] text-white outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPw((v) => !v)}
                  aria-label={showConfirmPw ? 'Hide confirm password' : 'Show confirm password'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center text-[#B3B3B3] hover:text-white"
                >
                  {showConfirmPw ? <EyeOff size={19} /> : <Eye size={19} />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              data-kc-primary-btn="true"
              disabled={pwLoading}
              className="mt-2 w-full h-[46px] rounded-[8px] bg-white active:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[15px] font-semibold"
            >
              {pwLoading ? 'Updating...' : 'Change password'}
            </button>
          </form>
        )}

        {mobileSubView === 'email' && (
          <form onSubmit={handleEmailSubmit} className="space-y-4">
            <div className="flex items-center justify-between pt-1 pb-2 -ml-2">
              <button
                type="button"
                onClick={() => setMobileSubView('root')}
                aria-label="Back to Account"
                className="w-11 h-11 flex items-center justify-center rounded-full text-white active:bg-[#242424]"
              >
                <ArrowLeft size={21} />
              </button>
            </div>
            <h1 className="text-[22px] font-bold text-white tracking-tight mb-4">
              Change email address
            </h1>

            {emailErr && (
              <div className="px-3.5 py-2.5 rounded-[8px] bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[13px]">
                {emailErr}
              </div>
            )}
            {emailMsg && (
              <div className="px-3.5 py-2.5 rounded-[8px] bg-[#16C79A]/15 border border-[#16C79A]/40 text-[#17C9A5] text-[13px]">
                {emailMsg}
              </div>
            )}

            <div>
              <label className="block text-[14px] font-medium text-white mb-2">
                Current email address
              </label>
              <input
                type="email"
                disabled
                value={profile.email}
                className="w-full h-[48px] px-3.5 bg-[#242424] rounded-[8px] text-[15px] text-[#8E8E8E] outline-none"
              />
            </div>

            <div>
              <label className="block text-[14px] font-medium text-white mb-2">
                New email address
              </label>
              <input
                type="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                className="w-full h-[48px] px-3.5 bg-[#161616] border border-[#323232] focus:border-white rounded-[8px] text-[15px] text-white outline-none"
              />
            </div>

            <div>
              <label className="block text-[14px] font-medium text-white mb-2">
                Current password
              </label>
              <input
                type="password"
                required
                value={currentPasswordForEmail}
                onChange={(e) => setCurrentPasswordForEmail(e.target.value)}
                placeholder="Verify your current password"
                className="w-full h-[48px] px-3.5 bg-[#161616] border border-[#323232] focus:border-white rounded-[8px] text-[15px] text-white outline-none"
              />
            </div>

            <button
              type="submit"
              data-kc-primary-btn="true"
              disabled={emailLoading || !newEmail.trim() || !currentPasswordForEmail}
              className="mt-2 w-full h-[46px] rounded-[8px] bg-white active:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[15px] font-semibold"
            >
              {emailLoading ? 'Sending...' : 'Change email address'}
            </button>
          </form>
        )}

        {mobileSubView === 'delete' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between pt-1 pb-2 -ml-2">
              <button
                type="button"
                onClick={() => setMobileSubView('root')}
                aria-label="Back to Account"
                className="w-11 h-11 flex items-center justify-center rounded-full text-white active:bg-[#242424]"
              >
                <ArrowLeft size={21} />
              </button>
            </div>
            <h1 className="text-[22px] font-bold text-white tracking-tight">Delete account</h1>

            <p className="text-[15.5px] text-[#D4D4D4] leading-relaxed">
              You won&apos;t be able to access your account data, stored files, or shared links.
            </p>

            <h2 className="text-[15.5px] font-bold text-white pt-1">What happens next:</h2>
            <ul className="space-y-3 text-[14px] text-[#B3B3B3] leading-relaxed list-disc pl-5">
              <li>
                All files, folders, albums, playlists, and shared links will be permanently removed
                from your Kadam Cloud workspace and account.
              </li>
              <li>Your profile picture, contacts, notes, and stored preferences will be deleted.</li>
              <li>Verify your current password and type DELETE below to confirm.</li>
            </ul>

            {deleteErr && (
              <div className="px-3.5 py-2.5 rounded-[8px] bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[13px]">
                {deleteErr}
              </div>
            )}

            <input
              type="password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              placeholder="Current password"
              className="w-full h-[46px] px-3.5 bg-[#161616] border border-[#323232] focus:border-[#EF4444] rounded-[8px] text-[14.5px] text-white outline-none"
            />

            <input
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="Type DELETE to confirm"
              className="w-full h-[46px] px-3.5 bg-[#161616] border border-[#323232] focus:border-[#EF4444] rounded-[8px] text-[14.5px] text-white outline-none"
            />

            <div className="space-y-2.5 pt-2">
              <button
                type="button"
                data-kc-primary-btn="true"
                disabled={
                  deletingAccount ||
                  !deletePassword ||
                  deleteConfirmText.trim().toUpperCase() !== 'DELETE'
                }
                onClick={handleDeleteAccount}
                className="w-full h-[46px] rounded-[8px] bg-white active:bg-[#E5E5E5] disabled:opacity-45 text-[#141414] text-[15px] font-semibold"
              >
                {deletingAccount ? 'Deleting...' : 'Delete account'}
              </button>
              <button
                type="button"
                data-kc-secondary-btn="true"
                onClick={() => setMobileSubView('root')}
                className="w-full h-[46px] rounded-[8px] bg-[#262626] active:bg-[#323232] text-white text-[15px] font-semibold"
              >
                Don&apos;t delete
              </button>
            </div>
          </div>
        )}

        {/* Reload Account Bottom Sheet */}
        <MobileBottomSheet
          open={reloadSheetOpen}
          onClose={() => setReloadSheetOpen(false)}
          ariaLabel="Reload account"
        >
          <div className="px-5 pt-2 pb-6 text-center">
            <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-[#2A2A2A] flex items-center justify-center">
              <RefreshCw
                size={32}
                className={`text-[#D91B23] ${reloading ? 'animate-spin' : ''}`}
              />
            </div>
            <h2 className="text-[19px] font-bold text-white mb-2.5">Reload account</h2>
            <p className="text-[14px] text-[#B3B3B3] leading-relaxed mb-6">
              This will refresh all Kadam Cloud workspace data stored in your browser and reload
              your account from our servers.
            </p>
            <button
              type="button"
              disabled={reloading}
              onClick={() => void handleReloadAccount()}
              className="w-full h-[46px] rounded-[8px] bg-white active:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[15px] font-semibold"
            >
              {reloading ? 'Reloading...' : 'Reload account'}
            </button>
          </div>
        </MobileBottomSheet>
      </div>

      {/* ==================== DESKTOP PROFILE VIEW (UNTOUCHED) ==================== */}
      <div className="hidden md:block">
        <h1 className="text-[16px] font-bold text-white mb-5">Profile</h1>

        <div className="max-w-2xl space-y-6">
          {error && (
            <div className="px-4 py-2.5 rounded-[4px] bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[13px]">
              {error}
            </div>
          )}

          {/* Avatar & Identity Section */}
          <div className="bg-[#1B1B1B] border border-[#2A2A2A] rounded-[6px] p-5 flex flex-col sm:flex-row sm:items-center gap-5">
            <UserAvatar
              src={profile.avatarUrl}
              alt={profile.fullName || 'Avatar'}
              initials={initials}
              className="w-20 h-20 text-[22px]"
            />

            <div className="flex-1 min-w-0">
              <p className="text-[16px] font-bold text-white truncate">
                {profile.fullName || 'Kadam Cloud User'}
              </p>
              <p className="text-[13px] text-[#9A9A9A] truncate">{profile.email}</p>
              <p className="text-[12px] text-[#7A7A7A] mt-1 tabular-nums">
                Member since {formatDateTime(profile.createdAt)}
              </p>
            </div>

            <button
              type="button"
              disabled={uploadingAvatar}
              onClick={() => avatarInputRef.current?.click()}
              className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium inline-flex items-center gap-2 shrink-0"
            >
              <Camera size={15} />
              <span>{uploadingAvatar ? 'Uploading...' : 'Upload photo'}</span>
            </button>
          </div>

          {/* Display Name Form */}
          <form
            onSubmit={handleSaveName}
            className="bg-[#1B1B1B] border border-[#2A2A2A] rounded-[6px] p-5 space-y-4"
          >
            <h2 className="text-[14px] font-semibold text-white">Account details</h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[12.5px] font-medium text-[#B3B3B3] mb-1.5">
                  Full name
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full h-[38px] px-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13.5px] text-white outline-none"
                />
              </div>

              <div>
                <label className="block text-[12.5px] font-medium text-[#B3B3B3] mb-1.5">
                  Email address
                </label>
                <input
                  type="email"
                  disabled
                  value={profile.email}
                  className="w-full h-[38px] px-3 bg-[#141414]/60 border border-[#2A2A2A] rounded-[4px] text-[13.5px] text-[#888888] outline-none"
                />
              </div>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="submit"
                disabled={saving}
                className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[13.5px] font-semibold"
              >
                {saving ? 'Saving...' : 'Save changes'}
              </button>
              {savedNotice && (
                <span className="inline-flex items-center gap-1 text-[13px] text-[#22C55E]">
                  <Check size={14} />
                  <span>Saved</span>
                </span>
              )}
            </div>
          </form>

          {/* Storage Quota Summary */}
          <div className="bg-[#1B1B1B] border border-[#2A2A2A] rounded-[6px] p-5">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-[14px] font-semibold text-white">Storage quota ({profile.planName})</h2>
              <span className="text-[13px] text-[#D4D4D4] tabular-nums">
                {formatBytes(usedBytes)} of {formatBytes(limitBytes)} used
              </span>
            </div>
            <div className="w-full h-2 bg-[#2D2D2D] rounded-full overflow-hidden mb-3">
              <div
                className="h-full bg-white rounded-full"
                style={{ width: `${Math.max(usedBytes > 0 ? 2 : 0, pct)}%` }}
              />
            </div>
            <p className="text-[12.5px] text-[#8E8E8E] tabular-nums">
              {fileCount} files · {folderCount} folders stored in your personal drive
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
