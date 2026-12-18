import { useEffect, useRef, useState } from 'react';
import { Download, HardDrive, Link2, RefreshCw, ShieldCheck, Upload, Wifi, WifiOff } from 'lucide-react';
import { formatBytes } from '../lib/format';

interface PhoneStorageFile {
  name: string;
  size: number;
}

const PHONE_STORAGE_SETTINGS_KEY = 'kadam-cloud-phone-storage-settings';
const DEFAULT_PHONE_STORAGE_ENDPOINT = 'https://barriers-recreation-voice-adipex.trycloudflare.com';

function readSavedPhoneStorageSettings(): { endpoint: string; token: string } | null {
  try {
    const raw = window.localStorage.getItem(PHONE_STORAGE_SETTINGS_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as { endpoint?: unknown; token?: unknown };
    if (typeof value.endpoint !== 'string' || typeof value.token !== 'string' || !value.token.trim()) return null;
    const endpoint = value.endpoint.includes('laptop-skpv33ic.tail1b804d.ts.net') ? DEFAULT_PHONE_STORAGE_ENDPOINT : value.endpoint;
    if (endpoint !== value.endpoint) window.localStorage.setItem(PHONE_STORAGE_SETTINGS_KEY, JSON.stringify({ endpoint, token: value.token }));
    return { endpoint, token: value.token };
  } catch {
    return null;
  }
}

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function isTailnetAddress(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;
    if (url.hostname.endsWith('.ts.net') || url.hostname.endsWith('.trycloudflare.com')) return url.protocol === 'https:';
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return true;
    const octets = url.hostname.split('.').map(Number);
    return (
      octets.length === 4 &&
      octets.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) &&
      octets[0] === 100 &&
      octets[1] >= 64 &&
      octets[1] <= 127
    );
  } catch {
    return false;
  }
}

async function readError(response: Response): Promise<string> {
  try {
    const body = await response.json();
    return typeof body?.error === 'string' ? body.error : `Phone server returned ${response.status}.`;
  } catch {
    return `Phone server returned ${response.status}.`;
  }
}

