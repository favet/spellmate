import { useState } from 'react';
import { Check, Copy, Flag, Plus, Volume2 } from 'lucide-react';
import { api } from '../../api';
import {
  computeDailyMaxScore,
  DAILY_BANDS,
  DAILY_MAX_SCORE,
  formatDailyShareText,
} from '../../../shared/daily';
import { ModeBar } from './ModeBar';
import { formatDurationSec, type SessionLogItem } from './types';
import type { PracticeMode, ProfileDTO } from '../../../shared/types';

interface SessionSummaryProps {
  profile: ProfileDTO;
  mode: PracticeMode;
  focusPatternId?: string;
  focusOrigin?: string;
  dailyDate?: string;
  dailyNumber?: number;
  dailyScore: number;
  dailyResults: Array<boolean | null>;
  dailyRank: number | null;
  dailyAlreadyRecorded: boolean;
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
  dailyNumber,
  dailyScore,
  dailyResults,
  dailyRank,
  dailyAlreadyRecorded,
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
  const [addedMissed, setAddedMissed] = useState(false);

  const isDaily = mode === 'daily';
  const maxPossible = isDaily
    ? dailyResults.length > 0
      ? computeDailyMaxScore(dailyResults) || DAILY_MAX_SCORE
      : DAILY_MAX_SCORE
    : 0;
  const effectiveResults: Array<boolean | null> =
    dailyResults.length > 0
      ? dailyResults
      : sessionLog.map((i) => (i.flagged ? null : i.isCorrect));

  const countedCorrect = effectiveResults.filter((r) => r === true).length;
  const countedTotal = isDaily ? effectiveResults.length : effectiveResults.filter((r) => r !== null).length;
  const acc = countedTotal > 0 ? Math.round((countedCorrect / countedTotal) * 100) : 0;
  const delta = Math.round(profile.rating - sessionStats.startRating);
  const missedWords = sessionLog.filter((i) => !i.isCorrect && !i.flagged).map((i) => i.headword);

  const handleCopyShare = () => {
    const text = isDaily
      ? formatDailyShareText({
          dailyNumber: dailyNumber ?? 1,
          score: dailyScore,
          maxScore: maxPossible,
          correct: countedCorrect,
          total: countedTotal,
          elapsedMs: sessionStats.elapsedMsSum,
          results: effectiveResults,
        })
      : [
          `spellmate ${mode}: ${countedCorrect}/${countedTotal} (${acc}%)`,
          effectiveResults.map((r) => (r === true ? '🟩' : r === null ? '⬜' : '🟥')).join(''),
          'https://spell.favet.net',
        ].join('\n');
    navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopiedShare(true);
    setTimeout(() => setCopiedShare(false), 1800);
  };

