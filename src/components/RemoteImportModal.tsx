import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  CloudDownload,
  Film,
  FolderOpen,
  Link2,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { CloudFolder, RemoteImportInspectData } from '../types/cloud';
import { detectFileCategory, formatBytes } from '../lib/format';
import { buildFolderMap, isFolderTrashed } from '../lib/trashUtils';
import { FileTypeIcon } from './FileIcon';
import { UploadDestinationModal } from './UploadDestinationModal';
import { MovieSearchView } from './MovieSearchView';

interface RemoteImportModalProps {
  open: boolean;
  folders: CloudFolder[];
  initialFolderId: string | null;
  remainingQuotaBytes: number;
  storageLimitBytes: number;
  onClose: () => void;
  onCreateFolder: (name: string, parentId: string | null) => Promise<CloudFolder | void>;
  onInspectUrl: (url: string) => Promise<RemoteImportInspectData>;
  onResolvePage: (url: string) => Promise<RemoteImportInspectData[]>;
  onSearchTitle: (query: string) => Promise<Array<{ title: string; fileName: string; mimeType: string; sizeBytes: number | null; url: string; source: string }>>;
  onStartImport: (params: {
    url: string;
    folderId: string | null;
    fileName?: string;
  }) => Promise<void>;
}

function validateClientUrlSyntax(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 2048) return 'URL is too long (maximum 2,048 characters).';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return 'Please paste a valid https:// direct file link.';
  }
  if (parsed.protocol !== 'https:') {
    return 'Only secure HTTPS URLs are supported for Remote Import.';
  }
  if (parsed.username || parsed.password) {
    return 'URLs containing embedded credentials are not allowed.';
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '169.254.169.254'
  ) {
    return 'Localhost, internal, and metadata addresses are blocked.';
  }
  return null;
}

