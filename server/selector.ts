import { getDb, safeJsonParse } from './db.js';
import {
  applyInactivityRdDecay,
  COLD_WORD_RD,
  expectedPassProbability,
  MIN_USERS_FOR_LIVE_WORD_RATING,
  targetOpponentRatingForPassProb,
} from '../shared/rating.js';
import { DAILY_BANDS, DAILY_TOTAL } from '../shared/daily.js';
import { CONFUSABLE_PATTERN_GROUPS } from '../shared/patterns.js';
import { maskWordInText } from '../shared/mask.js';
import { computePatternStats } from './stats.js';
import type { AudioAssetDTO, OriginFamily, PracticeMode, PromptWordDTO } from '../shared/types.js';

export { DAILY_TOTAL };
const REVIEW_COOLDOWN_MS = 12 * 3600_000;
const QUALITY_TIEBREAK_WEIGHT = 0.06;
const EFFECTIVE_RATING_SQL = `CASE WHEN w.emp_distinct_users >= ${MIN_USERS_FOR_LIVE_WORD_RATING} THEN w.rating ELSE COALESCE(w.prior_rating, w.rating) END`;

export function getTodayUtcDate(): string {
  return new Date().toISOString().slice(0, 10);
}

// Simple deterministic PRNG (mulberry32) so every friend gets the exact same Daily 10 words
function seededRng(seedStr: string): () => number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasExactClozeMatch(
  headword: string,
  exampleSentence: string | null | undefined,
  clozeSentence: string | null | undefined,
): boolean {
  if (!clozeSentence || !clozeSentence.trim()) return false;
  if (!exampleSentence || !exampleSentence.trim()) return true;
  const hw = headword.trim().replace(/[\u2018\u2019]/g, "'");
  const ex = exampleSentence.replace(/[\u2018\u2019]/g, "'");
  return new RegExp(`\\b${escapeRegExp(hw)}\\b`, 'i').test(ex);
}

function hasCompoundLeakInDefinition(headword: string, definition: string | null | undefined): boolean {
  if (!definition) return false;
  const hw = headword.toLowerCase();
  if (hw.length < 8 || /[^a-z]/.test(hw)) return false;
  const def = definition.toLowerCase();
  const SKIP = new Set(['able', 'ible', 'tion', 'sion', 'ment', 'ness', 'less', 'like', 'some', 'more', 'most', 'very', 'from', 'with', 'into', 'over', 'back', 'self', 'part', 'form', 'make', 'made', 'well', 'high', 'long', 'time', 'work', 'good', 'have', 'that', 'this', 'only', 'also', 'when', 'than', 'then', 'used', 'both', 'each']);
  // Check exact 2-word compound splits (e.g. arrowhead -> arrow + head, bodybuilder -> body + builder)
  for (let i = 4; i <= hw.length - 4; i++) {
    const left = hw.slice(0, i);
    const right = hw.slice(i);
    if (SKIP.has(left) || SKIP.has(right)) continue;
    const leftRe = new RegExp(`\\b${escapeRegExp(left)}(?:s|es)?\\b`, 'i');
    const rightRe = new RegExp(`\\b${escapeRegExp(right)}(?:s|es)?\\b`, 'i');
    if (leftRe.test(def) || rightRe.test(def)) return true;
  }
  return false;
}