  const handleAddMissed = async () => {
    if (missedWords.length === 0 || addedMissed) return;
    await api.addToList(missedWords).catch(() => undefined);
    setAddedMissed(true);
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center px-5 pt-10 pb-16">
      <ModeBar
        mode={mode}
        focusPatternId={focusPatternId}
        focusOrigin={focusOrigin}
        onModeChange={onModeChange}
      />

      {/* Screenshot-friendly summary card */}
      <div className="animate-in mt-8 w-full max-w-xl rounded-lg border border-[#2a2e38] bg-[#1c1e24] p-6 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6e7380]">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-[2px] bg-[#e2b714]" />
            <span className="font-medium text-[#d8dadf]">spell.favet.net</span>
            <span>·</span>
            <span className="uppercase tracking-wider">
              {isDaily ? `daily #${dailyNumber ?? 1}` : mode}
            </span>
          </div>
          <div className="tabular-nums flex items-center gap-2">
            {dailyAlreadyRecorded && (
              <span className="rounded border border-[#d9a441]/40 px-1.5 py-0.5 text-[10px] text-[#d9a441]">
                practice replay
              </span>
            )}
            {dailyDate && <span>{dailyDate}</span>}
          </div>
        </div>

        {/* Hero KPIs */}
        <div className="tabular-nums mt-6 flex flex-wrap items-end justify-between gap-4 border-b border-[#252830] pb-5">
          <div>
            {isDaily ? (
              <>
                <div className="text-4xl font-semibold tracking-tight text-[#e2b714]">
                  {dailyScore.toLocaleString()}
                  <span className="ml-1.5 text-base font-normal text-[#585d6b]">
                    / {maxPossible.toLocaleString()}
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-[#6e7380]">
                  {countedCorrect}/{countedTotal} ({acc}%) · {formatDurationSec(sessionStats.elapsedMsSum)}
                  {countedTotal > 0 && countedCorrect === countedTotal ? ' · +500 perfect' : ''}
                  {dailyRank && !dailyAlreadyRecorded ? ` · #${dailyRank} today` : ''}
                </div>
              </>
            ) : (
              <>
                <div className="text-4xl font-semibold tracking-tight text-[#e2b714]">{acc}%</div>
                <div className="mt-1 text-[11px] text-[#6e7380]">
                  {countedCorrect}/{countedTotal} · streak {bestStreak}
                </div>
              </>
            )}
          </div>

          <div className="text-right">
            <div className="text-lg font-semibold text-[#d8dadf]">{Math.round(profile.rating)}</div>
            <div className={`text-[11px] ${delta >= 0 ? 'text-[#68c29e]' : 'text-[#d96b6b]'}`}>
              {delta >= 0 ? `+${delta}` : delta} rating
            </div>
          </div>
        </div>

        {/* Symmetrical 5x3 grid (uniform tile height regardless of misses) */}
        {isDaily && sessionLog.length > 0 ? (
          <>
            <div className="mt-5 space-y-2">
              {DAILY_BANDS.map((b, bi) => {
                const start = bi * 3;
                const items = sessionLog.slice(start, start + b.count);
                if (items.length === 0) return null;
                return (
                  <div key={b.band} className="grid grid-cols-[72px_1fr] items-center gap-2">
                    <div className="flex items-baseline gap-1.5 font-mono text-[10px]">
                      <span className="text-[#8e93a0]">{b.label}</span>
                      <span className="text-[#4e5360]">{b.points}</span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {items.map((item, idx) => {
                        const style = item.isCorrect
                          ? 'border-[#68c29e]/35 bg-[#68c29e]/10 text-[#89d6b6]'
                          : 'border-[#d96b6b]/40 bg-[#d96b6b]/12 text-[#e69090]';
                        return (
                          <div
                            key={`${item.wordId}-${idx}`}
                            className={`flex h-8 items-center justify-between gap-1 rounded-[4px] border px-2 text-[11px] ${style}`}
                          >
                            <button
                              type="button"
                              onClick={() => onReplayUrl(item.audioUrl)}
                              title={
                                item.isCorrect
                                  ? 'replay audio'
                                  : `${item.headword} (you: ${item.submittedText || 'revealed'})`
                              }
                              className="truncate text-left font-medium hover:underline"
                            >
                              {item.headword}
                            </button>
                            <button
                              type="button"
                              disabled={item.flagged}
                              onClick={() => onFlagAudio(item.audioId, 'bad_pronunciation', false)}
                              title={item.flagged ? 'reported for review' : 'report bad audio for future dailies'}
                              aria-label={`Flag ${item.headword}`}
                              className={`shrink-0 opacity-45 transition hover:opacity-100 ${
                                item.flagged ? 'text-[#d9a441]' : 'hover:text-[#d96b6b]'
                              }`}
                            >
                              <Flag size={10} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {sessionLog.some((i) => !i.isCorrect) && (
              <div className="mt-4 space-y-1 border-t border-[#252830] pt-3">
                {sessionLog
                  .filter((i) => !i.isCorrect)
                  .map((item, idx) => (
                    <div
                      key={`${item.wordId}-miss-${idx}`}
                      className="flex items-baseline justify-between gap-3 font-mono text-[11px]"
                    >
                      <span className="text-[#d96b6b] line-through decoration-[#d96b6b]/55">
                        {item.submittedText || 'revealed'}
                      </span>
                      <span className="text-[#464a55]">→</span>
                      <span className="text-[#68c29e]">{item.headword}</span>
                    </div>
                  ))}
              </div>
            )}
          </>
        ) : (
          sessionLog.length > 0 && (
            <div className="mt-5 max-h-72 space-y-1 overflow-y-auto pr-1">
              {sessionLog.map((item, idx) => (
                <div
                  key={`${item.wordId}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs transition hover:bg-[#1a1c22]"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        item.flagged ? 'bg-[#585d6b]' : item.isCorrect ? 'bg-[#68c29e]' : 'bg-[#d96b6b]'
                      }`}
                    />
                    <span className={`truncate ${item.flagged ? 'text-[#6e7380] line-through' : 'text-[#d8dadf]'}`}>
                      {item.headword}
                    </span>
                    {!item.isCorrect && !item.flagged && (
                      <span className="shrink-0 font-mono text-[10px] text-[#d96b6b]/85">
                        ({item.submittedText ? item.submittedText : 'revealed'})
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <button
                      type="button"
                      onClick={() => onReplayUrl(item.audioUrl)}
                      className="text-[#6e7380] transition hover:text-[#d8dadf]"
                      aria-label={`Replay ${item.headword}`}
                    >
                      <Volume2 size={13} />
                    </button>
                    <button
                      type="button"
                      disabled={item.flagged}
                      onClick={() => onFlagAudio(item.audioId, 'bad_pronunciation', false)}
                      className={`flex items-center gap-1 text-[11px] transition ${
                        item.flagged ? 'text-[#6e7380]' : 'text-[#6e7380] hover:text-[#d96b6b]'
                      }`}
                    >
                      <Flag size={11} />
                      <span>{item.flagged ? 'excluded' : 'flag'}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )
        )}
      </div>

      {/* Actions */}
      <div className="mt-7 flex flex-wrap items-center justify-center gap-6 text-xs">
        <button
          type="button"
          onClick={handleCopyShare}
          className="flex items-center gap-1.5 text-[#68c29e] transition hover:text-white"
        >
          {copiedShare ? <Check size={13} /> : <Copy size={13} />}
          <span>{copiedShare ? 'copied!' : 'copy share'}</span>
        </button>
        {missedWords.length > 0 && (
          <button
            type="button"
            disabled={addedMissed}
            onClick={handleAddMissed}
            className="flex items-center gap-1 text-[#d9a441] transition hover:text-white disabled:text-[#68c29e]"
          >
            {addedMissed ? <Check size={12} /> : <Plus size={12} />}
            <span>{addedMissed ? `saved ${missedWords.length} to list` : `add ${missedWords.length} missed to list`}</span>
          </button>
        )}
        <button
          onClick={() => {
            onStart('adaptive');
            onModeChange('adaptive');
          }}
          className="text-[#e2b714] transition hover:text-white"
        >
          adaptive
        </button>
        <button onClick={onOpenStats} className="text-[#6e7380] transition hover:text-[#d8dadf]">
          stats
        </button>
      </div>
    </div>
  );
}