export function RemoteImportModal({
  open,
  folders,
  initialFolderId,
  remainingQuotaBytes,
  storageLimitBytes,
  onClose,
  onCreateFolder,
  onInspectUrl,
  onResolvePage,
  onSearchTitle,
  onStartImport,
}: RemoteImportModalProps) {
  const [url, setUrl] = useState('');
  const [importMode, setImportMode] = useState<'direct' | 'movie'>('direct');
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(initialFolderId);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);

  const [inspecting, setInspecting] = useState(false);
  const [inspectResult, setInspectResult] = useState<RemoteImportInspectData | null>(null);
  const [pageCandidates, setPageCandidates] = useState<RemoteImportInspectData[]>([]);
  const [selectedCandidate, setSelectedCandidate] = useState(0);
  const [fileNameDraft, setFileNameDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pasteFeedback, setPasteFeedback] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const lastInspectedRef = useRef<string>('');
  const pasteTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      setUrl('');
      setImportMode('direct');
      setSelectedFolderId(initialFolderId);
      setFolderPickerOpen(false);
      setInspecting(false);
      setInspectResult(null);
      setPageCandidates([]);
      setSelectedCandidate(0);
      setFileNameDraft('');
      setError(null);
      setPasteFeedback(null);
      setSubmitting(false);
      lastInspectedRef.current = '';
      const t = window.setTimeout(() => inputRef.current?.focus(), 60);
      return () => window.clearTimeout(t);
    }
    return undefined;
  }, [open, initialFolderId]);

  useEffect(() => {
    return () => {
      if (pasteTimerRef.current !== null) {
        window.clearTimeout(pasteTimerRef.current);
      }
    };
  }, []);

  const activeFolderMap = useMemo(() => {
    const allMap = buildFolderMap(folders);
    const active = new Map<string, CloudFolder>();
    for (const f of folders) {
      if (!isFolderTrashed(f, allMap)) active.set(f.id, f);
    }
    return active;
  }, [folders]);

  const destinationLabel = useMemo(() => {
    if (!selectedFolderId) return 'My Drive (Root)';
    const parts: string[] = [];
    let cur: string | null = selectedFolderId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const found = activeFolderMap.get(cur);
      if (!found) break;
      parts.unshift(found.name);
      cur = found.parentId;
    }
    return parts.length > 0 ? `My Drive / ${parts.join(' / ')}` : 'My Drive (Root)';
  }, [selectedFolderId, activeFolderMap]);

  const clientValidationError = useMemo(() => validateClientUrlSyntax(url), [url]);

  const exceedsQuota =
    inspectResult?.sizeBytes !== null &&
    inspectResult?.sizeBytes !== undefined &&
    inspectResult.sizeBytes > remainingQuotaBytes;

  const runInspect = async (targetUrl: string) => {
    const trimmed = targetUrl.trim();
    if (!trimmed) {
      setError('Please enter a website or direct video URL.');
      return;
    }
    const localErr = validateClientUrlSyntax(trimmed);
    if (localErr) {
      setInspectResult(null);
      setError(localErr);
      return;
    }

    setInspecting(true);
    setError(null);
    setPageCandidates([]);
    setSelectedCandidate(0);
    try {
      try {
        const data = await onInspectUrl(trimmed);
        setInspectResult(data);
        setFileNameDraft(data.fileName);
      } catch (directError) {
        const candidates = await onResolvePage(trimmed);
        if (!candidates.length) throw directError;
        setPageCandidates(candidates);
        setInspectResult(candidates[0]);
        setFileNameDraft(candidates[0].fileName);
      }
      lastInspectedRef.current = trimmed;
    } catch (err) {
      setInspectResult(null);
      setPageCandidates([]);
      setError(err instanceof Error ? err.message : 'Unable to inspect download URL.');
    } finally {
      setInspecting(false);
    }
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) {
        setPasteFeedback('Clipboard is empty');
      } else {
        const next = text.trim();
        setUrl(next);
        setInspectResult(null);
        setError(null);
        setPasteFeedback('Pasted');
        if (!validateClientUrlSyntax(next)) {
          void runInspect(next);
        }
      }
    } catch {
      setPasteFeedback('Press Ctrl+V to paste');
    }
    if (pasteTimerRef.current !== null) {
      window.clearTimeout(pasteTimerRef.current);
    }
    pasteTimerRef.current = window.setTimeout(() => setPasteFeedback(null), 1800);
  };

  const handleStart = async () => {
    const trimmed = url.trim();
    if (!trimmed) {
      setError('Please enter a download URL.');
      return;
    }
    const localErr = validateClientUrlSyntax(trimmed);
    if (localErr) {
      setError(localErr);
      return;
    }
    if (exceedsQuota) {
      setError('Insufficient storage quota for this file.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await onStartImport({
        url: inspectResult?.finalUrl || trimmed,
        folderId: selectedFolderId,
        fileName: fileNameDraft.trim() || undefined,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start remote import.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  const previewCategory = inspectResult
    ? detectFileCategory(inspectResult.mimeType, fileNameDraft || inspectResult.fileName)
    : 'other';

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="remote-import-title"
      >
        <div className={importMode === "movie" ? "w-full max-w-[960px] bg-[#1D1D1D] border border-[#323232] rounded-[10px] shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]" : "w-full max-w-[540px] bg-[#1D1D1D] border border-[#323232] rounded-[10px] shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]"}>
          {/* Header */}
          <div className="px-5 py-4 border-b border-[#2B2B2B] flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-[6px] bg-[#282828] border border-[#363636] flex items-center justify-center text-white shrink-0">
                <CloudDownload size={17} strokeWidth={2} />
              </div>
              <div className="min-w-0">
                <h2 id="remote-import-title" className="text-[15.5px] font-bold text-white truncate">
                  Remote Import
                </h2>
                <p className="text-[11.5px] text-[#9A9A9A] truncate">
                  Server-to-cloud transfer directly into Kadam Cloud
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Remote Import dialog"
              className="p-1.5 rounded text-[#A3A3A3] hover:text-white hover:bg-[#2B2B2B] transition-colors"
            >
              <X size={18} />
            </button>
          </div>

          {/* Import mode selector */}
          <div className="px-5 pt-4">
            <div className="grid grid-cols-2 gap-1 rounded-[7px] bg-[#141414] border border-[#303030] p-1" role="tablist" aria-label="Import method">
              <button type="button" role="tab" aria-selected={importMode === "direct"} onClick={() => setImportMode("direct")} className={importMode === "direct" ? "h-9 rounded-[5px] bg-[#303030] text-white text-[12.5px] font-semibold inline-flex items-center justify-center gap-2" : "h-9 rounded-[5px] text-[#9A9A9A] hover:text-white text-[12.5px] font-semibold inline-flex items-center justify-center gap-2"}>
                <Link2 size={14} /> Direct URL Import
              </button>
              <button type="button" role="tab" aria-selected={importMode === "movie"} onClick={() => setImportMode("movie")} className={importMode === "movie" ? "h-9 rounded-[5px] bg-[#303030] text-white text-[12.5px] font-semibold inline-flex items-center justify-center gap-2" : "h-9 rounded-[5px] text-[#9A9A9A] hover:text-white text-[12.5px] font-semibold inline-flex items-center justify-center gap-2"}>
                <Film size={14} /> Movie Search
              </button>
            </div>
          </div>

          {/* Body */}
          <div className="p-5 space-y-4 overflow-y-auto">
            {importMode === "direct" ? (
              <>
            {/* Download URL Input */}
            <div className="space-y-1.5">
              <label
                htmlFor="remote-import-url-input"
                className="block text-[12.5px] font-medium text-[#D4D4D4]"
              >
                Website or Direct Video URL (HTTPS)
              </label>
              <div className="flex items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <Link2
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-[#8E8E8E] pointer-events-none"
                  />
                  <input
                    ref={inputRef}
                    id="remote-import-url-input"
                    type="url"
                    value={url}
                    onChange={(e) => {
                      const next = e.target.value;
                      setUrl(next);
                      setError(null);
                      if (next.trim() !== lastInspectedRef.current) {
                        setInspectResult(null);
                        setPageCandidates([]);
                        setSelectedCandidate(0);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !inspecting && !submitting) {
                        e.preventDefault();
                        void runInspect(url);
                      }
                    }}
                    placeholder="https://example.com/video-page or direct-video.mp4"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full h-[40px] pl-9 pr-3 rounded-[6px] bg-[#141414] border border-[#383838] focus:border-white text-[13px] text-white placeholder-[#737373] outline-none transition-colors"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void handlePaste()}
                  className="h-[40px] px-3 rounded-[6px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 shrink-0 transition-colors"
                  title="Paste URL from clipboard"
                >
                  <ClipboardPaste size={14} />
                  <span>{pasteFeedback || 'Paste'}</span>
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[11.5px] text-[#8E8E8E] inline-flex items-center gap-1">
                  <ShieldCheck size={12} className="shrink-0" />
                  <span>Publicly exposed media links · Secure private-cloud transfer</span>
                </span>
                <button
                  type="button"
                  disabled={!url.trim() || inspecting || Boolean(clientValidationError)}
                  onClick={() => void runInspect(url)}
                  className="text-[12px] font-semibold text-white hover:underline disabled:opacity-40 disabled:no-underline inline-flex items-center gap-1 shrink-0"
                >
                  {inspecting && <Loader2 size={12} className="animate-spin" />}
                  <span>{inspecting ? 'Checking...' : 'Check link'}</span>
                </button>
              </div>

              {clientValidationError && (
                <p className="text-[12px] text-[#FCA5A5] flex items-center gap-1.5 pt-0.5">
                  <AlertCircle size={13} className="shrink-0" />
                  <span>{clientValidationError}</span>
                </p>
              )}
            </div>

            {/* Server Inspect Error */}
            {error && (
              <div className="px-3.5 py-2.5 rounded-[6px] bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[12.5px] flex items-start gap-2">
                <AlertCircle size={15} className="shrink-0 mt-0.5" />
                <span className="break-words">{error}</span>
              </div>
            )}

            {pageCandidates.length > 0 && (
              <div className="rounded-[6px] bg-[#161616] border border-[#2F2F2F] p-3 space-y-2">
                <label htmlFor="remote-page-video-choice" className="block text-[12px] font-medium text-[#D4D4D4]">Available video formats / qualities</label>
                <select id="remote-page-video-choice" value={selectedCandidate} onChange={(event) => {
                  const index = Number(event.target.value);
                  setSelectedCandidate(index);
                  setInspectResult(pageCandidates[index] || null);
                  setFileNameDraft(pageCandidates[index]?.fileName || '');
                }} className="h-9 w-full rounded-[5px] border border-[#383838] bg-[#141414] px-2 text-[12px] text-white">
                  {pageCandidates.map((candidate, index) => <option key={candidate.finalUrl} value={index}>{candidate.fileName} · {candidate.mimeType} · {candidate.sizeBytes === null ? 'Size unknown' : formatBytes(candidate.sizeBytes)}</option>)}
                </select>
              </div>
            )}

            {/* File Preview Card */}
            {inspectResult && (
              <div className="rounded-[6px] bg-[#161616] border border-[#2F2F2F] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-[#22C55E] inline-flex items-center gap-1.5">
                    <CheckCircle2 size={14} />
                    <span>{pageCandidates.length ? 'Public video source verified' : 'Direct file verified'}</span>
                  </span>
                  <span className="text-[11px] text-[#A3A3A3] tabular-nums">
                    {inspectResult.sizeBytes !== null
                      ? formatBytes(inspectResult.sizeBytes)
                      : 'Size unknown until download'}
                    {inspectResult.supportsRange ? ' · Resumable' : ''}
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-[6px] bg-[#242424] flex items-center justify-center shrink-0">
                    <FileTypeIcon
                      category={previewCategory}
                      name={fileNameDraft || inspectResult.fileName}
                      size={22}
                    />
                  </div>
                  <div className="flex-1 min-w-0 space-y-1">
                    <label
                      htmlFor="remote-import-filename"
                      className="block text-[11px] text-[#9A9A9A]"
                    >
                      Save file as
                    </label>
                    <input
                      id="remote-import-filename"
                      type="text"
                      value={fileNameDraft}
                      onChange={(e) => setFileNameDraft(e.target.value)}
                      maxLength={180}
                      className="w-full h-[34px] px-2.5 rounded-[4px] bg-[#141414] border border-[#363636] focus:border-white text-[13px] text-white outline-none"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#8E8E8E] pt-0.5">
                  <span className="truncate">Type: {inspectResult.mimeType}</span>
                  {exceedsQuota && (
                    <span className="text-[#F87171] font-medium shrink-0">
                      Exceeds free storage space
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Destination Folder Selector (reuses existing UploadDestinationModal) */}
            <div className="space-y-1.5">
              <span className="block text-[12.5px] font-medium text-[#D4D4D4]">
                Destination folder
              </span>
              <button
                type="button"
                onClick={() => setFolderPickerOpen(true)}
                className="w-full h-[42px] px-3.5 rounded-[6px] bg-[#161616] hover:bg-[#222222] border border-[#323232] flex items-center justify-between gap-3 text-left transition-colors"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <FolderOpen size={16} className="text-[#CCCCCC] shrink-0" />
                  <span className="text-[13px] text-white truncate" title={destinationLabel}>
                    {destinationLabel}
                  </span>
                </span>
                <span className="text-[12px] font-medium text-[#A3A3A3] shrink-0">Change</span>
              </button>
              <p className="text-[11.5px] text-[#8E8E8E] tabular-nums">
                Available storage: {formatBytes(remainingQuotaBytes)} of{' '}
                {formatBytes(storageLimitBytes)}
              </p>
            </div>
              </>
            ) : (
              <MovieSearchView
                folders={folders}
                initialFolderId={selectedFolderId}
                remainingQuotaBytes={remainingQuotaBytes}
                onInspectUrl={onInspectUrl}
                onResolvePage={onResolvePage}
                onSearchTitle={onSearchTitle}
                embedded
                onStartImport={onStartImport}
                onImportComplete={onClose}
              />
            )}
          </div>

          {/* Footer */}
          {importMode === "direct" && <div className="px-5 py-3.5 bg-[#191919] border-t border-[#2B2B2B] flex items-center justify-end gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={
                submitting ||
                inspecting ||
                !url.trim() ||
                Boolean(clientValidationError) ||
                exceedsQuota
              }
              onClick={() => void handleStart()}
              className="h-[36px] px-5 rounded-[4px] bg-white hover:bg-[#E5E5E5] disabled:opacity-45 text-[#141414] text-[13px] font-semibold inline-flex items-center gap-2 transition-colors"
            >
              {submitting ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>Starting...</span>
                </>
              ) : (
                <>
                  <CloudDownload size={15} strokeWidth={2.1} />
                  <span>Start Remote Import</span>
                </>
              )}
            </button>
          </div>}
        </div>
      </div>

      {/* Existing Kadam Cloud folder picker reused for destination selection */}
      <UploadDestinationModal
        open={folderPickerOpen}
        files={[]}
        folders={folders}
        initialFolderId={selectedFolderId}
        mode="select-folder"
        titleOverride="Select destination folder"
        confirmLabel="Use this folder"
        onClose={() => setFolderPickerOpen(false)}
        onCreateFolder={onCreateFolder}
        onConfirmUpload={() => {}}
        onSelectFolder={(folderId) => setSelectedFolderId(folderId)}
      />
    </>
  );
}