export function getDailyWordIds(dateStr = getTodayUtcDate()): number[] {
  const db = getDb();
  const cached = db
    .prepare(`SELECT word_ids_json FROM daily_challenges WHERE daily_date = ?`)
    .get(dateStr) as { word_ids_json: string } | undefined;
  if (cached) {
    const ids = safeJsonParse<number[]>(cached.word_ids_json, []);
    if (Array.isArray(ids) && ids.length === DAILY_TOTAL) return ids;
  }

  // Deterministic 15-word escalating ramp: 5 rungs x 3 words of REAL orthographic traps (T4 -> T10)
  const rng = seededRng(`spell.favet.net:daily15v2:${dateStr}`);
  const pickedIds: number[] = [];
  const used = new Set<number>();

  type DailyCandRow = {
    id: number;
    headword: string;
    eff_r: number;
    is_common_misspelling: number;
    definition: string | null;
    example_sentence: string | null;
    cloze_sentence: string | null;
    accepted_variants_json: string;
  };

  const queryBand = (
    tiers: number[],
    minZipf: number,
    minQual: number,
    excludeHyphens: boolean,
    preferCommon: boolean,
    strict: boolean,
  ) => {
    const placeholders = tiers.map(() => '?').join(', ');
    const raw = db
      .prepare(
        `SELECT w.id, w.headword, ${EFFECTIVE_RATING_SQL} AS eff_r, w.is_common_misspelling,
                w.definition, w.example_sentence, w.cloze_sentence, w.accepted_variants_json
         FROM words w
         WHERE w.status = 'active'
           AND w.has_audio = 1
           AND w.normalized NOT LIKE '% %'
           ${excludeHyphens ? "AND w.normalized NOT LIKE '%-%'" : ''}
           ${
             strict
               ? `AND w.word_form_type = 'stem'
                  AND w.ipa_us IS NOT NULL AND w.ipa_us != ''
                  AND TRIM(w.definition) NOT LIKE '%:'
                  AND EXISTS (
                    SELECT 1 FROM audio_assets a
                    WHERE a.word_id = w.id AND a.status = 'active' AND a.flag_votes = 0
                  )
                  AND EXISTS (
                    SELECT 1 FROM word_patterns wp
                    WHERE wp.word_id = w.id AND wp.pattern_id != 'schwa_ar_er_or'
                  )`
               : ''
           }
           AND w.wordfreq_zipf >= ?
           AND w.quality_score >= ?
           AND w.difficulty_tier IN (${placeholders})
           AND (w.definition IS NOT NULL AND w.definition != '')
         ORDER BY ${preferCommon ? 'w.is_common_misspelling DESC,' : ''} w.id ASC`,
      )
      .all(minZipf, minQual, ...tiers) as DailyCandRow[];

    if (!strict) return raw;
    return raw.filter((r) => {
      const variants = safeJsonParse<string[]>(r.accepted_variants_json, []);
      if (!maskWordInText(r.headword, r.definition, variants)) return false;
      if (hasCompoundLeakInDefinition(r.headword, r.definition)) return false;
      // Avoid words whose cloze sentence blanks out a different inflection than the spoken headword
      if (r.cloze_sentence && !hasExactClozeMatch(r.headword, r.example_sentence, r.cloze_sentence)) {
        return false;
      }
      return true;
    });
  };

  for (const band of DAILY_BANDS) {
    // Do NOT block obscure/hard words by high Zipf floor — keep only broken-clue/flag/low-quality guards.
    let pool = queryBand(band.tiers, 0, 0.45, true, Boolean(band.preferCommonMisspelling), true).filter(
      (r) => !used.has(r.id),
    );
    if (pool.length < band.count) {
      pool = queryBand(band.tiers, 0, 0.35, true, Boolean(band.preferCommonMisspelling), true).filter(
        (r) => !used.has(r.id),
      );
    }
    if (pool.length < band.count) {
      pool = queryBand(band.tiers, 0, 0.40, true, Boolean(band.preferCommonMisspelling), false).filter(
        (r) => !used.has(r.id),
      );
    }
    // Prefer common misspellings in everyday/tricky rungs when the pool is rich enough
    const preferredPool = band.preferCommonMisspelling
      ? pool.filter((r) => r.is_common_misspelling === 1)
      : [];
    const bandChosen: Array<{ id: number; eff_r: number }> = [];

    const drawFrom = (source: Array<{ id: number; eff_r: number }>, need: number) => {
      const avail = source.filter((r) => !used.has(r.id));
      while (bandChosen.length < need && avail.length > 0) {
        const idx = Math.floor(rng() * avail.length);
        const [item] = avail.splice(idx, 1);
        used.add(item.id);
        bandChosen.push(item);
      }
    };

    if (preferredPool.length >= band.count) {
      drawFrom(preferredPool, band.count);
    } else {
      drawFrom(preferredPool, band.count);
      drawFrom(pool, band.count);
    }

    bandChosen.sort((a, b) => a.eff_r - b.eff_r);
    for (const c of bandChosen) pickedIds.push(c.id);
  }

  // Fallback for tiny test/starter corpora: fill remaining slots ordered ascending by effective rating
  if (pickedIds.length < DAILY_TOTAL) {
    const extras = db
      .prepare(
        `SELECT w.id, ${EFFECTIVE_RATING_SQL} AS eff_r
         FROM words w
         WHERE w.status = 'active'
           AND w.has_audio = 1
           AND w.normalized NOT LIKE '% %'
           AND w.normalized NOT LIKE '%-%'
           AND w.wordfreq_zipf >= 2.0
           AND w.quality_score >= 0.55
           AND (w.definition IS NOT NULL AND w.definition != '')
         ORDER BY eff_r ASC, w.id ASC`,
      )
      .all() as Array<{ id: number; eff_r: number }>;
    for (const e of extras) {
      if (pickedIds.length >= DAILY_TOTAL) break;
      if (!used.has(e.id)) {
        used.add(e.id);
        pickedIds.push(e.id);
      }
    }
  }

  if (pickedIds.length > 0) {
    db.prepare(
      `INSERT INTO daily_challenges(daily_date, word_ids_json, created_at)
       VALUES(?, ?, ?)
       ON CONFLICT(daily_date) DO UPDATE SET word_ids_json=excluded.word_ids_json, created_at=excluded.created_at`,
    ).run(dateStr, JSON.stringify(pickedIds), Date.now());
  }

  return pickedIds;
}

