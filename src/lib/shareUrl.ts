import type { SharedLink } from '../types/cloud.ts';

export function isPrivatePreviewOrigin(originOrHost?: string): boolean {
  const host = (
    originOrHost ||
    (typeof window !== 'undefined' ? window.location.hostname : '')
  ).toLowerCase();
  return host.startsWith('ais-dev-') || host.startsWith('ais-pre-');
}

export function getPublicShareUrl(
  share: SharedLink,
  publicAppUrl?: string | null
): {
  url: string;
  hasToken: boolean;
  isDirectSignedFallback: boolean;
  isPrivatePreviewOnly: boolean;
} {
  const configuredBase = (publicAppUrl || '').trim().replace(/\/+$/, '');
  const currentOrigin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';

  const targetBase =
    configuredBase && !isPrivatePreviewOrigin(configuredBase.replace(/^https?:\/\//i, ''))
      ? configuredBase
      : currentOrigin;

  const cleanToken = (share.token || '').trim();
  const directUrl = (share.signedUrl || '').trim();
  const isExternalDirectUrl =
    /^https?:\/\//i.test(directUrl) &&
    !isPrivatePreviewOrigin(directUrl.replace(/^https?:\/\//i, '').split('/')[0]);

  if (!cleanToken) {
    if (isExternalDirectUrl) {
      return {
        url: directUrl,
        hasToken: false,
        isDirectSignedFallback: true,
        isPrivatePreviewOnly: false,
      };
    }
    return {
      url: '',
      hasToken: false,
      isDirectSignedFallback: false,
      isPrivatePreviewOnly: false,
    };
  }

  const appShareUrl = `${targetBase}/?share=${encodeURIComponent(cleanToken)}`;
  const targetIsPrivatePreview = isPrivatePreviewOrigin(
    targetBase.replace(/^https?:\/\//i, '').split('/')[0]
  );

  if (!targetIsPrivatePreview) {
    return {
      url: appShareUrl,
      hasToken: true,
      isDirectSignedFallback: false,
      isPrivatePreviewOnly: false,
    };
  }

  if (isExternalDirectUrl) {
    return {
      url: directUrl,
      hasToken: true,
      isDirectSignedFallback: true,
      isPrivatePreviewOnly: false,
    };
  }

  return {
    url: appShareUrl,
    hasToken: true,
    isDirectSignedFallback: false,
    isPrivatePreviewOnly: true,
  };
}
