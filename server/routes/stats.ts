import { Hono } from 'hono';
import { getDb, safeJsonParse } from '../db.js';
import { getStatsOverview } from '../stats.js';
import { getWordPatterns, resolveProfile } from '../http.js';
import { normalizeAttempt } from '../../shared/diff.js';
import type { CorpusItemDTO, CorpusResponseDTO, OriginFamily, WordDetailDTO } from '../../shared/types.js';

export const statsRoutes = new Hono();

// Stats overview (materialized pattern/origin summaries + live SQL aggregates)
statsRoutes.get('/api/stats', (c) => {
  const profile = resolveProfile(c);
  return c.json(getStatsOverview(profile.id));
});

// Word detail (used by StatsView expandable fragile words)
statsRoutes.get('/api/word/:id/detail', (c) => {
  resolveProfile(c);
  const wordId = Number(c.req.param('id'));
  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, headword, pos, definition, example_sentence, ipa_us, surface_origin, root_chain_json, rating
       FROM words WHERE id = ?`,
    )
    .get(wordId) as
    | {
        id: number;
        headword: string;
        pos: string | null;
        definition: string | null;
        example_sentence: string | null;
        ipa_us: string | null;
        surface_origin: OriginFamily;
        root_chain_json: string;
        rating: number;
      }
    | undefined;
  if (!row) return c.json({ error: 'Word not found' }, 404);

  const detail: WordDetailDTO = {
    wordId: row.id,
    headword: row.headword,
    pos: row.pos,
    definition: row.definition,
    exampleSentence: row.example_sentence,
    ipaUs: row.ipa_us,
    surfaceOrigin: row.surface_origin,
    rootChain: safeJsonParse<string[]>(row.root_chain_json, []),
    patterns: getWordPatterns(row.id),
    wordRating: Math.round(row.rating),
  };
  return c.json(detail);
});

// Corpus search with pagination, sorting, and server-side audio source filtering
statsRoutes.get('/api/corpus', (c) => {
  resolveProfile(c);
  const db = getDb();
  const q = normalizeAttempt(c.req.query('q') || '');
  const origin = c.req.query('origin') || '';
  const audioFilter = c.req.query('audio') || 'all';
  const sort = c.req.query('sort') || 'rating_asc';
  const limit = Math.min(100, Math.max(10, Number(c.req.query('limit') || 40)));
  const offset = Math.max(0, Math.floor(Number(c.req.query('offset') || 0)));

  const clauses = [`w.status = 'active'`];
  const params: Array<string | number> = [];

  if (q) {
    clauses.push(`w.normalized LIKE ?`);
    params.push(`${q}%`);
  }
  if (origin) {
    clauses.push(`w.surface_origin = ?`);
    params.push(origin);
  }
  if (audioFilter === 'human') {
    clauses.push(
      `EXISTS (SELECT 1 FROM audio_assets a WHERE a.word_id = w.id AND a.status = 'active' AND a.source IN ('manual', 'wiktionary'))`,
    );
  } else if (audioFilter === 'synth') {
    clauses.push(
      `EXISTS (SELECT 1 FROM audio_assets a WHERE a.word_id = w.id AND a.status = 'active' AND a.source = 'kokoro_ipa')`,
    );
  }

  let orderBy = 'w.rating ASC, w.wordfreq_zipf DESC';
  if (sort === 'rating_desc') orderBy = 'w.rating DESC, w.wordfreq_zipf ASC';
  else if (sort === 'zipf_desc') orderBy = 'w.wordfreq_zipf DESC, w.rating ASC';
  else if (sort === 'alpha') orderBy = 'w.normalized ASC';

  const whereSql = clauses.join(' AND ');
  const countRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM words w WHERE ${whereSql}`)
    .get(...params) as { cnt: number };

  const items = db
    .prepare(
      `SELECT w.id, w.headword, w.pos, w.surface_origin, w.ipa_us, w.wordfreq_zipf, w.rating, w.rating_attempts,
              (SELECT a.source FROM audio_assets a WHERE a.word_id = w.id AND a.status = 'active'
               ORDER BY CASE a.source WHEN 'manual' THEN 0 WHEN 'kokoro_ipa' THEN 1 ELSE 2 END LIMIT 1) AS audio_source
       FROM words w
       WHERE ${whereSql}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as unknown as CorpusItemDTO[];

  const payload: CorpusResponseDTO = {
    items,
    total: Number(countRow?.cnt ?? 0),
    offset,
    limit,
  };
  return c.json(payload);
});
