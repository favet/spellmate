import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { PATTERN_DEFS, TAGGER_VERSION } from '../shared/patterns.js';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const AUDIO_DIR = path.join(DATA_DIR, 'audio');
export const DB_PATH = process.env.SPELLMATE_DB_PATH
  ? path.resolve(process.env.SPELLMATE_DB_PATH)
  : path.join(DATA_DIR, 'spellmate.db');

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  fs.mkdirSync(path.join(AUDIO_DIR, 'wiktionary'), { recursive: true });
  fs.mkdirSync(path.join(AUDIO_DIR, 'kokoro'), { recursive: true });
  fs.mkdirSync(path.join(AUDIO_DIR, 'manual'), { recursive: true });

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA synchronous = NORMAL;');

  migrate(db);
  syncPatternDefs(db);
  dbInstance = db;
  return db;
}

function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      sync_code_hash TEXT UNIQUE,
      rating REAL NOT NULL DEFAULT 1500,
      rd REAL NOT NULL DEFAULT 320,
      volatility REAL NOT NULL DEFAULT 0.06,
      placement_completed INTEGER NOT NULL DEFAULT 0,
      prefs_json TEXT NOT NULL DEFAULT '{"includeSynth":true,"showContext":true}',
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      last_attempt_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS words (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      headword TEXT NOT NULL,
      normalized TEXT NOT NULL UNIQUE,
      pos TEXT,
      definition TEXT,
      example_sentence TEXT,
      cloze_sentence TEXT,
      ipa_us TEXT,
      syllables INTEGER NOT NULL DEFAULT 1,
      phonetic_key TEXT,
      surface_origin TEXT NOT NULL DEFAULT 'Other',
      root_chain_json TEXT NOT NULL DEFAULT '[]',
      word_form_type TEXT NOT NULL DEFAULT 'stem',
      accepted_variants_json TEXT NOT NULL DEFAULT '[]',
      wordfreq_zipf REAL NOT NULL DEFAULT 3.0,
      irregularity_score REAL NOT NULL DEFAULT 0.5,
      rating REAL NOT NULL DEFAULT 1500,
      rd REAL NOT NULL DEFAULT 220,
      volatility REAL NOT NULL DEFAULT 0.06,
      rating_attempts INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      tagger_version INTEGER NOT NULL DEFAULT 1,
      has_audio INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_words_rating ON words(status, rating);
    CREATE INDEX IF NOT EXISTS idx_words_phonetic ON words(phonetic_key);
    CREATE INDEX IF NOT EXISTS idx_words_origin ON words(surface_origin);

    CREATE TABLE IF NOT EXISTS audio_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      word_id INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
      source TEXT NOT NULL,
      license TEXT NOT NULL,
      attribution TEXT NOT NULL,
      speaker_id TEXT,
      remote_url TEXT,
      local_path TEXT NOT NULL,
      duration_ms INTEGER,
      peak_db REAL,
      priority INTEGER NOT NULL DEFAULT 10,
      flag_votes INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      verified_at INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_audio_word ON audio_assets(word_id, status, priority);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_audio_unique_path ON audio_assets(word_id, local_path);

    CREATE TABLE IF NOT EXISTS patterns (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      rule_tip TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS word_patterns (
      word_id INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
      pattern_id TEXT NOT NULL REFERENCES patterns(id) ON DELETE CASCADE,
      span_start INTEGER NOT NULL,
      span_end INTEGER NOT NULL,
      PRIMARY KEY (word_id, pattern_id)
    );

    CREATE INDEX IF NOT EXISTS idx_word_patterns_pat ON word_patterns(pattern_id, word_id);

    CREATE TABLE IF NOT EXISTS card_state (
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      word_id INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
      stability REAL NOT NULL DEFAULT 0,
      difficulty REAL NOT NULL DEFAULT 0,
      elapsed_days INTEGER NOT NULL DEFAULT 0,
      scheduled_days INTEGER NOT NULL DEFAULT 0,
      learning_steps INTEGER NOT NULL DEFAULT 0,
      reps INTEGER NOT NULL DEFAULT 0,
      lapses INTEGER NOT NULL DEFAULT 0,
      state INTEGER NOT NULL DEFAULT 0,
      due INTEGER NOT NULL,
      last_review INTEGER,
      PRIMARY KEY (profile_id, word_id)
    );

    CREATE INDEX IF NOT EXISTS idx_card_due ON card_state(profile_id, due);

    CREATE TABLE IF NOT EXISTS attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      word_id INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
      audio_asset_id INTEGER REFERENCES audio_assets(id) ON DELETE SET NULL,
      mode TEXT NOT NULL,
      input_device TEXT NOT NULL DEFAULT 'keyboard',
      submitted_text TEXT NOT NULL,
      is_correct INTEGER NOT NULL,
      is_uk_variant INTEGER NOT NULL DEFAULT 0,
      is_soft_typo INTEGER NOT NULL DEFAULT 0,
      is_typo_override INTEGER NOT NULL DEFAULT 0,
      is_retype_correction INTEGER NOT NULL DEFAULT 0,
      error_type TEXT NOT NULL,
      diff_json TEXT NOT NULL,
      span_results_json TEXT NOT NULL,
      hints_used INTEGER NOT NULL DEFAULT 0,
      audio_replays INTEGER NOT NULL DEFAULT 0,
      audio_duration_ms INTEGER,
      recall_latency_ms INTEGER,
      active_typing_ms INTEGER,
      backspace_count INTEGER NOT NULL DEFAULT 0,
      keystroke_timings_json TEXT,
      fsrs_rating INTEGER NOT NULL DEFAULT 1,
      elo_delta REAL NOT NULL DEFAULT 0,
      user_rating_after REAL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_attempts_profile ON attempts(profile_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_attempts_profile_word ON attempts(profile_id, word_id);

    CREATE TABLE IF NOT EXISTS audio_flags (
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      audio_asset_id INTEGER NOT NULL REFERENCES audio_assets(id) ON DELETE CASCADE,
      reason TEXT NOT NULL DEFAULT 'bad_pronunciation',
      created_at INTEGER NOT NULL,
      PRIMARY KEY (profile_id, audio_asset_id)
    );

    CREATE TABLE IF NOT EXISTS profile_word_lists (
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      word_id INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
      list_name TEXT NOT NULL DEFAULT 'inbox',
      created_at INTEGER NOT NULL,
      PRIMARY KEY (profile_id, word_id, list_name)
    );

    CREATE TABLE IF NOT EXISTS synth_queue (
      word_id INTEGER PRIMARY KEY REFERENCES words(id) ON DELETE CASCADE,
      ipa_us TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_scores (
      daily_date TEXT NOT NULL,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      correct INTEGER NOT NULL,
      total INTEGER NOT NULL,
      score INTEGER NOT NULL DEFAULT 0,
      results_json TEXT NOT NULL DEFAULT '[]',
      elapsed_ms INTEGER NOT NULL,
      rating_after REAL NOT NULL,
      completed_at INTEGER NOT NULL,
      PRIMARY KEY (daily_date, profile_id)
    );

    CREATE TABLE IF NOT EXISTS daily_challenges (
      daily_date TEXT PRIMARY KEY,
      word_ids_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS profile_pattern_stats (
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      pattern_id TEXT NOT NULL REFERENCES patterns(id) ON DELETE CASCADE,
      attempts INTEGER NOT NULL DEFAULT 0,
      errors INTEGER NOT NULL DEFAULT 0,
      ms_sum REAL NOT NULL DEFAULT 0,
      ms_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (profile_id, pattern_id)
    );

    CREATE TABLE IF NOT EXISTS profile_origin_stats (
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      origin TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      errors INTEGER NOT NULL DEFAULT 0,
      ms_sum REAL NOT NULL DEFAULT 0,
      ms_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (profile_id, origin)
    );
  `);

  // Non-destructive column additions for existing DBs
  const pCols = new Set(
    (db.prepare(`PRAGMA table_info(profiles)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!pCols.has('handle')) {
    db.exec(`ALTER TABLE profiles ADD COLUMN handle TEXT;`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_handle ON profiles(LOWER(handle)) WHERE handle IS NOT NULL;`);
  }
  if (!pCols.has('pass_hash')) {
    db.exec(`ALTER TABLE profiles ADD COLUMN pass_hash TEXT;`);
  }
  if (!pCols.has('show_on_leaderboard')) {
    db.exec(`ALTER TABLE profiles ADD COLUMN show_on_leaderboard INTEGER NOT NULL DEFAULT 1;`);
  }
  if (!pCols.has('best_streak')) {
    db.exec(`ALTER TABLE profiles ADD COLUMN best_streak INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!pCols.has('current_streak')) {
    db.exec(`ALTER TABLE profiles ADD COLUMN current_streak INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!pCols.has('last_attempt_at')) {
    db.exec(`ALTER TABLE profiles ADD COLUMN last_attempt_at INTEGER;`);
    db.exec(`
      UPDATE profiles
      SET last_attempt_at = (
        SELECT MAX(a.created_at) FROM attempts a
        WHERE a.profile_id = profiles.id AND a.is_retype_correction = 0
      )
      WHERE last_attempt_at IS NULL;
    `);
  }

  const aCols = new Set(
    (db.prepare(`PRAGMA table_info(attempts)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  const attemptUndoCols: Array<[string, string]> = [
    ['prev_user_rating', 'REAL'],
    ['prev_user_rd', 'REAL'],
    ['prev_user_volatility', 'REAL'],
    ['prev_word_rating', 'REAL'],
    ['prev_word_rd', 'REAL'],
    ['prev_word_volatility', 'REAL'],
    ['prev_streak', 'INTEGER'],
    ['prev_best_streak', 'INTEGER'],
    ['prev_card_json', 'TEXT'],
  ];
  for (const [col, type] of attemptUndoCols) {
    if (!aCols.has(col)) {
      db.exec(`ALTER TABLE attempts ADD COLUMN ${col} ${type};`);
    }
  }

  const wCols = new Set(
    (db.prepare(`PRAGMA table_info(words)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  const wordMetaCols: Array<[string, string]> = [
    ['difficulty_tier', 'INTEGER NOT NULL DEFAULT 5'],
    ['pg_surprisal', 'REAL NOT NULL DEFAULT 0'],
    ['prior_rating', 'REAL NOT NULL DEFAULT 1500'],
    ['quality_score', 'REAL NOT NULL DEFAULT 0.5'],
    ['emp_distinct_users', 'INTEGER NOT NULL DEFAULT 0'],
    ['is_common_misspelling', 'INTEGER NOT NULL DEFAULT 0'],
    ['common_typos_json', "TEXT NOT NULL DEFAULT '[]'"],
  ];
  for (const [col, type] of wordMetaCols) {
    if (!wCols.has(col)) {
      db.exec(`ALTER TABLE words ADD COLUMN ${col} ${type};`);
    }
  }

  const dCols = new Set(
    (db.prepare(`PRAGMA table_info(daily_scores)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!dCols.has('score')) {
    db.exec(`ALTER TABLE daily_scores ADD COLUMN score INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!dCols.has('results_json')) {
    db.exec(`ALTER TABLE daily_scores ADD COLUMN results_json TEXT NOT NULL DEFAULT '[]';`);
  }

  if (!wCols.has('has_audio')) {
    db.exec(`ALTER TABLE words ADD COLUMN has_audio INTEGER NOT NULL DEFAULT 0;`);
    db.exec(`
      UPDATE words
      SET has_audio = CASE
        WHEN EXISTS (
          SELECT 1 FROM audio_assets a
          WHERE a.word_id = words.id AND a.status = 'active'
        ) THEN 1 ELSE 0
      END;
    `);
  }

  // Keep words.has_audio synchronized across TS and Python writers.
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_audio_assets_ai AFTER INSERT ON audio_assets
    BEGIN
      UPDATE words
      SET has_audio = CASE
        WHEN EXISTS (SELECT 1 FROM audio_assets a WHERE a.word_id = NEW.word_id AND a.status = 'active')
        THEN 1 ELSE 0
      END
      WHERE id = NEW.word_id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_audio_assets_au AFTER UPDATE OF status, word_id ON audio_assets
    BEGIN
      UPDATE words
      SET has_audio = CASE
        WHEN EXISTS (SELECT 1 FROM audio_assets a WHERE a.word_id = NEW.word_id AND a.status = 'active')
        THEN 1 ELSE 0
      END
      WHERE id = NEW.word_id;
      UPDATE words
      SET has_audio = CASE
        WHEN EXISTS (SELECT 1 FROM audio_assets a WHERE a.word_id = OLD.word_id AND a.status = 'active')
        THEN 1 ELSE 0
      END
      WHERE OLD.word_id != NEW.word_id AND id = OLD.word_id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_audio_assets_ad AFTER DELETE ON audio_assets
    BEGIN
      UPDATE words
      SET has_audio = CASE
        WHEN EXISTS (SELECT 1 FROM audio_assets a WHERE a.word_id = OLD.word_id AND a.status = 'active')
        THEN 1 ELSE 0
      END
      WHERE id = OLD.word_id;
    END;

    CREATE INDEX IF NOT EXISTS idx_words_playable ON words(status, has_audio, prior_rating, quality_score);
  `);

  db.prepare(
    `INSERT INTO meta(key, value) VALUES('tagger_version', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
  ).run(String(TAGGER_VERSION));
}

function syncPatternDefs(db: DatabaseSync): void {
  const stmt = db.prepare(
    `INSERT INTO patterns(id, name, category, rule_tip) VALUES(?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, category=excluded.category, rule_tip=excluded.rule_tip`,
  );
  for (const p of PATTERN_DEFS) {
    stmt.run(p.id, p.name, p.category, p.ruleTip);
  }
}

export function backupDatabase(destPath: string): void {
  const db = getDb();
  const safePath = destPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${safePath}'`);
}

export function makeClozeSentence(headword: string, sentence: string | null): string | null {
  if (!sentence) return null;
  const escaped = headword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\b${escaped}(?:s|es|ed|ing|d)?\\b`, 'gi');
  if (!re.test(sentence)) return null;
  return sentence.replace(re, '________');
}
