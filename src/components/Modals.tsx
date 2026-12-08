import { FormEvent, useEffect, useState } from 'react';
import { Check, Copy, Download, ExternalLink, X } from 'lucide-react';
import { Album, CloudFile, Playlist, SharedLink, UserProfile } from '../types/cloud';
import { formatBytes, formatCategoryLabel, formatDateTime } from '../lib/format';
import { cloudClient } from '../lib/cloudClient';
import { FileTypeIcon } from './FileIcon';

export function NewFolderModal({
  open,
  onClose,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onSubmit(name.trim());
      setName('');
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[15px] font-bold text-white">New folder</h2>
          <button type="button" onClick={onClose} className="text-[#8E8E8E] hover:text-white">
            <X size={18} />
          </button>
        </div>
        <input
          type="text"
          autoFocus
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Folder name"
          className="w-full h-[38px] px-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13.5px] text-white outline-none mb-4"
        />
        <div className="flex justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!name.trim() || busy}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[13px] font-semibold"
          >
            {busy ? 'Creating...' : 'Create folder'}
          </button>
        </div>
      </form>
    </div>
  );
}

export function RenameModal({
  initialName,
  label,
  onClose,
  onSubmit,
}: {
  initialName: string | null;
  label: string;
  onClose: () => void;
  onSubmit: (nextName: string) => Promise<void>;
}) {
  const [name, setName] = useState(initialName || '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(initialName || '');
  }, [initialName]);

  if (initialName === null) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onSubmit(name.trim());
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[15px] font-bold text-white">Rename {label}</h2>
          <button type="button" onClick={onClose} className="text-[#8E8E8E] hover:text-white">
            <X size={18} />
          </button>
        </div>
        <input
          type="text"
          autoFocus
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full h-[38px] px-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13.5px] text-white outline-none mb-4"
        />
        <div className="flex justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!name.trim() || busy}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[13px] font-semibold"
          >
            {busy ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}

