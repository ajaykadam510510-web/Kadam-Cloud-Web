export const KADAM_CLOUD_LOGO_SRC =
  '/assets/aistudio/Glossy_White_Cloud-K_Logo_on_Crimson_Waves_3ed9ddec.png';

interface KadamCloudMarkProps {
  size?: 'sm' | 'md' | 'lg';
  ring?: boolean;
}

export function KadamCloudMark({ size = 'md', ring }: KadamCloudMarkProps) {
  const showRing = ring ?? size !== 'sm';

  const sizeClass =
    size === 'lg'
      ? 'w-16 h-16 rounded-[18px]'
      : size === 'md'
        ? 'w-10 h-10 rounded-[12px]'
        : 'w-7 h-7 rounded-[8px]';

  const ringClass = showRing
    ? size === 'lg'
      ? 'ring-[6px] ring-[#D91E36]/15'
      : 'ring-4 ring-[#D91E36]/15'
    : 'ring-1 ring-white/10';

  return (
    <div
      className={`${sizeClass} ${ringClass} overflow-hidden bg-[#B10024] shadow-sm shrink-0`}
    >
      <img
        src={KADAM_CLOUD_LOGO_SRC}
        alt="Kadam Cloud logo"
        className="w-full h-full object-cover scale-[1.09] select-none"
        draggable={false}
      />
    </div>
  );
}
