import { getDb, safeJsonParse } from './db.js';
import { PATTERN_DEFS } from '../shared/patterns.js';
import { toProfileDTO, ensureProfile } from './profiles.js';
import type {
  ErrorStatDTO,
  ErrorType,
  FragileWordDTO,
  OriginFamily,
  OriginStatDTO,
  PatternStatDTO,
  StatsOverviewDTO,
  TrendPointDTO,
} from '../shared/types.js';

// Laplace-smoothed error rate prevents cold-start noise (0/1 won't beat 6/20)
const LAPLACE_ALPHA = 1.5;
const LAPLACE_BETA = 4.5; // prior ≈ 25% error rate on unfamiliar patterns

// Lazily backfill materialized stats tables once for existing profiles that already have attempts.
export function ensureMaterializedStats(profileId: string): void {
  const db = getDb();
  const hasOrigin = db
    .prepare(`SELECT 1 FROM profile_origin_stats WHERE profile_id = ? LIMIT 1`)
    .get(profileId);
  const hasPattern = db
    .prepare(`SELECT 1 FROM profile_pattern_stats WHERE profile_id = ? LIMIT 1`)
    .get(profileId);
  if (hasOrigin && hasPattern) return;

  const hasAttempts = db
    .prepare(
      `SELECT 1 FROM attempts
       WHERE profile_id = ? AND is_retype_correction = 0 AND is_typo_override = 0
       LIMIT 1`,
    )
    .get(profileId);
  if (!hasAttempts) return;

  // Only require pattern backfill if at least one graded attempt actually had pattern spans.
  if (hasOrigin && !hasPattern) {
    const hasSpans = db
      .prepare(
        `SELECT 1 FROM attempts
         WHERE profile_id = ? AND is_retype_correction = 0 AND is_typo_override = 0
           AND span_results_json IS NOT NULL AND span_results_json != '[]'
         LIMIT 1`,
      )
      .get(profileId);
    if (!hasSpans) return;
  }

  const rows = db
    .prepare(
      `SELECT a.span_results_json, a.active_typing_ms, a.submitted_text, a.is_correct,
              w.surface_origin, LENGTH(w.headword) AS headword_len
       FROM attempts a
       JOIN words w ON w.id = a.word_id
       WHERE a.profile_id = ? AND a.is_retype_correction = 0 AND a.is_typo_override = 0`,
    )
    .all(profileId) as Array<{
    span_results_json: string;
    active_typing_ms: number | null;
    submitted_text: string;
    is_correct: number;
    surface_origin: OriginFamily;
    headword_len: number;
  }>;

  const patAgg = new Map<string, { attempts: number; errors: number; msSum: number; msCount: number }>();
  const origAgg = new Map<string, { attempts: number; errors: number; msSum: number; msCount: number }>();

  for (const r of rows) {
    const isOk = r.is_correct === 1;
    const oKey = r.surface_origin || 'Other';
    let ob = origAgg.get(oKey);
    if (!ob) {
      ob = { attempts: 0, errors: 0, msSum: 0, msCount: 0 };
      origAgg.set(oKey, ob);
    }
    ob.attempts += 1;
    if (!isOk) ob.errors += 1;
    if (isOk && r.active_typing_ms && r.active_typing_ms > 0) {
      ob.msSum += r.active_typing_ms / Math.max(1, r.headword_len);
      ob.msCount += 1;
    }

    const spans = safeJsonParse<Array<{ patternId: string; matched: boolean }>>(r.span_results_json, []);
    if (spans.length === 0) continue;
    const charLen = Math.max(1, r.submitted_text.trim().length);
    const msPerChar = r.active_typing_ms && r.active_typing_ms > 0 ? r.active_typing_ms / charLen : null;
    for (const s of spans) {
      let pb = patAgg.get(s.patternId);
      if (!pb) {
        pb = { attempts: 0, errors: 0, msSum: 0, msCount: 0 };
        patAgg.set(s.patternId, pb);
      }
      pb.attempts += 1;
      if (!s.matched) pb.errors += 1;
      if (s.matched && msPerChar !== null && msPerChar < 2000) {
        pb.msSum += msPerChar;
        pb.msCount += 1;
      }
    }
  }

  const insPat = db.prepare(
    `INSERT INTO profile_pattern_stats(profile_id, pattern_id, attempts, errors, ms_sum, ms_count)
     VALUES(?, ?, ?, ?, ?, ?)
     ON CONFLICT(profile_id, pattern_id) DO UPDATE SET
       attempts=excluded.attempts, errors=excluded.errors, ms_sum=excluded.ms_sum, ms_count=excluded.ms_count`,
  );
  const insOrig = db.prepare(
    `INSERT INTO profile_origin_stats(profile_id, origin, attempts, errors, ms_sum, ms_count)
     VALUES(?, ?, ?, ?, ?, ?)
     ON CONFLICT(profile_id, origin) DO UPDATE SET
       attempts=excluded.attempts, errors=excluded.errors, ms_sum=excluded.ms_sum, ms_count=excluded.ms_count`,
  );

  db.exec('SAVEPOINT ensure_stats');
  try {
    for (const [patId, b] of patAgg) {
      insPat.run(profileId, patId, b.attempts, b.errors, b.msSum, b.msCount);
    }
    for (const [orig, b] of origAgg) {
      insOrig.run(profileId, orig, b.attempts, b.errors, b.msSum, b.msCount);
    }
    db.exec('RELEASE SAVEPOINT ensure_stats');
  } catch (err) {
    db.exec('ROLLBACK TO SAVEPOINT ensure_stats');
    db.exec('RELEASE SAVEPOINT ensure_stats');
    throw err;
  }
}

