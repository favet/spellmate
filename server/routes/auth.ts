import { Hono } from 'hono';
import { getDb } from '../db.js';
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
import { checkRateLimit, getClientIp, resolveProfile, setProfileCookie } from '../http.js';
import type {
  DailyCompleteResultDTO,
  DailyLeaderboardEntryDTO,
  LeaderboardDTO,
  LeaderboardEntryDTO,
} from '../../shared/types.js';

export const authRoutes = new Hono();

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

// Leaderboard (Overall Glicko-2 + Today's Daily 10)
authRoutes.get('/api/leaderboard', (c) => {
  const me = resolveProfile(c);
  const db = getDb();
  const dailyDate = getTodayUtcDate();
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
              d.correct, d.total, d.elapsed_ms, d.rating_after
       FROM daily_scores d
       JOIN profiles p ON p.id = d.profile_id
       WHERE d.daily_date = ? AND p.show_on_leaderboard = 1
       ORDER BY d.correct DESC, d.elapsed_ms ASC
       LIMIT 50`,
    )
    .all(dailyDate) as Array<{
    profile_id: string;
    handle: string;
    correct: number;
    total: number;
    elapsed_ms: number;
    rating_after: number;
  }>;

  const daily: DailyLeaderboardEntryDTO[] = dailyRows.map((r, i) => ({
    rank: i + 1,
    handle: r.handle,
    isMe: r.profile_id === me.id,
    correct: Number(r.correct),
    total: Number(r.total),
    elapsedMs: Number(r.elapsed_ms),
    ratingAfter: Math.round(r.rating_after),
  }));

  const myDailyCompleted = Boolean(
    db
      .prepare(`SELECT 1 FROM daily_scores WHERE daily_date = ? AND profile_id = ?`)
      .get(dailyDate, me.id),
  );

  const payload: LeaderboardDTO = { dailyDate, overall, daily, myDailyCompleted };
  return c.json(payload);
});

// Server-authoritative Daily 10 completion: derives score & time from recorded attempts
authRoutes.post('/api/daily/complete', (c) => {
  const me = resolveProfile(c);
  const db = getDb();
  const dailyDate = getTodayUtcDate();

  const existing = db
    .prepare(`SELECT correct, total, elapsed_ms FROM daily_scores WHERE daily_date = ? AND profile_id = ?`)
    .get(dailyDate, me.id) as { correct: number; total: number; elapsed_ms: number } | undefined;
  if (existing) {
    const res: DailyCompleteResultDTO = {
      ok: true,
      dailyDate,
      correct: Number(existing.correct),
      total: Number(existing.total),
      elapsedMs: Number(existing.elapsed_ms),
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
  const rows = db
    .prepare(
      `SELECT word_id, is_correct, recall_latency_ms, active_typing_ms, created_at
       FROM attempts
       WHERE profile_id = ?
         AND mode = 'daily'
         AND is_retype_correction = 0
         AND created_at >= ?
         AND created_at < ?
         AND word_id IN (${placeholders})
       ORDER BY id ASC`,
    )
    .all(me.id, dayStartMs, dayEndMs, ...dailyIds) as Array<{
    word_id: number;
    is_correct: number;
    recall_latency_ms: number | null;
    active_typing_ms: number | null;
    created_at: number;
  }>;

  // Use each word's FIRST daily attempt so retries can't improve the recorded score
  const firstByWord = new Map<number, (typeof rows)[number]>();
  for (const r of rows) {
    if (!firstByWord.has(r.word_id)) {
      firstByWord.set(r.word_id, r);
    }
  }

  const expectedTotal = Math.min(DAILY_TOTAL, dailyIds.length);
  if (firstByWord.size < expectedTotal) {
    return c.json(
      { error: `Daily challenge incomplete (${firstByWord.size}/${expectedTotal} words recorded).` },
      400,
    );
  }

  let correct = 0;
  let elapsedMs = 0;
  let minTs = Infinity;
  let maxTs = 0;
  for (const r of firstByWord.values()) {
    if (r.is_correct === 1) correct += 1;
    elapsedMs += Math.max(0, Number(r.recall_latency_ms ?? 0)) + Math.max(0, Number(r.active_typing_ms ?? 0));
    minTs = Math.min(minTs, Number(r.created_at));
    maxTs = Math.max(maxTs, Number(r.created_at));
  }
  if (elapsedMs <= 0 && maxTs > minTs && Number.isFinite(minTs)) {
    elapsedMs = maxTs - minTs;
  }
  elapsedMs = Math.max(0, Math.min(3600_000, Math.round(elapsedMs)));

  db.prepare(
    `INSERT OR IGNORE INTO daily_scores(daily_date, profile_id, correct, total, elapsed_ms, rating_after, completed_at)
     VALUES(?, ?, ?, ?, ?, ?, ?)`,
  ).run(dailyDate, me.id, correct, expectedTotal, elapsedMs, me.rating, Date.now());

  const res: DailyCompleteResultDTO = {
    ok: true,
    dailyDate,
    correct,
    total: expectedTotal,
    elapsedMs,
    alreadyRecorded: false,
  };
  return c.json(res);
});
