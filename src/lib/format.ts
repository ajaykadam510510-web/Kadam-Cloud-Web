import type { FileCategory } from '../types/cloud.ts';

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  if (exp === 0) return `${bytes} B`;
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${Number(value.toFixed(decimals))} ${units[exp]}`;
}

let dateFormatMode: 'locale' | 'iso' = 'locale';
let appLanguageCode = 'en';

export function setAppDateFormatMode(mode: 'locale' | 'iso') {
  dateFormatMode = mode;
}

export function setAppLanguageMode(languageCode: string) {
  appLanguageCode = (languageCode || 'en').trim() || 'en';
  if (typeof document !== 'undefined') {
    document.documentElement.lang = appLanguageCode;
  }
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const day = d.getDate();
  const month = d.getMonth() + 1;
  const year = d.getFullYear();
  const hours = String(d.getHours()).padStart(2, '0');
  const mins = String(d.getMinutes()).padStart(2, '0');
  if (dateFormatMode === 'iso') {
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ${hours}:${mins}`;
  }
  if (appLanguageCode !== 'en') {
    try {
      return new Intl.DateTimeFormat(appLanguageCode, {
        day: 'numeric',
        month: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(d);
    } catch {
      // fall back to default format
    }
  }
  return `${day}/${month}/${year}, ${hours}:${mins}`;
}

export function formatCategoryLabel(category: FileCategory | 'folder'): string {
  switch (category) {
    case 'folder':
      return 'Folder';
    case 'image':
      return 'Image';
    case 'video':
      return 'Video';
    case 'audio':
      return 'Audio';
    case 'pdf':
      return 'PDF';
    case 'document':
      return 'Document';
    case 'archive':
      return 'Archive';
    default:
      return 'File';
  }
}

export function formatMediaDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '0:00';
  }
  const whole = Math.floor(seconds);
  const hrs = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function detectFileCategory(mimeType: string, name: string): FileCategory {
  const lower = name.toLowerCase();
  const mime = (mimeType || '').toLowerCase();
  if (
    (mime.startsWith('image/') && !mime.includes('svg')) ||
    /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif)$/.test(lower)
  ) {
    return 'image';
  }
  if (lower.endsWith('.svg') || mime === 'image/svg+xml') {
    // Treat standalone SVG files cleanly: render as code/text preview safely without executing inline SVG scripts
    return 'image';
  }
  if (mime.startsWith('video/') || /\.(mp4|webm|mov|mkv|avi|m4v)$/.test(lower)) {
    return 'video';
  }
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|flac|aac|m4a|opus|weba)$/.test(lower)) {
    return 'audio';
  }
  if (mime === 'application/pdf' || lower.endsWith('.pdf')) {
    return 'pdf';
  }
  if (
    /\.(docx?|xlsx?|pptx?|odt|ods|odp|txt|md|markdown|csv|tsv|json|jsonc|xml|html?|css|scss|less|js|mjs|cjs|ts|tsx|jsx|kt|kts|java|py|rb|php|go|rs|c|cpp|h|hpp|cs|swift|sql|sh|bash|zsh|yaml|yml|toml|ini|conf|env|log|rtf)$/.test(
      lower
    ) ||
    mime.includes('document') ||
    mime.includes('spreadsheet') ||
    mime.includes('presentation') ||
    mime.includes('wordprocessingml') ||
    mime.includes('spreadsheetml') ||
    mime.includes('presentationml') ||
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/javascript'
  ) {
    return 'document';
  }
  if (/\.(zip|rar|7z|tar|gz|bz2|xz)$/.test(lower)) {
    return 'archive';
  }
  return 'other';
}
