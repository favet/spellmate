import { Volume2 } from 'lucide-react';
import { ModeBar } from './ModeBar';
import type { PracticeMode, ProfileDTO } from '../../../shared/types';

interface PreStartViewProps {
  profile: ProfileDTO;
  mode: PracticeMode;
  focusPatternId?: string;
  focusOrigin?: string;
  onModeChange: (mode: PracticeMode, opts?: { focusPatternId?: string; focusOrigin?: string }) => void;
  onStart: (overrideMode?: PracticeMode) => void;
}

export function PreStartView({
  profile,
  mode,
  focusPatternId,
  focusOrigin,
  onModeChange,
  onStart,
}: PreStartViewProps) {
  const needsPlacement = !profile.placementCompleted && profile.totalAttempts < 5;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center px-5 pt-10 pb-16">
      <ModeBar
        mode={mode}
        focusPatternId={focusPatternId}
        focusOrigin={focusOrigin}
        onModeChange={onModeChange}
      />

      <div className="flex flex-1 flex-col items-center justify-center py-16 text-center">
        <button
          onClick={() => onStart()}
          aria-label="Start session"
          className="group flex h-20 w-20 items-center justify-center rounded-full border border-[#2c303a] text-[#d8dadf] transition hover:border-[#e2b714] hover:text-[#e2b714] active:scale-95"
        >
          <Volume2 size={28} />
        </button>

        <button
          onClick={() => onStart()}
          className="mt-6 text-sm text-[#9ba0ad] transition hover:text-[#e2b714]"
        >
          {mode === 'placement'
            ? 'start placement (12)'
            : mode === 'blitz'
              ? 'start blitz (20)'
              : mode === 'daily'
                ? 'start daily (10)'
                : 'start'}
        </button>

        {needsPlacement && mode !== 'placement' && (
          <button
            onClick={() => {
              onStart('placement');
              onModeChange('placement');
            }}
            className="mt-3 text-xs text-[#6e7380] underline decoration-[#2c303a] underline-offset-4 transition hover:text-[#e2b714]"
          >
            calibrate level (12 words)
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[11px] text-[#464a55]">
        <span><kbd>enter</kbd> start</span>
        <span><kbd>tab</kbd> replay</span>
        <span><kbd>↓</kbd> 0.8×</span>
        <span><kbd>shift+tab</kbd> define</span>
        <span><kbd>↑</kbd> cloze</span>
        <span><kbd>esc</kbd> reveal</span>
        <span><kbd>f2</kbd> flag</span>
      </div>
    </div>
  );
}
