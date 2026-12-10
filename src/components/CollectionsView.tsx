import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  FolderHeart,
  ImagePlus,
  ListMusic,
  Play,
  Plus,
  SkipBack,
  SkipForward,
  Trash2,
  X,
} from 'lucide-react';
import { Album, CloudFile, CloudFolder, Playlist } from '../types/cloud';
import { formatBytes, formatDateTime } from '../lib/format';
import { cloudClient } from '../lib/cloudClient';
import { buildFolderMap, isFileEffectivelyTrashed } from '../lib/trashUtils';
import { FileTypeIcon } from './FileIcon';
import { useResolvedImageUrl } from '../lib/heicPreview';

interface CollectionsViewProps {
  kind: 'albums' | 'playlists';
  albums: Album[];
  playlists: Playlist[];
  files: CloudFile[];
  folders?: CloudFolder[];
  searchQuery: string;
  onCreateAlbum: (name: string, description: string) => Promise<void>;
  onDeleteAlbum: (id: string) => Promise<void>;
  onAddAlbumItem: (albumId: string, fileId: string) => Promise<void>;
  onRemoveAlbumItem: (albumId: string, fileId: string) => Promise<void>;
  onCreatePlaylist: (name: string, description: string) => Promise<void>;
  onDeletePlaylist: (id: string) => Promise<void>;
  onAddPlaylistItem: (playlistId: string, fileId: string) => Promise<void>;
  onRemovePlaylistItem: (playlistId: string, fileId: string) => Promise<void>;
  onPreviewFile: (file: CloudFile, contextFiles?: CloudFile[]) => void;
}

function AlbumCover({ file }: { file?: CloudFile }) {
  const { targetRef, url, imgFailed, onImgError } = useResolvedImageUrl(file, {
    enabled: Boolean(file && file.category === 'image'),
    variant: 'thumb',
    lazy: true,
  });

  if (url && !imgFailed) {
    return (
      <div ref={targetRef} className="w-full h-full">
        <img
          src={url}
          alt={file?.name || 'Album cover'}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={onImgError}
          className="w-full h-full object-cover"
        />
      </div>
    );
  }
  return (
    <div ref={targetRef} className="w-full h-full flex items-center justify-center bg-[#181818]">
      {file ? (
        <FileTypeIcon category={file.category} name={file.name} size={32} />
      ) : (
        <FolderHeart size={32} className="text-[#666666]" />
      )}
    </div>
  );
}

