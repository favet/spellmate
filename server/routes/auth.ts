import { Hono } from 'hono';
import { getDb, safeJsonParse } from '../db.js';
import {
  assignSyncCode,
  claimHandleOnProfile,
  ensureProfile,
  findProfileBySyncCode,
  loginWithHandle,
  toProfileDTO,
  updateProfilePrefs,
} from '../profiles.js';
import { DAILY_TOTAL, getDailyWordIds, getTodayUtcDate } from '../selector.js';
import {
  computeDailyMaxScore,
  DAILY_MAX_SCORE,
  DAILY_PERFECT_BONUS,
  getDailyNumber,
  getDailyPointsForIndex,
} from '../../shared/daily.js';
import { checkRateLimit, getClientIp, resolveProfile, setProfileCookie } from '../http.js';
import type {
  DailyCompleteResultDTO,
  DailyLeaderboardEntryDTO,
  LeaderboardDTO,
  LeaderboardEntryDTO,
  MyDailySummaryDTO,
} from '../../shared/types.js';

export const authRoutes = new Hono();

function loadMyDailySummary(profileId: string, dailyDate: string): MyDailySummaryDTO | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT correct, total, score, results_json, elapsed_ms
       FROM daily_scores WHERE daily_date = ? AND profile_id = ?`,
    )
    .get(dailyDate, profileId) as
    | { correct: number; total: number; score: number; results_json: string; elapsed_ms: number }
    | undefined;
  if (!row) return null;

  const rankRow = db
    .prepare(
      `SELECT COUNT(*) + 1 AS rk
       FROM daily_scores d
       JOIN profiles p ON p.id = d.profile_id
       WHERE d.daily_date = ? AND p.show_on_leaderboard = 1
         AND (
           d.score > ?
           OR (d.score = ? AND d.correct > ?)
           OR (d.score = ? AND d.correct = ? AND d.elapsed_ms < ?)
         )`,
    )
    .get(
      dailyDate,
      row.score,
      row.score,
      row.correct,
      row.score,
      row.correct,
      row.elapsed_ms,
    ) as { rk: number };

  const results = safeJsonParse<Array<boolean | null>>(row.results_json, []);
  const computedMax = results.length === DAILY_TOTAL ? computeDailyMaxScore(results) : DAILY_MAX_SCORE;
  return {
    dailyDate,
    dailyNumber: getDailyNumber(dailyDate),
    score: Number(row.score ?? 0),
    maxScore: computedMax,
    correct: Number(row.correct),
    total: Number(row.total),
    elapsedMs: Number(row.elapsed_ms),
    results,
    rank: Number(rankRow?.rk ?? 1),
  };
}

authRoutes.get('/api/profile', (c) => {
  const row = resolveProfile(c);
  return c.json(toProfileDTO(row));
});

authRoutes.patch('/api/profile/prefs', async (c) => {
  const row = resolveProfile(c);
  const body = await c.req.json().catch(() => ({}));
  const updated = updateProfilePrefs(row.id, body);
  return c.json(toProfileDTO(updated));
});

authRoutes.post('/api/profile/sync-code', (c) => {
  const row = resolveProfile(c);
  const code = assignSyncCode(row.id);
  return c.json({ syncCode: code });
});

authRoutes.post('/api/profile/link', async (c) => {
  const ip = getClientIp(c);
  if (!checkRateLimit('link', ip, 10, 60_000)) {
    return c.json({ error: 'Too many sync attempts. Please wait a minute.' }, 429);
  }
  const body = (await c.req.json().catch(() => ({}))) as { syncCode?: string };
  if (!body.syncCode || body.syncCode.trim().length < 6) {
    return c.json({ error: 'Enter a valid sync code.' }, 400);
  }
  const target = findProfileBySyncCode(body.syncCode);
  if (!target) {
    return c.json({ error: 'Sync code not found.' }, 404);
  }
  setProfileCookie(c, target.id);
  return c.json(toProfileDTO(target));
});

// Lightweight Handle + Passphrase Auth (upgrades current anonymous profile in-place)
authRoutes.post('/api/auth/register', async (c) => {
  const ip = getClientIp(c);
  if (!checkRateLimit('auth', ip, 12, 60_000)) {
    return c.json({ error: 'Too many auth attempts. Please wait a minute.' }, 429);
  }
  const profile = resolveProfile(c);
  const body = (await c.req.json().catch(() => ({}))) as {
    handle?: string;
    passphrase?: string;
    currentPassphrase?: string;
  };
  const res = claimHandleOnProfile(
    profile.id,
    String(body.handle ?? ''),
    String(body.passphrase ?? ''),
    body.currentPassphrase ? String(body.currentPassphrase) : undefined,
  );
  if (!res.ok) return c.json({ error: res.error }, res.status);
  return c.json(toProfileDTO(res.profile));
});

authRoutes.post('/api/auth/login', async (c) => {
  const ip = getClientIp(c);
  if (!checkRateLimit('auth', ip, 12, 60_000)) {
    return c.json({ error: 'Too many login attempts. Please wait a minute.' }, 429);
  }
  const body = (await c.req.json().catch(() => ({}))) as { handle?: string; passphrase?: string };
  const res = loginWithHandle(String(body.handle ?? ''), String(body.passphrase ?? ''));
  if (!res.ok) return c.json({ error: res.error }, 401);
  setProfileCookie(c, res.profile.id);
  return c.json(toProfileDTO(res.profile));
});

authRoutes.post('/api/auth/logout', (c) => {
  const fresh = ensureProfile(null);
  setProfileCookie(c, fresh.id);
  return c.json(toProfileDTO(fresh));
});

// Today's Daily 15 status for the pre-start card
authRoutes.get('/api/daily/status', (c) => {
  const me = resolveProfile(c);
  const dailyDate = getTodayUtcDate();
  return c.json({
    dailyDate,
    dailyNumber: getDailyNumber(dailyDate),
    maxScore: DAILY_MAX_SCORE,
    myDaily: loadMyDailySummary(me.id, dailyDate),
  });
});

// Leaderboard (Overall Glicko-2 + Today's Daily 15)
authRoutes.get('/api/leaderboard', (c) => {
  const me = resolveProfile(c);
  const db = getDb();
  const dailyDate = getTodayUtcDate();
  const dailyNumber = getDailyNumber(dailyDate);
  const sevenDaysAgo = Date.now() - 7 * 86400_000;

  const overallRows = db
    .prepare(
      `SELECT p.id, p.handle, p.rating, p.rd, p.best_streak,
              COUNT(a.id) AS total_attempts,
              SUM(CASE WHEN a.is_correct = 1 THEN 1 ELSE 0 END) AS ok_attempts,
              SUM(CASE WHEN a.created_at >= ? THEN 1 ELSE 0 END) AS attempts_7d,
              AVG(CASE WHEN a.is_correct = 1 AND a.active_typing_ms > 150
                  THEN (LENGTH(a.submitted_text) * 1000.0) / a.active_typing_ms
                  ELSE NULL END) AS avg_cps
       FROM profiles p
       JOIN attempts a ON a.profile_id = p.id AND a.is_retype_correction = 0 AND a.is_typo_override = 0
       WHERE p.handle IS NOT NULL AND p.show_on_leaderboard = 1
       GROUP BY p.id
       HAVING total_attempts >= 10
       ORDER BY p.rating DESC
       LIMIT 50`,
    )
    .all(sevenDaysAgo) as Array<{
    id: string;
    handle: string;
    rating: number;
    rd: number;
    best_streak: number;
    total_attempts: number;
    ok_attempts: number;
    attempts_7d: number;
    avg_cps: number | null;
  }>;

  const overall: LeaderboardEntryDTO[] = overallRows.map((r, i) => ({
    rank: i + 1,
    handle: r.handle,
    isMe: r.id === me.id,
    rating: Math.round(r.rating),
    rd: Math.round(r.rd),
    accuracy: r.total_attempts > 0 ? Number(((r.ok_attempts / r.total_attempts) * 100).toFixed(1)) : 0,
    totalAttempts: Number(r.total_attempts),
    attempts7d: Number(r.attempts_7d),
    bestStreak: Number(r.best_streak ?? 0),
    avgActiveCps: r.avg_cps !== null ? Number(r.avg_cps.toFixed(2)) : null,
  }));

  const dailyRows = db
    .prepare(
      `SELECT d.profile_id, COALESCE(p.handle, 'anon-' || SUBSTR(p.id, 1, 4)) AS handle,
              d.score, d.correct, d.total, d.elapsed_ms, d.rating_after
       FROM daily_scores d
       JOIN profiles p ON p.id = d.profile_id
       WHERE d.daily_date = ? AND p.show_on_leaderboard = 1
       ORDER BY d.score DESC, d.correct DESC, d.elapsed_ms ASC
       LIMIT 50`,
    )
    .all(dailyDate) as Array<{
    profile_id: string;
    handle: string;
    score: number;
    correct: number;
    total: number;
    elapsed_ms: number;
    rating_after: number;
  }>;

  const daily: DailyLeaderboardEntryDTO[] = dailyRows.map((r, i) => ({
    rank: i + 1,
    handle: r.handle,
    isMe: r.profile_id === me.id,
    score: Number(r.score ?? 0),
    maxScore: DAILY_MAX_SCORE,
    correct: Number(r.correct),
    total: Number(r.total),
    elapsedMs: Number(r.elapsed_ms),
    ratingAfter: Math.round(r.rating_after),
  }));

  const myDaily = loadMyDailySummary(me.id, dailyDate);
  const payload: LeaderboardDTO = {
    dailyDate,
    dailyNumber,
    overall,
    daily,
    myDailyCompleted: Boolean(myDaily),
    myDaily,
  };
  return c.json(payload);
});

// Server-authoritative Daily 15 completion: derives weighted score & time from recorded first attempts
authRoutes.post('/api/daily/complete', (c) => {
  const me = resolveProfile(c);
  const db = getDb();
  const dailyDate = getTodayUtcDate();
  const dailyNumber = getDailyNumber(dailyDate);

  const existing = loadMyDailySummary(me.id, dailyDate);
  if (existing) {
    const res: DailyCompleteResultDTO = {
      ok: true,
      ...existing,
      alreadyRecorded: true,
    };
    return c.json(res);
  }

  const dailyIds = getDailyWordIds(dailyDate);
  if (dailyIds.length === 0) {
    return c.json({ error: 'No daily challenge available.' }, 400);
  }

  const dayStartMs = Date.parse(`${dailyDate}T00:00:00.000Z`);
  const dayEndMs = dayStartMs + 86_400_000;
  const placeholders = dailyIds.map(() => '?').join(', ');
  // Exclude flagged/overridden attempts so broken audio clips never count against Daily score or block completion.
  const flaggedWordRows = db
    .prepare(
      `SELECT DISTINCT a.word_id
       FROM audio_flags f
       JOIN audio_assets a ON a.id = f.audio_asset_id
       WHERE f.profile_id = ? AND a.word_id IN (${placeholders})`,
    )
    .all(me.id, ...dailyIds) as Array<{ word_id: number }>;
  const flaggedWordIds = new Set(flaggedWordRows.map((r) => r.word_id));

  const rows = db
    .prepare(
      `SELECT a.word_id, a.is_correct, a.recall_latency_ms, a.active_typing_ms, a.created_at
       FROM attempts a
       LEFT JOIN audio_flags f ON f.audio_asset_id = a.audio_asset_id AND f.profile_id = a.profile_id
       WHERE a.profile_id = ?
         AND a.mode = 'daily'
         AND a.is_retype_correction = 0
         AND a.is_typo_override = 0
         AND f.audio_asset_id IS NULL
         AND a.created_at >= ?
         AND a.created_at < ?
         AND a.word_id IN (${placeholders})
       ORDER BY a.id ASC`,
    )
    .all(me.id, dayStartMs, dayEndMs, ...dailyIds) as Array<{
    word_id: number;
    is_correct: number;
    recall_latency_ms: number | null;
    active_typing_ms: number | null;
    created_at: number;
  }>;

  // Use each word's FIRST unflagged daily attempt so retries can't improve the recorded score
  const firstByWord = new Map<number, (typeof rows)[number]>();
  for (const r of rows) {
    if (!firstByWord.has(r.word_id)) {
      firstByWord.set(r.word_id, r);
    }
  }

  const expectedCount = Math.min(DAILY_TOTAL, dailyIds.length);
  let resolvedCount = 0;
  for (let i = 0; i < expectedCount; i++) {
    const wid = dailyIds[i];
    if (firstByWord.has(wid) || flaggedWordIds.has(wid)) resolvedCount += 1;
  }
  if (resolvedCount < expectedCount) {
    return c.json(
      { error: `Daily challenge incomplete (${resolvedCount}/${expectedCount} words recorded).` },
      400,
    );
  }

  const results: Array<boolean | null> = [];
  let countedTotal = 0;
  let maxPossibleScore = 0;
  let correct = 0;
  let score = 0;
  let elapsedMs = 0;
  let minTs = Infinity;
  let maxTs = 0;
  for (let i = 0; i < expectedCount; i++) {
    const wid = dailyIds[i];
    const r = firstByWord.get(wid);
    const pts = getDailyPointsForIndex(i);
    if (!r) {
      // Audio-flagged voided word: neither penalizes score nor counts as a miss.
      results.push(null);
      continue;
    }
    countedTotal += 1;
    maxPossibleScore += pts;
    const ok = r.is_correct === 1;
    results.push(ok);
    if (ok) {
      correct += 1;
      score += pts;
    }
    elapsedMs += Math.max(0, Number(r.recall_latency_ms ?? 0)) + Math.max(0, Number(r.active_typing_ms ?? 0));
    minTs = Math.min(minTs, Number(r.created_at));
    maxTs = Math.max(maxTs, Number(r.created_at));
  }
  if (countedTotal > 0 && correct === countedTotal) {
    score += DAILY_PERFECT_BONUS;
  }
  if (countedTotal > 0) {
    maxPossibleScore += DAILY_PERFECT_BONUS;
  }
  if (elapsedMs <= 0 && maxTs > minTs && Number.isFinite(minTs)) {
    elapsedMs = maxTs - minTs;
  }
  elapsedMs = Math.max(0, Math.min(3600_000, Math.round(elapsedMs)));

  db.prepare(
    `INSERT OR IGNORE INTO daily_scores(daily_date, profile_id, correct, total, score, results_json, elapsed_ms, rating_after, completed_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(dailyDate, me.id, correct, countedTotal, score, JSON.stringify(results), elapsedMs, me.rating, Date.now());

  const saved = loadMyDailySummary(me.id, dailyDate);
  const res: DailyCompleteResultDTO = {
    ok: true,
    dailyDate,
    dailyNumber,
    score: saved?.score ?? score,
    maxScore: maxPossibleScore || DAILY_MAX_SCORE,
    correct: saved?.correct ?? correct,
    total: saved?.total ?? countedTotal,
    elapsedMs: saved?.elapsedMs ?? elapsedMs,
    results: saved?.results ?? results,
    rank: saved?.rank ?? null,
    alreadyRecorded: false,
  };
  return c.json(res);
});
