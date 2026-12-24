import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { createEmptyCard, State, type Card } from 'ts-fsrs';
import { getDb } from './db.js';
import { ensureProfile, type ProfileRow } from './profiles.js';
import type { WordPatternMatch } from '../shared/types.js';

export const COOKIE_NAME = 'spellmate_pid';

const rateBuckets = new Map<string, { count: number; resetAt: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [key, b] of rateBuckets) {
    if (now > b.resetAt) rateBuckets.delete(key);
  }
}, 5 * 60_000).unref();

export function getClientIp(c: Context): string {
  return (
    c.req.header('cf-connecting-ip') ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local'
  );
}

export function checkRateLimit(bucket: string, ip: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const key = `${bucket}:${ip}`;
  const b = rateBuckets.get(key);
  if (!b || now > b.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (b.count >= limit) return false;
  b.count += 1;
  return true;
}

export function setProfileCookie(c: Context, profileId: string): void {
  setCookie(c, COOKIE_NAME, profileId, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: c.req.header('x-forwarded-proto') === 'https',
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
  });
}

export function resolveProfile(c: Context): ProfileRow {
  const raw = getCookie(c, COOKIE_NAME);
  const row = ensureProfile(raw);
  if (raw !== row.id) {
    setProfileCookie(c, row.id);
  }
  return row;
}

export function getWordPatterns(wordId: number): WordPatternMatch[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT p.id, p.name, p.category, p.rule_tip, wp.span_start, wp.span_end
       FROM word_patterns wp
       JOIN patterns p ON p.id = wp.pattern_id
       WHERE wp.word_id = ?`,
    )
    .all(wordId) as Array<{
    id: string;
    name: string;
    category: WordPatternMatch['category'];
    rule_tip: string;
    span_start: number;
    span_end: number;
  }>;
  return rows.map((r) => ({
    patternId: r.id,
    name: r.name,
    category: r.category,
    ruleTip: r.rule_tip,
    spanStart: r.span_start,
    spanEnd: r.span_end,
  }));
}

export interface StoredCardRow {
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  state: number;
  due: number;
  last_review: number | null;
}

export function loadCardRow(profileId: string, wordId: number): StoredCardRow | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM card_state WHERE profile_id = ? AND word_id = ?`)
    .get(profileId, wordId) as StoredCardRow | undefined;
  return row ?? null;
}

export function cardFromRow(row: StoredCardRow | null): Card {
  if (!row) return createEmptyCard(new Date());
  return {
    due: new Date(row.due),
    stability: row.stability,
    difficulty: row.difficulty,
    elapsed_days: row.elapsed_days,
    scheduled_days: row.scheduled_days,
    learning_steps: row.learning_steps ?? 0,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state as State,
    last_review: row.last_review ? new Date(row.last_review) : undefined,
  };
}

export function loadCard(profileId: string, wordId: number): Card {
  return cardFromRow(loadCardRow(profileId, wordId));
}

export function saveCard(profileId: string, wordId: number, card: Card): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO card_state(
       profile_id, word_id, stability, difficulty, elapsed_days, scheduled_days,
       learning_steps, reps, lapses, state, due, last_review
     ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(profile_id, word_id) DO UPDATE SET
       stability=excluded.stability,
       difficulty=excluded.difficulty,
       elapsed_days=excluded.elapsed_days,
       scheduled_days=excluded.scheduled_days,
       learning_steps=excluded.learning_steps,
       reps=excluded.reps,
       lapses=excluded.lapses,
       state=excluded.state,
       due=excluded.due,
       last_review=excluded.last_review`,
  ).run(
    profileId,
    wordId,
    card.stability,
    card.difficulty,
    card.elapsed_days,
    card.scheduled_days,
    card.learning_steps ?? 0,
    card.reps,
    card.lapses,
    card.state,
    card.due.getTime(),
    card.last_review ? card.last_review.getTime() : null,
  );
}