export interface WordRow {
  id: number;
  headword: string;
  normalized: string;
  pos: string | null;
  definition: string | null;
  example_sentence: string | null;
  cloze_sentence: string | null;
  ipa_us: string | null;
  syllables: number;
  phonetic_key: string | null;
  surface_origin: OriginFamily;
  root_chain_json: string;
  word_form_type: string;
  accepted_variants_json: string;
  wordfreq_zipf: number;
  irregularity_score: number;
  rating: number;
  rd: number;
  volatility: number;
  rating_attempts: number;
  status: string;
  difficulty_tier?: number;
  pg_surprisal?: number;
  prior_rating?: number;
  quality_score?: number;
  emp_distinct_users?: number;
  is_common_misspelling?: number;
  common_typos_json?: string;
}

export function getEffectiveWordRating(w: WordRow): number {
  const distinctUsers = Number(w.emp_distinct_users ?? 0);
  if (distinctUsers >= MIN_USERS_FOR_LIVE_WORD_RATING) {
    return w.rating;
  }
  return w.prior_rating ?? w.rating;
}

export interface AudioRow {
  id: number;
  word_id: number;
  source: 'wiktionary' | 'kokoro_ipa' | 'manual';
  license: string;
  attribution: string;
  speaker_id: string | null;
  local_path: string;
  duration_ms: number | null;
  priority: number;
}

export function getAudioCandidates(profileId: string, wordId: number, includeSynth: boolean): AudioRow[] {
  const db = getDb();
  const sourceFilter = includeSynth
    ? `a.source IN ('manual', 'wiktionary', 'kokoro_ipa')`
    : `a.source IN ('manual', 'wiktionary')`;

  return db
    .prepare(
      `SELECT a.id, a.word_id, a.source, a.license, a.attribution, a.speaker_id,
              a.local_path, a.duration_ms, a.priority
       FROM audio_assets a
       LEFT JOIN audio_flags f ON f.audio_asset_id = a.id AND f.profile_id = ?
       WHERE a.word_id = ?
         AND a.status = 'active'
         AND ${sourceFilter}
         AND f.audio_asset_id IS NULL
       ORDER BY
         CASE a.source WHEN 'manual' THEN 0 WHEN 'kokoro_ipa' THEN 1 ELSE 2 END,
         a.priority ASC,
         a.flag_votes ASC,
         a.id ASC`,
    )
    .all(profileId, wordId) as unknown as AudioRow[];
}

