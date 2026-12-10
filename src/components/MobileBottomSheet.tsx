import { ReactNode, useEffect } from 'react';
import { X } from 'lucide-react';

interface MobileBottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  ariaLabel?: string;
  children: ReactNode;
}

export function MobileBottomSheet({
  open,
  onClose,
  title,
  ariaLabel,
  children,
}: MobileBottomSheetProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 md:hidden flex items-end justify-center"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel || title}
    >
      <div
        className="fixed inset-0 bg-black/65 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full max-h-[88dvh] bg-[#1E1E1E] rounded-t-[20px] border-t border-[#2E2E2E] shadow-2xl flex flex-col overflow-hidden pb-[max(16px,env(safe-area-inset-bottom))]">
        <div className="px-5 pt-4 pb-1 flex items-center justify-between gap-3 shrink-0">
          {title ? (
            <h2 className="text-[16px] font-semibold text-white truncate">{title}</h2>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="w-11 h-11 -mr-2 rounded-full flex items-center justify-center text-[#D4D4D4] hover:text-white active:bg-[#2C2C2C] transition-colors"
          >
            <X size={22} strokeWidth={1.75} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 pb-2">{children}</div>
      </div>
    </div>
  );
}

export function MobileRadioCircle({ selected }: { selected: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`w-[22px] h-[22px] rounded-full border-[1.75px] flex items-center justify-center shrink-0 transition-colors ${
        selected ? 'border-white' : 'border-[#8E8E8E]'
      }`}
    >
      {selected && <span className="w-[10px] h-[10px] rounded-full bg-white" />}
    </span>
  );
}