export function ShareModal({
  share,
  itemName,
  onClose,
}: {
  share: SharedLink | null;
  itemName: string;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  if (!share) return null;

  const url = `${window.location.origin}/?share=${encodeURIComponent(share.token)}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[15px] font-bold text-white">Share link ready</h2>
          <button type="button" onClick={onClose} className="text-[#8E8E8E] hover:text-white">
            <X size={18} />
          </button>
        </div>
        <p className="text-[13px] text-[#A3A3A3] mb-3 truncate">Sharing: {itemName}</p>
        <div className="flex items-center gap-2 mb-4">
          <input
            type="text"
            readOnly
            value={url}
            className="flex-1 h-[38px] px-3 bg-[#141414] border border-[#353535] rounded-[4px] text-[12.5px] text-[#E5E5E5] font-mono outline-none"
          />
          <button
            type="button"
            onClick={handleCopy}
            className="h-[38px] px-3.5 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13px] font-semibold inline-flex items-center gap-1.5 shrink-0"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
        <div className="flex justify-between items-center">
          <a
            href={url}
            className="text-[12.5px] text-[#4A90E2] hover:underline inline-flex items-center gap-1"
          >
            <span>Open link</span>
            <ExternalLink size={12} />
          </a>
          <button
            type="button"
            onClick={onClose}
            className="h-[34px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

export function FilePreviewModal({
  file,
  onClose,
  onDownload,
}: {
  file: CloudFile | null;
  onClose: () => void;
  onDownload: (file: CloudFile) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [textPreview, setTextPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!file) {
      setUrl(null);
      setTextPreview(null);
      setError(null);
      return;
    }
    let active = true;
    let blobUrl: string | null = null;
    setUrl(null);
    setTextPreview(null);
    setError(null);

    cloudClient
      .getFileObjectUrl(file)
      .then(async (u) => {
        if (!active) {
          if (u.startsWith('blob:')) URL.revokeObjectURL(u);
          return;
        }
        if (u.startsWith('blob:')) blobUrl = u;
        setUrl(u);
        if (
          file.category === 'document' &&
          (file.mimeType.startsWith('text/') ||
            /\.(txt|md|json|csv)$/i.test(file.name))
        ) {
          try {
            const resp = await fetch(u);
            const txt = await resp.text();
            if (active) setTextPreview(txt.slice(0, 12000));
          } catch {
            // ignore
          }
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load preview');
      });

    return () => {
      active = false;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [file]);

  if (!file) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/85 flex flex-col">
      <div className="h-[58px] px-5 border-b border-[#262626] bg-[#141414] flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <FileTypeIcon category={file.category} name={file.name} size={20} />
          <div className="min-w-0">
            <p className="text-[14px] font-semibold text-white truncate">{file.name}</p>
            <p className="text-[11.5px] text-[#9A9A9A] tabular-nums">
              {formatCategoryLabel(file.category)} · {formatBytes(file.sizeBytes)} ·{' '}
              {formatDateTime(file.createdAt)}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onDownload(file)}
            className="h-[34px] px-3.5 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13px] font-semibold inline-flex items-center gap-1.5"
          >
            <Download size={14} />
            <span>Download</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="p-2 text-[#A3A3A3] hover:text-white rounded hover:bg-[#242424]"
          >
            <X size={20} />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-auto flex items-center justify-center p-6">
        {error ? (
          <p className="text-[14px] text-[#FCA5A5]">{error}</p>
        ) : !url ? (
          <p className="text-[14px] text-[#A3A3A3]">Loading preview...</p>
        ) : file.category === 'image' ? (
          <img
            src={url}
            alt={file.name}
            referrerPolicy="no-referrer"
            className="max-w-full max-h-full object-contain rounded-[4px]"
          />
        ) : file.category === 'video' ? (
          <video src={url} controls autoPlay className="max-w-full max-h-full rounded-[4px]" />
        ) : file.category === 'audio' ? (
          <div className="w-full max-w-md bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-6 text-center space-y-4">
            <FileTypeIcon category="audio" name={file.name} size={40} />
            <p className="text-[14px] font-semibold text-white truncate">{file.name}</p>
            <audio src={url} controls autoPlay className="w-full" />
          </div>
        ) : file.category === 'pdf' ? (
          <iframe
            src={url}
            title={file.name}
            className="w-full h-full max-w-5xl bg-white rounded-[4px]"
          />
        ) : textPreview !== null ? (
          <pre className="w-full max-w-4xl max-h-full overflow-auto bg-[#1A1A1A] border border-[#2C2C2C] rounded-[6px] p-5 text-[13px] font-mono text-[#E5E5E5] whitespace-pre-wrap">
            {textPreview}
          </pre>
        ) : (
          <div className="bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-8 text-center max-w-sm">
            <div className="flex justify-center mb-3">
              <FileTypeIcon category={file.category} name={file.name} size={42} />
            </div>
            <p className="text-[14px] font-semibold text-white mb-1">{file.name}</p>
            <p className="text-[13px] text-[#9A9A9A] mb-5">
              Inline preview is not available for this file type.
            </p>
            <button
              type="button"
              onClick={() => onDownload(file)}
              className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13.5px] font-semibold inline-flex items-center gap-2"
            >
              <Download size={15} />
              <span>Download file</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function CollectionPickerModal({
  target,
  albums,
  playlists,
  onClose,
  onSelectAlbum,
  onSelectPlaylist,
}: {
  target: { kind: 'album' | 'playlist'; file: CloudFile } | null;
  albums: Album[];
  playlists: Playlist[];
  onClose: () => void;
  onSelectAlbum: (albumId: string, fileId: string) => Promise<void>;
  onSelectPlaylist: (playlistId: string, fileId: string) => Promise<void>;
}) {
  if (!target) return null;
  const items = target.kind === 'album' ? albums : playlists;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[15px] font-bold text-white">
            {target.kind === 'album' ? 'Add photo to album' : 'Add media to playlist'}
          </h2>
          <button type="button" onClick={onClose} className="text-[#8E8E8E] hover:text-white">
            <X size={18} />
          </button>
        </div>
        <p className="text-[12.5px] text-[#9A9A9A] truncate mb-4">{target.file.name}</p>

        {items.length === 0 ? (
          <p className="text-[13px] text-[#8E8E8E] py-4 text-center">
            No {target.kind === 'album' ? 'albums' : 'playlists'} created yet. Create one in the{' '}
            {target.kind === 'album' ? 'Albums' : 'Playlists'} tab first.
          </p>
        ) : (
          <div className="space-y-1.5 max-h-64 overflow-y-auto">
            {items.map((col) => {
              const added = col.itemIds.includes(target.file.id);
              return (
                <button
                  key={col.id}
                  type="button"
                  disabled={added}
                  onClick={async () => {
                    if (target.kind === 'album') {
                      await onSelectAlbum(col.id, target.file.id);
                    } else {
                      await onSelectPlaylist(col.id, target.file.id);
                    }
                    onClose();
                  }}
                  className="w-full px-3.5 py-2.5 rounded-[4px] bg-[#141414] hover:bg-[#262626] disabled:opacity-50 flex items-center justify-between text-left"
                >
                  <span className="text-[13.5px] text-white truncate">{col.name}</span>
                  <span className="text-[12px] text-[#9A9A9A]">
                    {added ? 'Added' : `${col.itemIds.length} items`}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function UpgradeModal({
  open,
  profile,
  onClose,
  onSelectPlan,
}: {
  open: boolean;
  profile: UserProfile;
  onClose: () => void;
  onSelectPlan: (planName: 'Free' | 'Pro' | 'Business') => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  if (!open) return null;

  const plans: Array<{ name: 'Free' | 'Pro' | 'Business'; quota: string; detail: string }> = [
    { name: 'Free', quota: '20 GB', detail: 'Personal cloud drive, albums, playlists & sharing' },
    { name: 'Pro', quota: '200 GB', detail: 'Expanded storage for HD photo & video libraries' },
    { name: 'Business', quota: '2 TB', detail: 'Maximum capacity for large archives & team links' },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[15px] font-bold text-white">Kadam Cloud Storage Plans</h2>
          <button type="button" onClick={onClose} className="text-[#8E8E8E] hover:text-white">
            <X size={18} />
          </button>
        </div>
        <div className="space-y-3">
          {plans.map((plan) => {
            const active = profile.planName === plan.name;
            return (
              <div
                key={plan.name}
                className={`p-4 rounded-[6px] border flex items-center justify-between gap-4 ${
                  active ? 'bg-[#262626] border-white' : 'bg-[#141414] border-[#2E2E2E]'
                }`}
              >
                <div>
                  <p className="text-[14px] font-bold text-white">
                    {plan.name} · {plan.quota}
                  </p>
                  <p className="text-[12.5px] text-[#9A9A9A] mt-0.5">{plan.detail}</p>
                </div>
                <button
                  type="button"
                  disabled={active || busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onSelectPlan(plan.name);
                      onClose();
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className={`h-[34px] px-4 rounded-[4px] text-[13px] font-semibold shrink-0 ${
                    active
                      ? 'bg-[#333333] text-[#9A9A9A]'
                      : 'bg-white hover:bg-[#E5E5E5] text-[#141414]'
                  }`}
                >
                  {active ? 'Current' : 'Select'}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
