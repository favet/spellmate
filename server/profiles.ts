import crypto from 'node:crypto';
import { getDb, safeJsonParse } from './db.js';
import { DEFAULT_USER_GLICKO } from '../shared/rating.js';
import type { ProfileDTO, ProfilePrefs } from '../shared/types.js';

export const DEFAULT_PREFS: ProfilePrefs = {
  includeSynth: true,
  showContext: true,
};

const LAST_SEEN_THROTTLE_MS = 5 * 60_000;
const MIN_PASSPHRASE_LENGTH = 6;

const SYNC_WORDS = [
  'amber', 'anchor', 'anvil', 'aspen', 'atlas', 'badge', 'basil', 'birch',
  'bison', 'bloom', 'brisk', 'brook', 'cairn', 'cedar', 'chalk', 'cider',
  'clang', 'cliff', 'cloud', 'comet', 'coral', 'crane', 'crest', 'crisp',
  'daisy', 'delta', 'drift', 'dune', 'ember', 'fable', 'ferns', 'flint',
  'flora', 'forge', 'frost', 'glade', 'gleam', 'glyph', 'grain', 'grove',
  'harbor', 'haven', 'hazel', 'heron', 'inlet', 'ivory', 'jolly', 'kelp',
  'knoll', 'larch', 'latch', 'lemon', 'lilac', 'linen', 'lodge', 'lotus',
  'maple', 'marsh', 'meadow', 'mirth', 'mossy', 'nacre', 'noble', 'oasis',
  'ochre', 'olive', 'onyx', 'orbit', 'otter', 'patch', 'pebble', 'perch',
  'petal', 'pine', 'plume', 'prism', 'quail', 'quartz', 'quill', 'raven',
  'ridge', 'ripple', 'robin', 'saffron', 'sedge', 'shade', 'shell', 'slate',
  'spark', 'spire', 'spruce', 'stone', 'storm', 'swift', 'thistle', 'thorn',
  'timber', 'topaz', 'trail', 'tulip', 'umber', 'vale', 'verse', 'vivid',
  'walnut', 'wren', 'yarrow', 'zephyr',
];

export function hashSyncCode(code: string): string {
  const normalized = code.trim().toLowerCase().replace(/\s+/g, '-');
  return crypto.createHash('sha256').update(`spellmate:sync:${normalized}`).digest('hex');
}

export function hashPassphrase(passphrase: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(passphrase, salt, 64).toString('hex');
  return `${salt}:${key}`;
}

