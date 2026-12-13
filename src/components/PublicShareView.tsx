import { useEffect, useState } from 'react';
import { Download, ExternalLink, Eye, Folder, X } from 'lucide-react';
import { formatBytes, formatCategoryLabel, formatDateTime } from '../lib/format';
import { FileTypeIcon } from './FileIcon';
import { PublicShareFileItem, PublicSharePayload } from '../types/cloud';
import { cloudClient } from '../lib/cloudClient';
import { isTextOrCodeFile } from '../lib/textCodePreview';
import { isOfficeDocumentFile } from '../lib/officePreview';
import { PdfViewer } from './previews/PdfViewer';
import { AudioPlayer, VideoPlayer } from './previews/MediaPlayers';
import { CodePreview } from './previews/CodePreview';
import { OfficePreview } from './previews/OfficePreview';

export function PublicShareView({
  token,
  onBackToApp,
}: {
  token: string;
  onBackToApp: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<PublicSharePayload | null>(null);
  const [previewItem, setPreviewItem] = useState<PublicShareFileItem | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setPayload(null);
    setPreviewItem(null);

    (async () => {
      try {
        const accessToken = await cloudClient.getAccessToken();
        const headers: Record<string, string> = {};
        if (accessToken) {
          headers.Authorization = `Bearer ${accessToken}`;
        }

        const res = await fetch(`/api/share/${encodeURIComponent(token)}`, {
          headers,
          cache: 'no-store',
        });
        const data = (await res.json().catch(() => ({}))) as Partial<PublicSharePayload> & {
          error?: string;
        };

        if (res.ok && data.kind) {
          if (active) setPayload(data as PublicSharePayload);
          return;
        }

        if (accessToken && (res.status === 503 || res.status === 404)) {
          try {
            const directPayload = await cloudClient.resolveShareAsAuthenticatedUser(token);
            if (active) setPayload(directPayload);
            return;
          } catch (fallbackErr) {
            if (active) {
              setError(
                fallbackErr instanceof Error
                  ? fallbackErr.message
                  : data.error || 'Shared link unavailable'
              );
            }
            return;
          }
        }

        throw new Error(data.error || 'Shared link unavailable');
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load shared item');
        }
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [token]);

  const singleViewUrl = payload?.viewUrl || payload?.downloadUrl || null;
  const singleDownloadUrl = payload?.downloadUrl || payload?.viewUrl || null;
  const canPreviewItem = (category?: string, name = '', mime = '') =>
    category === 'image' ||
    category === 'video' ||
    category === 'audio' ||
    category === 'pdf' ||
    isOfficeDocumentFile(name, mime) ||
    isTextOrCodeFile(name, mime);

  const canPreviewSingle =
    payload?.kind === 'file' &&
    Boolean(singleViewUrl) &&
    canPreviewItem(payload.category, payload.name, payload.mimeType);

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
          <div className="max-w-2xl w-full bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-4 sm:p-6">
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

              {payload.kind === 'file' && singleDownloadUrl && (
                <div className="flex items-center gap-2 w-full sm:w-auto shrink-0">
                  {singleViewUrl && (
                    <a
                      href={singleViewUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-[40px] sm:h-[36px] px-3.5 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white font-medium text-[13px] inline-flex items-center justify-center gap-1.5"
                    >
                      <ExternalLink size={14} />
                      <span>Open</span>
                    </a>
                  )}
                  <a
                    href={singleDownloadUrl}
                    download={payload.name}
                    className="h-[40px] sm:h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center justify-center gap-2 flex-1 sm:flex-initial"
                  >
                    <Download size={15} />
                    <span>Download</span>
                  </a>
                </div>
              )}
            </div>

            {canPreviewSingle && singleViewUrl && (
              <div className="mb-4 rounded-[6px] overflow-hidden bg-[#121212] border border-[#2B2B2B] flex items-center justify-center">
                {payload.category === 'image' && (
                  <img
                    src={singleViewUrl}
                    alt={payload.name}
                    className="max-h-[420px] w-auto object-contain"
                  />
                )}
                {payload.category === 'video' && (
                  <div className="w-full h-[460px]">
                    <VideoPlayer url={singleViewUrl} fileName={payload.name} />
                  </div>
                )}
                {payload.category === 'audio' && (
                  <div className="w-full p-5 flex justify-center">
                    <AudioPlayer
                      url={singleViewUrl}
                      fileName={payload.name}
                      mimeType={payload.mimeType}
                      sizeBytes={payload.sizeBytes}
                    />
                  </div>
                )}
                {payload.category === 'pdf' && (
                  <PdfViewer
                    url={singleViewUrl}
                    fileName={payload.name}
                    sizeBytes={payload.sizeBytes}
                    compact
                  />
                )}
                {payload.category === 'document' &&
                  isOfficeDocumentFile(payload.name, payload.mimeType) && (
                    <OfficePreview
                      url={singleViewUrl}
                      fileName={payload.name}
                      mimeType={payload.mimeType}
                      compact
                    />
                  )}
                {payload.category !== 'image' &&
                  payload.category !== 'video' &&
                  payload.category !== 'audio' &&
                  payload.category !== 'pdf' &&
                  !isOfficeDocumentFile(payload.name, payload.mimeType) &&
                  isTextOrCodeFile(payload.name, payload.mimeType) && (
                    <CodePreview
                      url={singleViewUrl}
                      fileName={payload.name}
                      mimeType={payload.mimeType}
                      compact
                    />
                  )}
              </div>
            )}

            {payload.kind === 'folder' && (
              <div className="border-t border-[#2B2B2B] pt-3 space-y-1">
                {!payload.files?.length ? (
                  <p className="text-[13px] text-[#8E8E8E] py-4 text-center">
                    This shared folder is empty.
                  </p>
                ) : (
                  payload.files.map((f) => {
                    const itemDownload = f.downloadUrl || f.viewUrl || null;
                    const itemView = f.viewUrl || f.downloadUrl || null;
                    const canInlinePreview =
                      Boolean(itemView) && canPreviewItem(f.category, f.name, f.mime_type);
                    return (
                      <div
                        key={f.id}
                        className="flex items-center justify-between gap-3 py-2.5 px-2.5 rounded-[6px] hover:bg-[#252525]"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <FileTypeIcon category={f.category} name={f.name} size={18} />
                          <div className="min-w-0">
                            <p className="text-[13.5px] text-white truncate">{f.name}</p>
                            <p className="text-[11.5px] text-[#8E8E8E] tabular-nums">
                              {formatBytes(f.size_bytes)}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {canInlinePreview && (
                            <button
                              type="button"
                              onClick={() => setPreviewItem(f)}
                              title="Preview"
                              className="h-[32px] px-2.5 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-[#E5E5E5] text-[12px] inline-flex items-center gap-1"
                            >
                              <Eye size={13} />
                              <span className="hidden sm:inline">View</span>
                            </button>
                          )}
                          {itemDownload && (
                            <a
                              href={itemDownload}
                              download={f.name}
                              title={`Download ${f.name}`}
                              className="h-[32px] px-2.5 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[12px] font-semibold inline-flex items-center gap-1"
                            >
                              <Download size={13} />
                              <span className="hidden sm:inline">Download</span>
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        )}
      </main>

      {previewItem && (previewItem.viewUrl || previewItem.downloadUrl) && (
        <div
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
          onClick={() => setPreviewItem(null)}
        >
          <div
            className="w-full max-w-3xl bg-[#1C1C1C] border border-[#323232] rounded-[8px] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="h-[48px] px-4 border-b border-[#2C2C2C] flex items-center justify-between gap-3">
              <span className="text-[14px] font-semibold text-white truncate">
                {previewItem.name}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {(previewItem.downloadUrl || previewItem.viewUrl) && (
                  <a
                    href={previewItem.downloadUrl || previewItem.viewUrl || '#'}
                    download={previewItem.name}
                    className="h-[30px] px-3 rounded-[4px] bg-white text-[#141414] text-[12px] font-semibold inline-flex items-center gap-1.5"
                  >
                    <Download size={13} />
                    <span>Download</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setPreviewItem(null)}
                  className="p-1.5 text-[#A3A3A3] hover:text-white"
                  aria-label="Close preview"
                >
                  <X size={18} />
                </button>
              </div>
            </div>
            <div className="p-4 bg-[#121212] flex items-center justify-center max-h-[75dvh] overflow-auto">
              {previewItem.category === 'image' && (
                <img
                  src={previewItem.viewUrl || previewItem.downloadUrl || ''}
                  alt={previewItem.name}
                  className="max-h-[68dvh] w-auto object-contain"
                />
              )}
              {previewItem.category === 'video' && (
                <div className="w-full h-[460px]">
                  <VideoPlayer
                    url={previewItem.viewUrl || previewItem.downloadUrl || ''}
                    fileName={previewItem.name}
                  />
                </div>
              )}
              {previewItem.category === 'audio' && (
                <AudioPlayer
                  url={previewItem.viewUrl || previewItem.downloadUrl || ''}
                  fileName={previewItem.name}
                  mimeType={previewItem.mime_type}
                  sizeBytes={previewItem.size_bytes}
                />
              )}
              {previewItem.category === 'pdf' && (
                <PdfViewer
                  url={previewItem.viewUrl || previewItem.downloadUrl || ''}
                  fileName={previewItem.name}
                  sizeBytes={previewItem.size_bytes}
                  compact
                />
              )}
              {isOfficeDocumentFile(previewItem.name, previewItem.mime_type) && (
                <OfficePreview
                  url={previewItem.viewUrl || previewItem.downloadUrl || ''}
                  fileName={previewItem.name}
                  mimeType={previewItem.mime_type}
                  compact
                />
              )}
              {previewItem.category !== 'image' &&
                previewItem.category !== 'video' &&
                previewItem.category !== 'audio' &&
                previewItem.category !== 'pdf' &&
                !isOfficeDocumentFile(previewItem.name, previewItem.mime_type) &&
                isTextOrCodeFile(previewItem.name, previewItem.mime_type) && (
                  <CodePreview
                    url={previewItem.viewUrl || previewItem.downloadUrl || ''}
                    fileName={previewItem.name}
                    mimeType={previewItem.mime_type}
                    compact
                  />
                )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