export function PhoneStoragePanel() {
  const [endpoint, setEndpoint] = useState(() => readSavedPhoneStorageSettings()?.endpoint ?? DEFAULT_PHONE_STORAGE_ENDPOINT);
  const [token, setToken] = useState(() => readSavedPhoneStorageSettings()?.token ?? '');
  const [rememberOnThisDevice, setRememberOnThisDevice] = useState(() => Boolean(readSavedPhoneStorageSettings()));
  const [connected, setConnected] = useState(false);
  const [files, setFiles] = useState<PhoneStorageFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Reconnect automatically after reload and whenever the browser comes back online.
  // The token is saved only after the user explicitly enables "Remember on this device".
  useEffect(() => {
    let active = true;
    let checking = false;

    const checkSavedConnection = async () => {
      if (checking) return;
      const saved = readSavedPhoneStorageSettings();
      if (!saved) return;
      checking = true;
      try {
        const base = normalizeBaseUrl(saved.endpoint);
        if (!isTailnetAddress(base)) throw new Error('Invalid saved Tailscale address.');
        const headers = { Authorization: `Bearer ${saved.token.trim()}` };
        const healthResponse = await fetch(`${base}/health`, { headers });
        if (!healthResponse.ok) throw new Error('Phone server is not reachable.');
        const health = await healthResponse.json();
        if (health?.status !== 'online') throw new Error('Phone server is offline.');
        const filesResponse = await fetch(`${base}/files`, { headers });
        if (!filesResponse.ok) throw new Error('Unable to load phone files.');
        const data = await filesResponse.json();
        if (!Array.isArray(data)) throw new Error('Invalid phone file list.');
        if (!active) return;
        setEndpoint(saved.endpoint);
        setToken(saved.token);
        setFiles(data.filter((item: unknown): item is PhoneStorageFile => {
          if (!item || typeof item !== 'object') return false;
          const row = item as Record<string, unknown>;
          return typeof row.name === 'string' && typeof row.size === 'number';
        }));
        setConnected(true);
        setError(null);
        setMessage('Phone storage connected automatically.');
      } catch {
        if (active) {
          setConnected(false);
          setFiles([]);
        }
      } finally {
        checking = false;
      }
    };

    void checkSavedConnection();
    const intervalId = window.setInterval(() => void checkSavedConnection(), 30000);
    window.addEventListener('online', checkSavedConnection);
    return () => {
      active = false;
      window.clearInterval(intervalId);
      window.removeEventListener('online', checkSavedConnection);
    };
  }, []);

  const getBaseUrl = () => {
    const base = normalizeBaseUrl(endpoint);
    if (!isTailnetAddress(base)) {
      throw new Error('Enter an HTTPS Tailscale or Cloudflare Tunnel address, or a Tailscale IP for local development.');
    }
    if (window.location.protocol === 'https:' && base.startsWith('http:')) {
      throw new Error('This HTTPS website cannot call an HTTP phone server. An HTTPS endpoint is required for the live website.');
    }
    if (!token.trim()) throw new Error('Enter the phone server token.');
    return base;
  };

  const requestHeaders = () => ({ Authorization: `Bearer ${token.trim()}` });

  const handleConnect = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const base = getBaseUrl();
      const response = await fetch(`${base}/health`, { headers: requestHeaders() });
      if (!response.ok) throw new Error(await readError(response));
      const health = await response.json();
      if (health?.status !== 'online') throw new Error('Phone storage server did not report online status.');
      setConnected(true);
      if (rememberOnThisDevice) {
        window.localStorage.setItem(PHONE_STORAGE_SETTINGS_KEY, JSON.stringify({ endpoint: base, token: token.trim() }));
      } else {
        window.localStorage.removeItem(PHONE_STORAGE_SETTINGS_KEY);
      }
      setMessage('Phone storage connected.');
      await loadFiles(base);
    } catch (err) {
      setConnected(false);
      setFiles([]);
      setError(err instanceof Error ? err.message : 'Unable to connect to phone storage.');
    } finally {
      setBusy(false);
    }
  };

  const loadFiles = async (knownBase?: string) => {
    const base = knownBase || getBaseUrl();
    const response = await fetch(`${base}/files`, { headers: requestHeaders() });
    if (!response.ok) throw new Error(await readError(response));
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error('Phone server returned an invalid file list.');
    setFiles(
      data.filter((item: unknown): item is PhoneStorageFile => {
        if (!item || typeof item !== 'object') return false;
        const row = item as Record<string, unknown>;
        return typeof row.name === 'string' && typeof row.size === 'number';
      })
    );
  };

  const handleRefresh = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await loadFiles();
      setMessage('File list refreshed.');
    } catch (err) {
      setConnected(false);
      setError(err instanceof Error ? err.message : 'Unable to refresh phone files.');
    } finally {
      setBusy(false);
    }
  };

  const handleUpload = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const base = getBaseUrl();
      const body = new FormData();
      body.append('file', file);
      const response = await fetch(`${base}/upload`, {
        method: 'POST',
        headers: requestHeaders(),
        body,
      });
      if (!response.ok) throw new Error(await readError(response));
      await loadFiles(base);
      setMessage(`Uploaded ${file.name} to phone storage.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File upload failed.');
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDownload = async (file: PhoneStorageFile) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const base = getBaseUrl();
      const response = await fetch(`${base}/file/${encodeURIComponent(file.name)}`, {
        headers: requestHeaders(),
      });
      if (!response.ok) throw new Error(await readError(response));
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = file.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
      setMessage(`Download started: ${file.name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File download failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = () => {
    setConnected(false);
    setFiles([]);
    setToken('');
    setRememberOnThisDevice(false);
    window.localStorage.removeItem(PHONE_STORAGE_SETTINGS_KEY);
    setMessage('Disconnected. Saved connection details were cleared from this browser.');
    setError(null);
  };

  return (
    <section id="settings-phone-storage" className="space-y-4 pb-8 border-b border-[#282828]">
      <div className="flex flex-col md:flex-row gap-6 md:gap-10">
        <div className="md:w-[200px] shrink-0">
          <h2 className="text-[16px] font-semibold text-white">Phone storage</h2>
          <p className="text-[12px] text-[#7A7A7A] mt-1">Personal Tailscale storage</p>
        </div>

        <div className="flex-1 min-w-0 space-y-4">
          <div className="rounded-[8px] border border-[#2C2C2C] bg-[#181818] p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-white text-[13.5px] font-medium">
                <HardDrive size={17} />
                Android phone server
              </div>
              <span className={`inline-flex items-center gap-1.5 text-[11.5px] ${connected ? 'text-[#17C9A5]' : 'text-[#A3A3A3]'}`}>
                {connected ? <Wifi size={14} /> : <WifiOff size={14} />}
                {connected ? 'Connected' : 'Not connected'}
              </span>
            </div>

            <label className="block space-y-1.5">
              <span className="text-[12px] text-[#B3B3B3]">Phone Tailscale API address</span>
              <input
                value={endpoint}
                onChange={(event) => {
                  setEndpoint(event.target.value);
                  setConnected(false);
                }}
                spellCheck={false}
                autoComplete="off"
                placeholder="https://your-device.tailnet.ts.net"
                className="w-full h-10 rounded-[5px] border border-[#383838] bg-[#101010] px-3 text-[13px] text-white outline-none focus:border-[#16C79A]"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-[12px] text-[#B3B3B3]">Phone server token</span>
              <input
                type="password"
                value={token}
                onChange={(event) => {
                  setToken(event.target.value);
                  setConnected(false);
                }}
                autoComplete="off"
                spellCheck={false}
                placeholder="Paste the token from Termux"
                className="w-full h-10 rounded-[5px] border border-[#383838] bg-[#101010] px-3 text-[13px] text-white outline-none focus:border-[#16C79A]"
              />
              <span className="block text-[11px] text-[#777777]">Token is used only by this browser to authenticate with your phone.</span>
            </label>

            <label className="flex items-start gap-2 text-[11.5px] text-[#B3B3B3]">
              <input
                type="checkbox"
                checked={rememberOnThisDevice}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setRememberOnThisDevice(checked);
                  if (!checked) window.localStorage.removeItem(PHONE_STORAGE_SETTINGS_KEY);
                }}
                className="mt-0.5 accent-[#16C79A]"
              />
              <span>
                Remember on this device and auto-connect.
                <span className="block text-[10.5px] text-[#777777] mt-0.5">Your phone token will be stored in this browser's local storage, not in Supabase. Use this only on your personal, protected device.</span>
              </span>
            </label>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleConnect()}
                disabled={busy}
                className="h-9 px-4 rounded-[5px] bg-[#16C79A] hover:bg-[#13B38A] text-[#09221B] text-[12.5px] font-semibold disabled:opacity-50"
              >
                <span className="inline-flex items-center gap-2"><Link2 size={14} /> {busy ? 'Connecting…' : 'Connect phone'}</span>
              </button>
              {connected && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleRefresh()}
                    disabled={busy}
                    className="h-9 px-3 rounded-[5px] border border-[#383838] text-white text-[12.5px] hover:bg-[#242424] disabled:opacity-50"
                  >
                    <span className="inline-flex items-center gap-2"><RefreshCw size={14} /> Refresh</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDisconnect}
                    disabled={busy}
                    className="h-9 px-3 rounded-[5px] border border-[#383838] text-[#B3B3B3] text-[12.5px] hover:bg-[#242424] disabled:opacity-50"
                  >
                    Disconnect
                  </button>
                </>
              )}
            </div>

            {window.location.protocol === 'https:' && endpoint.trim().startsWith('http:') && (
              <p className="text-[11.5px] text-amber-300">Use the HTTPS Cloudflare Tunnel address shown by Termux. Keep the phone, its storage server, and Cloudflare Tunnel running.</p>
            )}
            {error && <p role="alert" className="text-[12px] text-red-400">{error}</p>}
            {message && <p role="status" className="text-[12px] text-[#17C9A5]">{message}</p>}
          </div>

          <div className="rounded-[8px] border border-[#2C2C2C] bg-[#181818] overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[#2A2A2A]">
              <div className="text-[13px] font-medium text-white">Phone files <span className="text-[#777777]">({files.length})</span></div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={!connected || busy}
                className="h-8 px-3 rounded-[5px] bg-[#252525] border border-[#3A3A3A] text-white text-[12px] hover:bg-[#303030] disabled:opacity-40"
              >
                <span className="inline-flex items-center gap-1.5"><Upload size={13} /> Upload file</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                onChange={(event) => void handleUpload(event.target.files?.[0])}
              />
            </div>

            {files.length === 0 ? (
              <div className="px-4 py-8 text-center text-[12px] text-[#777777]">
                {connected ? 'No files found in KadamCloudStorage.' : 'Connect your phone to view its files.'}
              </div>
            ) : (
              <div className="divide-y divide-[#262626]">
                {files.map((file) => (
                  <div key={file.name} className="flex items-center gap-3 px-4 py-3">
                    <HardDrive size={16} className="text-[#8B8B8B] shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[12.5px] text-white truncate">{file.name}</p>
                      <p className="text-[11px] text-[#777777]">{formatBytes(file.size)}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDownload(file)}
                      disabled={!connected || busy}
                      aria-label={`Download ${file.name}`}
                      className="h-8 w-8 inline-flex items-center justify-center rounded-[5px] text-[#BDBDBD] hover:bg-[#303030] hover:text-white disabled:opacity-40"
                    >
                      <Download size={15} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <p className="flex items-start gap-2 text-[11px] leading-5 text-[#777777]">
            <ShieldCheck size={14} className="shrink-0 mt-0.5" />
            This is a personal phone-storage panel. Existing Cloud Drive uploads remain on Supabase. Keep the phone, storage server, and Cloudflare Tunnel online. The phone API must allow this website's CORS origin; never expose its token publicly.
          </p>
        </div>
      </div>
    </section>
  );
}
