import { useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, CloudDownload, Film, Globe2, Loader2, Search, ShieldCheck } from 'lucide-react';
import { CloudFolder } from '../types/cloud';
import { formatBytes } from '../lib/format';

type ArchiveFile = {
  name: string;
  size?: string;
  format?: string;
  source?: string;
};
type MovieVariant = {
  name: string;
  url: string;
  sizeBytes: number | null;
  format: 'MP4' | 'MKV' | 'WEBM';
  quality: string;
};
type MovieResult = {
  identifier: string;
  title: string;
  year?: string;
  description: string;
  poster: string;
  licenseUrl: string;
  variants: MovieVariant[];
};
type ArchiveMetadata = {
  metadata?: {
    title?: string;
    year?: string | number;
    description?: string | string[];
    licenseurl?: string;
    rights?: string;
  };
  files?: ArchiveFile[];
};

interface MovieSearchViewProps {
  folders: CloudFolder[];
  initialFolderId: string | null;
  remainingQuotaBytes: number;
  onStartImport: (params: { url: string; folderId: string | null; fileName?: string }) => Promise<void>;
  embedded?: boolean;
  onImportComplete?: () => void;
}

function isPermissiveLicense(value: string): boolean {
  const normalized = value.toLowerCase();
  return normalized.includes('creativecommons.org/licenses/by/') ||
    normalized.includes('creativecommons.org/licenses/by-sa/') ||
    normalized.includes('creativecommons.org/publicdomain/') ||
    normalized.includes('creativecommons.org/publicdomain/zero/');
}

function getQuality(name: string): string {
  const match = name.match(/(?:^|[._ -])(2160|1440|1080|720|480|360)p(?:[._ -]|$)/i);
  return match ? `${match[1]}p` : 'Original';
}

function toBytes(value?: string): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const size = Number(value);
  return Number.isSafeInteger(size) && size >= 0 ? size : null;
}

function safeDescription(value?: string | string[]): string {
  const text = Array.isArray(value) ? value.join(' ') : value || '';
  return text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 420);
}

function toVariant(identifier: string, file: ArchiveFile): MovieVariant | null {
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (extension !== 'mp4' && extension !== 'mkv' && extension !== 'webm') return null;
  const format = extension === 'mp4' ? 'MP4' : extension === 'mkv' ? 'MKV' : 'WEBM';
  return {
    name: file.name,
    url: `https://archive.org/download/${encodeURIComponent(identifier)}/${file.name.split('/').map(encodeURIComponent).join('/')}`,
    sizeBytes: toBytes(file.size),
    format,
    quality: getQuality(file.name),
  };
}


async function searchCommonsVideos(term: string): Promise<MovieResult[]> {
  const api = new URL('https://commons.wikimedia.org/w/api.php');
  api.searchParams.set('action', 'query');
  api.searchParams.set('generator', 'search');
  api.searchParams.set('gsrsearch', `filemime:video "${term.replace(/["\\\\]/g, ' ')}"`);
  api.searchParams.set('gsrnamespace', '6');
  api.searchParams.set('gsrlimit', '12');
  api.searchParams.set('prop', 'imageinfo');
  api.searchParams.set('iiprop', 'url|size|mime|extmetadata');
  api.searchParams.set('iiurlwidth', '240');
  api.searchParams.set('format', 'json');
  api.searchParams.set('origin', '*');
  const response = await fetch(api.toString());
  if (!response.ok) throw new Error('Wikimedia Commons search failed. Please try again.');
  const payload = await response.json() as { query?: { pages?: Record<string, {
    pageid: number; title: string;
    imageinfo?: Array<{ url?: string; thumburl?: string; size?: number; mime?: string; extmetadata?: Record<string, { value?: string }> }>;
  }> } };
  return Object.values(payload.query?.pages || {}).flatMap((page): MovieResult[] => {
    const info = page.imageinfo?.[0];
    if (!info?.url) return [];
    const filename = page.title.replace(/^File:/i, '');
    const extension = filename.split('.').pop()?.toLowerCase();
    if (extension !== 'mp4' && extension !== 'mkv' && extension !== 'webm') return [];
    const licenseUrl = info.extmetadata?.LicenseUrl?.value || '';
    const licenseName = info.extmetadata?.LicenseShortName?.value || info.extmetadata?.UsageTerms?.value || '';
    if (!isPermissiveLicense(`${licenseUrl} ${licenseName}`)) return [];
    const format = extension === 'mp4' ? 'MP4' : extension === 'mkv' ? 'MKV' : 'WEBM';
    return [{
      identifier: String(page.pageid),
      title: filename.replace(/\\.[^.]+$/, '').replace(/_/g, ' '),
      description: safeDescription(info.extmetadata?.ImageDescription?.value || ''),
      poster: info.thumburl || '',
      licenseUrl,
      variants: [{
        name: filename, url: info.url,
        sizeBytes: typeof info.size === 'number' && Number.isSafeInteger(info.size) ? info.size : null,
        format, quality: getQuality(filename),
      }],
    }];
  });
}

