import { FormEvent, useRef, useState } from 'react';
import { Camera, Check } from 'lucide-react';
import { UserProfile } from '../types/cloud';
import { formatBytes, formatDateTime } from '../lib/format';
import { cloudClient } from '../lib/cloudClient';
import { UserAvatar } from './UserAvatar';

interface ProfileViewProps {
  profile: UserProfile;
  usedBytes: number;
  fileCount: number;
  folderCount: number;
  onProfileUpdated: (profile: UserProfile) => void;
}

export function ProfileView({
  profile,
  usedBytes,
  fileCount,
  folderCount,
  onProfileUpdated,
}: ProfileViewProps) {
  const [fullName, setFullName] = useState(profile.fullName);
  const [saving, setSaving] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);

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

  return (
    <div className="flex-1 overflow-y-auto px-4 md:px-6 pt-2 pb-8">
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
  );
}
