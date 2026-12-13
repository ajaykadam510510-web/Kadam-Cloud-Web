import {
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  File as GenericFile,
} from 'lucide-react';
import { FileCategory } from '../types/cloud';

export function FolderGraphic({
  variant = 'folder',
  size = 20,
}: {
  variant?: 'folder' | 'camera';
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <path
        d="M3 6.5C3 5.39543 3.89543 4.5 5 4.5H9.17157C9.70201 4.5 10.2107 4.71071 10.5858 5.08579L11.7071 6.20711C11.8946 6.39464 12.149 6.5 12.4142 6.5H19C20.1046 6.5 21 7.39543 21 8.5V17.5C21 18.6046 20.1046 19.5 19 19.5H5C3.89543 19.5 3 18.6046 3 17.5V6.5Z"
        fill="#F5A623"
      />
      <path
        d="M3 8.5C3 7.94772 3.44772 7.5 4 7.5H20C20.5523 7.5 21 7.94772 21 8.5V17.5C21 18.6046 20.1046 19.5 19 19.5H5C3.89543 19.5 3 18.6046 3 17.5V8.5Z"
        fill="#F7B731"
      />
      {variant === 'camera' && (
        <g transform="translate(8, 10.2)">
          <rect x="0" y="1.2" width="8" height="5.6" rx="1" fill="#1E1E1E" />
          <path d="M2.4 1.2L3 0.2H5L5.6 1.2H2.4Z" fill="#1E1E1E" />
          <circle cx="4" cy="4" r="1.4" fill="#F7B731" />
        </g>
      )}
    </svg>
  );
}

export function FileTypeIcon({
  category,
  name = '',
  size = 18,
}: {
  category: FileCategory;
  name?: string;
  size?: number;
}) {
  const lower = name.toLowerCase();
  switch (category) {
    case 'image':
      return <FileImage size={size} className="text-[#4A90E2] shrink-0" />;
    case 'video':
      return <FileVideo size={size} className="text-[#E04F5F] shrink-0" />;
    case 'audio':
      return <FileAudio size={size} className="text-[#34D399] shrink-0" />;
    case 'pdf':
      return <FileText size={size} className="text-[#DC2626] shrink-0" />;
    case 'archive':
      return <FileArchive size={size} className="text-[#F5A623] shrink-0" />;
    case 'document':
      if (/\.(csv|tsv|xlsx?|ods)$/.test(lower)) {
        return <FileSpreadsheet size={size} className="text-[#22C55E] shrink-0" />;
      }
      if (
        /\.(jsonc?|md|markdown|xml|html?|css|scss|less|jsx?|mjs|cjs|tsx?|mts|cts|kts?|java|pyw?|sql|sh|bash|zsh|ya?ml|toml|ini|conf|env|log|go|rs|cpp?|hpp?|cs|swift|rb|php)$/.test(
          lower
        )
      ) {
        return <FileCode2 size={size} className="text-[#A3A3A3] shrink-0" />;
      }
      return <FileText size={size} className="text-[#60A5FA] shrink-0" />;
    default:
      return <GenericFile size={size} className="text-[#A3A3A3] shrink-0" />;
  }
}