export function MovieSearchView({
  folders,
  initialFolderId,
  remainingQuotaBytes,
  onStartImport,
  embedded = false,
  onImportComplete,
}: MovieSearchViewProps) {
  const [sourceUrl, setSourceUrl] = useState(() => {
    try { return window.localStorage.getItem('kadam_movie_source_url_v1') || 'https://archive.org'; }
    catch { return 'https://archive.org'; }
  });
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MovieResult[]>([]);
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const sourceSupported = useMemo(() => {
    try {
      const parsed = new URL(sourceUrl.trim());
      return parsed.protocol === 'https:' && ['archive.org', 'www.archive.org', 'commons.wikimedia.org'].includes(parsed.hostname);
    } catch { return false; }
  }, [sourceUrl]);

  const folderLabel = initialFolderId
    ? folders.find((folder) => folder.id === initialFolderId)?.name || 'Selected folder'
    : 'My Drive (Root)';

  const searchMovies = async () => {
    const term = query.trim();
    if (!term) { setError('Movie name enter kara.'); return; }
    if (!sourceSupported) {
      setError('या आवृत्तीत Internet Archive आणि Wikimedia Commons हे verified sources समर्थित आहेत.');
      return;
    }
    setLoading(true);
    setError(null);
    setNotice(null);
    setResults([]);
    try {
      window.localStorage.setItem('kadam_movie_source_url_v1', sourceUrl.trim());
      const parsedSource = new URL(sourceUrl.trim());
      let validResults: MovieResult[];
      if (parsedSource.hostname === 'commons.wikimedia.org') {
        validResults = await searchCommonsVideos(term);
      } else {
        const searchUrl = new URL('https://archive.org/advancedsearch.php');
        searchUrl.searchParams.set('q', `mediatype:movies AND title:"${term.replace(/["\\\\]/g, ' ')}"`);
        searchUrl.searchParams.append('fl[]', 'identifier');
        searchUrl.searchParams.append('fl[]', 'title');
        searchUrl.searchParams.append('fl[]', 'year');
        searchUrl.searchParams.set('rows', '12');
        searchUrl.searchParams.set('output', 'json');
        const response = await fetch(searchUrl.toString());
        if (!response.ok) throw new Error('Source search failed. Please try again.');
        const payload = await response.json() as { response?: { docs?: Array<{ identifier: string; title?: string; year?: string | number }> } };
        const docs = payload.response?.docs || [];
        const metadataResults: Array<MovieResult | null> = await Promise.all(docs.slice(0, 12).map(async (doc): Promise<MovieResult | null> => {
          try {
            const metaResponse = await fetch(`https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`);
            if (!metaResponse.ok) return null;
            const metadata = await metaResponse.json() as ArchiveMetadata;
            const licenseUrl = metadata.metadata?.licenseurl || '';
            if (!isPermissiveLicense(licenseUrl)) return null;
            const variants = (metadata.files || [])
              .map((file) => toVariant(doc.identifier, file))
              .filter((file): file is MovieVariant => Boolean(file))
              .sort((a, b) => (b.sizeBytes || 0) - (a.sizeBytes || 0));
            if (variants.length === 0) return null;
            return {
              identifier: doc.identifier,
              title: metadata.metadata?.title || doc.title || doc.identifier,
              year: String(metadata.metadata?.year || doc.year || ''),
              description: safeDescription(metadata.metadata?.description),
              poster: `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}`,
              licenseUrl,
              variants,
            } as MovieResult;
          } catch { return null; }
        }));
        validResults = metadataResults.filter((item): item is MovieResult => item !== null);
      }
      setResults(validResults);
      if (validResults.length === 0) setNotice('या नावासाठी परवानगी स्पष्ट असलेली MP4/MKV/WebM फाइल सापडली नाही.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Movie search could not be completed.');
    } finally {
      setLoading(false);
    }
  };

  const startImport = async (movie: MovieResult) => {
    const variant = movie.variants[selected[movie.identifier] ?? 0];
    if (!variant) return;
    if (variant.sizeBytes !== null && variant.sizeBytes > remainingQuotaBytes) {
      setError('या फाइलसाठी Kadam Cloud मध्ये पुरेशी storage उपलब्ध नाही.');
      return;
    }
    setImportingId(movie.identifier);
    setError(null);
    try {
      await onStartImport({
        url: variant.url,
        folderId: initialFolderId,
        fileName: `${movie.title} ${variant.quality}.${variant.format.toLowerCase()}`,
      });
      setNotice(`${movie.title} import queue मध्ये जोडला आहे.`);
      onImportComplete?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import सुरू करता आला नाही.');
    } finally {
      setImportingId(null);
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
            <p className="text-[12px] text-[#9A9A9A]">Search licensed titles and import directly to your private cloud.</p>
          </div>
        </div>

        <section className="rounded-[10px] border border-[#303030] bg-[#1D1D1D] p-4 md:p-5 space-y-3">
          <label className="block text-[12px] font-medium text-[#D4D4D4]" htmlFor="movie-source-url">Website URL</label>
          <div className="relative">
            <Globe2 size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#8E8E8E]" />
            <input id="movie-source-url" type="url" value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} placeholder="https://archive.org" className="h-10 w-full rounded-[6px] border border-[#383838] bg-[#141414] pl-9 pr-3 text-[13px] text-white outline-none focus:border-[#D91B23]" />
          </div>
          <p className="text-[11px] text-[#8E8E8E]">Internet Archive आणि Wikimedia Commons वरील स्पष्ट public-domain / Creative Commons license असलेले videos तपासले जातात. URL save राहील.</p>
          <label className="block text-[12px] font-medium text-[#D4D4D4]" htmlFor="movie-search-query">Movie name</label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input id="movie-search-query" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !loading) void searchMovies(); }} placeholder="Movie name search kara..." className="h-10 min-w-0 flex-1 rounded-[6px] border border-[#383838] bg-[#141414] px-3 text-[13px] text-white outline-none focus:border-[#D91B23]" />
            <button type="button" onClick={() => void searchMovies()} disabled={loading || !query.trim()} className="h-10 rounded-[6px] bg-[#D91B23] px-4 text-[13px] font-semibold text-white inline-flex items-center justify-center gap-2 hover:bg-[#b9161d] disabled:opacity-50">
              {loading ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
              {loading ? 'Searching...' : 'Search Movies'}
            </button>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-[#8E8E8E]"><ShieldCheck size={13} /> License-checked results · Secure Kadam Cloud import</div>
        </section>

        {error && <div role="alert" className="rounded-[6px] border border-[#D91B23]/40 bg-[#D91B23]/10 px-3 py-2.5 text-[12px] text-[#FCA5A5] flex items-start gap-2"><AlertCircle size={15} className="shrink-0 mt-0.5" />{error}</div>}
        {notice && <div className="rounded-[6px] border border-[#22C55E]/30 bg-[#22C55E]/10 px-3 py-2.5 text-[12px] text-[#86EFAC] flex items-center gap-2"><CheckCircle2 size={15} />{notice}</div>}

        {results.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[14px] font-semibold text-white">Search results</h2>
              <span className="text-[11px] text-[#8E8E8E]">{results.length} licensed result(s)</span>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {results.map((movie) => {
                const variantIndex = selected[movie.identifier] ?? 0;
                const variant = movie.variants[variantIndex] || movie.variants[0];
                const tooLarge = variant?.sizeBytes !== null && variant?.sizeBytes !== undefined && variant.sizeBytes > remainingQuotaBytes;
                return (
                  <article key={movie.identifier} className="rounded-[10px] border border-[#303030] bg-[#1D1D1D] p-3.5 flex gap-3 min-w-0">
                    <img src={movie.poster} alt="" loading="lazy" className="w-[92px] h-[132px] shrink-0 rounded-[6px] bg-[#282828] object-cover" onError={(event) => { event.currentTarget.style.visibility = 'hidden'; }} />
                    <div className="min-w-0 flex-1 space-y-2">
                      <div>
                        <h3 className="text-[13px] font-semibold text-white line-clamp-2">{movie.title}</h3>
                        {movie.year && <p className="text-[11px] text-[#9A9A9A] mt-0.5">{movie.year}</p>}
                      </div>
                      {movie.description && <p className="text-[11px] leading-relaxed text-[#A3A3A3] line-clamp-3">{movie.description}</p>}
                      <div className="flex items-center gap-1 text-[10px] text-[#86EFAC]"><ShieldCheck size={11} /> Licensed source</div>
                      <label className="block text-[10px] text-[#9A9A9A]" htmlFor={`movie-variant-${movie.identifier}`}>Format · Quality · Size</label>
                      <select id={`movie-variant-${movie.identifier}`} value={variantIndex} onChange={(event) => setSelected((current) => ({ ...current, [movie.identifier]: Number(event.target.value) }))} className="h-8 w-full rounded-[5px] border border-[#383838] bg-[#141414] px-2 text-[11px] text-white outline-none">
                        {movie.variants.map((item, index) => <option key={item.name} value={index}>{item.format} · {item.quality} · {item.sizeBytes === null ? 'Size unknown' : formatBytes(item.sizeBytes)}</option>)}
                      </select>
                      <button type="button" onClick={() => void startImport(movie)} disabled={Boolean(importingId) || tooLarge} className="h-8 w-full rounded-[5px] bg-[#D91B23] px-3 text-[11px] font-semibold text-white inline-flex items-center justify-center gap-1.5 hover:bg-[#b9161d] disabled:opacity-50">
                        {importingId === movie.identifier ? <Loader2 size={13} className="animate-spin" /> : <CloudDownload size={13} />}
                        {tooLarge ? 'Storage insufficient' : importingId === movie.identifier ? 'Adding to transfers...' : 'Import to Kadam Cloud'}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        )}
        <div className="text-[11px] text-[#777]">Import destination: {folderLabel}. Only verified Internet Archive / Wikimedia Commons content with a recognized public-domain or Creative Commons license is shown. Check the source license terms before use.</div>
      </div>
    </div>
  );
}
