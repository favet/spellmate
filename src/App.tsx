import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { PracticeView } from './components/PracticeView';
import { StatsView } from './components/StatsView';
import { WordsView } from './components/WordsView';
import { AttributionModal } from './components/AttributionModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { LeaderboardView } from './components/LeaderboardView';
import { AuthModal } from './components/AuthModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import type { PracticeMode, ProfileDTO } from '../shared/types';

type Tab = 'practice' | 'stats' | 'board' | 'words';

export default function App() {
  const [tab, setTab] = useState<Tab>('practice');
  const [profile, setProfile] = useState<ProfileDTO | null>(null);
  const [mode, setMode] = useState<PracticeMode>('adaptive');
  const [focusPatternId, setFocusPatternId] = useState<string | undefined>();
  const [focusOrigin, setFocusOrigin] = useState<string | undefined>();
  const [showLicenses, setShowLicenses] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showAuth, setShowAuth] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const loadProfile = useCallback(() => {
    setLoadErr(null);
    api
      .getProfile()
      .then(setProfile)
      .catch((err) => setLoadErr(err.message));
  }, []);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F1') {
        e.preventDefault();
        setShowShortcuts((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const switchMode = (nextMode: PracticeMode, opts?: { focusPatternId?: string; focusOrigin?: string }) => {
    setMode(nextMode);
    setFocusPatternId(opts?.focusPatternId);
    setFocusOrigin(opts?.focusOrigin);
    setTab('practice');
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#18191d] text-[#d8dadf]">
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-5 pt-6 pb-2">
        <button
          onClick={() => switchMode('adaptive')}
          className="flex items-center gap-2 text-lg font-semibold tracking-tight transition hover:opacity-90"
        >
          <span className="h-2 w-2 rounded-[2px] bg-[#e2b714]" />
          <span>
            <span className="text-white">spell</span>
            <span className="text-[#6e7380]">.favet.net</span>
          </span>
        </button>

        <nav className="flex items-center gap-4 text-xs sm:gap-5">
          {(['practice', 'stats', 'board', 'words'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`transition ${
                tab === t
                  ? 'text-[#e2b714]'
                  : 'text-[#6e7380] hover:text-[#d8dadf]'
              }`}
            >
              {t}
            </button>
          ))}
          {profile && (
            <button
              onClick={() => setShowAuth(true)}
              title={
                profile.handle
                  ? `@${profile.handle} (${profile.rating} ±${profile.rd})`
                  : `rating ${profile.rating} ±${profile.rd} — click to claim handle`
              }
              className="tabular-nums hidden text-[#6e7380] transition hover:text-[#d8dadf] sm:inline"
            >
              {profile.handle ? `@${profile.handle}` : 'sign in'}
            </button>
          )}
        </nav>
      </header>

      <main className="flex flex-1 flex-col">
        <ErrorBoundary>
          {loadErr ? (
          <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-5 py-24 text-center text-xs">
            <span className="text-[#d96b6b]">{loadErr}</span>
            <button
              onClick={loadProfile}
              className="text-[#9ba0ad] underline underline-offset-4 hover:text-[#d8dadf]"
            >
              retry
            </button>
          </div>
        ) : !profile ? (
          <div className="mx-auto px-5 py-28 text-xs text-[#464a55]">loading...</div>
        ) : tab === 'practice' ? (
          <PracticeView
            profile={profile}
            mode={mode}
            focusPatternId={focusPatternId}
            focusOrigin={focusOrigin}
            onModeChange={switchMode}
            onProfileChange={setProfile}
            onOpenStats={() => setTab('stats')}
          />
        ) : tab === 'stats' ? (
          <StatsView
            onDrillPattern={(patternId) => switchMode('crucible', { focusPatternId: patternId })}
            onDrillOrigin={(origin) => switchMode('crucible', { focusOrigin: origin })}
            onPracticeList={() => switchMode('list')}
          />
        ) : tab === 'board' ? (
          <LeaderboardView
            profile={profile}
            onStartDaily={() => switchMode('daily')}
            onOpenAuth={() => setShowAuth(true)}
          />
        ) : (
          <WordsView
            profile={profile}
            onProfileChange={setProfile}
            onPracticeList={() => switchMode('list')}
          />
        )}
        </ErrorBoundary>
      </main>

      <footer className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-5 py-5 text-[11px] text-[#464a55]">
        <span>en-US · variants accepted</span>
        <div className="flex items-center gap-5">
          <button onClick={() => setShowShortcuts(true)} className="transition hover:text-[#9ba0ad]">
            shortcuts
          </button>
          <button onClick={() => setShowLicenses(true)} className="transition hover:text-[#9ba0ad]">
            licenses
          </button>
        </div>
      </footer>

      {showLicenses && <AttributionModal onClose={() => setShowLicenses(false)} />}
      {showShortcuts && <ShortcutsModal onClose={() => setShowShortcuts(false)} />}
      {showAuth && profile && (
        <AuthModal
          profile={profile}
          onProfileChange={setProfile}
          onClose={() => setShowAuth(false)}
        />
      )}
    </div>
  );
}
