export const DAILY_TOTAL = 15;
export const DAILY_EPOCH_UTC = '2026-12-22';

export interface DailyBandDef {
  band: 1 | 2 | 3 | 4 | 5;
  label: string;
  count: number;
  points: number;
  tiers: number[];
  preferCommonMisspelling?: boolean;
}

export const DAILY_BANDS: DailyBandDef[] = [
  { band: 1, label: 'warmup', count: 3, points: 100, tiers: [1, 2, 3] },
  { band: 2, label: 'common', count: 3, points: 150, tiers: [4, 5], preferCommonMisspelling: true },
  { band: 3, label: 'tricky', count: 3, points: 200, tiers: [6, 7], preferCommonMisspelling: true },
  { band: 4, label: 'hard', count: 3, points: 300, tiers: [8, 9] },
  { band: 5, label: 'boss', count: 3, points: 450, tiers: [10] },
];

export const DAILY_MAX_SCORE = DAILY_BANDS.reduce((sum, b) => sum + b.count * b.points, 0);

export function getDailyBandForIndex(index: number): DailyBandDef {
  let cursor = 0;
  for (const b of DAILY_BANDS) {
    if (index < cursor + b.count) return b;
    cursor += b.count;
  }
  return DAILY_BANDS[DAILY_BANDS.length - 1];
}

export function getDailyPointsForIndex(index: number): number {
  return getDailyBandForIndex(index).points;
}

export function getDailyNumber(dateStr: string): number {
  const epochMs = Date.parse(`${DAILY_EPOCH_UTC}T00:00:00.000Z`);
  const dayMs = Date.parse(`${dateStr}T00:00:00.000Z`);
  if (!Number.isFinite(epochMs) || !Number.isFinite(dayMs)) return 1;
  return Math.max(1, Math.floor((dayMs - epochMs) / 86_400_000) + 1);
}

export function computeDailyScore(results: Array<boolean | null>): number {
  let total = 0;
  for (let i = 0; i < Math.min(results.length, DAILY_TOTAL); i++) {
    if (results[i] === true) total += getDailyPointsForIndex(i);
  }
  return total;
}

export function computeDailyMaxScore(results: Array<boolean | null>): number {
  let max = 0;
  for (let i = 0; i < Math.min(results.length, DAILY_TOTAL); i++) {
    if (results[i] !== null) max += getDailyPointsForIndex(i);
  }
  return max;
}

export function formatDailyShareText(params: {
  dailyNumber: number;
  score: number;
  maxScore?: number;
  correct: number;
  total: number;
  elapsedMs: number;
  results: Array<boolean | null>;
}): string {
  const max = params.maxScore ?? DAILY_MAX_SCORE;
  const secs = params.elapsedMs / 1000;
  const timeStr = secs >= 60 ? `${Math.floor(secs / 60)}m ${Math.round(secs % 60)}s` : `${secs.toFixed(1)}s`;
  const groups: string[] = [];
  let cursor = 0;
  for (const b of DAILY_BANDS) {
    const slice = params.results.slice(cursor, cursor + b.count);
    if (slice.length > 0) {
      groups.push(slice.map((ok) => (ok === true ? '🟩' : ok === null ? '⬜' : '🟥')).join(''));
    }
    cursor += b.count;
  }
  return [
    `spellmate #${params.dailyNumber} · ${params.score.toLocaleString()}/${max.toLocaleString()} (${params.correct}/${params.total} · ${timeStr})`,
    groups.join(' '),
    'https://spell.favet.net',
  ].join('\n');
}
