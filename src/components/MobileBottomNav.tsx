import { Cloud, Images, MonitorSmartphone, Share2, Trash2 } from 'lucide-react';
import { AppPage } from '../types/cloud';

interface MobileBottomNavProps {
  activePage: AppPage;
  onNavigate: (page: AppPage) => void;
}

export function MobileBottomNav({ activePage, onNavigate }: MobileBottomNavProps) {
  if (activePage === 'profile' || activePage === 'settings') {
    return null;
  }

  const isMedia =
    activePage === 'media' ||
    activePage === 'photos' ||
    activePage === 'videos' ||
    activePage === 'albums' ||
    activePage === 'playlists';

  const isDrive =
    activePage === 'drive' || activePage === 'recents' || activePage === 'favourites';

  const items: Array<{
    id: AppPage;
    label: string;
    active: boolean;
    icon: typeof Cloud;
  }> = [
    { id: 'drive', label: 'Drive', active: isDrive, icon: Cloud },
    { id: 'media', label: 'Media', active: isMedia, icon: Images },
    { id: 'shared', label: 'Shared', active: activePage === 'shared', icon: Share2 },
    { id: 'devices', label: 'Devices', active: activePage === 'devices', icon: MonitorSmartphone },
    { id: 'bin', label: 'Bin', active: activePage === 'bin', icon: Trash2 },
  ];

  return (
    <nav
      aria-label="Mobile navigation"
      className="md:hidden fixed bottom-0 inset-x-0 z-30 h-[56px] bg-[#161616]/95 backdrop-blur-md border-t border-[#262626] grid grid-cols-5 items-center pb-[env(safe-area-inset-bottom)]"
    >
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onNavigate(item.id)}
            aria-current={item.active ? 'page' : undefined}
            className={`h-full min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors relative ${
              item.active ? 'text-white' : 'text-[#8E8E8E] active:text-white'
            }`}
          >
            {item.active && (
              <span className="absolute top-0 w-7 h-[2px] rounded-full bg-[#D91B23]" />
            )}
            <Icon size={20} strokeWidth={item.active ? 2.1 : 1.75} />
            <span className={`text-[10.5px] leading-none ${item.active ? 'font-semibold' : 'font-medium'}`}>
              {item.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
