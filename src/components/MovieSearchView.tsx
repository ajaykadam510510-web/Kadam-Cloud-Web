import { useState } from 'react';
import { AlertCircle, CheckCircle2, CloudDownload, Film, Link2, Loader2, Search, ShieldCheck } from 'lucide-react';
import { CloudFolder, RemoteImportInspectData } from '../types/cloud';
import { formatBytes } from '../lib/format';

interface MovieSearchViewProps {
  folders: CloudFolder[];
  initialFolderId: string | null;
  remainingQuotaBytes: number;
  onInspectUrl: (url: string) => Promise<RemoteImportInspectData>;
  onResolvePage: (url: string) => Promise<RemoteImportInspectData[]>;
  onStartImport: (params: { url: string; folderId: string | null; fileName?: string }) => Promise<void>;
  embedded?: boolean;
  onImportComplete?: () => void;
}

export function MovieSearchView({
  initialFolderId,
  remainingQuotaBytes,
  onInspectUrl,
  onResolvePage,
  onStartImport,
  embedded = false,
  onImportComplete,
}: MovieSearchViewProps) {
  const [sourceUrl, setSourceUrl] = useState('');
  const [results, setResults] = useState<RemoteImportInspectData[]>([]);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const searchMovies = async () => {
    const target = sourceUrl.trim();
    if (!target) {
      setError('Website URL टाका.');
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(target);
    } catch {
      setError('कृपया योग्य website URL टाका.');
      return;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      setError('फक्त सुरक्षित HTTPS public website URLs समर्थित आहेत.');
      return;
    }

    setLoading(true);
    setError(null);
    setNotice(null);
    setResults([]);
    setSelected(0);
    try {
      try {
        const direct = await onInspectUrl(target);
        setResults([direct]);
      } catch {
        const candidates = await onResolvePage(target);
        if (!candidates.length) {
          setNotice('या पेजवर publicly available video file सापडली नाही.');
        } else {
          setResults(candidates);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'या website वरून video शोधता आला नाही.');
    } finally {
      setLoading(false);
    }
  };

  const chosen = results[selected] || null;
  const tooLarge = chosen?.sizeBytes !== null && chosen?.sizeBytes !== undefined &&
    chosen.sizeBytes > remainingQuotaBytes;

  const startImport = async () => {
    if (!chosen || tooLarge) return;
    setImporting(true);
    setError(null);
    try {
      await onStartImport({
        url: chosen.finalUrl,
        folderId: initialFolderId,
        fileName: chosen.fileName,
      });
      setNotice('Video Kadam Cloud import queue मध्ये जोडला आहे.');
      onImportComplete?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Video import सुरू करता आला नाही.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className={embedded ? "w-full min-h-0 bg-[#1D1D1D]" : "flex-1 min-h-0 overflow-y-auto bg-[#161616] px-4 py-5 md:px-6 md:py-6"}>
      <div className={embedded ? "w-full space-y-4" : "mx-auto w-full max-w-[1180px] space-y-5"}>
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-[8px] bg-[#282828] border border-[#363636] flex items-center justify-center text-white">
            <Film size={20} />
          </div>
          <div>
            <h1 className="text-[17px] font-bold text-white">Movie Search & Import</h1>
            <p className="text-[12px] text-[#9A9A9A]">Paste a public website URL to find and import available videos.</p>
          </div>
        </div>

        <section className="rounded-[10px] border border-[#303030] bg-[#1D1D1D] p-4 md:p-5 space-y-3">
          <label className="block text-[12px] font-medium text-[#D4D4D4]" htmlFor="movie-source-url">Website / Video URL</label>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative min-w-0 flex-1">
              <Link2 size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#8E8E8E]" />
              <input id="movie-source-url" type="url" value={sourceUrl}
                onChange={(event) => setSourceUrl(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter' && !loading) void searchMovies(); }}
                placeholder="https://example.com/movie-page"
                className="h-10 w-full rounded-[6px] border border-[#383838] bg-[#141414] pl-9 pr-3 text-[13px] text-white outline-none focus:border-[#D91B23]" />
            </div>
            <button type="button" onClick={() => void searchMovies()} disabled={loading || !sourceUrl.trim()}
              className="h-10 shrink-0 rounded-[6px] bg-[#D91B23] px-4 text-[13px] font-semibold text-white inline-flex items-center justify-center gap-2 hover:bg-[#b9161d] disabled:opacity-50">
              {loading ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
              {loading ? 'Searching...' : 'Search Videos'}
            </button>
          </div>
          <p className="text-[11px] text-[#8E8E8E]">Public pages only. Login, DRM, paywall किंवा protected content bypass केले जात नाही.</p>
          <div className="flex items-center gap-1.5 text-[11px] text-[#8E8E8E]"><ShieldCheck size={13} /> Publicly exposed video links · Secure Kadam Cloud import</div>
        </section>

        {error && <div role="alert" className="rounded-[6px] border border-[#D91B23]/40 bg-[#D91B23]/10 px-3 py-2.5 text-[12px] text-[#FCA5A5] flex items-start gap-2"><AlertCircle size={15} className="shrink-0 mt-0.5" />{error}</div>}
        {notice && <div className="rounded-[6px] border border-[#22C55E]/30 bg-[#22C55E]/10 px-3 py-2.5 text-[12px] text-[#86EFAC] flex items-center gap-2"><CheckCircle2 size={15} />{notice}</div>}

        {results.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[14px] font-semibold text-white">Available videos</h2>
              <span className="text-[11px] text-[#8E8E8E]">{results.length} result(s)</span>
            </div>
            <div className="rounded-[10px] border border-[#303030] bg-[#1D1D1D] p-3.5 space-y-3">
              {results.length > 1 && (
                <label className="block text-[11px] text-[#9A9A9A]" htmlFor="movie-video-choice">Video / Format / Quality</label>
              )}
              {results.length > 1 && (
                <select id="movie-video-choice" value={selected} onChange={(event) => setSelected(Number(event.target.value))}
                  className="h-9 w-full rounded-[5px] border border-[#383838] bg-[#141414] px-2 text-[11px] text-white">
                  {results.map((item, index) => <option key={item.finalUrl} value={index}>{item.fileName} · {item.mimeType} · {item.sizeBytes === null ? 'Size unknown' : formatBytes(item.sizeBytes)}</option>)}
                </select>
              )}
              {chosen && (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-[#22C55E] inline-flex items-center gap-1.5"><CheckCircle2 size={14} /> Public video source found</span>
                    <span className="text-[11px] text-[#A3A3A3]">{chosen.sizeBytes === null ? 'Size unknown' : formatBytes(chosen.sizeBytes)}</span>
                  </div>
                  <p className="break-all text-[12px] text-white">{chosen.fileName}</p>
                  <p className="text-[11px] text-[#8E8E8E]">Type: {chosen.mimeType}{chosen.supportsRange ? ' · Resumable' : ''}</p>
                  {tooLarge && <p className="text-[11px] text-[#F87171]">Kadam Cloud मध्ये उपलब्ध storage अपुरी आहे.</p>}
                  <button type="button" onClick={() => void startImport()} disabled={importing || tooLarge}
                    className="h-9 w-full rounded-[5px] bg-[#D91B23] px-3 text-[12px] font-semibold text-white inline-flex items-center justify-center gap-1.5 hover:bg-[#b9161d] disabled:opacity-50">
                    {importing ? <Loader2 size={13} className="animate-spin" /> : <CloudDownload size={13} />}
                    {importing ? 'Adding to transfers...' : 'Import to Kadam Cloud'}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
