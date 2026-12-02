import {
  BookOpen,
  Clapperboard,
  Cpu,
  Download,
  FileText,
  Film,
  FolderKanban,
  Home,
  Image as ImageIcon,
  Library,
  MessageSquare,
  Mic,
  Music,
  Scissors,
  Settings,
  UserCheck,
  X,
} from 'lucide-react';
import { TRANSLATIONS, type UILanguage } from '../i18n';
import type { SectionId } from '../types';

interface SidebarProps {
  activeSection: SectionId;
  onSelect: (section: SectionId) => void;
  language: UILanguage;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{ id: SectionId; icon: typeof Home }> = [
  { id: 'home', icon: Home },
  { id: 'dialogue', icon: MessageSquare },
  { id: 'create', icon: Film },
  { id: 'music-video', icon: Clapperboard },
  { id: 'images', icon: ImageIcon },
  { id: 'story', icon: BookOpen },
  { id: 'script', icon: FileText },
  { id: 'voice', icon: Mic },
  { id: 'my-voice', icon: UserCheck },
  { id: 'music', icon: Music },
  { id: 'editor', icon: Scissors },
  { id: 'projects', icon: FolderKanban },
  { id: 'library', icon: Library },
  { id: 'export-center', icon: Download },
  { id: 'models', icon: Cpu },
  { id: 'settings', icon: Settings },
];

const MOBILE_BOTTOM_TABS: Array<{ id: SectionId; label: string; icon: typeof Home }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'dialogue', label: 'Dialogue', icon: MessageSquare },
  { id: 'create', label: 'Create', icon: Film },
  { id: 'my-voice', label: 'My Voice', icon: UserCheck },
  { id: 'projects', label: 'Projects', icon: FolderKanban },
];

export function Sidebar({
  activeSection,
  onSelect,
  language,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const t = TRANSLATIONS[language];

  const content = (
    <div className="flex h-full flex-col bg-[#0D0F16] border-e border-white/[0.08]">
      <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.08]">
        <button
          type="button"
          onClick={() => {
            onSelect('home');
            onCloseMobile();
          }}
          className="font-display text-base font-semibold tracking-tight text-white whitespace-nowrap shrink-0 text-start min-h-[44px] flex items-center"
        >
          {t.brand}
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation"
          className="lg:hidden p-2.5 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06]"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
        {NAV_ITEMS.map(({ id, icon: Icon }) => {
          const active = activeSection === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                onSelect(id);
                onCloseMobile();
              }}
              className={`w-full flex items-center gap-3 px-3 min-h-[44px] py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/30'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.04] border border-transparent'
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 ${
                  active ? 'text-indigo-400' : 'text-slate-500'
                }`}
              />
              <span className="truncate">{t.nav[id]}</span>
            </button>
          );
        })}
      </nav>

      <div className="px-4 py-3 border-t border-white/[0.06] text-xs text-slate-500 flex items-center justify-between">
        <span>Free Online Studio</span>
        <span className="font-mono-tabular">10s Clips</span>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-64 shrink-0 h-screen sticky top-0">
        {content}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <div className="relative w-72 max-w-[85vw] h-full z-10">{content}</div>
        </div>
      )}

      {/* Thumb-friendly Android / mobile bottom tab bar */}
      <nav
        aria-label="Mobile quick navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 h-14 bg-[#0D0F16]/95 backdrop-blur-md border-t border-white/[0.08] flex items-center justify-around px-1"
      >
        {MOBILE_BOTTOM_TABS.map(({ id, label, icon: Icon }) => {
          const active = activeSection === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              className={`flex flex-col items-center justify-center min-h-[44px] min-w-[56px] px-2 rounded-lg text-[11px] font-medium transition-colors ${
                active
                  ? 'text-indigo-300 bg-indigo-600/15'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className={`w-4 h-4 mb-0.5 ${active ? 'text-indigo-400' : 'text-slate-400'}`} />
              <span className="truncate max-w-[64px]">{label}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
}