export function applyStatsAttemptDelta(params: {
  profileId: string;
  origin: OriginFamily;
  headwordLen: number;
  submittedText: string;
  isCorrect: boolean;
  activeTypingMs: number | null;
  spanResults: Array<{ patternId: string; matched: boolean }>;
  sign: 1 | -1;
  skipEnsure?: boolean;
}): void {
  const db = getDb();
  if (!params.skipEnsure) ensureMaterializedStats(params.profileId);

  const s = params.sign;
  const oErr = params.isCorrect ? 0 : 1;
  const hasOriginMs = params.isCorrect && params.activeTypingMs && params.activeTypingMs > 0;
  const originMs = hasOriginMs ? params.activeTypingMs! / Math.max(1, params.headwordLen) : 0;

  db.prepare(
    `INSERT INTO profile_origin_stats(profile_id, origin, attempts, errors, ms_sum, ms_count)
     VALUES(?, ?, ?, ?, ?, ?)
     ON CONFLICT(profile_id, origin) DO UPDATE SET
       attempts = MAX(0, attempts + ?),
       errors = MAX(0, errors + ?),
       ms_sum = MAX(0, ms_sum + ?),
       ms_count = MAX(0, ms_count + ?)`,
  ).run(
    params.profileId,
    params.origin || 'Other',
    Math.max(0, s),
    Math.max(0, s * oErr),
    Math.max(0, s * originMs),
    Math.max(0, s * (hasOriginMs ? 1 : 0)),
    s,
    s * oErr,
    s * originMs,
    s * (hasOriginMs ? 1 : 0),
  );

  const charLen = Math.max(1, params.submittedText.trim().length);
  const msPerChar =
    params.activeTypingMs && params.activeTypingMs > 0 ? params.activeTypingMs / charLen : null;

  const patStmt = db.prepare(
    `INSERT INTO profile_pattern_stats(profile_id, pattern_id, attempts, errors, ms_sum, ms_count)
     VALUES(?, ?, ?, ?, ?, ?)
     ON CONFLICT(profile_id, pattern_id) DO UPDATE SET
       attempts = MAX(0, attempts + ?),
       errors = MAX(0, errors + ?),
       ms_sum = MAX(0, ms_sum + ?),
       ms_count = MAX(0, ms_count + ?)`,
  );

  for (const sp of params.spanResults) {
    const pErr = sp.matched ? 0 : 1;
    const hasPatMs = sp.matched && msPerChar !== null && msPerChar < 2000;
    const pMs = hasPatMs ? msPerChar! : 0;
    patStmt.run(
      params.profileId,
      sp.patternId,
      Math.max(0, s),
      Math.max(0, s * pErr),
      Math.max(0, s * pMs),
      Math.max(0, s * (hasPatMs ? 1 : 0)),
      s,
      s * pErr,
      s * pMs,
      s * (hasPatMs ? 1 : 0),
    );
  }
}

