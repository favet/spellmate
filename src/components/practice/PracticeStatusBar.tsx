import { Flag } from 'lucide-react';
import { DAILY_BANDS } from '../../../shared/daily';
import { formatDurationSec } from './types';
import type { AttemptResultDTO, PracticeMode, ProfileDTO, PromptWordDTO } from '../../../shared/types';

interface PracticeStatusBarProps {
  mode: PracticeMode;
  profile: ProfileDTO;
  current: PromptWordDTO | null;
  result: AttemptResultDTO | null;
  targetCount: number | null;
  sessionStep: number;
  streak: number;
  sessionAcc: number | null;
  dailyScore: number;
  dailyResults: Array<boolean | null>;
  liveElapsedMs: number;
  showSlots: boolean;
  isCurrentFlagged: boolean;
  flagMenuOpen: boolean;
  onToggleContext: () => void;
  onToggleSlots: () => void;
  onToggleFlagMenu: () => void;
  onFlagReason: (reason: string) => void;
}

export function PracticeStatusBar({
  mode,
  profile,
  current,
  result,
  targetCount,
  sessionStep,
  streak,
  sessionAcc,
  dailyScore,
  dailyResults,
  liveElapsedMs,
  showSlots,
  isCurrentFlagged,
  flagMenuOpen,
  onToggleContext,
  onToggleSlots,
  onToggleFlagMenu,
  onFlagReason,
}: PracticeStatusBarProps) {
  const activeDailyIdx = result ? Math.max(0, sessionStep - 1) : sessionStep;

  return (
    <>
      <div className="mt-7 flex w-full items-center justify-between gap-3 text-[11px] text-[#6e7380]">
        <div className="tabular-nums flex items-center gap-3.5">
          {mode === 'daily' && current ? (
            <>
              <span className="text-[#e2b714]">{dailyScore.toLocaleString()}</span>
              <span className="font-mono text-[10px] text-[#9ba0ad]">
                {current.dailyBandLabel} · +{current.dailyPoints}
              </span>
              <span className="text-[#585d6b]">{formatDurationSec(liveElapsedMs)}</span>
            </>
          ) : (
            <>
              {targetCount !== null && (
                <span className="text-[#d8dadf]">
                  {Math.min(sessionStep + (result ? 0 : 1), targetCount)}/{targetCount}
                </span>
              )}
              {streak >= 2 && <span className="text-[#e2b714]">{streak}×</span>}
              {sessionAcc !== null && <span>{sessionAcc}%</span>}
              {mode === 'adaptive' && current?.selectionReason && (
                <span className="font-mono text-[10px] text-[#4e5360]">{current.selectionReason}</span>
              )}
            </>
          )}
        </div>

        {current && (
          <div className="flex items-center gap-3.5">
            <button
              onClick={onToggleContext}
              className={`transition ${profile.prefs.showContext !== false ? 'text-[#e2b714]' : 'hover:text-[#d8dadf]'}`}
              title="toggle automatic sentence/definition context"
            >
              {profile.prefs.showContext !== false ? 'context' : 'audio only'}
            </button>
            <button
              onClick={onToggleSlots}
              className={`transition ${showSlots ? 'text-[#e2b714]' : 'hover:text-[#d8dadf]'}`}
              title="toggle length slots"
            >
              {showSlots ? `${current.length}ch` : 'slots'}
            </button>
            <span
              className="text-[#6e7380]"
              title={
                current.audio.source === 'kokoro_ipa'
                  ? 'IPA-locked Kokoro-82M synthesis'
                  : current.audio.attribution
              }
            >
              {current.audio.source === 'kokoro_ipa' ? 'synth' : 'human'}
            </span>

            <div className="relative">
              <button
                type="button"
                disabled={isCurrentFlagged}
                onClick={onToggleFlagMenu}
                title="flag bad audio — skips & excludes word (F2)"
                className={`flex items-center gap-1 transition ${
                  isCurrentFlagged ? 'text-[#d96b6b]' : 'hover:text-[#d96b6b]'
                }`}
              >
                <Flag size={11} />
                <span>{isCurrentFlagged ? 'flagged' : 'flag audio'}</span>
              </button>
              {flagMenuOpen && !isCurrentFlagged && (
                <div className="absolute right-0 z-20 mt-2 w-44 rounded border border-[#2c303a] bg-[#1e2026] py-1 text-[11px] shadow-lg">
                  <button
                    type="button"
                    onClick={() => onFlagReason('mispronounced')}
                    className="block w-full px-3 py-1.5 text-left text-[#d8dadf] transition hover:bg-[#252830] hover:text-[#d96b6b]"
                  >
                    mispronounced
                  </button>
                  <button
                    type="button"
                    onClick={() => onFlagReason('bad_accent_or_noise')}
                    className="block w-full px-3 py-1.5 text-left text-[#d8dadf] transition hover:bg-[#252830] hover:text-[#d9a441]"
                  >
                    bad accent / noise
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 15-word escalating ramp strip for Daily */}
      {mode === 'daily' && (
        <div className="mt-3 flex w-full items-center justify-center gap-2">
          {DAILY_BANDS.map((b, bi) => {
            const start = bi * 3;
            return (
              <div key={b.band} className="flex flex-1 gap-1">
                {Array.from({ length: b.count }).map((_, i) => {
                  const idx = start + i;
                  const state = dailyResults[idx];
                  const isCurrent = idx === activeDailyIdx && dailyResults.length <= idx;
                  const color =
                    state === true
                      ? 'bg-[#68c29e]'
                      : state === false
                        ? 'bg-[#d96b6b]'
                        : state === null
                          ? 'bg-[#464a55]'
                          : isCurrent
                            ? 'bg-[#e2b714]'
                            : 'bg-[#252830]';
                  return (
                    <span
                      key={idx}
                      title={`${b.label} (+${b.points})`}
                      className={`h-[3px] flex-1 rounded-[1px] transition-colors ${color}`}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
