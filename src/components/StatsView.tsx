import { useEffect, useMemo, useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { api } from '../api';
import type { PatternCategory, StatsOverviewDTO, WordDetailDTO } from '../../shared/types';

interface StatsViewProps {
  onDrillPattern: (patternId: string) => void;
  onDrillOrigin: (origin: string) => void;
  onPracticeList: () => void;
}

const ERROR_LABELS: Record<string, string> = {
  missed_double: 'missed double',
  extra_double: 'extra double',
  vowel_swap: 'vowel swap',
  suffix_confusion: 'suffix',
  silent_omission: 'silent letter',
  orthographic_transposition: 'ie/ei swap',
  soft_typo: 'typo',
  uk_variant: 'uk variant',
  omission: 'omission',
  insertion: 'insertion',
  substitution: 'substitution',
  give_up: 'revealed',
};

const PATTERN_FILTERS: Array<'all' | 'weak' | PatternCategory> = [
  'all',
  'weak',
  'vowel',
  'consonant',
  'suffix',
  'silent',
  'phoneme',
  'doubling',
];

type TrendMetric = 'rating' | 'accuracy' | 'speed';

function tileStyle(score: number, attempts: number): string {
  if (attempts === 0) return 'border-[#252830] text-[#464a55] hover:border-[#3d424f] hover:text-[#9ba0ad]';
  if (score >= 75) return 'border-[#68c29e]/35 bg-[#68c29e]/[0.07] text-[#68c29e] hover:border-[#68c29e]/70';
  if (score >= 45) return 'border-[#d9a441]/35 bg-[#d9a441]/[0.07] text-[#d9a441] hover:border-[#d9a441]/70';
  return 'border-[#d96b6b]/40 bg-[#d96b6b]/[0.08] text-[#d96b6b] hover:border-[#d96b6b]/75';
}

export function StatsView({ onDrillPattern, onDrillOrigin, onPracticeList }: StatsViewProps) {
  const [stats, setStats] = useState<StatsOverviewDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [catFilter, setCatFilter] = useState<'all' | 'weak' | PatternCategory>('all');
  const [metric, setMetric] = useState<TrendMetric>('rating');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [expandedWordId, setExpandedWordId] = useState<number | null>(null);
  const [wordDetails, setWordDetails] = useState<Record<number, WordDetailDTO>>({});
  const [detailErr, setDetailErr] = useState<string | null>(null);
  const [listAdded, setListAdded] = useState<Set<string>>(new Set());
  const [listBusy, setListBusy] = useState<string | null>(null);

  const toggleFragileWord = async (wordId: number) => {
    if (expandedWordId === wordId) {
      setExpandedWordId(null);
      return;
    }
    setExpandedWordId(wordId);
    setDetailErr(null);
    if (!wordDetails[wordId]) {
      try {
        const d = await api.getWordDetail(wordId);
        setWordDetails((prev) => ({ ...prev, [wordId]: d }));
      } catch (err: unknown) {
        setDetailErr(err instanceof Error ? err.message : 'failed to load word detail');
      }
    }
  };

  const addFragileToList = async (headword: string) => {
    setListBusy(headword);
    setDetailErr(null);
    try {
      await api.addToList([headword]);
      setListAdded((prev) => new Set(prev).add(headword));
    } catch (err: unknown) {
      setDetailErr(err instanceof Error ? err.message : 'failed to add word');
    } finally {
      setListBusy(null);
    }
  };

  useEffect(() => {
    api
      .getStats()
      .then(setStats)
      .finally(() => setLoading(false));
  }, []);

  const filteredPatterns = useMemo(() => {
    if (!stats) return [];
    let list = [...stats.patterns];
    if (catFilter === 'weak') {
      list = list.filter((p) => p.attempts > 0 && p.masteryScore < 75).sort((a, b) => a.masteryScore - b.masteryScore);
    } else if (catFilter !== 'all') {
      list = list.filter((p) => p.category === catFilter);
    }
    return list;
  }, [stats, catFilter]);

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-5xl px-5 py-20 text-center text-xs text-[#464a55]">
        loading...
      </div>
    );
  }

  if (!stats) {
    return (
      <div className="mx-auto w-full max-w-5xl px-5 py-20 text-center text-xs text-[#d96b6b]">
        failed to load stats
      </div>
    );
  }

  const maxErrorCount = Math.max(1, ...stats.errors.map((e) => e.count));

  // Trend chart data
  const trendValues = stats.trends.map((t) =>
    metric === 'rating' ? t.rating : metric === 'accuracy' ? t.accuracy : t.avgActiveCps ?? 0,
  );
  const hasTrend = stats.trends.length > 0;
  const rawMin = hasTrend ? Math.min(...trendValues) : 0;
  const rawMax = hasTrend ? Math.max(...trendValues) : 100;
  const pad = metric === 'rating' ? 25 : metric === 'accuracy' ? 5 : 0.8;
  const minVal = metric === 'accuracy' ? Math.max(0, rawMin - pad) : rawMin - pad;
  const maxVal = metric === 'accuracy' ? Math.min(100, rawMax + pad) : rawMax + pad;
  const span = Math.max(1, maxVal - minVal);

  const W = 360;
  const H = 96;
  const coords = stats.trends.map((t, i) => {
    const x = stats.trends.length === 1 ? W / 2 : (i / (stats.trends.length - 1)) * W;
    const v = trendValues[i];
    const y = H - 10 - ((v - minVal) / span) * (H - 22);
    return { x, y, v, t };
  });
  const polylinePts = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const activePoint = hoverIdx !== null ? coords[hoverIdx] : coords[coords.length - 1] ?? null;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-10 px-5 py-8">
      {/* Flat KPI strip — Monkeytype style */}
      <div className="tabular-nums grid grid-cols-2 gap-x-8 gap-y-5 border-b border-[#252830] pb-7 sm:grid-cols-5">
        <div>
          <div className="text-[11px] text-[#6e7380]">rating</div>
          <div className="mt-1 text-2xl font-semibold text-[#e2b714]">{stats.profile.rating}</div>
          <div className="text-[10px] text-[#464a55]">±{stats.profile.rd} rd</div>
        </div>
        <div>
          <div className="text-[11px] text-[#6e7380]">acc</div>
          <div className="mt-1 text-2xl font-semibold text-[#d8dadf]">{stats.overallAccuracy}%</div>
          <div className="text-[10px] text-[#464a55]">
            7d {stats.recent7dAccuracy}% · {stats.profile.totalAttempts}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-[#6e7380]">streak</div>
          <div className="mt-1 text-2xl font-semibold text-[#d8dadf]">{stats.streakDays}d</div>
          <div className="text-[10px] text-[#464a55]">daily</div>
        </div>
        <div>
          <div className="text-[11px] text-[#6e7380]">pace</div>
          <div className="mt-1 text-2xl font-semibold text-[#d8dadf]">
            {stats.keyboardBaselineMsPerChar ? `${stats.keyboardBaselineMsPerChar}` : '—'}
            {stats.keyboardBaselineMsPerChar && (
              <span className="ml-0.5 text-xs font-normal text-[#6e7380]">ms</span>
            )}
          </div>
          <div className="text-[10px] text-[#464a55]">
            touch {stats.touchBaselineMsPerChar ? `${stats.touchBaselineMsPerChar}ms` : '—'}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-[#6e7380]">corpus</div>
          <div className="mt-1 text-2xl font-semibold text-[#d8dadf]">
            {stats.corpusTotal.toLocaleString()}
          </div>
          <div className="text-[10px] text-[#464a55]">
            {stats.corpusHumanCount.toLocaleString()} h · {stats.corpusSynthCount.toLocaleString()} s
          </div>
        </div>
      </div>

      {/* Keybr-style Pattern Mastery Grid */}
      <section>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-xs text-[#d8dadf]">patterns</h2>
          <div className="flex flex-wrap items-center gap-3.5 text-[11px]">
            {PATTERN_FILTERS.map((f) => (
              <button
                key={f}
                onClick={() => setCatFilter(f)}
                className={`transition ${
                  catFilter === f ? 'text-[#e2b714]' : 'text-[#464a55] hover:text-[#9ba0ad]'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        {filteredPatterns.length === 0 ? (
          <div className="py-6 text-xs text-[#464a55]">no patterns match this filter</div>
        ) : (
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 md:grid-cols-6">
            {filteredPatterns.map((p) => (
              <button
                key={p.patternId}
                onClick={() => onDrillPattern(p.patternId)}
                title={`${p.ruleTip}\n${p.attempts - p.errors}/${p.attempts}`}
                className={`relative overflow-hidden rounded-[4px] border px-2.5 py-2 text-left transition ${tileStyle(p.masteryScore, p.attempts)}`}
              >
                <div className="truncate text-[11px] font-medium">{p.name}</div>
                <div className="tabular-nums mt-1 flex items-baseline justify-between text-[10px] opacity-75">
                  <span>{p.attempts > 0 ? `${p.masteryScore}%` : '—'}</span>
                  <span>{p.attempts > 0 ? `${p.attempts - p.errors}/${p.attempts}` : '0'}</span>
                </div>
                {p.attempts > 0 && (
                  <div
                    className="absolute bottom-0 left-0 h-[2px] bg-current opacity-55"
                    style={{ width: `${Math.max(4, p.masteryScore)}%` }}
                  />
                )}
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Origin, Errors, Progression */}
      <div className="grid gap-10 md:grid-cols-3">
        <section>
          <h2 className="mb-3 text-xs text-[#d8dadf]">origins</h2>
          <div className="space-y-2.5">
            {stats.origins.length === 0 && (
              <p className="text-xs text-[#464a55]">no attempts yet</p>
            )}
            {stats.origins.map((o) => (
              <button
                key={o.origin}
                onClick={() => onDrillOrigin(o.origin)}
                className="group block w-full text-left"
              >
                <div className="tabular-nums flex justify-between text-[11px]">
                  <span className="text-[#9ba0ad] transition group-hover:text-[#e2b714]">
                    {o.origin.toLowerCase()}
                  </span>
                  <span className="text-[#6e7380]">
                    {o.accuracy}%{o.avgActiveMsPerChar ? ` · ${o.avgActiveMsPerChar}ms` : ''} ({o.attempts})
                  </span>
                </div>
                <div className="mt-1 h-[2px] w-full bg-[#252830]">
                  <div
                    className={`h-full ${
                      o.accuracy >= 80 ? 'bg-[#68c29e]' : o.accuracy >= 60 ? 'bg-[#d9a441]' : 'bg-[#d96b6b]'
                    }`}
                    style={{ width: `${Math.max(3, o.accuracy)}%` }}
                  />
                </div>
              </button>
            ))}
          </div>
        </section>

        <section>
          <h2 className="mb-3 text-xs text-[#d8dadf]">errors</h2>
          <div className="space-y-2.5">
            {stats.errors.length === 0 && <p className="text-xs text-[#464a55]">none logged</p>}
            {stats.errors.map((e) => (
              <div key={e.errorType}>
                <div className="tabular-nums flex justify-between text-[11px]">
                  <span className="text-[#9ba0ad]">{ERROR_LABELS[e.errorType] || e.errorType}</span>
                  <span className="text-[#d96b6b]">{e.count}</span>
                </div>
                <div className="mt-1 h-[2px] w-full bg-[#252830]">
                  <div
                    className="h-full bg-[#d96b6b]/80"
                    style={{ width: `${(e.count / maxErrorCount) * 100}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        <section>
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h2 className="text-xs text-[#d8dadf]">trend</h2>
            <div className="flex items-center gap-3 text-[10px]">
              {(['rating', 'accuracy', 'speed'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setMetric(m)}
                  className={`transition ${
                    metric === m ? 'text-[#e2b714]' : 'text-[#464a55] hover:text-[#9ba0ad]'
                  }`}
                >
                  {m === 'accuracy' ? 'acc' : m === 'speed' ? 'cps' : 'rating'}
                </button>
              ))}
            </div>
          </div>

          {!hasTrend ? (
            <p className="text-xs text-[#464a55]">no history yet</p>
          ) : (
            <div>
              <svg
                viewBox={`0 0 ${W} ${H}`}
                className="h-24 w-full overflow-visible"
                onMouseLeave={() => setHoverIdx(null)}
              >
                <line x1="0" y1="12" x2={W} y2="12" stroke="#252830" strokeDasharray="3 3" strokeWidth="1" />
                <line x1="0" y1={H / 2} x2={W} y2={H / 2} stroke="#252830" strokeDasharray="3 3" strokeWidth="1" />
                <line x1="0" y1={H - 10} x2={W} y2={H - 10} stroke="#252830" strokeWidth="1" />

                {coords.length > 1 && (
                  <polyline
                    fill="none"
                    stroke="#e2b714"
                    strokeWidth="1.75"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={polylinePts}
                  />
                )}

                {coords.map((c, i) => (
                  <g key={c.t.date} onMouseEnter={() => setHoverIdx(i)} className="cursor-crosshair">
                    <rect
                      x={Math.max(0, c.x - W / Math.max(2, coords.length) / 2)}
                      y={0}
                      width={W / Math.max(1, coords.length)}
                      height={H}
                      fill="transparent"
                    />
                    <circle
                      cx={c.x}
                      cy={c.y}
                      r={activePoint?.t.date === c.t.date ? 3.5 : 1.75}
                      fill="#e2b714"
                      opacity={activePoint?.t.date === c.t.date ? 1 : 0.55}
                    />
                  </g>
                ))}
              </svg>

              {activePoint && (
                <div className="tabular-nums mt-1.5 flex justify-between text-[10px] text-[#6e7380]">
                  <span>{activePoint.t.date}</span>
                  <span className="text-[#d8dadf]">
                    {metric === 'rating'
                      ? activePoint.t.rating
                      : metric === 'accuracy'
                        ? `${activePoint.t.accuracy}%`
                        : activePoint.t.avgActiveCps !== null
                          ? `${activePoint.t.avgActiveCps.toFixed(1)} cps`
                          : '—'}
                    <span className="ml-2 text-[#464a55]">({activePoint.t.attempts})</span>
                  </span>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Fragile words hesitation heatmap */}
      <section className="border-t border-[#252830] pt-7">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xs text-[#d8dadf]">fragile words</h2>
          <span className="text-[10px] text-[#464a55]">click word for detail · highlight = pause</span>
        </div>

        {detailErr && <p className="mb-2 text-[11px] text-[#d96b6b]">{detailErr}</p>}

        {stats.fragileWords.length === 0 ? (
          <p className="text-xs text-[#464a55]">none flagged yet</p>
        ) : (
          <div className="divide-y divide-[#22252d]">
            {stats.fragileWords.map((w) => {
              const maxPause = Math.max(150, ...w.charPausesMs);
              const isOpen = expandedWordId === w.wordId;
              const detail = wordDetails[w.wordId];
              const isAdded = listAdded.has(w.headword);
              return (
                <div key={w.wordId} className="py-1">
                  <button
                    type="button"
                    onClick={() => toggleFragileWord(w.wordId)}
                    className="flex w-full flex-wrap items-center justify-between gap-3 rounded-[4px] px-1 py-2 text-left text-xs transition hover:bg-[#1e2026]/70"
                  >
                    <div className="flex items-center tracking-wide">
                      {w.headword.split('').map((ch, idx) => {
                        const pause = w.charPausesMs[idx] || 0;
                        const heat = Math.min(1, pause / maxPause);
                        const bg =
                          pause > 220
                            ? `rgba(217, 107, 107, ${(heat * 0.42).toFixed(2)})`
                            : pause > 120
                              ? `rgba(217, 164, 65, ${(heat * 0.25).toFixed(2)})`
                              : 'transparent';
                        return (
                          <span
                            key={idx}
                            title={pause ? `${pause}ms` : undefined}
                            className="rounded-[2px] px-[1px]"
                            style={{ backgroundColor: bg }}
                          >
                            {ch}
                          </span>
                        );
                      })}
                    </div>

                    <div className="tabular-nums flex items-center gap-4 text-[11px] text-[#6e7380]">
                      <span className="hidden sm:inline">{w.surfaceOrigin.toLowerCase()}</span>
                      <span className="text-[#d96b6b]">
                        {w.errors}/{w.attempts}
                      </span>
                      <span>{w.backspacesAvg}bs</span>
                      <span>{w.medianLatencyMs !== null ? `${w.medianLatencyMs}ms` : '—'}</span>
                      <span className="text-[#e2b714]">{w.wordRating}</span>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="animate-in mb-2 rounded-[4px] border border-[#252830] bg-[#1a1c22] px-3 py-2.5 text-[11px] text-[#9ba0ad]">
                      {!detail ? (
                        <span className="text-[#464a55]">loading...</span>
                      ) : (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              {detail.ipaUs && <span className="font-ipa text-[#d8dadf]">{detail.ipaUs}</span>}
                              {detail.pos && <span className="text-[#585d6b]">{detail.pos}</span>}
                              <span className="text-[#6e7380]">{detail.surfaceOrigin.toLowerCase()}</span>
                            </div>
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                disabled={isAdded || listBusy === w.headword}
                                onClick={() => addFragileToList(w.headword)}
                                className={`flex items-center gap-1 transition ${
                                  isAdded ? 'text-[#68c29e]' : 'text-[#e2b714] hover:text-white'
                                }`}
                              >
                                {isAdded ? <Check size={12} /> : <Plus size={12} />}
                                <span>{isAdded ? 'in list' : 'add to list'}</span>
                              </button>
                              {isAdded && (
                                <button
                                  type="button"
                                  onClick={onPracticeList}
                                  className="text-[#6e7380] underline underline-offset-2 transition hover:text-[#d8dadf]"
                                >
                                  drill list
                                </button>
                              )}
                            </div>
                          </div>
                          {detail.definition && (
                            <p className="font-sans text-xs leading-relaxed text-[#b4b8c2]">{detail.definition}</p>
                          )}
                          {detail.patterns.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {detail.patterns.map((p) => (
                                <button
                                  key={p.patternId}
                                  type="button"
                                  onClick={() => onDrillPattern(p.patternId)}
                                  title={p.ruleTip}
                                  className="rounded-[3px] border border-[#2a2e38] bg-[#1d1f25] px-1.5 py-0.5 font-mono text-[10px] text-[#8e93a0] transition hover:border-[#e2b714]/50 hover:text-[#e2b714]"
                                >
                                  {p.name.toLowerCase()}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
