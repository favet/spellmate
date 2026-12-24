import { Hono } from 'hono';
import { fsrs, Rating, State, type Grade } from 'ts-fsrs';
import { getDb, safeJsonParse } from '../db.js';
import { ensureProfile, toProfileDTO } from '../profiles.js';
import {
  getAudioCandidates,
  getDailyWordIds,
  getEffectiveWordRating,
  getTodayUtcDate,
  pickNextWord,
  toPromptDTO,
  type AudioRow,
  type WordRow,
} from '../selector.js';
import { applyStatsAttemptDelta, ensureMaterializedStats, getDeviceBaselineMsPerChar } from '../stats.js';
import { cardFromRow, getWordPatterns, loadCardRow, resolveProfile, saveCard, type StoredCardRow } from '../http.js';
import { classifyAttempt, normalizeAttempt } from '../../shared/diff.js';
import { maskWordInText } from '../../shared/mask.js';
import {
  applyInactivityRdDecay,
  COLD_WORD_RD,
  MIN_USERS_FOR_LIVE_WORD_RATING,
  updateGlicko2,
} from '../../shared/rating.js';
import type {
  AttemptResultDTO,
  InputDevice,
  OriginFamily,
  OverrideTypoResultDTO,
  PracticeMode,
  RevealDTO,
} from '../../shared/types.js';

const scheduler = fsrs({ enable_fuzz: true, maximum_interval: 365 });

export const sessionRoutes = new Hono();

// Fetch next word prompt(s) for zero-latency preloading
sessionRoutes.post('/api/session/next', async (c) => {
  const profile = resolveProfile(c);
  const prefs = safeJsonParse<{ includeSynth?: boolean }>(profile.prefs_json, {});
  const body = (await c.req.json().catch(() => ({}))) as {
    mode?: PracticeMode;
    count?: number;
    focusPatternId?: string;
    focusOrigin?: string;
    excludeWordIds?: number[];
    listName?: string;
    placementStep?: number;
    placementTotal?: number;
    blitzStep?: number;
    blitzTotal?: number;
  };

  const mode: PracticeMode = body.mode || 'adaptive';
  const db = getDb();

  // Daily 10 mode returns the exact same locked 10 words for every player today
  if (mode === 'daily') {
    const dailyDate = getTodayUtcDate();
    const dailyIds = getDailyWordIds(dailyDate);
    const prompts = [];
    for (let i = 0; i < dailyIds.length; i++) {
      const wid = dailyIds[i];
      const w = db.prepare(`SELECT * FROM words WHERE id = ?`).get(wid) as WordRow | undefined;
      if (!w) continue;
      const cands = getAudioCandidates(profile.id, w.id, prefs.includeSynth !== false);
      const audio: AudioRow | undefined =
        cands[0] || getAudioCandidates(profile.id, w.id, true)[0];
      if (!audio) continue;
      prompts.push(
        toPromptDTO({
          profileId: profile.id,
          word: w,
          audio,
          candidateCount: Math.max(1, cands.length),
          mode: 'daily',
          dailyStep: i + 1,
          dailyTotal: dailyIds.length,
          dailyDate,
        }),
      );
    }
    return c.json({ prompts });
  }

  const count = Math.max(1, Math.min(4, Number(body.count ?? 1)));
  const exclude = [...(body.excludeWordIds ?? [])];
  const prompts = [];

  for (let i = 0; i < count; i++) {
    const picked = pickNextWord({
      profileId: profile.id,
      userRating: profile.rating,
      userRd: profile.rd,
      userVolatility: profile.volatility,
      userLastSeenAt: profile.last_attempt_at ?? profile.last_seen_at,
      includeSynth: prefs.includeSynth !== false,
      mode,
      focusPatternId: body.focusPatternId,
      focusOrigin: body.focusOrigin,
      excludeWordIds: exclude,
      listName: body.listName,
    });
    if (!picked) break;
    exclude.push(picked.word.id);
    prompts.push(
      toPromptDTO({
        profileId: profile.id,
        word: picked.word,
        audio: picked.audio,
        candidateCount: picked.candidateCount,
        mode,
        placementStep: body.placementStep !== undefined ? body.placementStep + i : undefined,
        placementTotal: body.placementTotal,
        blitzStep: body.blitzStep !== undefined ? body.blitzStep + i : undefined,
        blitzTotal: body.blitzTotal,
        selectionReason: picked.selectionReason,
      }),
    );
  }

  return c.json({ prompts });
});