export function verifyPassphrase(passphrase: string, stored: string): boolean {
  const [salt, keyHex] = stored.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(passphrase, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function generateSyncCode(): string {
  const picks: string[] = [];
  for (let i = 0; i < 4; i++) {
    picks.push(SYNC_WORDS[crypto.randomInt(0, SYNC_WORDS.length)]);
  }
  const num = crypto.randomInt(10, 99);
  return `${picks.join('-')}-${num}`;
}

export function normalizeHandle(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^[a-zA-Z0-9_-]{2,24}$/.test(trimmed)) return null;
  return trimmed;
}

export interface ProfileRow {
  id: string;
  handle: string | null;
  pass_hash: string | null;
  sync_code_hash: string | null;
  rating: number;
  rd: number;
  volatility: number;
  placement_completed: number;
  show_on_leaderboard: number;
  best_streak: number;
  current_streak: number;
  prefs_json: string;
  created_at: number;
  last_seen_at: number;
  last_attempt_at: number | null;
}

export function ensureProfile(existingId?: string | null): ProfileRow {
  const db = getDb();
  const now = Date.now();

  if (existingId && /^[a-f0-9-]{16,64}$/i.test(existingId)) {
    const row = db.prepare(`SELECT * FROM profiles WHERE id = ?`).get(existingId) as ProfileRow | undefined;
    if (row) {
      if (now - Number(row.last_seen_at ?? 0) > LAST_SEEN_THROTTLE_MS) {
        db.prepare(`UPDATE profiles SET last_seen_at = ? WHERE id = ?`).run(now, row.id);
        row.last_seen_at = now;
      }
      return row;
    }
  }

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO profiles(id, rating, rd, volatility, placement_completed, prefs_json, created_at, last_seen_at)
     VALUES(?, ?, ?, ?, 0, ?, ?, ?)`,
  ).run(
    id,
    DEFAULT_USER_GLICKO.rating,
    DEFAULT_USER_GLICKO.rd,
    DEFAULT_USER_GLICKO.volatility,
    JSON.stringify(DEFAULT_PREFS),
    now,
    now,
  );

  return db.prepare(`SELECT * FROM profiles WHERE id = ?`).get(id) as unknown as ProfileRow;
}

export function toProfileDTO(row: ProfileRow): ProfileDTO {
  const db = getDb();
  const prefs: ProfilePrefs = {
    ...DEFAULT_PREFS,
    ...safeJsonParse<Partial<ProfilePrefs>>(row.prefs_json, {}),
  };

  const counts = db
    .prepare(
      `SELECT COUNT(*) AS total FROM attempts
       WHERE profile_id = ? AND is_retype_correction = 0`,
    )
    .get(row.id) as { total: number };

  const mastered = db
    .prepare(
      `SELECT COUNT(*) AS mastered FROM card_state
       WHERE profile_id = ? AND state = 2 AND stability >= 14`,
    )
    .get(row.id) as { mastered: number };

  let workingTier: number | undefined;
  try {
    const cutRow = db.prepare(`SELECT value FROM meta WHERE key = 'tier_cutoffs_json'`).get() as
      | { value: string }
      | undefined;
    if (cutRow) {
      const cutoffs = JSON.parse(cutRow.value) as number[];
      if (Array.isArray(cutoffs) && cutoffs.length === 9) {
        const idx = cutoffs.findIndex((c) => row.rating < c);
        workingTier = idx === -1 ? 10 : idx + 1;
      }
    }
  } catch {
    workingTier = undefined;
  }

  return {
    id: row.id,
    handle: row.handle ?? null,
    rating: Math.round(row.rating),
    rd: Math.round(row.rd),
    workingTier,
    placementCompleted: row.placement_completed === 1,
    hasSyncCode: Boolean(row.sync_code_hash),
    hasPassword: Boolean(row.pass_hash),
    showOnLeaderboard: row.show_on_leaderboard !== 0,
    bestStreak: Number(row.best_streak ?? 0),
    prefs,
    totalAttempts: Number(counts?.total ?? 0),
    masteredCount: Number(mastered?.mastered ?? 0),
  };
}

export function claimHandleOnProfile(
  profileId: string,
  rawHandle: string,
  passphrase: string,
  currentPassphrase?: string,
): { ok: true; profile: ProfileRow } | { ok: false; status: 400 | 401 | 409; error: string } {
  const handle = normalizeHandle(rawHandle);
  if (!handle) {
    return { ok: false, status: 400, error: 'Handle must be 2–24 chars (letters, numbers, _ or -).' };
  }
  if (!passphrase || passphrase.length < MIN_PASSPHRASE_LENGTH || passphrase.length > 128) {
    return { ok: false, status: 400, error: `Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.` };
  }

  const db = getDb();
  const existing = db.prepare(`SELECT * FROM profiles WHERE id = ?`).get(profileId) as ProfileRow | undefined;
  if (existing?.pass_hash) {
    if (!currentPassphrase || !verifyPassphrase(currentPassphrase, existing.pass_hash)) {
      return { ok: false, status: 401, error: 'Current passphrase is incorrect.' };
    }
  }

  const taken = db
    .prepare(`SELECT id FROM profiles WHERE LOWER(handle) = LOWER(?) AND id != ?`)
    .get(handle, profileId);
  if (taken) {
    return { ok: false, status: 409, error: 'That handle is already taken.' };
  }

  const hash = hashPassphrase(passphrase);
  db.prepare(`UPDATE profiles SET handle = ?, pass_hash = ?, show_on_leaderboard = 1 WHERE id = ?`).run(
    handle,
    hash,
    profileId,
  );
  return { ok: true, profile: ensureProfile(profileId) };
}

export function loginWithHandle(
  rawHandle: string,
  passphrase: string,
): { ok: true; profile: ProfileRow } | { ok: false; error: string } {
  const handle = normalizeHandle(rawHandle);
  if (!handle || !passphrase) {
    return { ok: false, error: 'Invalid handle or passphrase.' };
  }
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM profiles WHERE LOWER(handle) = LOWER(?)`)
    .get(handle) as ProfileRow | undefined;
  if (!row || !row.pass_hash || !verifyPassphrase(passphrase, row.pass_hash)) {
    return { ok: false, error: 'Invalid handle or passphrase.' };
  }
  db.prepare(`UPDATE profiles SET last_seen_at = ? WHERE id = ?`).run(Date.now(), row.id);
  return { ok: true, profile: row };
}

export function assignSyncCode(profileId: string): string {
  const db = getDb();
  for (let i = 0; i < 5; i++) {
    const code = generateSyncCode();
    const hash = hashSyncCode(code);
    const taken = db.prepare(`SELECT id FROM profiles WHERE sync_code_hash = ?`).get(hash);
    if (!taken) {
      db.prepare(`UPDATE profiles SET sync_code_hash = ? WHERE id = ?`).run(hash, profileId);
      return code;
    }
  }
  throw new Error('Could not generate unique sync code');
}

export function findProfileBySyncCode(code: string): ProfileRow | null {
  const db = getDb();
  const hash = hashSyncCode(code);
  const row = db.prepare(`SELECT * FROM profiles WHERE sync_code_hash = ?`).get(hash) as
    | ProfileRow
    | undefined;
  return row ?? null;
}

export function updateProfilePrefs(
  profileId: string,
  patch: Partial<ProfilePrefs> & { showOnLeaderboard?: boolean },
): ProfileRow {
  const db = getDb();
  const row = ensureProfile(profileId);
  const rawCur = safeJsonParse<Partial<ProfilePrefs>>(row.prefs_json, {});
  const next: ProfilePrefs = {
    includeSynth:
      typeof patch.includeSynth === 'boolean'
        ? patch.includeSynth
        : rawCur.includeSynth ?? DEFAULT_PREFS.includeSynth,
    showContext:
      typeof patch.showContext === 'boolean'
        ? patch.showContext
        : rawCur.showContext ?? DEFAULT_PREFS.showContext,
  };
  db.prepare(`UPDATE profiles SET prefs_json = ? WHERE id = ?`).run(JSON.stringify(next), profileId);
  if (typeof patch.showOnLeaderboard === 'boolean') {
    db.prepare(`UPDATE profiles SET show_on_leaderboard = ? WHERE id = ?`).run(
      patch.showOnLeaderboard ? 1 : 0,
      profileId,
    );
  }
  return ensureProfile(profileId);
}
