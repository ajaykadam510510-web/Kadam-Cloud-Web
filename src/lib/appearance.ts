export type AppearanceMode = 'system' | 'light' | 'dark';

/**
 * Applies the selected appearance globally. The palette is defined centrally
 * in index.css so components share one set of design tokens.
 */
export function applyAppearance(mode: AppearanceMode): () => void {
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');

  const update = () => {
    const resolved = mode === 'system' ? (media.matches ? 'dark' : 'light') : mode;
    root.dataset.theme = resolved;
    root.dataset.appearance = mode;
    root.style.colorScheme = resolved;
    root.classList.toggle('dark', resolved === 'dark');
  };

  update();
  if (mode !== 'system') return () => {};

  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
}