// Reveal non-spoiler hints (definition / verified cloze sentence — always masked)
sessionRoutes.get('/api/word/:id/hint', (c) => {
  resolveProfile(c);
  const wordId = Number(c.req.param('id'));
  const type = c.req.query('type') || 'definition';
  const db = getDb();
  const word = db
    .prepare(`SELECT headword, definition, cloze_sentence, accepted_variants_json FROM words WHERE id = ?`)
    .get(wordId) as
    | { headword: string; definition: string | null; cloze_sentence: string | null; accepted_variants_json: string }
    | undefined;
  if (!word) return c.json({ error: 'Word not found' }, 404);
  const variants = safeJsonParse<string[]>(word.accepted_variants_json, []);
  if (type === 'sentence') {
    return c.json({
      type: 'sentence',
      text: word.cloze_sentence ? maskWordInText(word.headword, word.cloze_sentence, variants) : null,
    });
  }
  return c.json({ type: 'definition', text: maskWordInText(word.headword, word.definition, variants) });
});

// Submit attempt (authoritative grading, span diff, FSRS, Glicko-2, incremental stats)
sessionRoutes.post('/api/attempt', async (c) => {
  const profile = resolveProfile(c);
  const db = getDb();
  const body = (await c.req.json().catch(() => ({}))) as {
    wordId: number;
    audioAssetId?: number;
    mode?: PracticeMode;
    inputDevice?: InputDevice;
    submittedText?: string;
    gaveUp?: boolean;
    hintsUsed?: number;
    audioReplays?: number;
    audioDurationMs?: number | null;
    recallLatencyMs?: number | null;
    activeTypingMs?: number | null;
    backspaceCount?: number;
    keystrokeTimingsMs?: number[];
    isRetypeCorrection?: boolean;
    placementFinished?: boolean;
  };

  const word = db.prepare(`SELECT * FROM words WHERE id = ?`).get(Number(body.wordId)) as WordRow | undefined;
  if (!word) return c.json({ error: 'Word not found' }, 404);

  const audioRow = body.audioAssetId
    ? (db.prepare(`SELECT source, attribution FROM audio_assets WHERE id = ?`).get(Number(body.audioAssetId)) as
        | { source: 'wiktionary' | 'kokoro_ipa' | 'manual'; attribution: string }
        | undefined)
    : undefined;

  const patterns = getWordPatterns(word.id);
  const acceptedVariants = safeJsonParse<string[]>(word.accepted_variants_json, []);
  const submittedText = String(body.submittedText ?? '');
  const isRetype = Boolean(body.isRetypeCorrection);
  const keystrokeTimings = Array.isArray(body.keystrokeTimingsMs)
    ? body.keystrokeTimingsMs
        .slice(0, 80)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 60_000)
        .map((v) => Math.round(v))
    : undefined;

  const cls = classifyAttempt({
    target: word.headword,
    submitted: submittedText,
    acceptedVariants,
    patterns,
    keystrokeTimingsMs: keystrokeTimings,
    gaveUp: Boolean(body.gaveUp),
  });

  const hintsUsed = Math.max(0, Math.min(10, Number(body.hintsUsed ?? 0)));
  const audioReplays = Math.max(0, Math.min(50, Number(body.audioReplays ?? 0)));
  const inputDevice: InputDevice = body.inputDevice === 'touch' ? 'touch' : 'keyboard';
  const activeMs =
    typeof body.activeTypingMs === 'number' && Number.isFinite(body.activeTypingMs)
      ? Math.max(0, Math.min(60000, Math.round(body.activeTypingMs)))
      : null;
  const recallMs =
    typeof body.recallLatencyMs === 'number' && Number.isFinite(body.recallLatencyMs)
      ? Math.max(0, Math.min(60000, Math.round(body.recallLatencyMs)))
      : null;
  const audioDurMs =
    typeof body.audioDurationMs === 'number' && Number.isFinite(body.audioDurationMs)
      ? Math.max(0, Math.min(20000, Math.round(body.audioDurationMs)))
      : null;
  const backspaces = Math.max(0, Math.min(200, Number(body.backspaceCount ?? 0)));

  let fsrsRatingNum = 0;
  let nextDueDays: number | null = null;
  let eloDelta = 0;
  let ratingUpdated = false;
  let newUserRating = profile.rating;
  let newUserRd = profile.rd;
  let prevCardRow: StoredCardRow | null = null;
  let matchedCommonTypo = false;

  if (!cls.isCorrect && word.common_typos_json) {
    const typos = safeJsonParse<string[]>(word.common_typos_json, []);
    const subNorm = normalizeAttempt(submittedText);
    matchedCommonTypo = Array.isArray(typos) && typos.some((t) => normalizeAttempt(t) === subNorm);
  }

  let attemptId = 0;
  const nowMs = Date.now();
  const baseline = isRetype ? null : getDeviceBaselineMsPerChar(profile.id, inputDevice);
  if (!isRetype) ensureMaterializedStats(profile.id);

  db.exec('BEGIN');
  try {
    if (!isRetype) {
      prevCardRow = loadCardRow(profile.id, word.id);
      const prevCard = cardFromRow(prevCardRow);
      const mspc = activeMs !== null ? activeMs / Math.max(1, word.headword.length) : null;

      let grade: Grade = Rating.Good;
      if (!cls.isCorrect) {
        grade = Rating.Again;
      } else if (baseline && mspc && mspc > baseline * 2.1) {
        grade = Rating.Hard;
      } else if (
        prevCard.state !== State.New &&
        backspaces === 0 &&
        audioReplays === 0 &&
        baseline &&
        mspc &&
        mspc < baseline * 0.85
      ) {
        grade = Rating.Easy;
      } else {
        grade = Rating.Good;
      }

      const res = scheduler.repeat(prevCard, new Date(nowMs));
      const nextCard = res[grade].card;
      saveCard(profile.id, word.id, nextCard);
      fsrsRatingNum = grade;
      nextDueDays = Math.max(0, Math.round((nextCard.due.getTime() - nowMs) / 86400_000));

      // Only update global skill rating on COLD attempts (first time or >= 7 days since last attempt on this word)
      // so reviewing recently-seen words updates FSRS + pattern mastery without farming/tanking MMR!
      const lastAttemptRow = db
        .prepare(
          `SELECT MAX(created_at) AS last_at FROM attempts
           WHERE profile_id = ? AND word_id = ? AND is_retype_correction = 0 AND is_typo_override = 0`,
        )
        .get(profile.id, word.id) as { last_at: number | null };
      const isColdAttempt = !lastAttemptRow?.last_at || nowMs - lastAttemptRow.last_at >= 7 * 86400_000;

      // Apply Step 6 inactivity RD decay using last_attempt_at (not throttled last_seen_at!)
      const uDecayed = applyInactivityRdDecay(
        { rating: profile.rating, rd: profile.rd, volatility: profile.volatility },
        profile.last_attempt_at,
        nowMs,
      );
      const effWordRating = getEffectiveWordRating(word);
      const effWordDistinct = Number(word.emp_distinct_users ?? 0);
      const wState = {
        rating: effWordRating,
        rd: effWordDistinct >= MIN_USERS_FOR_LIVE_WORD_RATING ? word.rd : COLD_WORD_RD,
        volatility: word.volatility,
      };

      const score = cls.isCorrect ? 1 : 0;
      let uNext = uDecayed;
      if (isColdAttempt) {
        uNext = updateGlicko2(uDecayed, wState, score);
        eloDelta = Number((uNext.rating - uDecayed.rating).toFixed(1));
        ratingUpdated = true;
      }
      newUserRating = uNext.rating;
      newUserRd = uNext.rd;

      const nextCurStreak = cls.isCorrect ? Number(profile.current_streak ?? 0) + 1 : 0;
      const nextBestStreak = Math.max(Number(profile.best_streak ?? 0), nextCurStreak);

      db.prepare(
        `UPDATE profiles SET rating = ?, rd = ?, volatility = ?,
         current_streak = ?, best_streak = ?,
         placement_completed = CASE WHEN ? = 1 THEN 1 ELSE placement_completed END,
         last_seen_at = ?, last_attempt_at = ? WHERE id = ?`,
      ).run(
        uNext.rating,
        uNext.rd,
        uNext.volatility,
        nextCurStreak,
        nextBestStreak,
        body.placementFinished ? 1 : 0,
        nowMs,
        nowMs,
        profile.id,
      );

      // Protect global word ratings from small-sample swings:
      // Track distinct users accurately; only drift `words.rating` and `rating_attempts` on cold attempts
      // once >= MIN_USERS_FOR_LIVE_WORD_RATING distinct profiles have tried this word.
      const prevByMe = db
        .prepare(
          `SELECT 1 FROM attempts
           WHERE profile_id = ? AND word_id = ? AND is_retype_correction = 0 AND is_typo_override = 0
           LIMIT 1`,
        )
        .get(profile.id, word.id);
      const nextDistinct = prevByMe ? effWordDistinct : effWordDistinct + 1;

      if (isColdAttempt && nextDistinct >= MIN_USERS_FOR_LIVE_WORD_RATING) {
        const wNext = updateGlicko2(wState, uDecayed, 1 - score);
        db.prepare(
          `UPDATE words SET rating = ?, rd = ?, volatility = ?,
           rating_attempts = rating_attempts + 1, emp_distinct_users = ? WHERE id = ?`,
        ).run(wNext.rating, wNext.rd, wNext.volatility, nextDistinct, word.id);
      } else if (isColdAttempt) {
        db.prepare(
          `UPDATE words SET rating_attempts = rating_attempts + 1, emp_distinct_users = ? WHERE id = ?`,
        ).run(nextDistinct, word.id);
      } else if (!prevByMe) {
        db.prepare(`UPDATE words SET emp_distinct_users = ? WHERE id = ?`).run(nextDistinct, word.id);
      }
    }

    const info = db
      .prepare(
        `INSERT INTO attempts(
          profile_id, word_id, audio_asset_id, mode, input_device, submitted_text,
          is_correct, is_uk_variant, is_soft_typo, is_typo_override, is_retype_correction,
          error_type, diff_json, span_results_json, hints_used, audio_replays,
          audio_duration_ms, recall_latency_ms, active_typing_ms, backspace_count,
          keystroke_timings_json, fsrs_rating, elo_delta, user_rating_after, created_at,
          prev_user_rating, prev_user_rd, prev_user_volatility,
          prev_word_rating, prev_word_rd, prev_word_volatility,
          prev_streak, prev_best_streak, prev_card_json
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        profile.id,
        word.id,
        body.audioAssetId ?? null,
        body.mode || 'adaptive',
        inputDevice,
        submittedText.slice(0, 120),
        cls.isCorrect ? 1 : 0,
        cls.isUkVariant ? 1 : 0,
        cls.isSoftTypo ? 1 : 0,
        isRetype ? 1 : 0,
        cls.errorType,
        JSON.stringify(cls.diff),
        JSON.stringify(cls.spanResults),
        hintsUsed,
        audioReplays,
        audioDurMs,
        recallMs,
        activeMs,
        backspaces,
        keystrokeTimings ? JSON.stringify(keystrokeTimings) : null,
        fsrsRatingNum,
        eloDelta,
        newUserRating,
        nowMs,
        isRetype ? null : profile.rating,
        isRetype ? null : profile.rd,
        isRetype ? null : profile.volatility,
        isRetype ? null : word.rating,
        isRetype ? null : word.rd,
        isRetype ? null : word.volatility,
        isRetype ? null : Number(profile.current_streak ?? 0),
        isRetype ? null : Number(profile.best_streak ?? 0),
        isRetype ? null : prevCardRow ? JSON.stringify(prevCardRow) : '__NONE__',
      );
    attemptId = Number(info.lastInsertRowid);

    if (!isRetype) {
      applyStatsAttemptDelta({
        profileId: profile.id,
        origin: word.surface_origin,
        headwordLen: word.headword.length,
        submittedText,
        isCorrect: cls.isCorrect,
        activeTypingMs: activeMs,
        spanResults: cls.spanResults,
        sign: 1,
        skipEnsure: true,
      });
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Detect longest inter-keystroke pause for subtle coaching feedback
  let pauseIdx: number | null = null;
  if (keystrokeTimings && keystrokeTimings.length >= 4) {
    let maxGap = 0;
    let sumGap = 0;
    for (let i = 1; i < keystrokeTimings.length; i++) {
      const gap = keystrokeTimings[i] - keystrokeTimings[i - 1];
      sumGap += gap;
      if (gap > maxGap) {
        maxGap = gap;
        pauseIdx = i;
      }
    }
    const avgGap = sumGap / (keystrokeTimings.length - 1);
    if (maxGap < Math.max(450, avgGap * 2.6)) pauseIdx = null;
  }

  const reveal: RevealDTO = {
    wordId: word.id,
    headword: word.headword,
    pos: word.pos,
    definition: word.definition,
    exampleSentence: word.example_sentence,
    ipaUs: word.ipa_us,
    surfaceOrigin: word.surface_origin,
    rootChain: safeJsonParse<string[]>(word.root_chain_json, []),
    patterns,
    acceptedVariants,
    wordfreqZipf: word.wordfreq_zipf,
    wordRating: Math.round(getEffectiveWordRating(word)),
    wordTier: word.difficulty_tier,
    audioSource: audioRow?.source || 'wiktionary',
    audioAttribution: audioRow?.attribution || 'Wiktionary / Wikimedia Commons (CC-BY-SA)',
  };

  const result: AttemptResultDTO = {
    attemptId,
    isCorrect: cls.isCorrect,
    isUkVariant: cls.isUkVariant,
    ukVariantNote: cls.ukVariantNote,
    isSoftTypo: cls.isSoftTypo,
    matchedCommonTypo,
    ratingUpdated,
    errorType: cls.errorType,
    diff: cls.diff,
    spanResults: cls.spanResults,
    requiresRetype: !cls.isCorrect && !isRetype,
    fsrsRating: fsrsRatingNum,
    eloDelta,
    newUserRating: Math.round(newUserRating),
    newUserRd: Math.round(newUserRd),
    nextDueDays,
    reveal,
    keystrokePauseAlert: pauseIdx,
  };

  return c.json(result);
});

// One-click "that was a keyboard slip, not a spelling mistake" override (disabled in Blitz/Daily).
// Excludes attempt from materialized stats and reverts Glicko-2, streak, and FSRS card when safe.
sessionRoutes.post('/api/attempt/:id/override-typo', (c) => {
  const profile = resolveProfile(c);
  const db = getDb();
  const attemptId = Number(c.req.param('id'));
  const row = db
    .prepare(
      `SELECT a.*, w.surface_origin, LENGTH(w.headword) AS headword_len
       FROM attempts a
       JOIN words w ON w.id = a.word_id
       WHERE a.id = ? AND a.profile_id = ?`,
    )
    .get(attemptId, profile.id) as
    | {
        id: number;
        word_id: number;
        mode: string;
        is_typo_override: number;
        is_retype_correction: number;
        is_correct: number;
        submitted_text: string;
        active_typing_ms: number | null;
        span_results_json: string;
        surface_origin: OriginFamily;
        headword_len: number;
        prev_user_rating: number | null;
        prev_user_rd: number | null;
        prev_user_volatility: number | null;
        prev_word_rating: number | null;
        prev_word_rd: number | null;
        prev_word_volatility: number | null;
        prev_streak: number | null;
        prev_best_streak: number | null;
        prev_card_json: string | null;
        created_at: number;
      }
    | undefined;

  if (!row) return c.json({ error: 'Attempt not found' }, 404);
  if (row.mode === 'blitz' || row.mode === 'daily') {
    return c.json({ error: 'Typo overrides are disabled in Blitz and Daily modes.' }, 403);
  }
  if (row.is_typo_override === 1) {
    const res: OverrideTypoResultDTO = {
      ok: true,
      revertedRating: false,
      profile: toProfileDTO(ensureProfile(profile.id)),
    };
    return c.json(res);
  }

  let revertedRating = false;
  if (row.is_retype_correction === 0) ensureMaterializedStats(profile.id);
  db.exec('BEGIN');
  try {
    db.prepare(`UPDATE attempts SET is_typo_override = 1 WHERE id = ?`).run(attemptId);

    if (row.is_retype_correction === 0) {
      const spans = safeJsonParse<Array<{ patternId: string; matched: boolean }>>(row.span_results_json, []);
      applyStatsAttemptDelta({
        profileId: profile.id,
        origin: row.surface_origin,
        headwordLen: row.headword_len,
        submittedText: row.submitted_text,
        isCorrect: row.is_correct === 1,
        activeTypingMs: row.active_typing_ms,
        spanResults: spans,
        sign: -1,
        skipEnsure: true,
      });

      // Determine whether this attempt was the user's only active attempt on this word and/or a cold attempt
      const remainingByMe = db
        .prepare(
          `SELECT 1 FROM attempts
           WHERE profile_id = ? AND word_id = ? AND is_retype_correction = 0 AND is_typo_override = 0 AND id != ?
           LIMIT 1`,
        )
        .get(profile.id, row.word_id, row.id);
      const priorAtRow = db
        .prepare(
          `SELECT MAX(created_at) AS last_at FROM attempts
           WHERE profile_id = ? AND word_id = ? AND is_retype_correction = 0 AND is_typo_override = 0 AND id < ?`,
        )
        .get(profile.id, row.word_id, row.id) as { last_at: number | null };
      const wasCold = !priorAtRow?.last_at || row.created_at - priorAtRow.last_at >= 7 * 86400_000;

      // Revert FSRS card state if no newer active graded attempt exists for this word
      const newerForWord = db
        .prepare(
          `SELECT 1 FROM attempts
           WHERE profile_id = ? AND word_id = ? AND is_retype_correction = 0 AND is_typo_override = 0 AND id > ?
           LIMIT 1`,
        )
        .get(profile.id, row.word_id, row.id);
      if (!newerForWord && row.prev_card_json) {
        if (row.prev_card_json === '__NONE__') {
          db.prepare(`DELETE FROM card_state WHERE profile_id = ? AND word_id = ?`).run(
            profile.id,
            row.word_id,
          );
        } else {
          const parsedCard = safeJsonParse<StoredCardRow | null>(row.prev_card_json, null);
          if (parsedCard) saveCard(profile.id, row.word_id, cardFromRow(parsedCard));
        }
      }

      // Revert Glicko-2 + streak cleanly when this is the player's latest active graded attempt
      const newerGlobal = db
        .prepare(
          `SELECT 1 FROM attempts
           WHERE profile_id = ? AND is_retype_correction = 0 AND is_typo_override = 0 AND id > ?
           LIMIT 1`,
        )
        .get(profile.id, row.id);
      if (
        !newerGlobal &&
        row.prev_user_rating !== null &&
        row.prev_user_rd !== null &&
        row.prev_user_volatility !== null
      ) {
        db.prepare(
          `UPDATE profiles
           SET rating = ?, rd = ?, volatility = ?,
               current_streak = COALESCE(?, current_streak),
               best_streak = COALESCE(?, best_streak)
           WHERE id = ?`,
        ).run(
          row.prev_user_rating,
          row.prev_user_rd,
          row.prev_user_volatility,
          row.prev_streak,
          row.prev_best_streak,
          profile.id,
        );
        if (
          row.prev_word_rating !== null &&
          row.prev_word_rd !== null &&
          row.prev_word_volatility !== null
        ) {
          db.prepare(
            `UPDATE words
             SET rating = CASE WHEN emp_distinct_users >= ${MIN_USERS_FOR_LIVE_WORD_RATING} THEN ? ELSE rating END,
                 rd = CASE WHEN emp_distinct_users >= ${MIN_USERS_FOR_LIVE_WORD_RATING} THEN ? ELSE rd END,
                 volatility = CASE WHEN emp_distinct_users >= ${MIN_USERS_FOR_LIVE_WORD_RATING} THEN ? ELSE volatility END
             WHERE id = ?`,
          ).run(row.prev_word_rating, row.prev_word_rd, row.prev_word_volatility, row.word_id);
        }
        revertedRating = true;
      }

      if (wasCold || !remainingByMe) {
        db.prepare(
          `UPDATE words
           SET rating_attempts = CASE WHEN ? = 1 THEN MAX(0, rating_attempts - 1) ELSE rating_attempts END,
               emp_distinct_users = CASE WHEN ? = 1 THEN MAX(0, emp_distinct_users - 1) ELSE emp_distinct_users END
           WHERE id = ?`,
        ).run(wasCold ? 1 : 0, remainingByMe ? 0 : 1, row.word_id);
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const res: OverrideTypoResultDTO = {
    ok: true,
    revertedRating,
    profile: toProfileDTO(ensureProfile(profile.id)),
  };
  return c.json(res);
});
