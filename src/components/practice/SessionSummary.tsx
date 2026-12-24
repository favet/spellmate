import { useState } from 'react';
import { Check, Copy, Flag, Volume2 } from 'lucide-react';
import { ModeBar } from './ModeBar';
import { formatDurationSec, type SessionLogItem } from './types';
import type { PracticeMode, ProfileDTO } from '../../../shared/types';

interface SessionSummaryProps {
  profile: ProfileDTO;
  mode: PracticeMode;
  focusPatternId?: string;
  focusOrigin?: string;
  dailyDate?: string;
  bestStreak: number;
  sessionStats: {
    correct: number;
    total: number;
    elapsedMsSum: number;
    startRating: number;
  };
  sessionLog: SessionLogItem[];
  onModeChange: (mode: PracticeMode, opts?: { focusPatternId?: string; focusOrigin?: string }) => void;
  onStart: (overrideMode?: PracticeMode) => void;
  onOpenStats: () => void;
  onReplayUrl: (url: string) => void;
  onFlagAudio: (audioId: number, reason: string, isCurrentWord: boolean) => void;
}

export function SessionSummary({
  profile,
  mode,
  focusPatternId,
  focusOrigin,
  dailyDate,
  bestStreak,
  sessionStats,
  sessionLog,
  onModeChange,
  onStart,
  onOpenStats,
  onReplayUrl,
  onFlagAudio,
}: SessionSummaryProps) {
  const [copiedShare, setCopiedShare] = useState(false);

  const acc = sessionStats.total > 0 ? Math.round((sessionStats.correct / sessionStats.total) * 100) : 0;
  const avgMs = sessionStats.total > 0 ? sessionStats.elapsedMsSum / sessionStats.total : 0;
  const delta = Math.round(profile.rating - sessionStats.startRating);

  const handleCopyShare = () => {
    const label = mode === 'daily' ? `daily ${dailyDate ?? ''}`.trim() : mode;
    const squares = sessionLog.map((item) => (item.isCorrect ? '🟩' : '🟥')).join('');
    const timePart = sessionStats.elapsedMsSum > 0 ? ` in ${formatDurationSec(sessionStats.elapsedMsSum)}` : '';
    const text = `spell.favet.net ${label}: ${sessionStats.correct}/${sessionStats.total}${timePart}\n${squares}`;
    navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopiedShare(true);
    setTimeout(() => setCopiedShare(false), 1800);
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center px-5 pt-10 pb-16">
      <ModeBar
        mode={mode}
        focusPatternId={focusPatternId}
        focusOrigin={focusOrigin}
        onModeChange={onModeChange}
      />

      <div className="animate-in flex flex-1 flex-col items-center justify-center py-12">
        <div className="text-[11px] uppercase tracking-widest text-[#6e7380]">
          {mode === 'placement'
            ? 'placement complete'
            : mode === 'daily'
              ? 'daily 10 complete'
              : 'blitz complete'}
        </div>

        <div className="tabular-nums mt-8 grid grid-cols-2 gap-x-10 gap-y-6 text-center sm:grid-cols-4">
          <div>
            <div className="text-3xl font-semibold text-[#e2b714]">{acc}%</div>
            <div className="mt-1 text-[11px] text-[#6e7380]">acc</div>
          </div>
          <div>
            <div className="text-3xl font-semibold text-[#d8dadf]">
              {avgMs > 0 ? `${(avgMs / 1000).toFixed(1)}s` : '—'}
            </div>
            <div className="mt-1 text-[11px] text-[#6e7380]">
              {sessionStats.elapsedMsSum > 0 ? `${formatDurationSec(sessionStats.elapsedMsSum)} total` : 'avg'}
            </div>
          </div>
          <div>
            <div className="text-3xl font-semibold text-[#d8dadf]">{bestStreak}</div>
            <div className="mt-1 text-[11px] text-[#6e7380]">streak</div>
          </div>
          <div>
            <div className="text-3xl font-semibold text-[#d8dadf]">
              {Math.round(profile.rating)}
            </div>
            <div className={`mt-1 text-[11px] ${delta >= 0 ? 'text-[#68c29e]' : 'text-[#d96b6b]'}`}>
              {delta >= 0 ? `+${delta}` : delta}
            </div>
          </div>
        </div>

        <div className="mt-10 flex flex-wrap items-center justify-center gap-7 text-xs">
          <button
            onClick={() => {
              onStart('adaptive');
              onModeChange('adaptive');
            }}
            className="text-[#e2b714] transition hover:text-white"
          >
            continue
          </button>
          {sessionLog.length > 0 && (
            <button
              type="button"
              onClick={handleCopyShare}
              className="flex items-center gap-1.5 text-[#68c29e] transition hover:text-white"
            >
              {copiedShare ? <Check size={12} /> : <Copy size={12} />}
              <span>{copiedShare ? 'copied' : 'share'}</span>
            </button>
          )}
          <button
            onClick={() => onStart(mode)}
            className="text-[#6e7380] transition hover:text-[#d8dadf]"
          >
            again
          </button>
          <button
            onClick={onOpenStats}
            className="text-[#6e7380] transition hover:text-[#d8dadf]"
          >
            stats
          </button>
        </div>

        {sessionLog.length > 0 && (
          <div className="mt-10 w-full max-w-lg border-t border-[#252830] pt-5 text-left">
            <div className="mb-3 flex items-center justify-between text-[11px] text-[#6e7380]">
              <span>review clips — flag bad audio</span>
              <span className="tabular-nums">{sessionLog.filter((i) => i.flagged).length} flagged</span>
            </div>
            <div className="max-h-72 space-y-1 overflow-y-auto pr-1">
              {sessionLog.map((item, idx) => (
                <div
                  key={`${item.wordId}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs transition hover:bg-[#1a1c22]"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        item.isCorrect ? 'bg-[#68c29e]' : 'bg-[#d96b6b]'
                      }`}
                    />
                    <span className="truncate text-[#d8dadf]">{item.headword}</span>
                    <span className="shrink-0 text-[10px] text-[#464a55]">
                      {item.audioSource === 'kokoro_ipa' ? 'synth' : 'human'}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <button
                      type="button"
                      onClick={() => onReplayUrl(item.audioUrl)}
                      className="text-[#6e7380] transition hover:text-[#d8dadf]"
                      title="replay clip"
                      aria-label={`Replay ${item.headword}`}
                    >
                      <Volume2 size={13} />
                    </button>
                    <button
                      type="button"
                      disabled={item.flagged}
                      onClick={() => onFlagAudio(item.audioId, 'bad_pronunciation', false)}
                      className={`flex items-center gap-1 text-[11px] transition ${
                        item.flagged
                          ? 'text-[#d96b6b]'
                          : 'text-[#6e7380] hover:text-[#d96b6b]'
                      }`}
                    >
                      <Flag size={11} />
                      <span>{item.flagged ? 'flagged' : 'flag audio'}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
