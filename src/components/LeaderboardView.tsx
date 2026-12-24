import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../api';
import type { LeaderboardDTO, ProfileDTO } from '../../shared/types';

interface LeaderboardViewProps {
  profile: ProfileDTO;
  onStartDaily: () => void;
  onOpenAuth: () => void;
}

export function LeaderboardView({ profile, onStartDaily, onOpenAuth }: LeaderboardViewProps) {
  const [board, setBoard] = useState<LeaderboardDTO | null>(null);
  const [tab, setTab] = useState<'daily' | 'overall'>('daily');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadBoard = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const data = await api.getLeaderboard();
      setBoard(data);
    } catch {
      if (!isRefresh) setBoard(null);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadBoard(false);
  }, [loadBoard]);

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl px-5 py-20 text-center text-xs text-[#6e7380]">
        loading leaderboard...
      </div>
    );
  }

  if (!board) {
    return (
      <div className="mx-auto max-w-3xl space-y-3 px-5 py-20 text-center text-xs">
        <div className="text-[#d96b6b]">failed to load leaderboard</div>
        <button
          onClick={() => loadBoard(false)}
          className="text-[#9ba0ad] underline underline-offset-4 hover:text-[#d8dadf]"
        >
          retry
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-5 py-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-5 text-xs">
          <button
            onClick={() => setTab('daily')}
            className={tab === 'daily' ? 'text-[#e2b714]' : 'text-[#6e7380] hover:text-[#d8dadf]'}
          >
            daily #{board.dailyNumber} · {board.dailyDate}
          </button>
          <button
            onClick={() => setTab('overall')}
            className={tab === 'overall' ? 'text-[#e2b714]' : 'text-[#6e7380] hover:text-[#d8dadf]'}
          >
            all-time rating
          </button>
        </div>

        <div className="flex items-center gap-4 text-xs">
          <button
            type="button"
            onClick={() => loadBoard(true)}
            disabled={refreshing}
            title="refresh leaderboard"
            aria-label="Refresh leaderboard"
            className="text-[#6e7380] transition hover:text-[#d8dadf] disabled:opacity-50"
          >
            <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
          </button>
          {!profile.handle && (
            <button
              onClick={onOpenAuth}
              className="text-[#6e7380] underline underline-offset-4 transition hover:text-[#e2b714]"
            >
              claim handle
            </button>
          )}
          <button
            onClick={onStartDaily}
            className="text-[#e2b714] transition hover:text-white"
          >
            {board.myDailyCompleted ? 'replay daily 15' : 'play daily 15 →'}
          </button>
        </div>
      </div>

      {tab === 'daily' ? (
        <div className="overflow-x-auto">
          <table className="tabular-nums w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#252830] text-[11px] text-[#6e7380]">
                <th className="py-2 pr-3 font-normal">#</th>
                <th className="py-2 pr-3 font-normal">player</th>
                <th className="py-2 pr-3 font-normal">points</th>
                <th className="py-2 pr-3 font-normal">score</th>
                <th className="py-2 pr-3 font-normal">time</th>
                <th className="py-2 font-normal text-right">rating</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#20232a]">
              {board.daily.map((row) => (
                <tr key={`${row.rank}-${row.handle}`} className={row.isMe ? 'text-[#e2b714]' : 'text-[#d8dadf]'}>
                  <td className="py-2.5 pr-3 text-[#6e7380]">{row.rank}</td>
                  <td className="py-2.5 pr-3">{row.handle}</td>
                  <td className="py-2.5 pr-3 font-medium text-[#e2b714]">
                    {row.score.toLocaleString()}
                  </td>
                  <td className="py-2.5 pr-3 text-[#68c29e]">
                    {row.correct}/{row.total}
                  </td>
                  <td className="py-2.5 pr-3 text-[#9ba0ad]">
                    {(row.elapsedMs / 1000).toFixed(1)}s
                  </td>
                  <td className="py-2.5 text-right">{row.ratingAfter}</td>
                </tr>
              ))}
              {board.daily.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-[#6e7380]">
                    no one has finished today&apos;s daily 15 yet. be the first.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="tabular-nums w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#252830] text-[11px] text-[#6e7380]">
                <th className="py-2 pr-3 font-normal">#</th>
                <th className="py-2 pr-3 font-normal">player</th>
                <th className="py-2 pr-3 font-normal">rating</th>
                <th className="py-2 pr-3 font-normal">acc</th>
                <th className="py-2 pr-3 font-normal">streak</th>
                <th className="py-2 pr-3 font-normal">cps</th>
                <th className="py-2 font-normal text-right">words</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#20232a]">
              {board.overall.map((row) => (
                <tr key={row.handle} className={row.isMe ? 'text-[#e2b714]' : 'text-[#d8dadf]'}>
                  <td className="py-2.5 pr-3 text-[#6e7380]">{row.rank}</td>
                  <td className="py-2.5 pr-3">{row.handle}</td>
                  <td className="py-2.5 pr-3">
                    {row.rating} <span className="text-[10px] text-[#6e7380]">±{row.rd}</span>
                  </td>
                  <td className="py-2.5 pr-3 text-[#68c29e]">{row.accuracy}%</td>
                  <td className="py-2.5 pr-3 text-[#9ba0ad]">{row.bestStreak}</td>
                  <td className="py-2.5 pr-3 text-[#9ba0ad]">
                    {row.avgActiveCps !== null ? row.avgActiveCps.toFixed(1) : '—'}
                  </td>
                  <td className="py-2.5 text-right text-[#9ba0ad]">{row.totalAttempts}</td>
                </tr>
              ))}
              {board.overall.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-[#6e7380]">
                    claim a handle and play 10+ words to appear on the all-time board.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