export function computePatternStats(profileId: string): PatternStatDTO[] {
  const db = getDb();
  ensureMaterializedStats(profileId);

  const rows = db
    .prepare(
      `SELECT pattern_id, attempts, errors, ms_sum, ms_count
       FROM profile_pattern_stats
       WHERE profile_id = ?`,
    )
    .all(profileId) as Array<{
    pattern_id: string;
    attempts: number;
    errors: number;
    ms_sum: number;
    ms_count: number;
  }>;

  const agg = new Map<string, { attempts: number; errors: number; msSum: number; msCount: number }>();
  for (const p of PATTERN_DEFS) {
    agg.set(p.id, { attempts: 0, errors: 0, msSum: 0, msCount: 0 });
  }
  for (const r of rows) {
    agg.set(r.pattern_id, {
      attempts: Number(r.attempts),
      errors: Number(r.errors),
      msSum: Number(r.ms_sum),
      msCount: Number(r.ms_count),
    });
  }

  const out: PatternStatDTO[] = PATTERN_DEFS.map((def) => {
    const b = agg.get(def.id)!;
    const smoothedErr = (b.errors + LAPLACE_ALPHA) / (b.attempts + LAPLACE_ALPHA + LAPLACE_BETA);
    const avgMs = b.msCount > 0 ? Math.round(b.msSum / b.msCount) : null;
    // Keybr-style mastery 0..100 combining accuracy + speed bonus (only climbs once attempted)
    const confidence = Math.min(1, b.attempts / 12);
    const rawAcc = b.attempts > 0 ? 1 - b.errors / b.attempts : 0;
    const speedFactor = avgMs !== null ? Math.max(0.55, Math.min(1.0, 260 / Math.max(140, avgMs))) : 0.75;
    const mastery = Math.round(rawAcc * speedFactor * confidence * 100);

    return {
      patternId: def.id,
      name: def.name,
      category: def.category,
      ruleTip: def.ruleTip,
      attempts: b.attempts,
      errors: b.errors,
      smoothedErrorRate: Number(smoothedErr.toFixed(4)),
      avgActiveMsPerChar: avgMs,
      masteryScore: mastery,
    };
  });

  // Sort weakest attempted first, then unattempted
  out.sort((a, b) => {
    if ((a.attempts > 0) !== (b.attempts > 0)) return a.attempts > 0 ? -1 : 1;
    if (a.attempts > 0) return b.smoothedErrorRate - a.smoothedErrorRate;
    return a.name.localeCompare(b.name);
  });

  return out;
}

export function computeOriginStats(profileId: string): OriginStatDTO[] {
  const db = getDb();
  ensureMaterializedStats(profileId);

  const rows = db
    .prepare(
      `SELECT origin, attempts, errors, ms_sum, ms_count
       FROM profile_origin_stats
       WHERE profile_id = ? AND attempts > 0`,
    )
    .all(profileId) as Array<{
    origin: OriginFamily;
    attempts: number;
    errors: number;
    ms_sum: number;
    ms_count: number;
  }>;

  return rows
    .map((r) => {
      const attempts = Number(r.attempts);
      const errors = Number(r.errors);
      const smoothed = (errors + LAPLACE_ALPHA) / (attempts + LAPLACE_ALPHA + LAPLACE_BETA);
      const avgMs = r.ms_count > 0 ? Math.round(Number(r.ms_sum) / Number(r.ms_count)) : null;
      return {
        origin: r.origin,
        attempts,
        errors,
        accuracy: attempts > 0 ? Number(((1 - errors / attempts) * 100).toFixed(1)) : 0,
        smoothedErrorRate: Number(smoothed.toFixed(4)),
        avgActiveMsPerChar: avgMs,
      };
    })
    .sort((a, b) => b.smoothedErrorRate - a.smoothedErrorRate);
}

