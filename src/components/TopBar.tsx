import { Menu, Plus } from 'lucide-react';
import { TRANSLATIONS, type UILanguage } from '../i18n';
import type { SectionId } from '../types';

interface TopBarProps {
  activeSection: SectionId;
  language: UILanguage;
  onOpenMobileMenu: () => void;
  onNewVideo: () => void;
}

export function TopBar({
  activeSection,
  language,
  onOpenMobileMenu,
  onNewVideo,
}: TopBarProps) {
  const t = TRANSLATIONS[language];

  return (
    <header className="sticky top-0 z-30 flex items-center justify-between gap-4 px-4 sm:px-6 py-1.5 sm:py-3.5 bg-[#090A0F]/90 backdrop-blur-md border-b border-white/[0.08]">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation"
          className="lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.06] shrink-0"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-2 text-sm min-w-0">
          <span className="text-slate-500 hidden sm:inline whitespace-nowrap shrink-0">
            {t.brand}
          </span>
          <span className="text-slate-600 hidden sm:inline" aria-hidden="true">
            /
          </span>
          <h1 className="font-display text-base font-semibold text-white truncate">
            {t.nav[activeSection]}
          </h1>
        </div>
      </div>

      <div className="flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={onNewVideo}
          className="inline-flex items-center gap-2 px-4 min-h-[44px] py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>{t.newVideo}</span>
        </button>
      </div>
    </header>
  );
}