export function isWordHomophone(word: WordRow): boolean {
  if (!word.phonetic_key) return false;
  const db = getDb();
  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM words
       WHERE phonetic_key = ? AND normalized != ? AND status = 'active'`,
    )
    .get(word.phonetic_key, word.normalized) as { cnt: number };
  return Number(row?.cnt ?? 0) > 0;
}

export function toPromptDTO(params: {
  profileId: string;
  word: WordRow;
  audio: AudioRow;
  candidateCount: number;
  mode: PracticeMode;
  dailyStep?: number;
  dailyTotal?: number;
  dailyDate?: string;
  dailyNumber?: number;
  dailyBand?: 1 | 2 | 3 | 4 | 5;
  dailyBandLabel?: string;
  dailyPoints?: number;
  selectionReason?: string;
}): PromptWordDTO {
  const { word, audio, mode } = params;
  const homophone = isWordHomophone(word);
  const audioDto: AudioAssetDTO = {
    id: audio.id,
    source: audio.source,
    license: audio.license,
    attribution: audio.attribution,
    speakerId: audio.speaker_id,
    url: `/audio/${audio.local_path.replace(/\\/g, '/')}`,
    durationMs: audio.duration_ms,
  };

  // Mask target word, stems, and accepted variants so clues never spoil the spelling.
  // Never fall back to raw example_sentence when cloze_sentence is null (those often contain
  // alternate spellings like "knaydl" for "knaidel", archaic quotes, or irregular forms like "thought").
  const acceptedVariants = safeJsonParse<string[]>(word.accepted_variants_json, []);
  const contextSentence =
    word.cloze_sentence && hasExactClozeMatch(word.headword, word.example_sentence, word.cloze_sentence)
      ? maskWordInText(word.headword, word.cloze_sentence, acceptedVariants)
      : null;
  const contextDefinition = maskWordInText(word.headword, word.definition, acceptedVariants);

  // Strict anti-spoiler: never include headword, origin, IPA, or pattern tags!
  return {
    wordId: word.id,
    length: word.headword.length,
    hasSpacesOrHyphen: /[\s\-']/.test(word.headword),
    isHomophone: homophone,
    homophoneClue: homophone ? (contextSentence || contextDefinition || null) : null,
    pos: word.pos,
    contextSentence,
    contextDefinition,
    audio: audioDto,
    candidateCount: params.candidateCount,
    mode,
    dailyStep: params.dailyStep,
    dailyTotal: params.dailyTotal,
    dailyDate: params.dailyDate,
    dailyNumber: params.dailyNumber,
    dailyBand: params.dailyBand,
    dailyBandLabel: params.dailyBandLabel,
    dailyPoints: params.dailyPoints,
    selectionReason: params.selectionReason,
    hintAvailable: {
      definition: Boolean(contextDefinition),
      sentence: Boolean(contextSentence),
    },
  };
}

export interface SelectionOptions {
  profileId: string;
  userRating: number;
  userRd: number;
  userVolatility: number;
  userLastSeenAt?: number | null;
  includeSynth: boolean;
  mode: PracticeMode;
  focusPatternId?: string;
  focusOrigin?: string;
  excludeWordIds?: number[];
  listName?: string;
}

export interface PickedWord {
  word: WordRow;
  audio: AudioRow;
  candidateCount: number;
  selectionReason?: string;
}

interface RecentSessionContext {
  recentOriginCounts: Map<string, number>;
  recentPatternCounts: Map<string, number>;
  recentReviewCount: number;
  recentWordIds: Set<number>;
  consecutiveMisses: number;
  consecutiveColdHits: number;
}

function getRecentSessionContext(profileId: string): RecentSessionContext {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT a.word_id, a.is_correct, a.created_at, w.surface_origin, a.span_results_json,
              (SELECT COUNT(*) FROM attempts a2
               WHERE a2.profile_id = a.profile_id AND a2.word_id = a.word_id
                 AND a2.is_retype_correction = 0 AND a2.id < a.id
                 AND a2.created_at >= a.created_at - 7 * 86400_000) AS prior_recent
       FROM attempts a
       JOIN words w ON w.id = a.word_id
       WHERE a.profile_id = ? AND a.is_retype_correction = 0 AND a.is_typo_override = 0
       ORDER BY a.id DESC
       LIMIT 10`,
    )
    .all(profileId) as Array<{
    word_id: number;
    is_correct: number;
    created_at: number;
    surface_origin: string;
    span_results_json: string;
    prior_recent: number;
  }>;

  const recentOriginCounts = new Map<string, number>();
  const recentPatternCounts = new Map<string, number>();
  const recentWordIds = new Set<number>();
  let recentReviewCount = 0;

  for (const r of rows) {
    recentWordIds.add(r.word_id);
    if (r.surface_origin && r.surface_origin !== 'Other') {
      recentOriginCounts.set(r.surface_origin, (recentOriginCounts.get(r.surface_origin) ?? 0) + 1);
    }
    if (Number(r.prior_recent) > 0) recentReviewCount += 1;
    try {
      const spans = JSON.parse(r.span_results_json || '[]') as Array<{ patternId: string }>;
      for (const s of spans) {
        recentPatternCounts.set(s.patternId, (recentPatternCounts.get(s.patternId) ?? 0) + 1);
      }
    } catch {
      // ignore malformed span JSON
    }
  }

  let consecutiveMisses = 0;
  for (const r of rows) {
    if (r.is_correct === 0) consecutiveMisses += 1;
    else break;
  }

  let consecutiveColdHits = 0;
  for (const r of rows) {
    if (Number(r.prior_recent) > 0) continue;
    if (r.is_correct === 1) consecutiveColdHits += 1;
    else break;
  }

  return {
    recentOriginCounts,
    recentPatternCounts,
    recentReviewCount,
    recentWordIds,
    consecutiveMisses,
    consecutiveColdHits,
  };
}

