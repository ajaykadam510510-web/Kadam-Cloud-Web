import { SharedLink } from '../types/cloud';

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

  const appShareUrl = `${targetBase}/?share=${encodeURIComponent(share.token)}`;
  const targetIsPrivatePreview = isPrivatePreviewOrigin(
    targetBase.replace(/^https?:\/\//i, '').split('/')[0]
  );

  if (!targetIsPrivatePreview) {
    return {
      url: appShareUrl,
      isDirectSignedFallback: false,
      isPrivatePreviewOnly: false,
    };
  }

  const directUrl = (share.signedUrl || '').trim();
  const isExternalDirectUrl =
    /^https?:\/\//i.test(directUrl) &&
    !isPrivatePreviewOrigin(directUrl.replace(/^https?:\/\//i, '').split('/')[0]);

  if (isExternalDirectUrl) {
    return {
      url: directUrl,
      isDirectSignedFallback: true,
      isPrivatePreviewOnly: false,
    };
  }

  return {
    url: appShareUrl,
    isDirectSignedFallback: false,
    isPrivatePreviewOnly: true,
  };
}