export function CollectionsView({
  kind,
  albums,
  playlists,
  files,
  folders = [],
  searchQuery,
  onCreateAlbum,
  onDeleteAlbum,
  onAddAlbumItem,
  onRemoveAlbumItem,
  onCreatePlaylist,
  onDeletePlaylist,
  onAddPlaylistItem,
  onRemovePlaylistItem,
  onPreviewFile,
}: CollectionsViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [descInput, setDescInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  // Playlist player state
  const [playingIndex, setPlayingIndex] = useState<number>(0);
  const [playingUrl, setPlayingUrl] = useState<string | null>(null);

  const folderMap = useMemo(() => buildFolderMap(folders), [folders]);
  const activeFiles = useMemo(
    () => files.filter((f) => !isFileEffectivelyTrashed(f, folderMap)),
    [files, folderMap]
  );
  const fileMap = useMemo(() => new Map(activeFiles.map((f) => [f.id, f])), [activeFiles]);

  const eligibleFiles = useMemo(() => {
    if (kind === 'albums') return activeFiles.filter((f) => f.category === 'image');
    return activeFiles.filter((f) => f.category === 'video' || f.category === 'audio');
  }, [activeFiles, kind]);

  const q = searchQuery.trim().toLowerCase();
  const filteredAlbums = useMemo(
    () => albums.filter((a) => (!q ? true : a.name.toLowerCase().includes(q))),
    [albums, q]
  );
  const filteredPlaylists = useMemo(
    () => playlists.filter((p) => (!q ? true : p.name.toLowerCase().includes(q))),
    [playlists, q]
  );

  const selectedAlbum = kind === 'albums' ? albums.find((a) => a.id === selectedId) || null : null;
  const selectedPlaylist =
    kind === 'playlists' ? playlists.find((p) => p.id === selectedId) || null : null;

  const playlistTracks = useMemo(() => {
    if (!selectedPlaylist) return [];
    return selectedPlaylist.itemIds
      .map((id) => fileMap.get(id))
      .filter((f): f is CloudFile => Boolean(f));
  }, [selectedPlaylist, fileMap]);

  const currentTrack = playlistTracks[playingIndex] || null;

  useEffect(() => {
    let active = true;
    let blobUrl: string | null = null;
    if (kind === 'playlists' && currentTrack) {
      cloudClient
        .getFileObjectUrl(currentTrack)
        .then((u) => {
          if (!active) {
            if (u.startsWith('blob:')) URL.revokeObjectURL(u);
            return;
          }
          if (u.startsWith('blob:')) blobUrl = u;
          setPlayingUrl(u);
        })
        .catch(() => setPlayingUrl(null));
    } else {
      setPlayingUrl(null);
    }
    return () => {
      active = false;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [kind, currentTrack]);

  const handleCreate = async () => {
    if (!nameInput.trim()) return;
    setSubmitting(true);
    try {
      if (kind === 'albums') {
        await onCreateAlbum(nameInput.trim(), descInput.trim());
      } else {
        await onCreatePlaylist(nameInput.trim(), descInput.trim());
      }
      setNameInput('');
      setDescInput('');
      setCreateOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  // Detail View for Selected Album
  if (selectedAlbum) {
    const albumFiles = selectedAlbum.itemIds
      .map((id) => fileMap.get(id))
      .filter((f): f is CloudFile => Boolean(f));

    return (
      <div className="flex-1 flex flex-col min-h-0 px-4 md:px-6 pt-2 pb-0 md:pb-6">
        <div className="flex items-center justify-between gap-3 mb-5 flex-wrap">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              className="h-[34px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#323232] text-white text-[13px] inline-flex items-center gap-1.5"
            >
              <ArrowLeft size={15} />
              <span>Albums</span>
            </button>
            <div>
              <h1 className="text-[16px] font-bold text-white">{selectedAlbum.name}</h1>
              {selectedAlbum.description && (
                <p className="text-[12.5px] text-[#9A9A9A]">{selectedAlbum.description}</p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2"
          >
            <Plus size={16} />
            <span>Add photos</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto pb-24 md:pb-0">
          {albumFiles.length === 0 ? (
            <div className="py-16 text-center border border-dashed border-[#2B2B2B] rounded-[6px]">
              <p className="text-[15px] font-semibold text-white mb-1">Album is empty</p>
              <p className="text-[13px] text-[#8E8E8E] mb-4">
                Add photos from your Cloud drive to populate this album.
              </p>
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px]"
              >
                Add photos
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
              {albumFiles.map((file) => (
                <div
                  key={file.id}
                  className="group bg-[#1B1B1B] border border-[#2A2A2A] rounded-[6px] overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => onPreviewFile(file, albumFiles)}
                    className="w-full aspect-[4/3] block overflow-hidden bg-[#121212]"
                  >
                    <AlbumCover file={file} />
                  </button>
                  <div className="p-2.5 flex items-center justify-between gap-2">
                    <span className="text-[12.5px] text-white truncate">{file.name}</span>
                    <button
                      type="button"
                      onClick={() => onRemoveAlbumItem(selectedAlbum.id, file.id)}
                      title="Remove from album"
                      aria-label="Remove from album"
                      className="p-1 text-[#888888] hover:text-[#F87171]"
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {pickerOpen && (
          <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
            <div className="w-full max-w-lg max-h-[90dvh] flex flex-col bg-[#1E1E1E] border border-[#323232] rounded-[8px] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#2C2C2C] flex items-center justify-between">
                <h2 className="text-[15px] font-bold text-white">Add photos to {selectedAlbum.name}</h2>
                <button
                  type="button"
                  onClick={() => setPickerOpen(false)}
                  className="text-[#8E8E8E] hover:text-white"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="max-h-80 overflow-y-auto divide-y divide-[#262626] p-2">
                {eligibleFiles.length === 0 ? (
                  <p className="p-6 text-center text-[13px] text-[#8E8E8E]">
                    No photos in Cloud drive yet. Upload photos first.
                  </p>
                ) : (
                  eligibleFiles.map((f) => {
                    const already = selectedAlbum.itemIds.includes(f.id);
                    return (
                      <div
                        key={f.id}
                        className="flex items-center justify-between px-3 py-2.5 hover:bg-[#252525] rounded"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <FileTypeIcon category={f.category} name={f.name} size={17} />
                          <span className="text-[13px] text-white truncate">{f.name}</span>
                        </div>
                        <button
                          type="button"
                          disabled={already}
                          onClick={() => onAddAlbumItem(selectedAlbum.id, f.id)}
                          className={`px-3 py-1 rounded-[4px] text-[12px] font-medium shrink-0 ${
                            already
                              ? 'bg-[#2A2A2A] text-[#7A7A7A]'
                              : 'bg-white text-[#141414] hover:bg-[#E5E5E5]'
                          }`}
                        >
                          {already ? 'Added' : 'Add'}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Detail View for Selected Playlist
  if (selectedPlaylist) {
    return (
      <div className="flex-1 flex flex-col min-h-0 px-4 md:px-6 pt-2 pb-0 md:pb-6">
        <div className="flex items-center justify-between gap-3 mb-5 flex-wrap">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setSelectedId(null);
                setPlayingIndex(0);
              }}
              className="h-[34px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#323232] text-white text-[13px] inline-flex items-center gap-1.5"
            >
              <ArrowLeft size={15} />
              <span>Playlists</span>
            </button>
            <div>
              <h1 className="text-[16px] font-bold text-white">{selectedPlaylist.name}</h1>
              {selectedPlaylist.description && (
                <p className="text-[12.5px] text-[#9A9A9A]">{selectedPlaylist.description}</p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2"
          >
            <Plus size={16} />
            <span>Add media</span>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 flex-1 min-h-0 overflow-y-auto pb-24 md:pb-0">
          {/* Embedded Media Player */}
          <div className="lg:col-span-2 bg-[#1A1A1A] border border-[#2A2A2A] rounded-[6px] p-4 flex flex-col">
            {currentTrack ? (
              <>
                <div className="aspect-video bg-black rounded-[4px] overflow-hidden flex items-center justify-center mb-3">
                  {currentTrack.category === 'video' && playingUrl ? (
                    <video
                      key={playingUrl}
                      src={playingUrl}
                      controls
                      autoPlay
                      onEnded={() =>
                        setPlayingIndex((i) => (i + 1 < playlistTracks.length ? i + 1 : 0))
                      }
                      className="w-full h-full"
                    />
                  ) : currentTrack.category === 'audio' && playingUrl ? (
                    <div className="w-full p-8 text-center space-y-4">
                      <ListMusic size={48} className="mx-auto text-[#4A90E2]" />
                      <p className="text-[15px] font-semibold text-white">{currentTrack.name}</p>
                      <audio
                        key={playingUrl}
                        src={playingUrl}
                        controls
                        autoPlay
                        onEnded={() =>
                          setPlayingIndex((i) => (i + 1 < playlistTracks.length ? i + 1 : 0))
                        }
                        className="w-full max-w-md mx-auto"
                      />
                    </div>
                  ) : (
                    <p className="text-[13px] text-[#8E8E8E]">Loading media stream...</p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[14px] font-semibold text-white truncate">
                      {currentTrack.name}
                    </p>
                    <p className="text-[12px] text-[#8A8A8A] tabular-nums">
                      Track {playingIndex + 1} of {playlistTracks.length} ·{' '}
                      {formatBytes(currentTrack.sizeBytes)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setPlayingIndex((i) => (i - 1 >= 0 ? i - 1 : playlistTracks.length - 1))
                      }
                      aria-label="Previous track"
                      className="p-2 rounded bg-[#262626] hover:bg-[#323232] text-white"
                    >
                      <SkipBack size={16} />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setPlayingIndex((i) => (i + 1 < playlistTracks.length ? i + 1 : 0))
                      }
                      aria-label="Next track"
                      className="p-2 rounded bg-[#262626] hover:bg-[#323232] text-white"
                    >
                      <SkipForward size={16} />
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center py-16 text-center">
                <ListMusic size={36} className="text-[#666666] mb-3" />
                <p className="text-[14px] font-semibold text-white">No tracks in playlist</p>
                <p className="text-[12.5px] text-[#8E8E8E] mt-1">
                  Add video or audio files from Cloud drive to start playback.
                </p>
              </div>
            )}
          </div>

          {/* Queue List */}
          <div className="bg-[#1A1A1A] border border-[#2A2A2A] rounded-[6px] p-3 flex flex-col">
            <p className="text-[13px] font-semibold text-white px-2 pb-2 border-b border-[#282828] mb-2">
              Playlist queue ({playlistTracks.length})
            </p>
            <div className="flex-1 overflow-y-auto space-y-1">
              {playlistTracks.map((track, idx) => {
                const active = idx === playingIndex;
                return (
                  <div
                    key={track.id}
                    className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-[4px] ${
                      active ? 'bg-[#2B2B2B]' : 'hover:bg-[#222222]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setPlayingIndex(idx)}
                      className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                    >
                      <Play
                        size={13}
                        className={active ? 'text-[#D91B23] fill-current shrink-0' : 'text-[#888888] shrink-0'}
                      />
                      <span className="text-[13px] text-white truncate">{track.name}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemovePlaylistItem(selectedPlaylist.id, track.id)}
                      aria-label="Remove from playlist"
                      className="p-1 text-[#888888] hover:text-[#F87171] shrink-0"
                    >
                      <X size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {pickerOpen && (
          <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
            <div className="w-full max-w-lg max-h-[90dvh] flex flex-col bg-[#1E1E1E] border border-[#323232] rounded-[8px] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#2C2C2C] flex items-center justify-between">
                <h2 className="text-[15px] font-bold text-white">
                  Add media to {selectedPlaylist.name}
                </h2>
                <button
                  type="button"
                  onClick={() => setPickerOpen(false)}
                  className="text-[#8E8E8E] hover:text-white"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="max-h-80 overflow-y-auto divide-y divide-[#262626] p-2">
                {eligibleFiles.length === 0 ? (
                  <p className="p-6 text-center text-[13px] text-[#8E8E8E]">
                    No video or audio files in Cloud drive yet.
                  </p>
                ) : (
                  eligibleFiles.map((f) => {
                    const already = selectedPlaylist.itemIds.includes(f.id);
                    return (
                      <div
                        key={f.id}
                        className="flex items-center justify-between px-3 py-2.5 hover:bg-[#252525] rounded"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <FileTypeIcon category={f.category} name={f.name} size={17} />
                          <span className="text-[13px] text-white truncate">{f.name}</span>
                        </div>
                        <button
                          type="button"
                          disabled={already}
                          onClick={() => onAddPlaylistItem(selectedPlaylist.id, f.id)}
                          className={`px-3 py-1 rounded-[4px] text-[12px] font-medium shrink-0 ${
                            already
                              ? 'bg-[#2A2A2A] text-[#7A7A7A]'
                              : 'bg-white text-[#141414] hover:bg-[#E5E5E5]'
                          }`}
                        >
                          {already ? 'Added' : 'Add'}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Grid Index of Albums or Playlists
  const list = kind === 'albums' ? filteredAlbums : filteredPlaylists;

  return (
    <div className="flex-1 flex flex-col min-h-0 px-4 md:px-6 pt-3 pb-0 md:pb-6">
      {list.length > 0 && (
        <>
          <div className="flex items-center justify-between gap-3 mb-5">
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Plus size={16} strokeWidth={2.2} />
              <span>{kind === 'albums' ? 'New album' : 'New playlist'}</span>
            </button>

            <span className="text-[12.5px] text-[#8E8E8E] tabular-nums">
              {list.length} {kind}
            </span>
          </div>

          <h1 className="text-[15px] font-bold text-white mb-4">
            {kind === 'albums' ? 'Albums' : 'Playlists'}
          </h1>
        </>
      )}

      <div className="flex-1 overflow-y-auto flex flex-col pb-24 md:pb-0">
        {list.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center py-16 px-4 text-center">
            {kind === 'albums' ? (
              <div className="relative w-28 h-24 mb-5 flex items-center justify-center">
                <div className="w-16 h-12 rounded-[10px] bg-[#D91B23] rotate-[-10deg] -translate-x-3 shadow-lg" />
                <div className="w-16 h-12 rounded-[10px] bg-[#2563EB] rotate-[6deg] translate-x-2 -translate-y-1 shadow-lg" />
                <div className="absolute w-16 h-12 rounded-[10px] bg-[#1E1E1E]/85 border border-white/25 backdrop-blur flex items-center justify-center translate-y-2 shadow-xl">
                  <ImagePlus size={22} className="text-[#EF4444]" />
                </div>
              </div>
            ) : (
              <div className="w-16 h-16 rounded-2xl bg-[#1F1F1F] border border-[#2F2F2F] flex items-center justify-center mb-5 text-[#A3A3A3]">
                <ListMusic size={28} />
              </div>
            )}
            <p className="text-[17px] font-bold text-white mb-1.5">
              {kind === 'albums' ? 'No albums yet' : 'No playlists yet'}
            </p>
            <p className="text-[13px] text-[#8E8E8E] mb-6 max-w-md">
              {kind === 'albums'
                ? 'Group photos and videos into an album to browse them together — and share the whole set with one link'
                : 'Build continuous playback queues from your uploaded videos and audio.'}
            </p>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="h-[38px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] font-semibold text-[13.5px] inline-flex items-center gap-2"
            >
              <ImagePlus size={16} />
              <span>{kind === 'albums' ? 'New album' : 'New playlist'}</span>
            </button>
          </div>
        ) : kind === 'albums' ? (
          <div className="grid grid-cols-1 min-[380px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4">
            {filteredAlbums.map((album) => {
              const coverFile = album.coverFileId ? fileMap.get(album.coverFileId) : undefined;
              return (
                <div
                  key={album.id}
                  className="bg-[#1B1B1B] border border-[#2A2A2A] hover:border-[#454545] rounded-[6px] overflow-hidden transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => setSelectedId(album.id)}
                    className="w-full aspect-[16/10] block overflow-hidden bg-[#141414]"
                  >
                    <AlbumCover file={coverFile} />
                  </button>
                  <div className="p-3.5 flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedId(album.id)}
                      className="text-left min-w-0 flex-1"
                    >
                      <p className="text-[14px] font-semibold text-white truncate">{album.name}</p>
                      <p className="text-[12px] text-[#8E8E8E] mt-0.5 tabular-nums">
                        {album.itemIds.length} items · {formatDateTime(album.createdAt)}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteAlbum(album.id)}
                      aria-label={`Delete ${album.name}`}
                      className="p-1.5 text-[#888888] hover:text-[#F87171] rounded hover:bg-[#262626]"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-1 min-[380px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4">
            {filteredPlaylists.map((playlist) => (
              <div
                key={playlist.id}
                className="bg-[#1B1B1B] border border-[#2A2A2A] hover:border-[#454545] rounded-[6px] p-4 transition-colors"
              >
                <div className="flex items-start justify-between gap-2 mb-3">
                  <button
                    type="button"
                    onClick={() => setSelectedId(playlist.id)}
                    className="w-11 h-11 rounded-[6px] bg-[#262626] flex items-center justify-center text-white hover:bg-[#D91B23] transition-colors"
                  >
                    <ListMusic size={20} />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeletePlaylist(playlist.id)}
                    aria-label={`Delete ${playlist.name}`}
                    className="p-1.5 text-[#888888] hover:text-[#F87171] rounded hover:bg-[#262626]"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedId(playlist.id)}
                  className="text-left w-full"
                >
                  <p className="text-[14.5px] font-semibold text-white truncate">{playlist.name}</p>
                  {playlist.description && (
                    <p className="text-[12.5px] text-[#9A9A9A] truncate mt-0.5">
                      {playlist.description}
                    </p>
                  )}
                  <p className="text-[12px] text-[#8A8A8A] mt-2 tabular-nums">
                    {playlist.itemIds.length} tracks · {formatDateTime(playlist.createdAt)}
                  </p>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-[#1E1E1E] border border-[#323232] rounded-[8px] p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-[15px] font-bold text-white">
                {kind === 'albums' ? 'Create album' : 'Create playlist'}
              </h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="text-[#8E8E8E] hover:text-white"
              >
                <X size={18} />
              </button>
            </div>
            <div className="space-y-3.5">
              <div>
                <label className="block text-[12.5px] font-medium text-[#D4D4D4] mb-1.5">
                  Name
                </label>
                <input
                  type="text"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder={kind === 'albums' ? 'Summer 2026' : 'Project Demos'}
                  className="w-full h-[38px] px-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13.5px] text-white outline-none"
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-[#D4D4D4] mb-1.5">
                  Description (optional)
                </label>
                <input
                  type="text"
                  value={descInput}
                  onChange={(e) => setDescInput(e.target.value)}
                  placeholder="Optional description"
                  className="w-full h-[38px] px-3 bg-[#141414] border border-[#353535] focus:border-[#737373] rounded-[4px] text-[13.5px] text-white outline-none"
                />
              </div>
              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="h-[36px] px-4 rounded-[4px] bg-[#2B2B2B] hover:bg-[#383838] text-white text-[13px] font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!nameInput.trim() || submitting}
                  onClick={handleCreate}
                  className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] disabled:opacity-50 text-[#141414] text-[13px] font-semibold"
                >
                  {submitting ? 'Creating...' : 'Create'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