function softmaxSample<T>(items: T[], weights: number[]): T {
  const maxW = Math.max(...weights);
  const exps = weights.map((w) => Math.exp((w - maxW) * 4.5));
  const sum = exps.reduce((a, b) => a + b, 0);
  let r = Math.random() * sum;
  for (let i = 0; i < items.length; i++) {
    r -= exps[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

export function pickNextWord(opts: SelectionOptions): PickedWord | null {
  const db = getDb();
  const now = Date.now();
  const excludeSet = new Set(opts.excludeWordIds ?? []);
  const sourceFilter = opts.includeSynth
    ? `a.source IN ('manual', 'wiktionary', 'kokoro_ipa')`
    : `a.source IN ('manual', 'wiktionary')`;

  const tryWrap = (rows: WordRow[], reason?: string): PickedWord | null => {
    for (const w of rows) {
      if (excludeSet.has(w.id)) continue;
      const cands = getAudioCandidates(opts.profileId, w.id, opts.includeSynth);
      if (cands.length > 0) {
        return { word: w, audio: cands[0], candidateCount: cands.length, selectionReason: reason };
      }
    }
    return null;
  };

  const baseExists = `w.has_audio = 1 AND EXISTS (
    SELECT 1 FROM audio_assets a
    LEFT JOIN audio_flags f ON f.audio_asset_id = a.id AND f.profile_id = ?
    WHERE a.word_id = w.id AND a.status = 'active' AND ${sourceFilter} AND f.audio_asset_id IS NULL
  )`;

  // Mode: Personal Word List
  if (opts.mode === 'list') {
    const listName = opts.listName || 'inbox';
    const rows = db
      .prepare(
        `SELECT w.* FROM profile_word_lists pl
         JOIN words w ON w.id = pl.word_id
         LEFT JOIN card_state c ON c.profile_id = pl.profile_id AND c.word_id = w.id
         WHERE pl.profile_id = ? AND pl.list_name = ? AND w.status = 'active' AND ${baseExists}
         ORDER BY COALESCE(c.due, 0) ASC, RANDOM()
         LIMIT 25`,
      )
      .all(opts.profileId, listName, opts.profileId) as unknown as WordRow[];
    const picked = tryWrap(rows, 'list');
    if (picked) return picked;
  }

  // Mode: Weakness Crucible (specific pattern or origin)
  if (opts.mode === 'crucible') {
    if (opts.focusPatternId) {
      const rows = db
        .prepare(
          `SELECT w.* FROM words w
           JOIN word_patterns wp ON wp.word_id = w.id AND wp.pattern_id = ?
           WHERE w.status = 'active' AND ${baseExists}
           ORDER BY ABS(${EFFECTIVE_RATING_SQL} - ?) ASC, RANDOM()
           LIMIT 40`,
        )
        .all(opts.focusPatternId, opts.profileId, opts.userRating) as unknown as WordRow[];
      const picked = tryWrap(rows, 'focus');
      if (picked) return picked;
    }
    if (opts.focusOrigin) {
      const rows = db
        .prepare(
          `SELECT w.* FROM words w
           WHERE w.status = 'active' AND w.surface_origin = ? AND ${baseExists}
           ORDER BY ABS(${EFFECTIVE_RATING_SQL} - ?) ASC, RANDOM()
           LIMIT 40`,
        )
        .all(opts.focusOrigin, opts.profileId, opts.userRating) as unknown as WordRow[];
      const picked = tryWrap(rows, 'focus');
      if (picked) return picked;
    }
  }

  // Effective user state (widened smoothly after inactivity!)
  const userGlicko = applyInactivityRdDecay(
    { rating: opts.userRating, rd: opts.userRd, volatility: opts.userVolatility },
    opts.userLastSeenAt,
    now,
  );
  const ctx = getRecentSessionContext(opts.profileId);

  // Target pass probability centered near ~78% (Wilson's ~80-85% sweet spot), with flow-recovery / upward-probe nudges
  let targetProb = 0.78;
  let discoveryReason = 'new';
  if (ctx.consecutiveMisses >= 2) {
    targetProb = 0.86;
    discoveryReason = 'warm-up';
  } else if (ctx.consecutiveColdHits >= 4) {
    targetProb = 0.70;
    discoveryReason = 'stretch';
  }
  const targetWordRating = targetOpponentRatingForPassProb(userGlicko, COLD_WORD_RD, targetProb);

  const roll = Math.random();

  // 1) ~20% Spaced Consolidation (FSRS) — capped at 2 per 10 words + 12h cooldown.
  // Prioritizes graduated Review cards (state=2) and genuinely lapsed cards before Learning pileups.
  if (roll < 0.20 && ctx.recentReviewCount < 2) {
    const cooldownCutoff = now - REVIEW_COOLDOWN_MS;
    const dueRows = db
      .prepare(
        `SELECT w.* FROM card_state c
         JOIN words w ON w.id = c.word_id
         WHERE c.profile_id = ?
           AND c.due <= ?
           AND COALESCE(c.last_review, 0) < ?
           AND w.status = 'active'
           AND ${baseExists}
         ORDER BY
           CASE WHEN c.state = 2 THEN 0 WHEN c.lapses >= 1 THEN 1 ELSE 2 END ASC,
           c.due ASC
         LIMIT 25`,
      )
      .all(opts.profileId, now, cooldownCutoff, opts.profileId) as unknown as WordRow[];
    const filteredDue = dueRows.filter((w) => !ctx.recentWordIds.has(w.id));
    const picked = tryWrap(filteredDue.length > 0 ? filteredDue : dueRows, 'review');
    if (picked) return picked;
  }

  // 2) ~25% Contrastive Pattern Interleaving (softmax over top weak patterns + confusable partner swaps!)
  // Excludes 'Other' origin completely and caps any single pattern/origin at <=2 per 10 words.
  if (roll < 0.45) {
    const patStats = computePatternStats(opts.profileId)
      .filter((p) => p.attempts >= 1 && (ctx.recentPatternCounts.get(p.patternId) ?? 0) < 2)
      .slice(0, 6);

    if (patStats.length > 0) {
      const basePat = softmaxSample(
        patStats,
        patStats.map((p) => p.smoothedErrorRate),
      );
      let targetPatId = basePat.patternId;
      let reason = 'focus';

      // 40% of the time, interleave a confusable partner rule to build discrimination!
      const partners = (CONFUSABLE_PATTERN_GROUPS[basePat.patternId] ?? []).filter(
        (id) => (ctx.recentPatternCounts.get(id) ?? 0) < 2,
      );
      if (partners.length > 0 && Math.random() < 0.40) {
        targetPatId = partners[Math.floor(Math.random() * partners.length)];
        reason = 'contrast';
      }

      const rows = db
        .prepare(
          `SELECT w.* FROM words w
           JOIN word_patterns wp ON wp.word_id = w.id AND wp.pattern_id = ?
           LEFT JOIN card_state c ON c.profile_id = ? AND c.word_id = w.id
           WHERE w.status = 'active'
             AND w.wordfreq_zipf >= 2.0
             AND (c.word_id IS NULL OR COALESCE(c.last_review, 0) < ?)
             AND ${baseExists}
           ORDER BY CASE WHEN c.word_id IS NULL THEN 0 ELSE 1 END,
                    ABS(${EFFECTIVE_RATING_SQL} - ?) ASC,
                    w.quality_score DESC
           LIMIT 50`,
        )
        .all(
          targetPatId,
          opts.profileId,
          now - 7 * 86400_000,
          opts.profileId,
          targetWordRating,
        ) as unknown as WordRow[];

      const ranked = rows
        .filter((w) => !excludeSet.has(w.id) && !ctx.recentWordIds.has(w.id))
        .map((w) => {
          const p = expectedPassProbability(userGlicko, {
            rating: getEffectiveWordRating(w),
            rd: w.emp_distinct_users && w.emp_distinct_users >= MIN_USERS_FOR_LIVE_WORD_RATING ? w.rd : COLD_WORD_RD,
            volatility: w.volatility,
          });
          const originPenalty =
            w.surface_origin !== 'Other' && (ctx.recentOriginCounts.get(w.surface_origin) ?? 0) >= 2 ? 0.25 : 0;
          const qBonus = (w.quality_score ?? 0.5) * QUALITY_TIEBREAK_WEIGHT;
          const score = -Math.abs(p - targetProb) + qBonus - originPenalty + (Math.random() * 0.14 - 0.07);
          return { w, score };
        })
        .sort((a, b) => b.score - a.score)
        .map((x) => x.w);

      const picked = tryWrap(ranked, reason);
      if (picked) return picked;
    }
  }

  // 3) ~55% New Discovery at target pass probability (exact inverse-logit window, quality as tiebreaker)
  const queryPool = (minZipf: number, minQual: number, span: number, unseenOnly: boolean) =>
    db
      .prepare(
        `SELECT w.* FROM words w
         LEFT JOIN card_state c ON c.profile_id = ? AND c.word_id = w.id
         WHERE w.status = 'active'
           AND w.has_audio = 1
           AND w.wordfreq_zipf >= ?
           AND w.quality_score >= ?
           ${unseenOnly ? 'AND c.word_id IS NULL' : ''}
           AND ${EFFECTIVE_RATING_SQL} BETWEEN ? AND ?
           AND ${baseExists}
         ORDER BY ABS(${EFFECTIVE_RATING_SQL} - ?) ASC,
                  w.quality_score DESC,
                  RANDOM()
         LIMIT 120`,
      )
      .all(
        opts.profileId,
        minZipf,
        minQual,
        targetWordRating - span,
        targetWordRating + span,
        opts.profileId,
        targetWordRating,
      ) as unknown as WordRow[];

  let pool = queryPool(2.0, 0.55, 280, true);
  if (pool.length < 12) pool = queryPool(1.8, 0.40, 420, true);
  if (pool.length < 8) pool = queryPool(1.5, 0.25, 650, false);

  const ranked = pool
    .filter((w) => !excludeSet.has(w.id))
    .map((w) => {
      const p = expectedPassProbability(userGlicko, {
        rating: getEffectiveWordRating(w),
        rd: w.emp_distinct_users && w.emp_distinct_users >= MIN_USERS_FOR_LIVE_WORD_RATING ? w.rd : COLD_WORD_RD,
        volatility: w.volatility,
      });
      const originPenalty =
        w.surface_origin !== 'Other' && (ctx.recentOriginCounts.get(w.surface_origin) ?? 0) >= 2 ? 0.25 : 0;
      const repeatPenalty = ctx.recentWordIds.has(w.id) ? 0.5 : 0;
      const qBonus = (w.quality_score ?? 0.5) * QUALITY_TIEBREAK_WEIGHT;
      const score =
        -Math.abs(p - targetProb) + qBonus - originPenalty - repeatPenalty + (Math.random() * 0.16 - 0.08);
      return { w, score };
    })
    .sort((a, b) => b.score - a.score)
    .map((x) => x.w);

  const picked = tryWrap(ranked, discoveryReason);
  if (picked) return picked;

  // Fallback: broaden across entire corpus ignoring excludeSet if corpus is tiny
  const fallback = db
    .prepare(
      `SELECT w.* FROM words w
       WHERE w.status = 'active' AND ${baseExists}
       ORDER BY ABS(${EFFECTIVE_RATING_SQL} - ?) ASC, RANDOM() LIMIT 20`,
    )
    .all(opts.profileId, targetWordRating) as unknown as WordRow[];

  for (const w of fallback) {
    const cands = getAudioCandidates(opts.profileId, w.id, opts.includeSynth);
    if (cands.length > 0) {
      return { word: w, audio: cands[0], candidateCount: cands.length, selectionReason: 'new' };
    }
  }

  return null;
}
