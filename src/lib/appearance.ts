export type AppearanceMode = 'system' | 'light' | 'dark';

/**
 * Applies the selected appearance to the document and keeps system mode in sync
 * with the operating system preference.
 */
export function applyAppearance(mode: AppearanceMode): () => void {
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');

  const update = () => {
    const resolved = mode === 'system' ? (media.matches ? 'dark' : 'light') : mode;
    root.dataset.theme = resolved;
    root.dataset.appearance = mode;
    root.style.colorScheme = resolved;
  };

  update();
  if (mode !== 'system') return () => {};

  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
}