export function getDeviceBaselineMsPerChar(profileId: string, device: 'keyboard' | 'touch'): number | null {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT CAST(a.active_typing_ms AS REAL) / MAX(1, LENGTH(w.headword)) AS mspc
       FROM attempts a
       JOIN words w ON w.id = a.word_id
       WHERE a.profile_id = ?
         AND a.input_device = ?
         AND a.is_correct = 1
         AND a.is_retype_correction = 0
         AND a.hints_used = 0
         AND a.active_typing_ms IS NOT NULL
         AND a.active_typing_ms > 150
       ORDER BY a.created_at DESC
       LIMIT 60`,
    )
    .all(profileId, device) as Array<{ mspc: number }>;

  if (rows.length < 5) return null;
  const vals = rows.map((r) => r.mspc).sort((a, b) => a - b);
  return Math.round(vals[Math.floor(vals.length / 2)]);
}

function computeStreakDays(datesDesc: string[]): number {
  if (datesDesc.length === 0) return 0;
  const set = new Set(datesDesc);
  const today = new Date();
  let streak = 0;
  for (let i = 0; i < 365; i++) {
    const d = new Date(today.getTime() - i * 86400_000);
    const key = d.toISOString().slice(0, 10);
    if (set.has(key)) {
      streak++;
    } else if (i === 0) {
      // Allow continuing streak from yesterday before today's session
      continue;
    } else {
      break;
    }
  }
  return streak;
}

export function getStatsOverview(profileId: string): StatsOverviewDTO {
  const db = getDb();
  const profileRow = ensureProfile(profileId);
  const profile = toProfileDTO(profileRow);

  const corpusRow = db
    .prepare(
      `SELECT
         COUNT(DISTINCT w.id) AS total,
         COUNT(DISTINCT CASE WHEN a.source IN ('wiktionary','manual') THEN w.id END) AS human_count,
         COUNT(DISTINCT CASE WHEN a.source = 'kokoro_ipa' THEN w.id END) AS synth_count
       FROM words w
       JOIN audio_assets a ON a.word_id = w.id AND a.status = 'active'
       WHERE w.status = 'active'`,
    )
    .get() as { total: number; human_count: number; synth_count: number };

  const accRow = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS ok
       FROM attempts
       WHERE profile_id = ? AND is_retype_correction = 0 AND is_typo_override = 0`,
    )
    .get(profileId) as { total: number; ok: number | null };

  const sevenDaysAgo = Date.now() - 7 * 86400_000;
  const acc7Row = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS ok
       FROM attempts
       WHERE profile_id = ? AND is_retype_correction = 0 AND is_typo_override = 0 AND created_at >= ?`,
    )
    .get(profileId, sevenDaysAgo) as { total: number; ok: number | null };

  const errorRows = db
    .prepare(
      `SELECT error_type, COUNT(*) AS cnt
       FROM attempts
       WHERE profile_id = ? AND is_correct = 0 AND is_retype_correction = 0 AND is_typo_override = 0
       GROUP BY error_type
       ORDER BY cnt DESC`,
    )
    .all(profileId) as Array<{ error_type: ErrorType; cnt: number }>;

  const errors: ErrorStatDTO[] = errorRows.map((r) => ({
    errorType: r.error_type,
    count: Number(r.cnt),
  }));

  // Daily trend (last 30 active days, ending rating per day rather than daily max)
  const trendRows = db
    .prepare(
      `WITH ranked AS (
         SELECT
           strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') AS d,
           is_correct,
           active_typing_ms,
           submitted_text,
           user_rating_after,
           ROW_NUMBER() OVER (
             PARTITION BY strftime('%Y-%m-%d', created_at / 1000, 'unixepoch')
             ORDER BY id DESC
           ) AS rn
         FROM attempts
         WHERE profile_id = ? AND is_retype_correction = 0 AND is_typo_override = 0
       )
       SELECT
         d,
         COUNT(*) AS attempts,
         AVG(CASE WHEN is_correct = 1 THEN 100.0 ELSE 0.0 END) AS acc,
         AVG(CASE WHEN is_correct = 1 AND active_typing_ms > 150
             THEN (LENGTH(submitted_text) * 1000.0) / active_typing_ms
             ELSE NULL END) AS avg_cps,
         MAX(CASE WHEN rn = 1 THEN user_rating_after END) AS last_rating
       FROM ranked
       GROUP BY d
       ORDER BY d ASC
       LIMIT 30`,
    )
    .all(profileId) as Array<{
    d: string;
    attempts: number;
    acc: number;
    avg_cps: number | null;
    last_rating: number | null;
  }>;

  const trends: TrendPointDTO[] = trendRows.map((r) => ({
    date: r.d,
    attempts: Number(r.attempts),
    accuracy: Number((r.acc ?? 0).toFixed(1)),
    avgActiveCps: r.avg_cps !== null ? Number(r.avg_cps.toFixed(2)) : null,
    rating: Math.round(r.last_rating ?? profile.rating),
  }));

  const streakDays = computeStreakDays(trends.map((t) => t.date).reverse());

  // Fragile words with per-character pause heatmap
  const fragileRows = db
    .prepare(
      `SELECT
         w.id AS word_id,
         w.headword,
         w.surface_origin,
         w.rating AS word_rating,
         COUNT(*) AS attempts,
         SUM(CASE WHEN a.is_correct = 0 THEN 1 ELSE 0 END) AS errors,
         AVG(a.backspace_count) AS bs_avg
       FROM attempts a
       JOIN words w ON w.id = a.word_id
       WHERE a.profile_id = ? AND a.is_retype_correction = 0 AND a.is_typo_override = 0
       GROUP BY w.id
       HAVING errors > 0 OR bs_avg >= 1
       ORDER BY errors DESC, bs_avg DESC, attempts DESC
       LIMIT 15`,
    )
    .all(profileId) as Array<{
    word_id: number;
    headword: string;
    surface_origin: OriginFamily;
    word_rating: number;
    attempts: number;
    errors: number;
    bs_avg: number;
  }>;

  const detailStmt = db.prepare(
    `SELECT recall_latency_ms, keystroke_timings_json, submitted_text, is_correct
     FROM attempts
     WHERE profile_id = ? AND word_id = ? AND is_retype_correction = 0
     ORDER BY created_at DESC LIMIT 20`,
  );

  const fragileWords: FragileWordDTO[] = fragileRows.map((r) => {
    const details = detailStmt.all(profileId, r.word_id) as Array<{
      recall_latency_ms: number | null;
      keystroke_timings_json: string | null;
      submitted_text: string;
      is_correct: number;
    }>;
    const latencies = details
      .map((d) => d.recall_latency_ms)
      .filter((v): v is number => typeof v === 'number' && v >= 0)
      .sort((a, b) => a - b);
    const medianLatencyMs =
      latencies.length > 0 ? Math.round(latencies[Math.floor(latencies.length / 2)]) : null;

    // Average per-character pause across matching-length attempts
    const len = r.headword.length;
    const sums = new Array<number>(len).fill(0);
    const cnts = new Array<number>(len).fill(0);
    for (const d of details) {
      if (!d.keystroke_timings_json) continue;
      try {
        const ts = JSON.parse(d.keystroke_timings_json) as number[];
        if (ts.length < 2) continue;
        for (let i = 1; i < Math.min(len, ts.length); i++) {
          const gap = ts[i] - ts[i - 1];
          if (gap >= 0 && gap < 3000) {
            sums[i] += gap;
            cnts[i] += 1;
          }
        }
      } catch {
        // ignore bad json
      }
    }
    const charPausesMs = sums.map((s, i) => (cnts[i] > 0 ? Math.round(s / cnts[i]) : 0));

    return {
      wordId: r.word_id,
      headword: r.headword,
      surfaceOrigin: r.surface_origin,
      attempts: Number(r.attempts),
      errors: Number(r.errors),
      backspacesAvg: Number((r.bs_avg ?? 0).toFixed(1)),
      medianLatencyMs,
      wordRating: Math.round(r.word_rating),
      charPausesMs,
    };
  });

  const total = Number(accRow?.total ?? 0);
  const ok = Number(accRow?.ok ?? 0);
  const total7 = Number(acc7Row?.total ?? 0);
  const ok7 = Number(acc7Row?.ok ?? 0);

  return {
    profile,
    corpusTotal: Number(corpusRow?.total ?? 0),
    corpusHumanCount: Number(corpusRow?.human_count ?? 0),
    corpusSynthCount: Number(corpusRow?.synth_count ?? 0),
    keyboardBaselineMsPerChar: getDeviceBaselineMsPerChar(profileId, 'keyboard'),
    touchBaselineMsPerChar: getDeviceBaselineMsPerChar(profileId, 'touch'),
    overallAccuracy: total > 0 ? Number(((ok / total) * 100).toFixed(1)) : 0,
    recent7dAccuracy: total7 > 0 ? Number(((ok7 / total7) * 100).toFixed(1)) : 0,
    streakDays,
    patterns: computePatternStats(profileId),
    origins: computeOriginStats(profileId),
    errors,
    trends,
    fragileWords,
  };
}
