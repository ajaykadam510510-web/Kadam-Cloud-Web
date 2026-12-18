import { useCallback, useEffect, useState } from 'react';
import { Download, HardDrive, RefreshCw, WifiOff } from 'lucide-react';
import { formatBytes } from '../lib/format';

interface PhoneFile {
  name: string;
  size: number;
}

interface SavedPhoneSettings {
  endpoint: string;
  token: string;
}

const SETTINGS_KEY = 'kadam-cloud-phone-storage-settings';
const DEFAULT_PHONE_STORAGE_ENDPOINT = 'https://barriers-recreation-voice-adipex.trycloudflare.com';

function getSavedSettings(): SavedPhoneSettings | null {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedPhoneSettings>;
    if (typeof parsed.endpoint !== 'string' || typeof parsed.token !== 'string' || !parsed.token.trim()) return null;
    const endpoint = parsed.endpoint.includes('laptop-skpv33ic.tail1b804d.ts.net') ? DEFAULT_PHONE_STORAGE_ENDPOINT : parsed.endpoint.trim().replace(/\/+$/, '');
    if (endpoint !== parsed.endpoint) window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ endpoint, token: parsed.token.trim() }));
    return { endpoint, token: parsed.token.trim() };
  } catch {
    return null;
  }
}

async function responseError(response: Response): Promise<string> {
  try {
    const body = await response.json();
    return typeof body?.error === 'string' ? body.error : `Phone server returned ${response.status}.`;
  } catch {
    return `Phone server returned ${response.status}.`;
  }
}

export function PhoneDriveSection() {
  const [files, setFiles] = useState<PhoneFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [available, setAvailable] = useState(false);

  const refresh = useCallback(async () => {
    const saved = getSavedSettings();
    if (!saved) {
      setAvailable(false);
      setFiles([]);
      setError('Connect your phone in Settings → Transfers and enable “Remember on this device”.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const headers = { Authorization: `Bearer ${saved.token}` };
      const healthResponse = await fetch(`${saved.endpoint}/health`, { headers });
      if (!healthResponse.ok) throw new Error(await responseError(healthResponse));
      const health = await healthResponse.json();
      if (health?.status !== 'online') throw new Error('Phone storage server is offline.');

      const response = await fetch(`${saved.endpoint}/files`, { headers });
      if (!response.ok) throw new Error(await responseError(response));
      const data: unknown = await response.json();
      if (!Array.isArray(data)) throw new Error('Phone server returned an invalid file list.');

      const valid = data.filter((item): item is PhoneFile => {
        if (!item || typeof item !== 'object') return false;
        const row = item as Record<string, unknown>;
        return typeof row.name === 'string' && typeof row.size === 'number';
      });
      setFiles(valid);
      setAvailable(true);
      setNotice(null);
    } catch (err) {
      setAvailable(false);
      setFiles([]);
      setError(err instanceof Error ? err.message : 'Unable to load phone files.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onOnline = () => void refresh();
    window.addEventListener('online', onOnline);
    const interval = window.setInterval(() => void refresh(), 30000);
    return () => {
      window.removeEventListener('online', onOnline);
      window.clearInterval(interval);
    };
  }, [refresh]);

  const download = async (file: PhoneFile) => {
    const saved = getSavedSettings();
    if (!saved) {
      setError('Phone connection details are missing. Reconnect in Settings → Transfers.');
      return;
    }
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`${saved.endpoint}/file/${encodeURIComponent(file.name)}`, {
        headers: { Authorization: `Bearer ${saved.token}` },
      });
      if (!response.ok) throw new Error(await responseError(response));
      const objectUrl = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = file.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      setNotice(`Download started: ${file.name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File download failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="mb-5 rounded-[8px] border border-[#303030] bg-[#171717] overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#292929]">
        <div className="flex items-center gap-2 min-w-0">
          <HardDrive size={17} className="text-[#16C79A] shrink-0" />
          <div className="min-w-0">
            <h2 className="text-[13px] font-semibold text-white">Phone Storage</h2>
            <p className="text-[10.5px] text-[#777]">Files stored on your connected Android phone</p>
          </div>
          <span className={`text-[10px] ${available ? 'text-[#16C79A]' : 'text-[#999]'}`}>
            {available ? 'Connected' : 'Offline'}
          </span>
        </div>
        <button type="button" onClick={() => void refresh()} disabled={loading}
          className="h-8 w-8 inline-flex items-center justify-center rounded text-[#BDBDBD] hover:bg-[#292929] disabled:opacity-40"
          aria-label="Refresh phone files" title="Refresh phone files">
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>
      {error ? (
        <div className="flex items-start gap-2 px-4 py-4 text-[11.5px] text-[#A3A3A3]">
          <WifiOff size={15} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      ) : files.length === 0 ? (
        <p className="px-4 py-5 text-center text-[11.5px] text-[#777]">{loading ? 'Loading phone files…' : 'No files in phone storage.'}</p>
      ) : (
        <div className="divide-y divide-[#252525]">
          {files.map((file) => (
            <div key={file.name} className="flex items-center gap-3 px-4 py-2.5">
              <HardDrive size={15} className="text-[#888] shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12px] text-[#E5E5E5]">{file.name}</p>
                <p className="text-[10.5px] text-[#777]">{formatBytes(file.size)}</p>
              </div>
              <button type="button" onClick={() => void download(file)} disabled={loading}
                className="h-8 w-8 inline-flex items-center justify-center rounded text-[#BDBDBD] hover:bg-[#303030] hover:text-white disabled:opacity-40"
                aria-label={`Download ${file.name}`} title="Download">
                <Download size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      {notice && <p role="status" className="px-4 py-2 text-[11px] text-[#16C79A]">{notice}</p>}
      <div className="px-4 py-2 border-t border-[#292929] text-[10px] text-[#666]">
        Phone files stay on your phone. Supabase Cloud Drive files and uploads are unchanged.
      </div>
    </section>
  );
}
