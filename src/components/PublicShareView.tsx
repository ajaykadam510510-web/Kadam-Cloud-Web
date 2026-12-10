import { useEffect, useState } from 'react';
import { Download, Folder } from 'lucide-react';
import { formatBytes, formatCategoryLabel, formatDateTime } from '../lib/format';
import { FileTypeIcon } from './FileIcon';
import { FileCategory } from '../types/cloud';

interface SharePayload {
  kind: 'file' | 'folder';
  name: string;
  mimeType?: string;
  sizeBytes?: number;
  category?: FileCategory;
  createdAt: string;
  downloadUrl?: string | null;
  files?: Array<{
    id: string;
    name: string;
    mime_type: string;
    size_bytes: number;
    category: FileCategory;
    created_at: string;
  }>;
}

export function PublicShareView({
  token,
  onBackToApp,
}: {
  token: string;
  onBackToApp: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<SharePayload | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch(`/api/share/${encodeURIComponent(token)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Shared link unavailable');
        if (active) setPayload(data as SharePayload);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load shared item');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  return (
    <div className="min-h-[100dvh] bg-[#141414] text-[#F3F3F3] flex flex-col">
      <header className="h-[60px] px-4 sm:px-6 border-b border-[#262626] flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className="w-7 h-7 rounded-full bg-[#D91B23] flex items-center justify-center text-white font-bold text-[15px]">
            K
          </span>
          <span className="text-[16px] font-bold text-white">Kadam Cloud</span>
        </div>
        <button
          type="button"
          onClick={onBackToApp}
          className="h-[34px] px-4 rounded-[4px] bg-[#262626] hover:bg-[#333333] text-white text-[13px] font-medium"
        >
          Open Drive
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        {loading ? (
          <div className="text-[14px] text-[#A3A3A3]">Loading shared item...</div>
        ) : error || !payload ? (
          <div className="max-w-md w-full bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-5 sm:p-6 text-center">
            <h1 className="text-[16px] font-bold text-white mb-2">Link unavailable</h1>
            <p className="text-[13.5px] text-[#9A9A9A] mb-5">{error || 'Item not found.'}</p>
            <button
              type="button"
              onClick={onBackToApp}
              className="h-[36px] px-4 rounded-[4px] bg-white text-[#141414] font-semibold text-[13.5px]"
            >
              Return to Kadam Cloud
            </button>
          </div>
        ) : (
          <div className="max-w-xl w-full bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-4 sm:p-6">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 sm:gap-4 mb-5">
              <div className="flex items-center gap-3 min-w-0">
                {payload.kind === 'folder' ? (
                  <Folder size={28} className="text-[#F5A623] shrink-0" />
                ) : (
                  <FileTypeIcon
                    category={payload.category || 'other'}
                    name={payload.name}
                    size={28}
                  />
                )}
                <div className="min-w-0">
                  <h1 className="text-[17px] font-bold text-white truncate">{payload.name}</h1>
                  <p className="text-[12.5px] text-[#9A9A9A] tabular-nums">
                    {payload.kind === 'folder'
                      ? `Shared folder · ${payload.files?.length || 0} files`
                      : `${formatCategoryLabel(payload.category || 'other')} · ${formatBytes(
                          payload.sizeBytes || 0
                        )}`}
                    {' · '}
                    {formatDateTime(payload.createdAt)}
                  </p>
                </div>
              </div>

              {payload.kind === 'file' && payload.downloadUrl && (
                <a
                  href={payload.downloadUrl}
                  download={payload.name}
                  className="h-[40px] sm:h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center justify-center gap-2 shrink-0 w-full sm:w-auto"
                >
                  <Download size={15} />
                  <span>Download</span>
                </a>
              )}
            </div>

            {payload.kind === 'folder' && (
              <div className="border-t border-[#2B2B2B] pt-3 space-y-1">
                {!payload.files?.length ? (
                  <p className="text-[13px] text-[#8E8E8E] py-4 text-center">
                    This shared folder is empty.
                  </p>
                ) : (
                  payload.files.map((f) => (
                    <div
                      key={f.id}
                      className="flex items-center justify-between py-2 px-2 rounded hover:bg-[#252525]"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileTypeIcon category={f.category} name={f.name} size={17} />
                        <span className="text-[13.5px] text-white truncate">{f.name}</span>
                      </div>
                      <span className="text-[12px] text-[#9A9A9A] tabular-nums shrink-0">
                        {formatBytes(f.size_bytes)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
