import { useState } from 'react';
import { Check, Copy, Volume2 } from 'lucide-react';
import { DAILY_BANDS, DAILY_MAX_SCORE, formatDailyShareText } from '../../../shared/daily';
import { ModeBar } from './ModeBar';
import { formatDurationSec } from './types';
import type { MyDailySummaryDTO, PracticeMode, ProfileDTO } from '../../../shared/types';

interface PreStartViewProps {
  profile: ProfileDTO;
  mode: PracticeMode;
  focusPatternId?: string;
  focusOrigin?: string;
  dailyDate?: string;
  dailyNumber?: number;
  myDaily?: MyDailySummaryDTO | null;
  onModeChange: (mode: PracticeMode, opts?: { focusPatternId?: string; focusOrigin?: string }) => void;
  onStart: (overrideMode?: PracticeMode) => void;
}

export function PreStartView({
  mode,
  focusPatternId,
  focusOrigin,
  dailyDate,
  dailyNumber,
  myDaily,
  onModeChange,
  onStart,
}: PreStartViewProps) {
  const [copied, setCopied] = useState(false);

  const handleCopyLocked = () => {
    if (!myDaily) return;
    const text = formatDailyShareText({
      dailyNumber: myDaily.dailyNumber,
      score: myDaily.score,
      maxScore: myDaily.maxScore,
      correct: myDaily.correct,
      total: myDaily.total,
      elapsedMs: myDaily.elapsedMs,
      results: myDaily.results,
    });
    navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center px-5 pt-10 pb-16">
      <ModeBar
        mode={mode}
        focusPatternId={focusPatternId}
        focusOrigin={focusOrigin}
        onModeChange={onModeChange}
      />

      <div className="flex flex-1 flex-col items-center justify-center py-12 text-center">
        {mode === 'daily' && (
          <div className="mb-7 w-full max-w-sm space-y-4">
            <div className="text-[11px] uppercase tracking-widest text-[#6e7380]">
              daily{dailyNumber ? ` #${dailyNumber}` : ''}
              {dailyDate ? ` · ${dailyDate}` : ''}
            </div>

            {/* 5-rung ramp preview */}
            <div className="flex items-center justify-center gap-2.5">
              {DAILY_BANDS.map((b) => (
                <div key={b.band} className="flex flex-col items-center gap-1.5">
                  <div className="flex gap-1">
                    {Array.from({ length: b.count }).map((_, i) => (
                      <span
                        key={i}
                        className="h-2.5 w-2.5 rounded-[2px] bg-[#2c303a]"
                        style={{ opacity: 0.45 + b.band * 0.11 }}
                      />
                    ))}
                  </div>
                  <span className="font-mono text-[9px] text-[#585d6b]">{b.points}</span>
                </div>
              ))}
            </div>

            <p className="text-[11px] text-[#6e7380]">
              15 escalating words · +500 perfect bonus · {DAILY_MAX_SCORE.toLocaleString()} max
            </p>

            {myDaily && (
              <div className="rounded-md border border-[#2c303a] bg-[#1e2026]/80 px-4 py-3 text-left">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="tabular-nums text-base font-semibold text-[#e2b714]">
                    {myDaily.score.toLocaleString()}
                    <span className="ml-1 text-[11px] font-normal text-[#6e7380]">
                      / {myDaily.maxScore.toLocaleString()}
                    </span>
                  </span>
                  <span className="tabular-nums text-[11px] text-[#9ba0ad]">
                    {myDaily.correct}/{myDaily.total} · {formatDurationSec(myDaily.elapsedMs)}
                    {myDaily.rank ? ` · #${myDaily.rank}` : ''}
                  </span>
                </div>
                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {DAILY_BANDS.map((b, bi) => {
                      const start = bi * 3;
                      return (
                        <div key={b.band} className="flex gap-0.5">
                          {myDaily.results.slice(start, start + b.count).map((ok, i) => (
                            <span
                              key={i}
                              className={`h-2 w-2 rounded-[2px] ${
                                ok === true
                                  ? 'bg-[#68c29e]'
                                  : ok === null
                                    ? 'bg-[#464a55]'
                                    : 'bg-[#d96b6b]'
                              }`}
                            />
                          ))}
                        </div>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyLocked}
                    className="flex items-center gap-1 text-[11px] text-[#68c29e] transition hover:text-white"
                  >
                    {copied ? <Check size={11} /> : <Copy size={11} />}
                    <span>{copied ? 'copied' : 'share'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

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
          {mode === 'daily'
            ? myDaily
              ? 'practice replay (score locked)'
              : 'start daily (15)'
            : 'start'}
        </button>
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
