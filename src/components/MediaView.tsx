import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  Heart,
  ImagePlus,
  LayoutGrid,
  List,
  ListPlus,
  Play,
  Share2,
  Trash2,
  Upload,
} from 'lucide-react';
import { CloudFile, CloudFolder, ViewMode } from '../types/cloud';
import { formatBytes, formatDateTime } from '../lib/format';
import { cloudClient } from '../lib/cloudClient';
import { buildFolderMap, isFileEffectivelyTrashed } from '../lib/trashUtils';
import { FileTypeIcon } from './FileIcon';

interface MediaViewProps {
  kind: 'photos' | 'videos';
  files: CloudFile[];
  folders?: CloudFolder[];
  searchQuery: string;
  viewMode: ViewMode;
  onChangeViewMode: (mode: ViewMode) => void;
  onUploadFiles: (files: File[]) => void;
  onPreviewFile: (file: CloudFile) => void;
  onDownloadFile: (file: CloudFile) => void;
  onShareFile: (file: CloudFile) => void;
  onToggleFavorite: (file: CloudFile) => void;
  onTrashFile: (file: CloudFile) => void;
  onAddToCollection: (file: CloudFile) => void;
}

function MediaThumbnail({ file, kind }: { file: CloudFile; kind: 'photos' | 'videos' }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let blobUrl: string | null = null;
    cloudClient
      .getFileObjectUrl(file)
      .then((u) => {
        if (!active) {
          if (u.startsWith('blob:')) URL.revokeObjectURL(u);
          return;
        }
        if (u.startsWith('blob:')) blobUrl = u;
        setUrl(u);
      })
      .catch(() => {});
    return () => {
      active = false;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [file]);

  if (kind === 'photos' && url) {
    return (
      <img
        src={url}
        alt={file.name}
        referrerPolicy="no-referrer"
        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
      />
    );
  }

  if (kind === 'videos' && url) {
    return (
      <div className="relative w-full h-full bg-[#111111]">
        <video
          src={url}
          muted
          preload="metadata"
          className="w-full h-full object-cover opacity-85"
        />
        <div className="absolute inset-0 flex items-center justify-center bg-black/25 group-hover:bg-black/40 transition-colors">
          <span className="w-11 h-11 rounded-full bg-white/90 text-[#141414] flex items-center justify-center shadow-lg">
            <Play size={18} className="ml-0.5 fill-current" />
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full h-full flex items-center justify-center bg-[#181818]">
      <FileTypeIcon category={file.category} name={file.name} size={32} />
    </div>
  );
}

export function MediaView({
  kind,
  files,
  folders = [],
  searchQuery,
  viewMode,
  onChangeViewMode,
  onUploadFiles,
  onPreviewFile,
  onDownloadFile,
  onShareFile,
  onToggleFavorite,
  onTrashFile,
  onAddToCollection,
}: MediaViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [onlyFavorites, setOnlyFavorites] = useState(false);

  const folderMap = useMemo(() => buildFolderMap(folders), [folders]);

  const items = useMemo(() => {
    const targetCategory = kind === 'photos' ? 'image' : 'video';
    const q = searchQuery.trim().toLowerCase();
    return files
      .filter((f) => !isFileEffectivelyTrashed(f, folderMap) && f.category === targetCategory)
      .filter((f) => (!onlyFavorites ? true : f.isFavorite))
      .filter((f) => (!q ? true : f.name.toLowerCase().includes(q)))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [files, folderMap, kind, searchQuery, onlyFavorites]);

  return (
    <div className="flex-1 flex flex-col min-h-0 px-4 md:px-6 pt-2 pb-6">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={kind === 'photos' ? 'image/*' : 'video/*'}
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files || []);
          if (picked.length > 0) onUploadFiles(picked);
          e.target.value = '';
        }}
      />

      <div className="flex items-center justify-between gap-3 mb-5 flex-wrap">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors whitespace-nowrap"
          >
            <Upload size={16} strokeWidth={2.2} />
            <span>{kind === 'photos' ? 'Upload photos' : 'Upload videos'}</span>
          </button>

          <button
            type="button"
            onClick={() => setOnlyFavorites((v) => !v)}
            className={`h-[30px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              onlyFavorites
                ? 'bg-[#3A3A3A] text-white'
                : 'bg-[#262626] hover:bg-[#323232] text-[#E5E5E5]'
            }`}
          >
            <Heart size={13} className={onlyFavorites ? 'fill-white text-white' : ''} />
            <span>Favourites</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[12.5px] text-[#8E8E8E] tabular-nums mr-1">
            {items.length} {kind === 'photos' ? 'photos' : 'videos'}
          </span>
          <button
            type="button"
            onClick={() => onChangeViewMode(viewMode === 'grid' ? 'list' : 'grid')}
            aria-label="Toggle layout view"
            className="p-1.5 text-[#D4D4D4] hover:text-white hover:bg-[#242424] rounded"
          >
            {viewMode === 'grid' ? <List size={18} /> : <LayoutGrid size={18} />}
          </button>
        </div>
      </div>

      <h1 className="text-[15px] font-bold text-white mb-4">
        {kind === 'photos' ? 'Photos' : 'Videos'}
      </h1>

      <div className="flex-1 overflow-y-auto">
        {items.length === 0 ? (
          <div className="py-16 px-4 text-center border border-dashed border-[#2B2B2B] rounded-[6px]">
            <p className="text-[15px] font-semibold text-white mb-1">
              {kind === 'photos' ? 'No photos uploaded yet' : 'No videos uploaded yet'}
            </p>
            <p className="text-[13px] text-[#8E8E8E] mb-5">
              {kind === 'photos'
                ? 'Upload images to view them in your photo gallery and organize into albums.'
                : 'Upload video files to stream them directly or add to playlists.'}
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2"
            >
              <Upload size={15} />
              <span>{kind === 'photos' ? 'Upload photos' : 'Upload videos'}</span>
            </button>
          </div>
        ) : viewMode === 'list' ? (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left min-w-[600px]">
              <thead>
                <tr className="h-[40px] border-b border-[#262626] text-[12px] font-medium text-[#A3A3A3]">
                  <th className="py-2 pr-4">Name</th>
                  <th className="w-12 text-center py-2">
                    <Heart size={13} className="fill-white text-white mx-auto" />
                  </th>
                  <th className="w-40 py-2 pr-4">Date added</th>
                  <th className="w-24 py-2 pr-4">Size</th>
                  <th className="w-36 text-right py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((file) => (
                  <tr
                    key={file.id}
                    className="h-[44px] border-b border-[#1E1E1E] hover:bg-[#1C1C1C] transition-colors"
                  >
                    <td className="pr-4 max-w-[320px]">
                      <button
                        type="button"
                        onClick={() => onPreviewFile(file)}
                        className="flex items-center gap-3 w-full text-left"
                      >
                        <FileTypeIcon category={file.category} name={file.name} size={18} />
                        <span className="text-[13.5px] text-[#F2F2F2] truncate">{file.name}</span>
                      </button>
                    </td>
                    <td className="text-center">
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(file)}
                        aria-label="Toggle favourite"
                        className="p-1 text-[#737373] hover:text-white"
                      >
                        <Heart
                          size={14}
                          className={file.isFavorite ? 'fill-white text-white' : ''}
                        />
                      </button>
                    </td>
                    <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums">
                      {formatDateTime(file.createdAt)}
                    </td>
                    <td className="pr-4 text-[13px] text-[#B3B3B3] tabular-nums">
                      {formatBytes(file.sizeBytes)}
                    </td>
                    <td className="text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onAddToCollection(file)}
                          title={kind === 'photos' ? 'Add to album' : 'Add to playlist'}
                          aria-label={kind === 'photos' ? 'Add to album' : 'Add to playlist'}
                          className="p-1.5 text-[#8E8E8E] hover:text-white rounded hover:bg-[#2A2A2A]"
                        >
                          {kind === 'photos' ? <ImagePlus size={14} /> : <ListPlus size={14} />}
                        </button>
                        <button
                          type="button"
                          onClick={() => onDownloadFile(file)}
                          title="Download"
                          aria-label="Download"
                          className="p-1.5 text-[#8E8E8E] hover:text-white rounded hover:bg-[#2A2A2A]"
                        >
                          <Download size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onShareFile(file)}
                          title="Share"
                          aria-label="Share"
                          className="p-1.5 text-[#8E8E8E] hover:text-white rounded hover:bg-[#2A2A2A]"
                        >
                          <Share2 size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onTrashFile(file)}
                          title="Move to Recycle bin"
                          aria-label="Move to Recycle bin"
                          className="p-1.5 text-[#8E8E8E] hover:text-[#F87171] rounded hover:bg-[#2A2A2A]"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
            {items.map((file) => (
              <div
                key={file.id}
                className="group bg-[#1B1B1B] border border-[#2A2A2A] hover:border-[#454545] rounded-[6px] overflow-hidden transition-colors"
              >
                <button
                  type="button"
                  onClick={() => onPreviewFile(file)}
                  className="w-full aspect-[4/3] block relative overflow-hidden bg-[#121212]"
                >
                  <MediaThumbnail file={file} kind={kind} />
                </button>
                <div className="p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[13px] font-medium text-white truncate">{file.name}</p>
                    <button
                      type="button"
                      onClick={() => onToggleFavorite(file)}
                      aria-label="Toggle favourite"
                      className="text-[#888888] hover:text-white shrink-0"
                    >
                      <Heart
                        size={14}
                        className={file.isFavorite ? 'fill-white text-white' : ''}
                      />
                    </button>
                  </div>
                  <div className="flex items-center justify-between mt-2">
                    <span className="text-[11.5px] text-[#8A8A8A] tabular-nums">
                      {formatBytes(file.sizeBytes)}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onAddToCollection(file)}
                        title={kind === 'photos' ? 'Add to album' : 'Add to playlist'}
                        aria-label={kind === 'photos' ? 'Add to album' : 'Add to playlist'}
                        className="p-1 text-[#8E8E8E] hover:text-white"
                      >
                        {kind === 'photos' ? <ImagePlus size={14} /> : <ListPlus size={14} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => onDownloadFile(file)}
                        title="Download"
                        aria-label="Download"
                        className="p-1 text-[#8E8E8E] hover:text-white"
                      >
                        <Download size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onShareFile(file)}
                        title="Share"
                        aria-label="Share"
                        className="p-1 text-[#8E8E8E] hover:text-white"
                      >
                        <Share2 size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onTrashFile(file)}
                        title="Move to Recycle bin"
                        aria-label="Move to Recycle bin"
                        className="p-1 text-[#8E8E8E] hover:text-[#F87171]"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
