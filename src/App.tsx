import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import {
  Album,
  AppPage,
  CloudFile,
  CloudFolder,
  FileCategory,
  NotificationItem,
  Playlist,
  PublicConfig,
  RemoteImportInspectData,
  RemoteImportJob,
  SharedLink,
  UserProfile,
  ViewMode,
} from './types/cloud';
import { cloudClient } from './lib/cloudClient';
import { applyAppearance } from './lib/appearance';
import { isPrivatePreviewOrigin } from './lib/shareUrl';
import { AuthScreen } from './components/AuthScreen';
import { BootStage, SplashScreen } from './components/SplashScreen';
import { PublicShareView } from './components/PublicShareView';
import { Sidebar } from './components/Sidebar';
import { TopHeader } from './components/TopHeader';
import { RightPanel, RightPanelKind } from './components/RightPanel';
import {
  DashboardProfileSidebar,
  HomeDashboardView,
} from './components/HomeDashboardView';
import { DriveView } from './components/DriveView';
import { MediaView } from './components/MediaView';
import { CollectionsView } from './components/CollectionsView';
import { DeviceCentreView } from './components/DeviceCentreView';
import { SharedFilesView } from './components/SharedFilesView';
import { RecycleBinView } from './components/RecycleBinView';
import { ProfileView } from './components/ProfileView';
import {
  SettingsSectionId,
  SettingsSidebar,
  SettingsView,
} from './components/SettingsView';
import { setAppDateFormatMode, setAppLanguageMode } from './lib/format';
import { LanguageModal } from './components/LanguageModal';
import { TransfersPanel, TransferQueueItem } from './components/TransfersPanel';
import {
  shouldSkipDropDestinationPrompt,
  UploadDestinationModal,
} from './components/UploadDestinationModal';
import { RemoteImportModal } from './components/RemoteImportModal';
import {
  buildFolderMap,
  getDisplayFileName,
  isDirectlyTrashedFolder,
  isFileEffectivelyTrashed,
  isFileTrashed,
  isFolderTrashed,
} from './lib/trashUtils';
import {
  CollectionPickerModal,
  FilePreviewModal,
  NewFolderModal,
  RenameModal,
  ShareModal,
  UpgradeModal,
} from './components/Modals';

