import { Flag } from 'lucide-react';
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
  showSlots,
  isCurrentFlagged,
  flagMenuOpen,
  onToggleContext,
  onToggleSlots,
  onToggleFlagMenu,
  onFlagReason,
}: PracticeStatusBarProps) {
  const progressPct =
    targetCount !== null ? Math.min(100, Math.round((sessionStep / targetCount) * 100)) : null;

  return (
    <>
      <div className="mt-7 flex w-full items-center justify-between gap-3 text-[11px] text-[#6e7380]">
        <div className="tabular-nums flex items-center gap-3.5">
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
                title="flag bad audio (F2)"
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

      {progressPct !== null && (
        <div className="mt-2 h-px w-full bg-[#252830]">
          <div
            className="h-full bg-[#e2b714] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      )}
    </>
  );
}
