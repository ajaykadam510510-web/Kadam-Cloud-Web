import { useEffect, useMemo, useState } from 'react';
import { Globe, Search, X } from 'lucide-react';
import { INTERNATIONAL_LANGUAGES, trLabel } from '../lib/i18n';
import { MobileRadioCircle } from './MobileBottomSheet';

interface LanguageModalProps {
  open: boolean;
  selectedLanguage: string;
  onSelectLanguage: (code: string) => Promise<void> | void;
  onClose: () => void;
}

export function LanguageModal({
  open,
  selectedLanguage,
  onSelectLanguage,
  onClose,
}: LanguageModalProps) {
  const [query, setQuery] = useState('');
  const [savingCode, setSavingCode] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setSavingCode(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const filteredLanguages = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return INTERNATIONAL_LANGUAGES;
    return INTERNATIONAL_LANGUAGES.filter(
      (lang) =>
        lang.name.toLowerCase().includes(q) ||
        lang.nativeName.toLowerCase().includes(q) ||
        lang.code.toLowerCase().includes(q)
    );
  }, [query]);

  if (!open) return null;

  const activeCode = (selectedLanguage || 'en').trim().toLowerCase();

  const handlePick = async (code: string) => {
    setSavingCode(code);
    try {
      await onSelectLanguage(code);
      onClose();
    } finally {
      setSavingCode(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[75] flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={trLabel(selectedLanguage, 'selectLanguage')}
    >
      <div
        className="fixed inset-0 bg-black/70 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <div className="relative z-10 w-full sm:max-w-[440px] max-h-[86dvh] sm:max-h-[80dvh] bg-[#1E1E1E] border-t sm:border border-[#2E2E2E] rounded-t-[20px] sm:rounded-[14px] shadow-2xl flex flex-col overflow-hidden pb-[max(12px,env(safe-area-inset-bottom))] sm:pb-2">
        {/* Header */}
        <div className="px-5 pt-4 pb-3 flex items-center justify-between gap-3 border-b border-[#292929] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Globe size={19} className="text-[#E5E5E5] shrink-0" />
            <h2 className="text-[16px] font-semibold text-white truncate">
              {trLabel(selectedLanguage, 'selectLanguage')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-10 h-10 -mr-2 rounded-full flex items-center justify-center text-[#B3B3B3] hover:text-white active:bg-[#2C2C2C] transition-colors shrink-0"
          >
            <X size={20} strokeWidth={1.8} />
          </button>
        </div>

        {/* Search input */}
        <div className="px-5 pt-3 pb-2 shrink-0">
          <div className="h-[40px] bg-[#141414] border border-[#323232] focus-within:border-[#666666] rounded-[8px] px-3 flex items-center gap-2">
            <Search size={16} className="text-[#8E8E8E] shrink-0" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={trLabel(selectedLanguage, 'searchLanguages')}
              aria-label={trLabel(selectedLanguage, 'searchLanguages')}
              className="flex-1 min-w-0 bg-transparent text-[14px] text-white placeholder-[#7A7A7A] outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear"
                className="p-1 text-[#8E8E8E] hover:text-white"
              >
                <X size={15} />
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Language List */}
        <div className="flex-1 overflow-y-auto px-3 py-1">
          {filteredLanguages.length === 0 ? (
            <p className="py-10 text-center text-[13.5px] text-[#8E8E8E]">
              {trLabel(selectedLanguage, 'noLanguagesFound')}
            </p>
          ) : (
            <div className="space-y-0.5" role="radiogroup">
              {filteredLanguages.map((lang) => {
                const isSelected = lang.code.toLowerCase() === activeCode;
                const isBusy = savingCode === lang.code;
                return (
                  <button
                    key={lang.code}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    disabled={savingCode !== null}
                    onClick={() => void handlePick(lang.code)}
                    className={`w-full min-h-[52px] px-3 py-2 rounded-[10px] flex items-center justify-between gap-3 text-left transition-colors ${
                      isSelected
                        ? 'bg-[#2A2A2A] text-white'
                        : 'text-[#EAEAEA] hover:bg-[#252525] active:bg-[#2A2A2A]'
                    } disabled:opacity-60`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-[15px] font-medium text-white truncate leading-snug">
                        {lang.nativeName}
                      </p>
                      {lang.name !== lang.nativeName && (
                        <p className="text-[12.5px] text-[#9A9A9A] truncate mt-0.5">
                          {lang.name}
                        </p>
                      )}
                    </div>
                    {isBusy ? (
                      <span className="w-[22px] h-[22px] rounded-full border-2 border-[#555555] border-t-white animate-spin shrink-0" />
                    ) : (
                      <MobileRadioCircle selected={isSelected} />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