export default function App() {
  const [shareToken, setShareToken] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('share');
  });

  useEffect(() => {
    const onPopState = () => {
      const params = new URLSearchParams(window.location.search);
      setShareToken(params.get('share'));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleOpenShareToken = useCallback((token: string) => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('share', token);
      window.history.pushState({}, '', url.toString());
    } catch {
      // ignore sandboxed history restrictions
    }
    setShareToken(token);
  }, []);

  const [booting, setBooting] = useState(true);
  const [bootStage, setBootStage] = useState<BootStage>('config');
  const [publicConfig, setPublicConfig] = useState<PublicConfig>({
    configured: false,
    supabaseUrl: '',
    supabaseAnonKey: '',
    storageBucket: 'kadam-cloud-files',
    missingVars: ['SUPABASE_URL', 'SUPABASE_ANON_KEY'],
  });
  const [profile, setProfile] = useState<UserProfile | null>(null);

  useEffect(() => {
    return applyAppearance(profile?.preferences?.appearance ?? 'system');
  }, [profile?.preferences?.appearance]);

  const [activePage, setActivePage] = useState<AppPage>('drive');
  const [mediaTab, setMediaTab] = useState<'timeline' | 'albums' | 'playlists'>('timeline');
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>('account');
  const [settingsDirectKey, setSettingsDirectKey] = useState(0);
  const [activeRightPanel, setActiveRightPanel] = useState<RightPanelKind>(null);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [scopeActive, setScopeActive] = useState(true);
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [driveToolbarCollapsed, setDriveToolbarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('kadam_drive_toolbar_collapsed_v1') === '1';
    } catch {
      return false;
    }
  });
  const [binToolbarCollapsed, setBinToolbarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('kadam_bin_toolbar_collapsed_v1') === '1';
    } catch {
      return false;
    }
  });
  const [binConfirmEmptyOpen, setBinConfirmEmptyOpen] = useState(false);
  const [devicesToolbarCollapsed, setDevicesToolbarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('kadam_devices_toolbar_collapsed_v1') === '1';
    } catch {
      return false;
    }
  });
  const [deviceModalKind, setDeviceModalKind] = useState<'backup' | 'sync' | null>(null);
  const [activeDeviceScopeName, setActiveDeviceScopeName] = useState<string | null>(null);
  const compactFileInputRef = useRef<HTMLInputElement>(null);

  const [folders, setFolders] = useState<CloudFolder[]>([]);
  const [files, setFiles] = useState<CloudFile[]>([]);
  const [shares, setShares] = useState<SharedLink[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [uploadQueue, setUploadQueue] = useState<TransferQueueItem[]>([]);
  const [uploadPanelMinimized, setUploadPanelMinimized] = useState(false);
  const [transfersExpandedModal, setTransfersExpandedModal] = useState(false);
  const [pendingDropPrompt, setPendingDropPrompt] = useState<{
    files: File[];
    initialFolderId: string | null;
  } | null>(null);
  const uploadAbortControllerRef = useRef<AbortController | null>(null);

  // Modals state
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{
    kind: 'folder' | 'file';
    id: string;
    name: string;
  } | null>(null);
  const [shareModalData, setShareModalData] = useState<{
    share: SharedLink;
    name: string;
    itemType: 'folder' | FileCategory;
  } | null>(null);
  const [creatingShare, setCreatingShare] = useState(false);
  const [previewFile, setPreviewFile] = useState<CloudFile | null>(null);
  const [previewList, setPreviewList] = useState<CloudFile[]>([]);
  const [collectionPickerTarget, setCollectionPickerTarget] = useState<{
    kind: 'album' | 'playlist';
    file?: CloudFile;
    files?: CloudFile[];
  } | null>(null);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [languageModalOpen, setLanguageModalOpen] = useState(false);
  const [quotaWarningDismissed, setQuotaWarningDismissed] = useState(false);
  const [remoteImportOpen, setRemoteImportOpen] = useState(false);
  const [remoteJobs, setRemoteJobs] = useState<RemoteImportJob[]>([]);
  const [hiddenRemoteIds, setHiddenRemoteIds] = useState<Set<string>>(() => new Set());
  const completedRemoteIdsRef = useRef<Set<string>>(new Set());
  const remoteInitializedRef = useRef(false);

  const loadWorkspace = useCallback(async (userId: string) => {
    setWorkspaceLoading(true);
    setErrorBanner(null);
    try {
      const data = await cloudClient.fetchWorkspace(userId);
      setFolders(data.folders);
      setFiles(data.files);
      setShares(data.shares);
      setAlbums(data.albums);
      setPlaylists(data.playlists);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to load workspace');
    } finally {
      setWorkspaceLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};

    (async () => {
      try {
        setBootStage('config');
        const cfg = await cloudClient.init();
        if (!active) return;
        setPublicConfig(cfg);

        if (cfg.configured) {
          setBootStage('session');
          const user = await cloudClient.getSessionUser();
          if (!active) return;
          if (user) {
            setProfile(user);
            setViewMode(user.defaultView);
            setAppDateFormatMode(user.preferences?.dateFormat || 'locale');
            setAppLanguageMode(user.preferences?.language || 'en');
            if (user.preferences?.homePage) {
              setActivePage(user.preferences.homePage);
            }
            setBootStage('workspace');
            await loadWorkspace(user.id);
          }

          unsubscribe = cloudClient.onAuthStateChange(async (event, session) => {
            if (!active) return;
            if (event === 'SIGNED_OUT' || !session?.user) {
              setProfile(null);
              setFolders([]);
              setFiles([]);
              setShares([]);
              setAlbums([]);
              setPlaylists([]);
              setRemoteJobs([]);
              setRemoteImportOpen(false);
              setHiddenRemoteIds(new Set());
              completedRemoteIdsRef.current.clear();
              remoteInitializedRef.current = false;
              return;
            }
            if (
              event === 'SIGNED_IN' ||
              event === 'TOKEN_REFRESHED' ||
              event === 'USER_UPDATED' ||
              event === 'PASSWORD_RECOVERY'
            ) {
              await cloudClient.verifyServerSession(session.access_token);
              const refreshedProfile = await cloudClient.fetchSupabaseProfile(
                session.user.id,
                session.user.email || '',
                (session.user.user_metadata?.full_name as string | undefined) || '',
                session.user.created_at
              );
              if (!active) return;
              setProfile(refreshedProfile);
              setViewMode(refreshedProfile.defaultView);
              setAppDateFormatMode(refreshedProfile.preferences?.dateFormat || 'locale');
              setAppLanguageMode(refreshedProfile.preferences?.language || 'en');
              if (event === 'PASSWORD_RECOVERY') {
                setSettingsSection('security');
                setSettingsDirectKey((k) => k + 1);
                setActivePage('settings');
              } else if (event === 'SIGNED_IN') {
                if (refreshedProfile.preferences?.homePage) {
                  setActivePage(refreshedProfile.preferences.homePage);
                }
                await loadWorkspace(refreshedProfile.id);
              }
            }
          });
        }
      } catch (err) {
        if (active) {
          setErrorBanner(err instanceof Error ? err.message : 'Failed to initialize authentication');
        }
      } finally {
        if (active) setBooting(false);
      }
    })();

    return () => {
      active = false;
      unsubscribe();
    };
  }, [loadWorkspace]);

  const refreshProfile = useCallback(async () => {
    try {
      const fresh = await cloudClient.getSessionUser();
      if (fresh) {
        setProfile(fresh);
        setViewMode(fresh.defaultView);
        setAppDateFormatMode(fresh.preferences?.dateFormat || 'locale');
        setAppLanguageMode(fresh.preferences?.language || 'en');
      }
    } catch {
      // ignore background refresh error
    }
  }, []);

  const profileRef = useRef<UserProfile | null>(null);
  profileRef.current = profile;

  useEffect(() => {
    const uid = profile?.id;
    if (!uid) return;
    let lastSync = Date.now();
    let lastAvatarRefresh = 0;

    const unsubRealtime = cloudClient.subscribeToProfileChanges(uid, () => {
      lastSync = Date.now();
      void refreshProfile();
    });

    const onFocus = () => {
      if (Date.now() - lastSync > 8000) {
        lastSync = Date.now();
        void refreshProfile();
      }
    };

    const onAvatarExpired = () => {
      const currentProfile = profileRef.current;
      if (!currentProfile) return;
      const now = Date.now();
      if (now - lastAvatarRefresh < 10000) return;
      lastAvatarRefresh = now;
      void cloudClient
        .refreshSignedAvatarUrl(currentProfile)
        .then((updated) => {
          setProfile((prev) =>
            prev && prev.id === updated.id
              ? { ...prev, avatarPath: updated.avatarPath, avatarUrl: updated.avatarUrl }
              : prev
          );
        })
        .catch(() => {});
    };

    const expiryInterval = window.setInterval(() => {
      if (profileRef.current?.avatarPath) {
        onAvatarExpired();
      }
    }, 45 * 60 * 1000);

    window.addEventListener('focus', onFocus);
    window.addEventListener('kadam-avatar-refresh', onAvatarExpired);

    return () => {
      unsubRealtime();
      window.clearInterval(expiryInterval);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('kadam-avatar-refresh', onAvatarExpired);
    };
  }, [profile?.id, refreshProfile]);

  const handleAuthenticated = async (user: UserProfile) => {
    setProfile(user);
    setViewMode(user.defaultView);
    setAppDateFormatMode(user.preferences?.dateFormat || 'locale');
    setAppLanguageMode(user.preferences?.language || 'en');
    setActivePage(user.preferences?.homePage || 'drive');
    setCurrentFolderId(null);
    await loadWorkspace(user.id);
  };

  const handleSignOut = async () => {
    try {
      await cloudClient.signOut();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Sign out failed');
    }
    setProfile(null);
    setFolders([]);
    setFiles([]);
    setShares([]);
    setAlbums([]);
    setPlaylists([]);
    setRemoteJobs([]);
    setRemoteImportOpen(false);
    setHiddenRemoteIds(new Set());
    completedRemoteIdsRef.current.clear();
    remoteInitializedRef.current = false;
  };

  const remoteImportRequest = useCallback(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const token = await cloudClient.getAccessToken();
      if (!token) {
        throw new Error('Your session has expired. Please sign in again.');
      }
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
      };
      if (init?.body) {
        headers['Content-Type'] = 'application/json';
      }
      const response = await fetch(path, {
        ...init,
        headers: {
          ...headers,
          ...((init?.headers as Record<string, string> | undefined) || {}),
        },
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string } & T;
      if (!response.ok) {
        throw new Error(payload?.error || 'Remote import request failed.');
      }
      return payload as T;
    },
    []
  );

  const fetchRemoteJobs = useCallback(
    async (userId: string) => {
      try {
        const data = await remoteImportRequest<{ jobs: RemoteImportJob[] }>(
          '/api/remote-import/jobs'
        );
        const nextJobs = Array.isArray(data.jobs) ? data.jobs : [];
        let hasNewCompletion = false;
        if (!remoteInitializedRef.current) {
          for (const job of nextJobs) {
            if (job.status === 'completed') {
              completedRemoteIdsRef.current.add(job.id);
            }
          }
          remoteInitializedRef.current = true;
        } else {
          for (const job of nextJobs) {
            if (job.status === 'completed' && !completedRemoteIdsRef.current.has(job.id)) {
              completedRemoteIdsRef.current.add(job.id);
              hasNewCompletion = true;
            }
          }
        }
        setRemoteJobs(nextJobs);
        if (hasNewCompletion) {
          void loadWorkspace(userId);
        }
      } catch {
        // Ignore transient background polling failures (e.g. migration not yet applied)
      }
    },
    [remoteImportRequest, loadWorkspace]
  );

  useEffect(() => {
    const uid = profile?.id;
    if (!uid) return;
    remoteInitializedRef.current = false;
    completedRemoteIdsRef.current.clear();
    setHiddenRemoteIds(new Set());
    void fetchRemoteJobs(uid);
  }, [profile?.id, fetchRemoteJobs]);

  const hasActiveRemoteJob = useMemo(
    () =>
      remoteJobs.some(
        (j) =>
          j.status === 'waiting' ||
          j.status === 'connecting' ||
          j.status === 'downloading' ||
          j.status === 'uploading'
      ),
    [remoteJobs]
  );

  useEffect(() => {
    const uid = profile?.id;
    if (!uid || !hasActiveRemoteJob) return;
    const timer = window.setInterval(() => {
      void fetchRemoteJobs(uid);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [profile?.id, hasActiveRemoteJob, fetchRemoteJobs]);

  const visibleRemoteJobs = useMemo(
    () => remoteJobs.filter((j) => !hiddenRemoteIds.has(j.id)),
    [remoteJobs, hiddenRemoteIds]
  );

  const handleInspectRemoteUrl = useCallback(
    async (url: string): Promise<RemoteImportInspectData> => {
      return remoteImportRequest<RemoteImportInspectData>('/api/remote-import/inspect', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });
    },
    [remoteImportRequest]
  );

  const handleResolveRemotePage = useCallback(
    async (url: string): Promise<RemoteImportInspectData[]> => {
      const data = await remoteImportRequest<{ candidates: RemoteImportInspectData[] }>('/api/remote-import/resolve-page', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });
      return data.candidates || [];
    },
    [remoteImportRequest]
  );

  const handleSearchMovieTitle = useCallback(
    async (query: string) => {
      const data = await remoteImportRequest<{ results: Array<{ title: string; fileName: string; mimeType: string; sizeBytes: number | null; url: string; source: string }> }>('/api/remote-import/search-title', {
        method: 'POST',
        body: JSON.stringify({ query }),
      });
      return data.results || [];
    },
    [remoteImportRequest]
  );

  const handleStartRemoteImport = useCallback(
    async (params: { url: string; folderId: string | null; fileName?: string }) => {
      const data = await remoteImportRequest<{ job: RemoteImportJob }>('/api/remote-import/jobs', {
        method: 'POST',
        body: JSON.stringify(params),
      });
      if (data.job) {
        setHiddenRemoteIds((prev) => {
          if (!prev.has(data.job.id)) return prev;
          const next = new Set(prev);
          next.delete(data.job.id);
          return next;
        });
        setRemoteJobs((prev) => [data.job, ...prev.filter((j) => j.id !== data.job.id)]);
        setUploadPanelMinimized(false);
      }
    },
    [remoteImportRequest]
  );

  const handleDismissFailedRemoteJob = useCallback(async (jobId: string) => {
    try {
      await remoteImportRequest<{ success: boolean }>(
        `/api/remote-import/jobs/${encodeURIComponent(jobId)}`,
        { method: 'DELETE' }
      );
      setRemoteJobs((prev) => prev.filter((job) => job.id !== jobId));
      setHiddenRemoteIds((prev) => {
        const next = new Set(prev);
        next.delete(jobId);
        return next;
      });
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to remove import.');
    }
  }, [remoteImportRequest]);

  const handleClearFailedRemoteJobs = useCallback(async () => {
    const failedJobs = remoteJobs.filter((job) => job.status === 'failed' || job.status === 'cancelled');
    const results = await Promise.allSettled(
      failedJobs.map((job) => remoteImportRequest<{ success: boolean }>(
        `/api/remote-import/jobs/${encodeURIComponent(job.id)}`,
        { method: 'DELETE' }
      ))
    );
    const removedIds = new Set(
      failedJobs.filter((_, index) => results[index].status === 'fulfilled').map((job) => job.id)
    );
    setRemoteJobs((prev) => prev.filter((job) => !removedIds.has(job.id)));
    setHiddenRemoteIds((prev) => {
      const next = new Set(prev);
      for (const id of removedIds) next.delete(id);
      return next;
    });
    if (results.some((result) => result.status === 'rejected')) {
      setErrorBanner('Some failed or cancelled imports could not be removed. Please try again.');
    }
  }, [remoteJobs, remoteImportRequest]);

  const handleRemoteJobAction = useCallback(
    async (jobId: string, action: 'pause' | 'resume' | 'cancel' | 'retry') => {
      try {
        setErrorBanner(null);
        const data = await remoteImportRequest<{ job: RemoteImportJob }>(
          `/api/remote-import/jobs/${encodeURIComponent(jobId)}/${action}`,
          { method: 'POST' }
        );
        if (data.job) {
          if (action === 'retry') {
            completedRemoteIdsRef.current.delete(data.job.id);
          }
          setHiddenRemoteIds((prev) => {
            if (!prev.has(data.job.id)) return prev;
            const next = new Set(prev);
            next.delete(data.job.id);
            return next;
          });
          setRemoteJobs((prev) => prev.map((j) => (j.id === data.job.id ? data.job : j)));
          if (action === 'resume' || action === 'retry') {
            setUploadPanelMinimized(false);
          }
        }
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : `Unable to ${action} remote import.`);
      }
    },
    [remoteImportRequest]
  );

  const folderMap = useMemo(() => buildFolderMap(folders), [folders]);

  const usedBytes = useMemo(
    () =>
      files
        .filter((f) => !isFileEffectivelyTrashed(f, folderMap))
        .reduce((sum, f) => sum + f.sizeBytes, 0),
    [files, folderMap]
  );

  const storageLimitBytes = profile?.storageLimitBytes || 20 * 1024 * 1024 * 1024;
  const showStorageWarning =
    !quotaWarningDismissed &&
    storageLimitBytes > 0 &&
    usedBytes / storageLimitBytes >= 0.85 &&
    activePage !== 'settings' &&
    activePage !== 'home';

  const trashedCount = useMemo(
    () =>
      folders.filter((f) => isDirectlyTrashedFolder(f)).length +
      files.filter((f) => isFileTrashed(f)).length,
    [folders, files]
  );

  const notifications = useMemo<NotificationItem[]>(() => {
    const prefs = profile?.preferences;
    const allowUploads = prefs?.notifyUploads ?? true;
    const allowTrash = prefs?.notifyTrash ?? true;
    const allowShares = prefs?.notifyShares ?? true;

    const fileItems = files
      .filter((f) => (isFileEffectivelyTrashed(f, folderMap) ? allowTrash : allowUploads))
      .slice(0, 6)
      .map((f) => ({
        id: `f-${f.id}`,
        title: getDisplayFileName(f),
        detail: isFileEffectivelyTrashed(f, folderMap)
          ? 'Moved to Recycle bin'
          : 'Uploaded to Cloud drive',
        createdAt: f.updatedAt,
      }));
    const shareItems = allowShares
      ? shares.slice(0, 4).map((s) => ({
          id: `s-${s.id}`,
          title: 'Share link created',
          detail: `${s.viewCount} views`,
          createdAt: s.createdAt,
        }))
      : [];
    return [...fileItems, ...shareItems].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }, [files, folderMap, shares, profile]);

  const runUploadBatch = async (
    batchItems: Array<{ id: string; file: File; folderId: string | null }>
  ) => {
    if (!profile) {
      setErrorBanner('Sign in is required to upload files.');
      return;
    }
    if (batchItems.length === 0) return;
    setErrorBanner(null);
    setUploadPanelMinimized(false);

    const controller = new AbortController();
    uploadAbortControllerRef.current = controller;

    const folderId = batchItems[0].folderId;
    const filesToUpload = batchItems.map((b) => b.file);

    try {
      const result = await cloudClient.uploadFilesWithProgress(
        profile.id,
        filesToUpload,
        folderId,
        {
          signal: controller.signal,
          onFileState: (idx, state) => {
            const target = batchItems[idx];
            if (!target) return;
            setUploadQueue((prev) =>
              prev.map((item) =>
                item.id === target.id
                  ? {
                      ...item,
                      status: state.status,
                      progressPct: state.progressPct,
                      loadedBytes: state.loadedBytes,
                      error: state.error,
                    }
                  : item
              )
            );
          },
        },
        profile.preferences?.parallelUploads ?? 6
      );

      if (result.uploaded.length > 0) {
        await loadWorkspace(profile.id);
      }
      if (result.failedCount > 0 && result.uploaded.length === 0 && !controller.signal.aborted) {
        setErrorBanner(result.errors[0] || 'File upload failed');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'File upload failed';
      if (!controller.signal.aborted) {
        setErrorBanner(msg);
      }
      const idSet = new Set(batchItems.map((b) => b.id));
      setUploadQueue((prev) =>
        prev.map((item) =>
          idSet.has(item.id)
            ? { ...item, status: 'error', progressPct: 0, loadedBytes: 0, error: msg }
            : item
        )
      );
    } finally {
      if (uploadAbortControllerRef.current === controller) {
        uploadAbortControllerRef.current = null;
      }
    }
  };

  const handleUploadFiles = async (pickedFiles: File[], explicitFolderId?: string | null) => {
    if (!profile) {
      setErrorBanner('Sign in is required to upload files.');
      return;
    }
    if (pickedFiles.length === 0) return;

    const targetFolder =
      explicitFolderId !== undefined ? explicitFolderId : activePage === 'drive' ? currentFolderId : null;
    const batch: TransferQueueItem[] = pickedFiles.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      folderId: targetFolder,
      name: file.name,
      sizeBytes: file.size,
      loadedBytes: 0,
      status: 'uploading',
      progressPct: 0,
    }));

    setUploadQueue((prev) => [...batch, ...prev].slice(0, 40));
    await runUploadBatch(batch);
  };

  const handleDropFiles = (droppedFiles: File[], targetFolderId: string | null) => {
    if (!profile) {
      setErrorBanner('Sign in is required to upload files.');
      return;
    }
    if (droppedFiles.length === 0) return;
    if (shouldSkipDropDestinationPrompt()) {
      void handleUploadFiles(droppedFiles, targetFolderId);
      return;
    }
    setPendingDropPrompt({ files: droppedFiles, initialFolderId: targetFolderId });
  };

  const handleCancelAllUploads = () => {
    uploadAbortControllerRef.current?.abort();
    setUploadQueue((prev) => prev.filter((item) => item.status === 'success'));
    const cancellableRemote = visibleRemoteJobs.filter(
      (j) =>
        j.status === 'waiting' ||
        j.status === 'connecting' ||
        j.status === 'downloading' ||
        j.status === 'uploading' ||
        j.status === 'paused'
    );
    for (const job of cancellableRemote) {
      void handleRemoteJobAction(job.id, 'cancel');
    }
  };

  const handleRetryUploadItem = async (id: string) => {
    const target = uploadQueue.find((u) => u.id === id);
    if (!target || !profile) return;
    setUploadQueue((prev) =>
      prev.map((u) =>
        u.id === id
          ? { ...u, status: 'uploading', progressPct: 0, loadedBytes: 0, error: undefined }
          : u
      )
    );
    await runUploadBatch([{ id: target.id, file: target.file, folderId: target.folderId }]);
  };

  const handleCreateFolder = async (name: string) => {
    if (!profile) return;
    await cloudClient.createFolder(profile.id, name, currentFolderId);
    await loadWorkspace(profile.id);
  };

  const handleRenameSubmit = async (nextName: string) => {
    if (!profile || !renameTarget) return;
    if (renameTarget.kind === 'folder') {
      await cloudClient.updateFolder(renameTarget.id, { name: nextName });
    } else {
      await cloudClient.updateFile(renameTarget.id, { name: nextName });
    }
    await loadWorkspace(profile.id);
  };

  const handleToggleFolderFavorite = async (folder: CloudFolder) => {
    if (!profile) return;
    await cloudClient.updateFolder(folder.id, { isFavorite: !folder.isFavorite });
    await loadWorkspace(profile.id);
  };

  const handleToggleFileFavorite = async (file: CloudFile) => {
    if (!profile) return;
    await cloudClient.updateFile(file.id, { isFavorite: !file.isFavorite });
    await loadWorkspace(profile.id);
  };

  const handleTrashFolder = async (folder: CloudFolder) => {
    if (!profile) return;
    await cloudClient.trashFolder(folder);
    if (currentFolderId === folder.id) setCurrentFolderId(null);
    await loadWorkspace(profile.id);
  };

  const handleTrashFile = async (file: CloudFile) => {
    if (!profile) return;
    await cloudClient.trashFile(file);
    await loadWorkspace(profile.id);
  };

  const handleBulkTrash = async (foldersToTrash: CloudFolder[], filesToTrash: CloudFile[]) => {
    if (!profile) return;
    try {
      for (const folder of foldersToTrash) {
        await cloudClient.trashFolder(folder);
        if (currentFolderId === folder.id) setCurrentFolderId(null);
      }
      for (const file of filesToTrash) {
        await cloudClient.trashFile(file);
      }
      await loadWorkspace(profile.id);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to move items to Recycle bin');
    }
  };

  const handleBulkFavorite = async (
    foldersToUpdate: CloudFolder[],
    filesToUpdate: CloudFile[],
    isFavorite: boolean
  ) => {
    if (!profile) return;
    try {
      for (const folder of foldersToUpdate) {
        if (folder.isFavorite !== isFavorite) {
          await cloudClient.updateFolder(folder.id, { isFavorite });
        }
      }
      for (const file of filesToUpdate) {
        if (file.isFavorite !== isFavorite) {
          await cloudClient.updateFile(file.id, { isFavorite });
        }
      }
      await loadWorkspace(profile.id);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to update favourites');
    }
  };

  const handleMoveItems = async (
    foldersToMove: CloudFolder[],
    filesToMove: CloudFile[],
    targetFolderId: string | null
  ) => {
    if (!profile) return;
    try {
      for (const folder of foldersToMove) {
        await cloudClient.updateFolder(folder.id, { parentId: targetFolderId });
      }
      for (const file of filesToMove) {
        await cloudClient.updateFile(file.id, { folderId: targetFolderId });
      }
      await loadWorkspace(profile.id);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to move selected items');
      throw err;
    }
  };

  const handleCopyItems = async (
    foldersToCopy: CloudFolder[],
    filesToCopy: CloudFile[],
    targetFolderId: string | null
  ) => {
    if (!profile) return;
    try {
      for (const folder of foldersToCopy) {
        await cloudClient.copyFolderToFolder(profile.id, folder, targetFolderId, folders, files);
      }
      for (const file of filesToCopy) {
        await cloudClient.copyFileToFolder(profile.id, file, targetFolderId);
      }
      await loadWorkspace(profile.id);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to copy selected items');
      throw err;
    }
  };

  const handleRestoreFolder = async (folder: CloudFolder) => {
    if (!profile) return;
    await cloudClient.restoreFolder(folder, folders);
    await loadWorkspace(profile.id);
  };

  const handleRestoreFile = async (file: CloudFile) => {
    if (!profile) return;
    await cloudClient.restoreFile(file, folders);
    await loadWorkspace(profile.id);
  };

  const handleDeleteFolderPermanently = async (folder: CloudFolder) => {
    if (!profile) return;
    await cloudClient.deleteFolderPermanently(folder.id, folders, files);
    await loadWorkspace(profile.id);
  };

  const handleDeleteFilePermanently = async (file: CloudFile) => {
    if (!profile) return;
    await cloudClient.deleteFilePermanently(file);
    await loadWorkspace(profile.id);
  };

  const handleEmptyBin = async () => {
    if (!profile) return;
    const trashedFilesList = files.filter((f) => isFileTrashed(f));
    const trashedFoldersList = folders.filter((f) => isFolderTrashed(f, folderMap));
    await cloudClient.emptyRecycleBin(
      profile.id,
      trashedFilesList,
      trashedFoldersList,
      folders,
      files
    );
    await loadWorkspace(profile.id);
  };

  const handleShareFolder = async (folder: CloudFolder) => {
    if (!profile) return;
    setErrorBanner(null);
    const existing = shares.find((s) => s.folderId === folder.id);
    if (existing) {
      let resolvedExisting = existing;
      if (!resolvedExisting.token) {
        setCreatingShare(true);
        try {
          const recovered = await cloudClient.resolveExistingShareToken(existing.id, profile.id);
          if (recovered) {
            resolvedExisting = { ...existing, token: recovered };
            setShares((prev) =>
              prev.map((s) => (s.id === existing.id ? { ...s, token: recovered } : s))
            );
          }
        } catch (err) {
          setErrorBanner(err instanceof Error ? err.message : 'Unable to open share link');
          return;
        } finally {
          setCreatingShare(false);
        }
      }
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      setShareModalData({ share: resolvedExisting, name: folder.name, itemType: 'folder' });
      return;
    }

    setCreatingShare(true);
    try {
      const share = await cloudClient.createShareLink(profile.id, {
        folderId: folder.id,
        itemName: folder.name,
        itemType: 'folder',
        itemSizeBytes: folder.computedSizeBytes || 0,
      });
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      setShareModalData({ share, name: folder.name, itemType: 'folder' });
      void loadWorkspace(profile.id);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to create share link');
    } finally {
      setCreatingShare(false);
    }
  };

  const handleShareFile = async (file: CloudFile) => {
    if (!profile) return;
    setErrorBanner(null);
    const displayName = getDisplayFileName(file);
    const existing = shares.find((s) => s.fileId === file.id);
    if (existing) {
      let resolvedExisting = existing;
      const existingIsPrivate =
        !existing.signedUrl ||
        isPrivatePreviewOrigin(existing.signedUrl.replace(/^https?:\/\//i, '').split('/')[0]);
      if (!resolvedExisting.token || (isPrivatePreviewOrigin() && existingIsPrivate && file.storagePath)) {
        setCreatingShare(true);
        try {
          if (!resolvedExisting.token) {
            const recovered = await cloudClient.resolveExistingShareToken(existing.id, profile.id);
            if (recovered) {
              resolvedExisting = { ...resolvedExisting, token: recovered };
              setShares((prev) =>
                prev.map((s) => (s.id === existing.id ? { ...s, token: recovered } : s))
              );
            }
          }
          if (isPrivatePreviewOrigin() && existingIsPrivate && file.storagePath) {
            const freshSigned = await cloudClient.getFileShareSignedUrl(file.storagePath);
            if (freshSigned) {
              resolvedExisting = { ...resolvedExisting, signedUrl: freshSigned };
            }
          }
        } catch (err) {
          setErrorBanner(err instanceof Error ? err.message : 'Unable to open share link');
          return;
        } finally {
          setCreatingShare(false);
        }
      }
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      setShareModalData({
        share: resolvedExisting,
        name: displayName,
        itemType: file.category || 'other',
      });
      return;
    }

    setCreatingShare(true);
    try {
      const share = await cloudClient.createShareLink(profile.id, {
        fileId: file.id,
        storagePath: file.storagePath,
        itemName: displayName,
        itemType: file.category || 'other',
        itemSizeBytes: file.sizeBytes || 0,
      });
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      setShareModalData({
        share,
        name: displayName,
        itemType: file.category || 'other',
      });
      void loadWorkspace(profile.id);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to create share link');
    } finally {
      setCreatingShare(false);
    }
  };

  const handleDownloadFile = async (file: CloudFile) => {
    try {
      await cloudClient.downloadFile(file);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Download failed');
    }
  };

  const handleOpenPreview = useCallback((file: CloudFile, contextFiles?: CloudFile[]) => {
    setPreviewFile(file);
    setPreviewList(contextFiles && contextFiles.length > 0 ? contextFiles : [file]);
  }, []);

  const handleToggleViewMode = async (next: ViewMode) => {
    setViewMode(next);
    if (profile) {
      try {
        const updated = await cloudClient.updateProfile(profile.id, { defaultView: next });
        setProfile(updated);
      } catch {
        // local UI view already updated
      }
    }
  };

  // Public share route (?share=...)
  if (shareToken) {
    return (
      <PublicShareView
        token={shareToken}
        onBackToApp={() => {
          const url = new URL(window.location.href);
          url.searchParams.delete('share');
          window.history.replaceState({}, '', url.toString());
          setShareToken(null);
        }}
      />
    );
  }

  if (booting) {
    return <SplashScreen stage={bootStage} publicConfig={publicConfig} />;
  }

  // Protected Route Guard: require Supabase sign-in
  if (!profile) {
    return <AuthScreen onAuthenticated={handleAuthenticated} publicConfig={publicConfig} />;
  }

  return (
    <div className="h-[100dvh] w-screen overflow-hidden overflow-x-hidden flex bg-[#141414] text-[#F3F3F3]">
      {activePage === 'home' && (
        <DashboardProfileSidebar
          profile={profile}
          files={files}
          folders={folders}
          shares={shares}
          albums={albums}
          playlists={playlists}
          usedBytes={usedBytes}
          onNavigate={setActivePage}
        />
      )}
      {activePage === 'settings' && (
        <SettingsSidebar
          activeSection={settingsSection}
          onSelectSection={setSettingsSection}
          onBack={() => setActivePage('drive')}
        />
      )}
      <Sidebar
        activePage={activePage}
        onNavigate={(page) => {
          if (page === 'settings') setSettingsDirectKey(0);
          setActivePage(page);
          if (page !== 'drive') setCurrentFolderId(null);
          if (page !== 'devices') setActiveDeviceScopeName(null);
        }}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        profile={profile}
        usedBytes={usedBytes}
        onOpenUpgrade={() => setUpgradeOpen(true)}
        onOpenLanguage={() => setLanguageModalOpen(true)}
        hideDesktop={activePage === 'home' || activePage === 'settings'}
        folders={folders}
        currentFolderId={currentFolderId}
        onSelectFolder={(folderId) => {
          setCurrentFolderId(folderId);
          setActivePage('drive');
          setActiveDeviceScopeName(null);
        }}
      />

      <div className="flex-1 flex flex-col min-w-0 h-full bg-[#141414]">
        <TopHeader
          activePage={activePage}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          scopeActive={scopeActive}
          onToggleScope={() => setScopeActive((v) => !v)}
          deviceScopeName={activePage === 'devices' ? activeDeviceScopeName : null}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onNavigate={(page) => {
            if (page === 'settings') setSettingsDirectKey(0);
            setActivePage(page);
          }}
          activeRightPanel={activeRightPanel}
          onToggleRightPanel={(panel) =>
            setActiveRightPanel((prev) => (prev === panel ? null : panel))
          }
          profile={profile}
          usedBytes={usedBytes}
          notifications={notifications}
          onOpenUpgrade={() => setUpgradeOpen(true)}
          onRefreshWorkspace={async () => {
            await Promise.all([refreshProfile(), loadWorkspace(profile.id)]);
          }}
          onOpenNotificationSettings={() => {
            setSettingsSection('notifications');
            setSettingsDirectKey((k) => k + 1);
            setActivePage('settings');
          }}
          onSignOut={handleSignOut}
          showCompactDriveActions={driveToolbarCollapsed && activePage === 'drive'}
          showCompactNewFolder={driveToolbarCollapsed && activePage === 'drive'}
          onCompactUpload={() => compactFileInputRef.current?.click()}
          onCompactNewFolder={() => setNewFolderOpen(true)}
          showCompactEmptyBin={
            activePage === 'bin' && binToolbarCollapsed && trashedCount > 0
          }
          onCompactEmptyBin={() => setBinConfirmEmptyOpen(true)}
          showCompactDeviceActions={devicesToolbarCollapsed && activePage === 'devices'}
          onCompactAddBackup={() => setDeviceModalKind('backup')}
          onCompactAddSync={() => setDeviceModalKind('sync')}
        />
        <input
          ref={compactFileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const picked = Array.from(e.target.files || []);
            if (picked.length > 0) void handleUploadFiles(picked);
            e.target.value = '';
          }}
        />

        {creatingShare && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[90] px-4 py-2 rounded-[6px] bg-[#242424] border border-[#3A3A3A] text-white text-[13px] font-medium shadow-2xl pointer-events-none">
            Creating share link...
          </div>
        )}

        {errorBanner && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[95] w-[calc(100%-2rem)] max-w-lg px-4 py-3 rounded-[6px] bg-[#2A1215] border border-[#D91B23]/60 text-[#FCA5A5] text-[13px] shadow-2xl flex items-center justify-between gap-3">
            <span className="min-w-0 break-words">{errorBanner}</span>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="text-white/90 hover:text-white text-xs font-semibold shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {showStorageWarning && (
          <div
            data-kc-storage-banner="true"
            role="status"
            className="w-full px-4 md:px-6 py-3 flex items-center justify-between gap-4 border-b shrink-0 bg-[#2B2413] border-[#4A3B19] text-[#F3F3F3]"
          >
            <div className="flex items-start gap-3 min-w-0">
              <AlertCircle
                size={18}
                className="shrink-0 mt-0.5 text-[#F59E0B]"
                data-kc-storage-banner-icon="true"
              />
              <div className="min-w-0">
                <p className="text-[13.5px] font-semibold leading-tight">
                  Your storage is almost full
                </p>
                <p
                  data-kc-storage-banner-sub="true"
                  className="text-[12.5px] text-[#D4C7A3] mt-0.5 leading-snug"
                >
                  To keep uploading files, upgrade to get more storage
                </p>
              </div>
            </div>
            <div className="flex items-center gap-4 shrink-0">
              <button
                type="button"
                data-kc-storage-banner-link="true"
                onClick={() => setUpgradeOpen(true)}
                className="text-[13px] font-semibold underline underline-offset-2 text-[#60A5FA] hover:text-[#93C5FD] whitespace-nowrap transition-colors"
              >
                Upgrade now
              </button>
              <button
                type="button"
                data-kc-storage-banner-close="true"
                onClick={() => setQuotaWarningDismissed(true)}
                aria-label="Dismiss storage warning"
                className="p-1 rounded text-[#D4D4D4] hover:text-white transition-colors"
              >
                <X size={18} />
              </button>
            </div>
          </div>
        )}

        <div className="flex-1 flex min-w-0 min-h-0">
          <div className="flex-1 flex flex-col min-w-0 min-h-0">

        {activePage === 'home' && (
          <HomeDashboardView
            profile={profile}
            folders={folders}
            files={files}
            shares={shares}
            albums={albums}
            playlists={playlists}
            usedBytes={usedBytes}
            onNavigate={setActivePage}
            onOpenUpgrade={() => setUpgradeOpen(true)}
          />
        )}

        {(activePage === 'drive' || activePage === 'recents' || activePage === 'favourites') && (
          <DriveView
            title={
              activePage === 'drive'
                ? 'Cloud drive'
                : activePage === 'recents'
                  ? 'Recents'
                  : 'Favourites'
            }
            mode={activePage}
            folders={folders}
            files={files}
            currentFolderId={currentFolderId}
            onOpenFolder={setCurrentFolderId}
            searchQuery={searchQuery}
            scopeActive={scopeActive}
            viewMode={viewMode}
            onChangeViewMode={handleToggleViewMode}
            loading={workspaceLoading}
            onUploadFiles={handleUploadFiles}
            onDropFiles={handleDropFiles}
            onOpenNewFolder={() => setNewFolderOpen(true)}
            onOpenRemoteImport={
              activePage === 'drive' ? () => setRemoteImportOpen(true) : undefined
            }
            onToggleFolderFavorite={handleToggleFolderFavorite}
            onToggleFileFavorite={handleToggleFileFavorite}
            onRenameFolder={(folder) =>
              setRenameTarget({ kind: 'folder', id: folder.id, name: folder.name })
            }
            onRenameFile={(file) =>
              setRenameTarget({ kind: 'file', id: file.id, name: file.name })
            }
            onTrashFolder={handleTrashFolder}
            onTrashFile={handleTrashFile}
            onBulkTrash={handleBulkTrash}
            onBulkFavorite={handleBulkFavorite}
            onMoveItems={handleMoveItems}
            onCopyItems={handleCopyItems}
            onShareFolder={handleShareFolder}
            onShareFile={handleShareFile}
            onPreviewFile={handleOpenPreview}
            onDownloadFile={handleDownloadFile}
            onAddToAlbum={(file) => setCollectionPickerTarget({ kind: 'album', file })}
            onAddToPlaylist={(file) => setCollectionPickerTarget({ kind: 'playlist', file })}
            toolbarCollapsed={driveToolbarCollapsed}
            onToggleToolbarCollapsed={() =>
              setDriveToolbarCollapsed((prev) => {
                const next = !prev;
                try {
                  window.localStorage.setItem('kadam_drive_toolbar_collapsed_v1', next ? '1' : '0');
                } catch {
                  // ignore
                }
                return next;
              })
            }
            showRecentActivity={profile.preferences?.showRecentActivity ?? true}
            recentActorName={profile.fullName || profile.email.split('@')[0] || 'User'}
            onEnableRecentActivity={async () => {
              const updated = await cloudClient.updatePreferences(
                profile.id,
                { showRecentActivity: true },
                profile.email
              );
              setProfile(updated);
            }}
            onNavigateToDriveFolder={(folderId) => {
              setCurrentFolderId(folderId);
              setActivePage('drive');
            }}
          />
        )}

        {(activePage === 'media' ||
          activePage === 'photos' ||
          activePage === 'videos' ||
          activePage === 'albums' ||
          activePage === 'playlists') && (() => {
          const currentMediaView =
            activePage === 'media'
              ? mediaTab
              : (activePage as 'photos' | 'videos' | 'albums' | 'playlists');

          return (
            <div className="flex-1 flex flex-col min-h-0">
              {activePage === 'media' && (
                <div className="px-4 md:px-6 flex items-center gap-6 border-b border-[#262626] shrink-0">
                  {(
                    [
                      ['timeline', 'Timeline'],
                      ['albums', 'Albums'],
                      ['playlists', 'Playlists'],
                    ] as const
                  ).map(([tabId, label]) => {
                    const active = mediaTab === tabId;
                    return (
                      <button
                        key={tabId}
                        type="button"
                        onClick={() => setMediaTab(tabId)}
                        className={`relative py-3 text-[15px] font-semibold transition-colors whitespace-nowrap ${
                          active ? 'text-white' : 'text-[#A3A3A3] hover:text-white'
                        }`}
                      >
                        {label}
                        {active && (
                          <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-[#D91B23]" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {currentMediaView === 'timeline' ||
              currentMediaView === 'photos' ||
              currentMediaView === 'videos' ? (
                <MediaView
                  kind={currentMediaView === 'timeline' ? 'all' : currentMediaView}
                  files={files}
                  folders={folders}
                  searchQuery={searchQuery}
                  viewMode={viewMode === 'list' ? 'grid' : 'list'}
                  onChangeViewMode={(m) => handleToggleViewMode(m)}
                  onUploadFiles={handleUploadFiles}
                  onPreviewFile={handleOpenPreview}
                  onDownloadFile={handleDownloadFile}
                  onShareFile={handleShareFile}
                  onToggleFavorite={handleToggleFileFavorite}
                  onTrashFile={handleTrashFile}
                  onBulkTrash={async (filesToTrash) => handleBulkTrash([], filesToTrash)}
                  onBulkFavorite={async (filesToUpdate, fav) =>
                    handleBulkFavorite([], filesToUpdate, fav)
                  }
                  onAddToCollection={(file) =>
                    setCollectionPickerTarget({
                      kind: file.category === 'video' ? 'playlist' : 'album',
                      file,
                    })
                  }
                  onAddToCollectionMany={(selectedFiles) =>
                    setCollectionPickerTarget({
                      kind: 'album',
                      files: selectedFiles,
                    })
                  }
                  onOpenFolderInDrive={(folderId) => {
                    setCurrentFolderId(folderId);
                    setActivePage('drive');
                  }}
                />
              ) : (
                <CollectionsView
                  kind={currentMediaView}
                  albums={albums}
                  playlists={playlists}
                  files={files}
                  folders={folders}
                  searchQuery={searchQuery}
                  onCreateAlbum={async (name, description) => {
                    await cloudClient.createAlbum(profile.id, name, description);
                    await loadWorkspace(profile.id);
                  }}
                  onDeleteAlbum={async (id) => {
                    await cloudClient.deleteAlbum(id);
                    await loadWorkspace(profile.id);
                  }}
                  onAddAlbumItem={async (albumId, fileId) => {
                    await cloudClient.addItemToAlbum(profile.id, albumId, fileId);
                    await loadWorkspace(profile.id);
                  }}
                  onRemoveAlbumItem={async (albumId, fileId) => {
                    await cloudClient.removeItemFromAlbum(albumId, fileId);
                    await loadWorkspace(profile.id);
                  }}
                  onCreatePlaylist={async (name, description) => {
                    await cloudClient.createPlaylist(profile.id, name, description);
                    await loadWorkspace(profile.id);
                  }}
                  onDeletePlaylist={async (id) => {
                    await cloudClient.deletePlaylist(id);
                    await loadWorkspace(profile.id);
                  }}
                  onAddPlaylistItem={async (playlistId, fileId) => {
                    await cloudClient.addItemToPlaylist(profile.id, playlistId, fileId);
                    await loadWorkspace(profile.id);
                  }}
                  onRemovePlaylistItem={async (playlistId, fileId) => {
                    await cloudClient.removeItemFromPlaylist(playlistId, fileId);
                    await loadWorkspace(profile.id);
                  }}
                  onPreviewFile={handleOpenPreview}
                />
              )}
            </div>
          );
        })()}

        {activePage === 'shared' && (
          <SharedFilesView
            shares={shares}
            files={files}
            folders={folders}
            searchQuery={searchQuery}
            publicAppUrl={publicConfig.publicAppUrl}
            onTogglePublic={async (share) => {
              try {
                await cloudClient.updateShareLink(share.id, { isPublic: !share.isPublic });
                await loadWorkspace(profile.id);
              } catch (err) {
                setErrorBanner(
                  err instanceof Error ? err.message : 'Unable to update share link'
                );
              }
            }}
            onRevokeShare={async (id) => {
              try {
                await cloudClient.deleteShareLink(id);
                await loadWorkspace(profile.id);
              } catch (err) {
                setErrorBanner(
                  err instanceof Error ? err.message : 'Unable to revoke share link'
                );
              }
            }}
            onRotateShare={async (share) => {
              try {
                const nextToken = await cloudClient.rotateShareLinkToken(share.id, profile.id);
                await loadWorkspace(profile.id);
                return nextToken;
              } catch (err) {
                setErrorBanner(
                  err instanceof Error ? err.message : 'Unable to replace share link'
                );
              }
            }}
            onShareFolder={handleShareFolder}
            onShareFile={handleShareFile}
            onOpenShare={handleOpenShareToken}
          />
        )}

        {activePage === 'devices' && (
          <DeviceCentreView
            devices={profile.preferences?.devices || []}
            dismissedFolderIds={profile.preferences?.dismissedDeviceFolderIds || []}
            folders={folders}
            files={files}
            searchQuery={searchQuery}
            toolbarCollapsed={devicesToolbarCollapsed}
            onToggleToolbarCollapsed={() =>
              setDevicesToolbarCollapsed((prev) => {
                const next = !prev;
                try {
                  window.localStorage.setItem(
                    'kadam_devices_toolbar_collapsed_v1',
                    next ? '1' : '0'
                  );
                } catch {
                  // ignore
                }
                return next;
              })
            }
            modalKind={deviceModalKind}
            onOpenModal={setDeviceModalKind}
            onActiveDeviceNameChange={setActiveDeviceScopeName}
            onSaveDevices={async (nextDevices) => {
              const linkedIds = new Set(
                nextDevices
                  .flatMap((d) => [d.folderId, ...(d.folderIds || [])])
                  .filter((id): id is string => Boolean(id))
              );
              const existingDismissed = profile.preferences?.dismissedDeviceFolderIds || [];
              const cleanedDismissed = existingDismissed.filter((id) => !linkedIds.has(id));
              const updated = await cloudClient.updatePreferences(
                profile.id,
                {
                  devices: nextDevices,
                  ...(cleanedDismissed.length !== existingDismissed.length
                    ? { dismissedDeviceFolderIds: cleanedDismissed }
                    : {}),
                },
                profile.email
              );
              setProfile(updated);
            }}
            onDismissDetectedFolder={async (folderId) => {
              const current = profile.preferences?.dismissedDeviceFolderIds || [];
              if (current.includes(folderId)) return;
              const updated = await cloudClient.updatePreferences(
                profile.id,
                { dismissedDeviceFolderIds: [...current, folderId] },
                profile.email
              );
              setProfile(updated);
            }}
            onCreateFolder={async (name, parentId) => {
              const created = await cloudClient.createFolder(profile.id, name, parentId);
              await loadWorkspace(profile.id);
              return created;
            }}
            onOpenFolderInDrive={(folderId) => {
              setCurrentFolderId(folderId);
              setActivePage('drive');
            }}
            onUploadToFolder={async (pickedFiles, folderId) => {
              await handleUploadFiles(pickedFiles, folderId);
            }}
          />
        )}

        {activePage === 'object-storage' && (
          <div className="flex-1 flex flex-col min-h-0 px-4 md:px-6 pt-3 pb-6 bg-[#161616]">
            <h1 className="text-[15.5px] font-bold text-white mb-4">Object storage</h1>
            <div className="border-t border-[#2E2E2E] pt-10 text-[13px] text-[#8E8E8E]">
              No object storage buckets configured yet.
            </div>
          </div>
        )}

        {activePage === 'bin' && (
          <RecycleBinView
            folders={folders}
            files={files}
            searchQuery={searchQuery}
            binRetentionDays={profile.preferences?.binRetentionDays ?? 7}
            onOpenRetentionSettings={() => {
              setSettingsSection('files');
              setSettingsDirectKey((k) => k + 1);
              setActivePage('settings');
              setTimeout(() => {
                document.getElementById('settings-bin')?.scrollIntoView({
                  behavior: 'smooth',
                  block: 'start',
                });
              }, 80);
            }}
            toolbarCollapsed={binToolbarCollapsed}
            onToggleToolbarCollapsed={() =>
              setBinToolbarCollapsed((prev) => {
                const next = !prev;
                try {
                  window.localStorage.setItem('kadam_bin_toolbar_collapsed_v1', next ? '1' : '0');
                } catch {
                  // ignore
                }
                return next;
              })
            }
            confirmEmptyOpen={binConfirmEmptyOpen}
            onSetConfirmEmptyOpen={setBinConfirmEmptyOpen}
            onRestoreFolder={handleRestoreFolder}
            onRestoreFile={handleRestoreFile}
            onDeleteFolderPermanently={handleDeleteFolderPermanently}
            onDeleteFilePermanently={handleDeleteFilePermanently}
            onEmptyBin={handleEmptyBin}
          />
        )}

        {activePage === 'profile' && (
          <ProfileView
            profile={profile}
            usedBytes={usedBytes}
            fileCount={files.filter((f) => !isFileEffectivelyTrashed(f, folderMap)).length}
            folderCount={folders.filter((f) => !isFolderTrashed(f, folderMap)).length}
            onProfileUpdated={setProfile}
            onBack={() => setActivePage('drive')}
            onOpenUpgrade={() => setUpgradeOpen(true)}
            onRefreshWorkspace={async () => {
              await Promise.all([refreshProfile(), loadWorkspace(profile.id)]);
            }}
            onSignOut={handleSignOut}
          />
        )}

        {activePage === 'settings' && (
          <SettingsView
            profile={profile}
            files={files}
            folders={folders}
            shares={shares}
            usedBytes={usedBytes}
            storageBucket={publicConfig.storageBucket}
            activeSection={settingsSection}
            onSelectSection={setSettingsSection}
            directSectionKey={settingsDirectKey}
            onBackToDrive={() => setActivePage('drive')}
            onNavigate={setActivePage}
            onOpenUpgrade={() => setUpgradeOpen(true)}
            onProfileUpdated={(updated) => {
              setProfile(updated);
              setViewMode(updated.defaultView);
              setAppDateFormatMode(updated.preferences?.dateFormat || 'locale');
              setAppLanguageMode(updated.preferences?.language || 'en');
            }}
            onSignOut={handleSignOut}
          />
        )}
          </div>
          <RightPanel
            panel={activeRightPanel}
            profile={profile}
            notifications={notifications}
            onClose={() => setActiveRightPanel(null)}
            onNavigate={setActivePage}
            onProfileUpdated={setProfile}
          />
        </div>
      </div>

      {/* Transfers Drawer & Expanded Transfers Modal */}
      <TransfersPanel
        queue={uploadQueue}
        remoteJobs={visibleRemoteJobs}
        minimized={uploadPanelMinimized}
        expandedModal={transfersExpandedModal}
        onToggleMinimized={() => setUploadPanelMinimized((m) => !m)}
        onSetExpandedModal={setTransfersExpandedModal}
        onRetryItem={(id) => void handleRetryUploadItem(id)}
        onCancelAll={handleCancelAllUploads}
        onPauseRemoteJob={(id) => void handleRemoteJobAction(id, 'pause')}
        onResumeRemoteJob={(id) => void handleRemoteJobAction(id, 'resume')}
        onCancelRemoteJob={(id) => void handleRemoteJobAction(id, 'cancel')}
        onRetryRemoteJob={(id) => void handleRemoteJobAction(id, 'retry')}
        onDismissRemoteJob={handleDismissFailedRemoteJob}
        onClearFailedRemoteJobs={handleClearFailedRemoteJobs}
        onCloseDrawer={() => {
          setTransfersExpandedModal(false);
          setUploadQueue([]);
          setHiddenRemoteIds((prev) => {
            const next = new Set(prev);
            for (const job of remoteJobs) {
              if (
                job.status === 'completed' ||
                job.status === 'failed' ||
                job.status === 'cancelled'
              ) {
                next.add(job.id);
              }
            }
            return next;
          });
        }}
      />

      <RemoteImportModal
        open={remoteImportOpen}
        folders={folders}
        initialFolderId={currentFolderId}
        remainingQuotaBytes={Math.max(0, storageLimitBytes - usedBytes)}
        storageLimitBytes={storageLimitBytes}
        onClose={() => setRemoteImportOpen(false)}
        onCreateFolder={async (name, parentId) => {
          const created = await cloudClient.createFolder(profile.id, name, parentId);
          await loadWorkspace(profile.id);
          return created;
        }}
        onInspectUrl={handleInspectRemoteUrl}
        onResolvePage={handleResolveRemotePage}
        onSearchTitle={handleSearchMovieTitle}
        onStartImport={handleStartRemoteImport}
      />

      <UploadDestinationModal
        open={Boolean(pendingDropPrompt)}
        files={pendingDropPrompt?.files || []}
        folders={folders}
        initialFolderId={pendingDropPrompt?.initialFolderId ?? null}
        onClose={() => setPendingDropPrompt(null)}
        onCreateFolder={async (name, parentId) => {
          const created = await cloudClient.createFolder(profile.id, name, parentId);
          await loadWorkspace(profile.id);
          return created;
        }}
        onConfirmUpload={(picked, targetFolderId) => {
          void handleUploadFiles(picked, targetFolderId);
        }}
      />

      {/* Modals */}
      <NewFolderModal
        open={newFolderOpen}
        onClose={() => setNewFolderOpen(false)}
        onSubmit={handleCreateFolder}
      />

      <RenameModal
        initialName={renameTarget?.name ?? null}
        label={renameTarget?.kind || 'item'}
        onClose={() => setRenameTarget(null)}
        onSubmit={handleRenameSubmit}
      />

      <FilePreviewModal
        file={
          previewFile
            ? files.find((f) => f.id === previewFile.id) || previewFile
            : null
        }
        files={previewList}
        onSelectFile={setPreviewFile}
        onClose={() => setPreviewFile(null)}
        onDownload={handleDownloadFile}
        onShareFile={handleShareFile}
        onToggleFavorite={handleToggleFileFavorite}
        onTrashFile={handleTrashFile}
        onAddToCollection={(file) =>
          setCollectionPickerTarget({
            kind: file.category === 'video' || file.category === 'audio' ? 'playlist' : 'album',
            file,
          })
        }
      />

      <ShareModal
        share={
          shareModalData
            ? (() => {
                const live = shares.find((s) => s.id === shareModalData.share.id);
                if (!live) return shareModalData.share;
                const liveSignedIsPrivate =
                  !live.signedUrl ||
                  isPrivatePreviewOrigin(live.signedUrl.replace(/^https?:\/\//i, '').split('/')[0]);
                return {
                  ...live,
                  token: live.token || shareModalData.share.token,
                  signedUrl: !liveSignedIsPrivate
                    ? live.signedUrl
                    : shareModalData.share.signedUrl || live.signedUrl,
                };
              })()
            : null
        }
        itemName={shareModalData?.name || ''}
        itemType={shareModalData?.itemType || 'other'}
        publicAppUrl={publicConfig.publicAppUrl}
        onTogglePublic={async (share) => {
          await cloudClient.updateShareLink(share.id, { isPublic: !share.isPublic });
          await loadWorkspace(profile.id);
        }}
        onRevokeShare={async (id) => {
          await cloudClient.deleteShareLink(id);
          await loadWorkspace(profile.id);
        }}
        onRotateToken={async (share) => {
          const nextToken = await cloudClient.rotateShareLinkToken(share.id, profile.id);
          setShareModalData((prev) =>
            prev && prev.share.id === share.id
              ? { ...prev, share: { ...prev.share, token: nextToken } }
              : prev
          );
          await loadWorkspace(profile.id);
          return nextToken;
        }}
        onOpenShare={(token) => {
          setPreviewFile(null);
          handleOpenShareToken(token);
        }}
        onClose={() => setShareModalData(null)}
      />

      <CollectionPickerModal
        target={collectionPickerTarget}
        albums={albums}
        playlists={playlists}
        onClose={() => setCollectionPickerTarget(null)}
        onSelectAlbum={async (albumId, fileId) => {
          await cloudClient.addItemToAlbum(profile.id, albumId, fileId);
          await loadWorkspace(profile.id);
        }}
        onSelectPlaylist={async (playlistId, fileId) => {
          await cloudClient.addItemToPlaylist(profile.id, playlistId, fileId);
          await loadWorkspace(profile.id);
        }}
        onSelectAlbumMany={async (albumId, fileIds) => {
          for (const fileId of fileIds) {
            await cloudClient.addItemToAlbum(profile.id, albumId, fileId);
          }
          await loadWorkspace(profile.id);
        }}
        onSelectPlaylistMany={async (playlistId, fileIds) => {
          for (const fileId of fileIds) {
            await cloudClient.addItemToPlaylist(profile.id, playlistId, fileId);
          }
          await loadWorkspace(profile.id);
        }}
      />

      <UpgradeModal
        open={upgradeOpen}
        profile={profile}
        onClose={() => setUpgradeOpen(false)}
        onSelectPlan={async (planName) => {
          const updated = await cloudClient.updateProfile(profile.id, { planName });
          setProfile(updated);
        }}
      />

      <LanguageModal
        open={languageModalOpen}
        selectedLanguage={profile.preferences?.language || 'en'}
        onClose={() => setLanguageModalOpen(false)}
        onSelectLanguage={async (code) => {
          setAppLanguageMode(code);
          try {
            const updated = await cloudClient.updatePreferences(
              profile.id,
              { language: code },
              profile.email
            );
            setProfile(updated);
          } catch (err) {
            setErrorBanner(err instanceof Error ? err.message : 'Unable to save language');
          }
        }}
      />
    </div>
  );
}
