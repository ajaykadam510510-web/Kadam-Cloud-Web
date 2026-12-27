import { useState } from 'react';
import { AlertCircle, CheckCircle2, CloudDownload, Film, Link2, Loader2, Search, ShieldCheck } from 'lucide-react';
import { CloudFolder, RemoteImportInspectData } from '../types/cloud';
import { formatBytes } from '../lib/format';

type TitleResult = { title: string; fileName: string; mimeType: string; sizeBytes: number | null; url: string; source: string };
interface MovieSearchViewProps {
  folders: CloudFolder[];
  initialFolderId: string | null;
  remainingQuotaBytes: number;
  onInspectUrl: (url: string) => Promise<RemoteImportInspectData>;
  onResolvePage: (url: string) => Promise<RemoteImportInspectData[]>;
  onSearchTitle: (query: string) => Promise<TitleResult[]>;
  onStartImport: (params: { url: string; folderId: string | null; fileName?: string }) => Promise<void>;
  embedded?: boolean;
  onImportComplete?: () => void;
}

export function MovieSearchView({ initialFolderId, remainingQuotaBytes, onInspectUrl, onResolvePage, onSearchTitle, onStartImport, embedded = false, onImportComplete }: MovieSearchViewProps) {
  const [mode, setMode] = useState<'title' | 'url'>('title');
  const [query, setQuery] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [results, setResults] = useState<TitleResult[]>([]);
  const [urlResults, setUrlResults] = useState<RemoteImportInspectData[]>([]);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const searchTitle = async () => {
    if (query.trim().length < 2) { setError('Movie name किमान 2 अक्षरे टाका.'); return; }
    setLoading(true); setError(null); setNotice(null); setResults([]); setUrlResults([]);
    try {
      const found = await onSearchTitle(query.trim());
      setResults(found);
      if (!found.length) setNotice('या नावासाठी Internet Archive मध्ये publicly available video सापडला नाही.');
    } catch (err) { setError(err instanceof Error ? err.message : 'Movie search अयशस्वी.'); }
    finally { setLoading(false); }
  };

  const searchUrl = async () => {
    const target = sourceUrl.trim();
    let parsed: URL;
    try { parsed = new URL(target); } catch { setError('योग्य HTTPS website URL टाका.'); return; }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) { setError('फक्त सुरक्षित HTTPS public website URLs समर्थित आहेत.'); return; }
    setLoading(true); setError(null); setNotice(null); setResults([]); setUrlResults([]);
    try {
      try { setUrlResults([await onInspectUrl(target)]); }
      catch {
        const candidates = await onResolvePage(target);
        setUrlResults(candidates);
        if (!candidates.length) setNotice('या पेजवर publicly available video file सापडली नाही.');
      }
    } catch (err) { setError(err instanceof Error ? err.message : 'या website वरून video शोधता आला नाही.'); }
    finally { setLoading(false); }
  };

  const importVideo = async (url: string, fileName: string, sizeBytes: number | null, key: string) => {
    if (sizeBytes !== null && sizeBytes > remainingQuotaBytes) { setError('Kadam Cloud मध्ये उपलब्ध storage अपुरी आहे.'); return; }
    setImporting(key); setError(null);
    try { await onStartImport({ url, folderId: initialFolderId, fileName }); setNotice('Video Kadam Cloud import queue मध्ये जोडला आहे.'); onImportComplete?.(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Video import सुरू करता आला नाही.'); }
    finally { setImporting(null); }
  };

  const urlChosen = urlResults[selected] || null;
  return (
    <div className={embedded ? "w-full min-h-0 bg-[#1D1D1D]" : "flex-1 min-h-0 overflow-y-auto bg-[#161616] px-4 py-5 md:px-6 md:py-6"}>
      <div className={embedded ? "w-full space-y-4" : "mx-auto w-full max-w-[1180px] space-y-5"}>
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-[8px] bg-[#282828] border border-[#363636] flex items-center justify-center text-white"><Film size={20} /></div>
          <div><h1 className="text-[17px] font-bold text-white">Movie Search & Import</h1><p className="text-[12px] text-[#9A9A9A]">Movie name शोधा किंवा थेट website URL द्या.</p></div>
        </div>
        <div className="grid grid-cols-2 gap-1 rounded-[7px] bg-[#141414] border border-[#303030] p-1">
          <button type="button" onClick={() => { setMode('title'); setError(null); }} className={mode === 'title' ? 'h-9 rounded-[5px] bg-[#303030] text-white text-[12px] font-semibold' : 'h-9 rounded-[5px] text-[#9A9A9A] text-[12px] font-semibold'}>Movie Name Search</button>
          <button type="button" onClick={() => { setMode('url'); setError(null); }} className={mode === 'url' ? 'h-9 rounded-[5px] bg-[#303030] text-white text-[12px] font-semibold' : 'h-9 rounded-[5px] text-[#9A9A9A] text-[12px] font-semibold'}>Website / Video URL</button>
        </div>
        <section className="rounded-[10px] border border-[#303030] bg-[#1D1D1D] p-4 md:p-5 space-y-3">
          <label className="block text-[12px] font-medium text-[#D4D4D4]}">{mode === 'title' ? 'Movie name' : 'Website / Video URL'}</label>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative min-w-0 flex-1">
              {mode === 'title' ? <Film size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#8E8E8E]" /> : <Link2 size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#8E8E8E]" />}
              <input value={mode === 'title' ? query : sourceUrl} onChange={e => mode === 'title' ? setQuery(e.target.value) : setSourceUrl(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !loading) void (mode === 'title' ? searchTitle() : searchUrl()); }} placeholder={mode === 'title' ? 'उदा. Charlie Chaplin' : 'https://example.com/movie-page'} className="h-10 w-full rounded-[6px] border border-[#383838] bg-[#141414] pl-9 pr-3 text-[13px] text-white outline-none focus:border-[#D91B23]" />
            </div>
            <button type="button" onClick={() => void (mode === 'title' ? searchTitle() : searchUrl())} disabled={loading || !(mode === 'title' ? query.trim() : sourceUrl.trim())} className="h-10 shrink-0 rounded-[6px] bg-[#D91B23] px-4 text-[13px] font-semibold text-white inline-flex items-center justify-center gap-2 hover:bg-[#b9161d] disabled:opacity-50">{loading ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}{loading ? 'Searching...' : 'Search'}</button>
          </div>
          <p className="text-[11px] text-[#8E8E8E]">{mode === 'title' ? 'सध्या Internet Archive वरील सार्वजनिक / उपलब्ध व्हिडिओ शोधले जातात.' : 'Public pages only. Login, DRM किंवा protected content bypass केले जात नाही.'}</p>
          <div className="flex items-center gap-1.5 text-[11px] text-[#8E8E8E]"><ShieldCheck size={13} /> Public media sources · Secure Kadam Cloud import</div>
        </section>
        {error && <div role="alert" className="rounded-[6px] border border-[#D91B23]/40 bg-[#D91B23]/10 px-3 py-2.5 text-[12px] text-[#FCA5A5] flex items-start gap-2"><AlertCircle size={15} className="shrink-0 mt-0.5" />{error}</div>}
        {notice && <div className="rounded-[6px] border border-[#22C55E]/30 bg-[#22C55E]/10 px-3 py-2.5 text-[12px] text-[#86EFAC] flex items-center gap-2"><CheckCircle2 size={15} />{notice}</div>}
        {mode === 'title' && results.length > 0 && <div className="space-y-3"><div className="flex items-center justify-between"><h2 className="text-[14px] font-semibold text-white">Available videos</h2><span className="text-[11px] text-[#8E8E8E]">{results.length} result(s)</span></div>
          {results.map((item, index) => <div key={item.url} className="rounded-[9px] border border-[#303030] bg-[#1D1D1D] p-3.5 space-y-2"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="text-[12px] font-semibold text-white">{item.title}</p><p className="text-[11px] text-[#9A9A9A] break-all">{item.fileName}</p></div><span className="text-[10px] text-[#A3A3A3] shrink-0">{item.source}</span></div><div className="flex items-center justify-between text-[11px] text-[#8E8E8E]"><span>{item.mimeType}</span><span>{item.sizeBytes === null ? 'Size unknown' : formatBytes(item.sizeBytes)}</span></div><button type="button" onClick={() => void importVideo(item.url, item.fileName, item.sizeBytes, String(index))} disabled={Boolean(importing)} className="h-9 w-full rounded-[5px] bg-[#D91B23] px-3 text-[12px] font-semibold text-white inline-flex items-center justify-center gap-1.5 disabled:opacity-50">{importing === String(index) ? <Loader2 size={13} className="animate-spin" /> : <CloudDownload size={13} />}{importing === String(index) ? 'Adding to transfers...' : 'Import to Kadam Cloud'}</button></div>)}
        </div>}
        {mode === 'url' && urlResults.length > 0 && <div className="rounded-[10px] border border-[#303030] bg-[#1D1D1D] p-3.5 space-y-3"><h2 className="text-[14px] font-semibold text-white">Available videos</h2>{urlResults.length > 1 && <select value={selected} onChange={e => setSelected(Number(e.target.value))} className="h-9 w-full rounded-[5px] border border-[#383838] bg-[#141414] px-2 text-[11px] text-white">{urlResults.map((item,i)=><option key={item.finalUrl} value={i}>{item.fileName} · {item.mimeType}</option>)}</select>}{urlChosen && <><p className="text-[12px] text-white">{urlChosen.fileName}</p><p className="text-[11px] text-[#8E8E8E]">{urlChosen.mimeType} · {urlChosen.sizeBytes === null ? 'Size unknown' : formatBytes(urlChosen.sizeBytes)}</p><button type="button" onClick={() => void importVideo(urlChosen.finalUrl,urlChosen.fileName,urlChosen.sizeBytes,'url')} disabled={Boolean(importing)} className="h-9 w-full rounded-[5px] bg-[#D91B23] text-[12px] font-semibold text-white inline-flex items-center justify-center gap-2">{importing === 'url' ? <Loader2 size={13} className="animate-spin" /> : <CloudDownload size={13} />}Import to Kadam Cloud</button></>}</div>}
      </div>
    </div>
  );
}
