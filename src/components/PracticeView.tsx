import { useRef } from 'react';
import { Loader2, Volume2 } from 'lucide-react';
import { api } from '../api';
import { getTargetCountForMode, usePracticeSession } from '../hooks/usePracticeSession';
import { usePracticeShortcuts } from '../hooks/usePracticeShortcuts';
import { ModeBar } from './practice/ModeBar';
import { PracticeStatusBar } from './practice/PracticeStatusBar';
import { PreStartView } from './practice/PreStartView';
import { RevealPanel } from './practice/RevealPanel';
import { SessionSummary } from './practice/SessionSummary';
import type { PracticeMode, ProfileDTO } from '../../shared/types';

interface PracticeViewProps {
  profile: ProfileDTO;
  mode: PracticeMode;
  focusPatternId?: string;
  focusOrigin?: string;
  onModeChange: (mode: PracticeMode, opts?: { focusPatternId?: string; focusOrigin?: string }) => void;
  onProfileChange: (p: ProfileDTO) => void;
  onOpenStats: () => void;
}

const SPEED_OPTIONS = [0.8, 1, 1.2] as const;

export function PracticeView({
  profile,
  mode,
  focusPatternId,
  focusOrigin,
  onModeChange,
  onProfileChange,
  onOpenStats,
}: PracticeViewProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const s = usePracticeSession({
    profile,
    mode,
    focusPatternId,
    focusOrigin,
    onProfileChange,
    inputRef,
  });

  usePracticeShortcuts({
    started: s.started,
    summaryOpen: s.summaryOpen,
    emptyCorpus: s.emptyCorpus,
    flagMenuOpen: s.flagMenuOpen,
    result: s.result,
    retypeMode: s.retypeMode,
    inputRef,
    onModeChange,
    onStart: s.startSession,
    onAdvanceNext: s.advanceNext,
    onReplay: s.handleReplay,
    onHint: s.handleHint,
    onFlagAudio: () => s.handleFlagAudio(),
    onCloseFlagMenu: () => s.setFlagMenuOpen(false),
    onSubmit: s.handleSubmit,
    onRecordKeystroke: s.recordKeystroke,
  });

  const handleInputBlur = () => {
    if (s.summaryOpen || s.emptyCorpus) return;
    window.setTimeout(() => {
      if (document.querySelector('[role="dialog"]')) return;
      const active = document.activeElement as HTMLElement | null;
      const isInteractive =
        active &&
        (active.tagName === 'BUTTON' ||
          active.tagName === 'A' ||
          active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT');
      if (!isInteractive && inputRef.current && !inputRef.current.disabled) {
        inputRef.current.focus();
      }
    }, 0);
  };

  if (!s.started) {
    return (
      <PreStartView
        profile={profile}
        mode={mode}
        focusPatternId={focusPatternId}
        focusOrigin={focusOrigin}
        dailyDate={s.dailyDate}
        dailyNumber={s.dailyNumber}
        myDaily={s.myDailyStatus}
        onModeChange={onModeChange}
        onStart={s.startSession}
      />
    );
  }

  if (s.summaryOpen) {
    return (
      <SessionSummary
        profile={profile}
        mode={mode}
        focusPatternId={focusPatternId}
        focusOrigin={focusOrigin}
        dailyDate={s.dailyDate}
        dailyNumber={s.dailyNumber}
        dailyScore={s.dailyScore}
        dailyResults={s.dailyResults}
        dailyRank={s.dailyRank}
        dailyAlreadyRecorded={s.dailyAlreadyRecorded}
        bestStreak={s.bestStreak}
        sessionStats={s.sessionStats}
        sessionLog={s.sessionLog}
        onModeChange={onModeChange}
        onStart={s.startSession}
        onOpenStats={onOpenStats}
        onReplayUrl={(url) => s.audio.play(url, false, s.playbackRate)}
        onFlagAudio={s.handleFlagAudio}
      />
    );
  }

  if (s.emptyCorpus) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center px-5 pt-10">
        <ModeBar
          mode={mode}
          focusPatternId={focusPatternId}
          focusOrigin={focusOrigin}
          onModeChange={onModeChange}
        />
        <div className="py-24 text-center">
          <div className="text-sm text-[#d9a441]">no playable clips in this filter</div>
          <p className="mt-2 text-xs text-[#6e7380]">
            enable synth audio in words, or switch back to adaptive.
          </p>
          <button
            onClick={() => onModeChange('adaptive')}
            className="mt-6 text-xs text-[#e2b714] underline underline-offset-4"
          >
            adaptive
          </button>
        </div>
      </div>
    );
  }

  const targetCount = getTargetCountForMode(mode);
  const sessionAcc =
    s.sessionStats.total > 0 ? Math.round((s.sessionStats.correct / s.sessionStats.total) * 100) : null;
  const isCurrentFlagged = s.current ? s.flaggedAudioIds.has(s.current.audio.id) : false;

  return (
    <div
      className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center px-5 pt-8 pb-12 sm:pt-10"
      onClick={(e) => {
        const el = e.target as HTMLElement | null;
        if (!el || el.closest('button, a, input, textarea, select')) return;
        if (s.flagMenuOpen) s.setFlagMenuOpen(false);
        if (document.querySelector('[role="dialog"]')) return;
        inputRef.current?.focus();
      }}
    >
      <ModeBar
        mode={mode}
        focusPatternId={focusPatternId}
        focusOrigin={focusOrigin}
        onModeChange={onModeChange}
      />

      <PracticeStatusBar
        mode={mode}
        profile={profile}
        current={s.current}
        result={s.result}
        targetCount={targetCount}
        sessionStep={s.sessionStep}
        streak={s.streak}
        sessionAcc={sessionAcc}
        dailyScore={s.dailyScore}
        dailyResults={s.dailyResults}
        liveElapsedMs={s.liveElapsedMs}
        showSlots={s.showSlots}
        isCurrentFlagged={isCurrentFlagged}
        flagMenuOpen={s.flagMenuOpen}
        onToggleContext={async () => {
          try {
            const next = await api.updatePrefs({ showContext: !profile.prefs.showContext });
            onProfileChange(next);
          } catch (err: unknown) {
            s.setErrorMsg(err instanceof Error ? err.message : 'failed to update preference');
          }
          inputRef.current?.focus();
        }}
        onToggleSlots={s.toggleSlots}
        onToggleFlagMenu={() => s.setFlagMenuOpen((v) => !v)}
        onFlagReason={(reason) => s.current && s.handleFlagAudio(s.current.audio.id, reason, true)}
      />

      {/* Center workspace */}
      <div className="mt-10 flex w-full flex-col items-center sm:mt-14">
        <button
          onClick={() => s.handleReplay()}
          disabled={!s.current || s.loading}
          aria-label="Play word audio"
          className={`flex h-20 w-20 items-center justify-center rounded-full border transition active:scale-95 ${
            s.audio.isPlaying
              ? 'border-[#e2b714] text-[#e2b714]'
              : 'border-[#2c303a] text-[#d8dadf] hover:border-[#e2b714]/70 hover:text-[#e2b714]'
          }`}
        >
          {s.loading ? (
            <Loader2 size={24} className="animate-spin text-[#e2b714]" />
          ) : s.audio.isPlaying ? (
            <div className="flex h-6 items-end gap-[3px]" aria-hidden="true">
              <span className="eq-bar" />
              <span className="eq-bar" />
              <span className="eq-bar" />
              <span className="eq-bar" />
            </div>
          ) : (
            <Volume2 size={28} />
          )}
        </button>

        {/* Minimal inline speed switcher */}
        <div className="mt-3 flex items-center gap-3 text-[11px]">
          {SPEED_OPTIONS.map((rate) => (
            <button
              key={rate}
              type="button"
              onClick={() => {
                s.setPlaybackRate(rate);
                if (s.current) s.handleReplay(rate);
              }}
              className={`tabular-nums transition ${
                s.playbackRate === rate
                  ? 'text-[#e2b714]'
                  : 'text-[#464a55] hover:text-[#9ba0ad]'
              }`}
            >
              {rate}×
            </button>
          ))}
          {s.replays > 0 && <span className="tabular-nums text-[#464a55]">· {s.replays}× played</span>}
        </div>

        {/* Automatic non-spoiler context: prefer clean definition over blanked sentences (except homophones) */}
        {s.current && !s.result && profile.prefs.showContext !== false && (
          <div className="mt-5 max-w-lg space-y-1 text-center font-sans text-xs leading-relaxed">
            {s.current.isHomophone && s.current.contextSentence ? (
              <p className="text-[#9ba0ad]">
                {s.current.pos && (
                  <span className="mr-1.5 font-mono text-[10px] text-[#6e7380]">{s.current.pos}</span>
                )}
                “{s.current.contextSentence}”
              </p>
            ) : s.current.contextDefinition ? (
              <p className="text-[#9ba0ad]">
                {s.current.pos && (
                  <span className="mr-1.5 font-mono text-[10px] text-[#6e7380]">{s.current.pos}</span>
                )}
                {s.current.contextDefinition}
              </p>
            ) : null}
            {s.current.isHomophone && (
              <p className="font-mono text-[10px] text-[#78b7d9]">homophone — context shown</p>
            )}
          </div>
        )}

        {s.current?.isHomophone &&
          s.current.homophoneClue &&
          !s.result &&
          profile.prefs.showContext === false && (
            <div className="mt-5 max-w-md text-center font-sans text-xs text-[#78b7d9]">
              {s.current.homophoneClue}
            </div>
          )}

        {(s.defHint || s.sentHint) && !s.result && (
          <div className="animate-in mt-4 max-w-md space-y-1 text-center font-sans text-xs text-[#9ba0ad]">
            {s.defHint && <p>{s.defHint}</p>}
            {s.sentHint && <p className="italic text-[#6e7380]">“{s.sentHint}”</p>}
          </div>
        )}

        {s.showSlots && s.current && !s.result && (
          <div className="mt-5 flex flex-wrap justify-center gap-1" aria-label={`${s.current.length} chars`}>
            {Array.from({ length: Math.min(s.current.length, 24) }).map((_, i) => (
              <span
                key={i}
                className={`h-[2px] w-3 transition-colors ${
                  i < s.typed.length ? 'bg-[#e2b714]' : 'bg-[#2c303a]'
                }`}
              />
            ))}
          </div>
        )}

        {/* Typing Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            s.handleSubmit(false);
          }}
          className="mt-7 w-full max-w-md"
        >
          {s.retypeMode && s.result && (
            <div className="mb-3 flex flex-col items-center gap-1.5">
              <div className="text-[11px] text-[#d9a441]">
                retype to confirm{s.retypeError ? <span className="ml-2 text-[#d96b6b]">mismatch</span> : null}
              </div>
              <div className="flex flex-wrap justify-center text-sm tracking-widest">
                {s.result.reveal.headword.split('').map((ch, idx) => {
                  const tCh = s.typed.toLowerCase()[idx];
                  const ok = tCh !== undefined && tCh === ch.toLowerCase();
                  const bad = tCh !== undefined && tCh !== ch.toLowerCase();
                  return (
                    <span
                      key={idx}
                      className={ok ? 'text-[#68c29e]' : bad ? 'text-[#d96b6b]' : 'text-[#464a55]'}
                    >
                      {ch === ' ' ? '\u00A0' : ch}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          <div
            key={`${s.shakeTick}-${s.flashOkTick}`}
            className={`relative ${
              s.shakeTick > 0 && (s.retypeError || (s.result && !s.result.isCorrect && !s.retypeMode))
                ? 'animate-shake'
                : ''
            }`}
          >
            <input
              ref={inputRef}
              type="text"
              value={s.typed}
              onChange={s.handleInputChange}
              onBlur={handleInputBlur}
              disabled={s.submitting}
              readOnly={Boolean(s.result && !s.retypeMode)}
              placeholder={s.retypeMode ? s.result?.reveal.headword : ''}
              autoFocus
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="done"
              aria-label="Spell the word"
              className={`typing-input w-full border-b-2 bg-transparent px-2 py-3 text-center text-2xl tracking-wide outline-none transition sm:text-3xl ${
                s.retypeError
                  ? 'border-[#d96b6b] text-[#d96b6b]'
                  : s.result && !s.retypeMode
                    ? s.result.isCorrect
                      ? 'border-[#68c29e]/55 text-[#68c29e]'
                      : 'border-[#d96b6b]/55 text-[#d96b6b]/85 line-through decoration-[#d96b6b]/50'
                    : s.retypeMode
                      ? 'border-[#d9a441] text-[#d8dadf]'
                      : s.flashOkTick > 0 && !s.typed
                        ? 'border-[#68c29e] text-[#e5e7ec]'
                        : 'border-[#e2b714] text-[#e5e7ec]'
              }`}
            />
          </div>

          {!s.result && s.lastCorrectFeedback && (
            <div className="animate-in mt-3 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[11px] text-[#6e7380]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#68c29e]" />
              <span className={s.lastCorrectFeedback.flagged ? 'line-through text-[#585d6b]' : 'text-[#9ba0ad]'}>
                {s.lastCorrectFeedback.headword}
              </span>
              <span className="tabular-nums font-medium text-[#68c29e]">
                {s.lastCorrectFeedback.flagged ? 'excluded' : s.lastCorrectFeedback.label}
              </span>
              {s.lastCorrectFeedback.pauseChar && !s.lastCorrectFeedback.flagged && (
                <span className="text-[#585d6b]">
                  · paused at <span className="font-mono text-[#d9a441]">‘{s.lastCorrectFeedback.pauseChar}’</span>
                </span>
              )}
              {s.lastCorrectFeedback.note && !s.lastCorrectFeedback.flagged && (
                <span className="text-[#78b7d9]">· {s.lastCorrectFeedback.note}</span>
              )}
              {!s.lastCorrectFeedback.flagged && (
                <button
                  type="button"
                  onClick={() => s.handleFlagAudio(s.lastCorrectFeedback!.audioId, 'bad_pronunciation', false)}
                  className="text-[#464a55] transition hover:text-[#d96b6b]"
                >
                  · flag
                </button>
              )}
            </div>
          )}

          {s.result && (
            <RevealPanel
              result={s.result}
              mode={mode}
              overrideUsed={s.overrideUsed}
              overrideNote={s.overrideNote}
              onOverrideTypo={s.handleOverrideTypo}
            />
          )}

          {/* Action controls */}
          <div className="mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-[11px] text-[#6e7380]">
            <button type="button" onClick={() => s.handleReplay()} className="transition hover:text-[#d8dadf]">
              replay
            </button>
            {!s.result && s.current?.hintAvailable.definition && (
              <button
                type="button"
                onClick={() => s.handleHint('definition')}
                disabled={Boolean(s.defHint)}
                className="transition hover:text-[#d8dadf] disabled:text-[#353942]"
              >
                define
              </button>
            )}
            {!s.result && s.current?.hintAvailable.sentence && (
              <button
                type="button"
                onClick={() => s.handleHint('sentence')}
                disabled={Boolean(s.sentHint)}
                className="transition hover:text-[#d8dadf] disabled:text-[#353942]"
              >
                cloze
              </button>
            )}
            {!s.result && (
              <button
                type="button"
                onClick={() => s.handleSubmit(true)}
                disabled={s.submitting}
                className="transition hover:text-[#d96b6b]"
              >
                reveal
              </button>
            )}
            <button
              type="submit"
              disabled={s.submitting}
              className="text-[#e2b714] transition hover:text-white disabled:opacity-50"
            >
              {s.result && !s.retypeMode ? 'next' : s.retypeMode ? 'confirm' : 'submit'}
            </button>
          </div>
        </form>

        {s.flagNotice && <p className="mt-4 text-[11px] text-[#78b7d9]">{s.flagNotice}</p>}
        {(s.errorMsg || s.audio.audioError) && (
          <p className="mt-4 text-[11px] text-[#d96b6b]">{s.errorMsg || s.audio.audioError}</p>
        )}
      </div>
    </div>
  );
}
