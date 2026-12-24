import { Hono } from 'hono';
import { getDb } from '../db.js';
import { resolveProfile } from '../http.js';
import { normalizeAttempt } from '../../shared/diff.js';
import { tagWordPatterns, TAGGER_VERSION } from '../../shared/patterns.js';
import { computeInitialWordRating, estimateIrregularity } from '../../shared/irregularity.js';

export const listsRoutes = new Hono();

listsRoutes.get('/api/lists', (c) => {
  const profile = resolveProfile(c);
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT w.id, w.headword, w.surface_origin, w.ipa_us, w.rating, w.status,
              (SELECT COUNT(*) FROM audio_assets a WHERE a.word_id = w.id AND a.status = 'active') AS clip_count,
              (SELECT a.source FROM audio_assets a WHERE a.word_id = w.id AND a.status = 'active'
               ORDER BY CASE a.source WHEN 'manual' THEN 0 WHEN 'kokoro_ipa' THEN 1 ELSE 2 END LIMIT 1) AS audio_source
       FROM profile_word_lists pl
       JOIN words w ON w.id = pl.word_id
       WHERE pl.profile_id = ? AND pl.list_name = 'inbox'
       ORDER BY pl.created_at DESC`,
    )
    .all(profile.id);
  return c.json({ items: rows });
});

listsRoutes.post('/api/lists', async (c) => {
  const profile = resolveProfile(c);
  const db = getDb();
  const body = (await c.req.json().catch(() => ({}))) as { words?: string[] };
  const rawList = Array.isArray(body.words) ? body.words.slice(0, 100) : [];

  const added: string[] = [];
  const queuedSynth: string[] = [];
  const missing: string[] = [];

  for (const raw of rawList) {
    const norm = normalizeAttempt(String(raw));
    if (!norm || norm.length < 2 || norm.length > 48 || !/^[a-z' -]+$/.test(norm)) continue;

    const existing = db
      .prepare(`SELECT id, headword, ipa_us, status FROM words WHERE normalized = ?`)
      .get(norm) as { id: number; headword: string; ipa_us: string | null; status: string } | undefined;

    if (existing) {
      db.prepare(
        `INSERT OR IGNORE INTO profile_word_lists(profile_id, word_id, list_name, created_at)
         VALUES(?, ?, 'inbox', ?)`,
      ).run(profile.id, existing.id, Date.now());

      const clipCount = db
        .prepare(`SELECT COUNT(*) AS cnt FROM audio_assets WHERE word_id = ? AND status = 'active'`)
        .get(existing.id) as { cnt: number };

      if (Number(clipCount.cnt) === 0 && existing.ipa_us) {
        db.prepare(
          `INSERT OR IGNORE INTO synth_queue(word_id, ipa_us, status, created_at, updated_at)
           VALUES(?, ?, 'pending', ?, ?)`,
        ).run(existing.id, existing.ipa_us, Date.now(), Date.now());
        queuedSynth.push(existing.headword);
      } else {
        added.push(existing.headword);
      }
    } else {
      // Do NOT blindly synthesize raw spelling with no verified IPA
      const patterns = tagWordPatterns(norm, null);
      const irreg = estimateIrregularity(norm, null, patterns.map((p) => p.patternId));
      const prior = computeInitialWordRating({
        headword: norm,
        wordfreqZipf: 2.5,
        irregularityScore: irreg,
        patternCount: patterns.length,
        surfaceOrigin: 'Other',
      });
      const ins = db
        .prepare(
          `INSERT INTO words(headword, normalized, wordfreq_zipf, irregularity_score, rating, rd, status, tagger_version, created_at)
           VALUES(?, ?, 2.5, ?, ?, ?, 'needs_ipa', ?, ?)`,
        )
        .run(norm, norm, irreg, prior.rating, prior.rd, TAGGER_VERSION, Date.now());
      db.prepare(
        `INSERT OR IGNORE INTO profile_word_lists(profile_id, word_id, list_name, created_at)
         VALUES(?, ?, 'inbox', ?)`,
      ).run(profile.id, Number(ins.lastInsertRowid), Date.now());
      missing.push(norm);
    }
  }

  return c.json({ added, queuedSynth, missing });
});

listsRoutes.delete('/api/lists/:wordId', (c) => {
  const profile = resolveProfile(c);
  const db = getDb();
  const wordId = Number(c.req.param('wordId'));
  db.prepare(`DELETE FROM profile_word_lists WHERE profile_id = ? AND word_id = ? AND list_name = 'inbox'`).run(
    profile.id,
    wordId,
  );
  return c.json({ ok: true });
});
