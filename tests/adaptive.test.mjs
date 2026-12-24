import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';

// Isolate tests completely from data/spellmate.db
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spellmate-test-'));
const tmpDbPath = path.join(tmpDir, 'test.db');
process.env.SPELLMATE_DB_PATH = tmpDbPath;

const { getDb, safeJsonParse } = await import('../dist-server/server/db.js');
const { ensureProfile } = await import('../dist-server/server/profiles.js');
const { getDailyWordIds, pickNextWord, getTodayUtcDate } = await import('../dist-server/server/selector.js');
const { sessionRoutes } = await import('../dist-server/server/routes/session.js');
const { authRoutes } = await import('../dist-server/server/routes/auth.js');
const { audioRoutes } = await import('../dist-server/server/routes/audio.js');
const { getStatsOverview } = await import('../dist-server/server/stats.js');
const { COLD_WORD_RD, MIN_USERS_FOR_LIVE_WORD_RATING } = await import('../dist-server/shared/rating.js');
const { computeDailyScore, formatDailyShareText } = await import('../dist-server/shared/daily.js');

const app = new Hono();
app.route('/', authRoutes);
app.route('/', sessionRoutes);
app.route('/', audioRoutes);

test.after(() => {
  try {
    getDb().close();
  } catch {
    // ignore
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function insertWord(opts) {
  const db = getDb();
  const res = db
    .prepare(
      `INSERT INTO words(
        headword, normalized, pos, definition, ipa_us, surface_origin,
        wordfreq_zipf, prior_rating, rating, rd, quality_score,
        emp_distinct_users, status, created_at
      ) VALUES(?, ?, 'noun', ?, '/tɛst/', 'Latin', ?, ?, ?, ?, ?, ?, 'active', ?)`,
    )
    .run(
      opts.word,
      opts.word.toLowerCase(),
      opts.definition ?? `Meaning of ${opts.word}`,
      opts.zipf ?? 4.0,
      opts.priorRating ?? 1500,
      opts.rating ?? opts.priorRating ?? 1500,
      opts.rd ?? COLD_WORD_RD,
      opts.quality ?? 0.85,
      opts.distinctUsers ?? 0,
      Date.now(),
    );
  const wordId = Number(res.lastInsertRowid);
  if (opts.withAudio !== false) {
    db.prepare(
      `INSERT INTO audio_assets(word_id, source, license, attribution, local_path, status)
       VALUES(?, 'kokoro_ipa', 'local', 'test', ?, 'active')`,
    ).run(wordId, `kokoro/${opts.word.toLowerCase()}.mp3`);
  }
  return wordId;
}

test('safeJsonParse returns fallback on malformed or empty input', () => {
  assert.deepEqual(safeJsonParse('{"a":1}', {}), { a: 1 });
  assert.deepEqual(safeJsonParse('{bad', { ok: false }), { ok: false });
  assert.deepEqual(safeJsonParse(null, ['x']), ['x']);
});

test('has_audio trigger stays in sync across audio insert, quarantine, and delete', () => {
  const db = getDb();
  const wid = insertWord({ word: 'triggerword', withAudio: false });
  assert.equal(db.prepare(`SELECT has_audio FROM words WHERE id = ?`).get(wid).has_audio, 0);

  const ins = db
    .prepare(
      `INSERT INTO audio_assets(word_id, source, license, attribution, local_path, status)
       VALUES(?, 'wiktionary', 'cc', 'test', 'wiktionary/trigger.ogg', 'active')`,
    )
    .run(wid);
  const aid = Number(ins.lastInsertRowid);
  assert.equal(db.prepare(`SELECT has_audio FROM words WHERE id = ?`).get(wid).has_audio, 1);

  db.prepare(`UPDATE audio_assets SET status = 'quarantined' WHERE id = ?`).run(aid);
  assert.equal(db.prepare(`SELECT has_audio FROM words WHERE id = ?`).get(wid).has_audio, 0);

  db.prepare(`UPDATE audio_assets SET status = 'active' WHERE id = ?`).run(aid);
  assert.equal(db.prepare(`SELECT has_audio FROM words WHERE id = ?`).get(wid).has_audio, 1);

  db.prepare(`DELETE FROM audio_assets WHERE id = ?`).run(aid);
  assert.equal(db.prepare(`SELECT has_audio FROM words WHERE id = ?`).get(wid).has_audio, 0);
});

test('getDailyWordIds builds a 15-word escalating ramp and applies quality filters', () => {
  const db = getDb();
  // Seed 15 clean playable words across T4–T10 matching the new Daily ramp + bad candidates
  const seedTiers = [4, 4, 5, 6, 6, 6, 7, 7, 8, 9, 9, 9, 10, 10, 10];
  for (let i = 0; i < 15; i++) {
    const tier = seedTiers[i];
    const wid = insertWord({
      word: `cleanword${String.fromCharCode(97 + i)}`,
      priorRating: 1350 + i * 50,
      zipf: 4.0,
      quality: 0.9,
    });
    db.prepare(`UPDATE words SET difficulty_tier = ? WHERE id = ?`).run(tier, wid);
  }
  const hyphenId = insertWord({ word: 'well-known', priorRating: 1500, zipf: 4.5, quality: 0.9 });
  const lowQualId = insertWord({ word: 'obscurejunk', priorRating: 1500, zipf: 1.2, quality: 0.2 });

  db.prepare(`DELETE FROM daily_challenges WHERE daily_date = '2099-01-01'`).run();
  const ids = getDailyWordIds('2099-01-01');
  assert.equal(ids.length, 15);
  assert.equal(ids.includes(hyphenId), false);
  assert.equal(ids.includes(lowQualId), false);

  // Verify easy -> hard escalation across the ramp
  const ratings = ids.map((id) => db.prepare(`SELECT prior_rating FROM words WHERE id = ?`).get(id).prior_rating);
  assert.ok(ratings[0] < ratings[ratings.length - 1], `expected ramp ${ratings[0]} < ${ratings[ratings.length - 1]}`);
});

test('getDailyWordIds strict mode rejects flagged audio, truncated defs, form-of defs, and inflected clozes', () => {
  const db = getDb();
  const goodIds = [];
  for (let band = 1; band <= 5; band++) {
    const tier = band * 2;
    for (let j = 0; j < 3; j++) {
      const hw = `strictword${band}${String.fromCharCode(97 + j)}`;
      const wid = insertWord({ word: hw, priorRating: 1100 + band * 150 + j * 10, zipf: 4.0, quality: 0.9 });
      db.prepare(
        `UPDATE words SET difficulty_tier = ?, example_sentence = ?, cloze_sentence = ? WHERE id = ?`,
      ).run(tier, `Use ${hw} clearly in context.`, `Use ________ clearly in context.`, wid);
      goodIds.push(wid);
    }
  }

  const badFlagged = insertWord({ word: 'badflagged', priorRating: 1250, zipf: 4.5, quality: 0.95 });
  db.prepare(`UPDATE words SET difficulty_tier = 2, example_sentence = 'A badflagged test.', cloze_sentence = 'A ________ test.' WHERE id = ?`).run(badFlagged);
  db.prepare(`UPDATE audio_assets SET flag_votes = 1 WHERE word_id = ?`).run(badFlagged);

  const badColon = insertWord({ word: 'badcolon', priorRating: 1250, zipf: 4.5, quality: 0.95, definition: 'Ends with colon:' });
  db.prepare(`UPDATE words SET difficulty_tier = 2, example_sentence = 'A badcolon test.', cloze_sentence = 'A ________ test.' WHERE id = ?`).run(badColon);

  const badInflectCloze = insertWord({ word: 'badprove', priorRating: 1250, zipf: 4.5, quality: 0.95 });
  db.prepare(`UPDATE words SET difficulty_tier = 2, example_sentence = 'It badproved to be true.', cloze_sentence = 'It ________ to be true.' WHERE id = ?`).run(badInflectCloze);

  const badFormOf = insertWord({ word: 'badattended', priorRating: 1250, zipf: 4.5, quality: 0.95, definition: 'simple past and past participle of attend' });
  db.prepare(`UPDATE words SET difficulty_tier = 2, example_sentence = 'She badattended the talk.', cloze_sentence = 'She ________ the talk.' WHERE id = ?`).run(badFormOf);

  const badCompound = insertWord({ word: 'arrowhead', priorRating: 1250, zipf: 4.5, quality: 0.95, definition: 'The pointed part of an arrow.' });
  db.prepare(`UPDATE words SET difficulty_tier = 2, example_sentence = 'He found an arrowhead.', cloze_sentence = 'He found an ________.' WHERE id = ?`).run(badCompound);

  db.prepare(`DELETE FROM daily_challenges WHERE daily_date = '2099-02-02'`).run();
  const ids = getDailyWordIds('2099-02-02');
  assert.equal(ids.length, 15);
  assert.equal(ids.includes(badFlagged), false);
  assert.equal(ids.includes(badColon), false);
  assert.equal(ids.includes(badInflectCloze), false);
  assert.equal(ids.includes(badFormOf), false);
  assert.equal(ids.includes(badCompound), false);
});

test('daily weighted scoring and share formatter mirror rung weights and voided flags', () => {
  const allRight = new Array(15).fill(true);
  assert.equal(computeDailyScore(allRight), 5000);
  // 1 boss right (500) > 3 warmups right (300)
  const bossOnly = new Array(15).fill(false);
  bossOnly[14] = true;
  const warmupsOnly = [true, true, true, ...new Array(12).fill(false)];
  assert.ok(computeDailyScore(bossOnly) > computeDailyScore(warmupsOnly));

  const results = [true, true, true, true, true, false, true, true, true, true, false, true, null, true, false];
  const text = formatDailyShareText({
    dailyNumber: 3,
    score: computeDailyScore(results),
    maxScore: 4500,
    correct: 11,
    total: 14,
    elapsedMs: 42300,
    results,
  });
  assert.match(text, /spellmate #3/);
  assert.match(text, /⬜🟩🟥/);
  assert.match(text, /https:\/\/spell\.favet\.net/);
});

test('flagging audio reverts practice attempts, skips retype, and NEVER voids Daily score', async () => {
  const db = getDb();
  const profile = ensureProfile(null);
  const startRating = profile.rating;
  const cookie = `spellmate_pid=${profile.id}`;

  // 1) Practice mode: flagging reverts rating and excludes attempt
  const practiceWid = insertWord({ word: 'flagpractice', priorRating: 1500 });
  const practiceAid = db.prepare(`SELECT id FROM audio_assets WHERE word_id = ? LIMIT 1`).get(practiceWid).id;
  const pBad = await (
    await app.request('/api/attempt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ wordId: practiceWid, audioAssetId: practiceAid, submittedText: 'wrong', mode: 'adaptive' }),
    })
  ).json();
  assert.equal(pBad.requiresRetype, true);
  const pFlag = await (
    await app.request(`/api/audio/${practiceAid}/flag`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ reason: 'mispronounced' }),
    })
  ).json();
  assert.equal(pFlag.excludedAttempts, 1);
  assert.equal(pFlag.revertedRating, true);
  assert.equal(Math.round(pFlag.profile.rating), Math.round(startRating));

  // 2) Daily mode: flagging reports audio WITHOUT voiding score or preserving perfect bonus
  const dailyDate = getTodayUtcDate();
  const dailyIds = getDailyWordIds(dailyDate);
  const dailyFirstWid = dailyIds[0];
  const dailyFirstAid = db
    .prepare(`SELECT id FROM audio_assets WHERE word_id = ? AND status = 'active' LIMIT 1`)
    .get(dailyFirstWid).id;

  const badRes = await (
    await app.request('/api/attempt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        wordId: dailyFirstWid,
        audioAssetId: dailyFirstAid,
        submittedText: 'totallywrong',
        mode: 'daily',
      }),
    })
  ).json();
  assert.equal(badRes.requiresRetype, false);

  const flagRes = await (
    await app.request(`/api/audio/${dailyFirstAid}/flag`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ reason: 'mispronounced' }),
    })
  ).json();
  assert.equal(flagRes.excludedAttempts, 0);
  assert.equal(flagRes.revertedRating, false);

  for (let i = 1; i < dailyIds.length; i++) {
    const wid = dailyIds[i];
    const hw = db.prepare(`SELECT headword FROM words WHERE id = ?`).get(wid).headword;
    const aid = db.prepare(`SELECT id FROM audio_assets WHERE word_id = ? AND status = 'active' LIMIT 1`).get(wid).id;
    await app.request('/api/attempt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ wordId: wid, audioAssetId: aid, submittedText: hw, mode: 'daily' }),
    });
  }

  const done = await (
    await app.request('/api/daily/complete', {
      method: 'POST',
      headers: { Cookie: cookie },
    })
  ).json();
  assert.equal(done.ok, true);
  assert.equal(done.total, 15);
  assert.equal(done.correct, 14);
  assert.equal(done.maxScore, 5000);
  // 4,500 - 100 (warmup #1 miss) = 4,400 (no +500 perfect bonus!)
  assert.equal(done.score, 4400);
  assert.equal(done.results[0], false);
});

test('selector respects effective live rating once emp_distinct_users >= threshold', () => {
  const db = getDb();
  const liveId = insertWord({
    word: 'calibrated',
    priorRating: 1000,
    rating: 1650,
    rd: 70,
    distinctUsers: MIN_USERS_FOR_LIVE_WORD_RATING,
    zipf: 4.0,
    quality: 0.9,
  });
  // Exclude all other words
  const otherIds = db
    .prepare(`SELECT id FROM words WHERE id != ?`)
    .all(liveId)
    .map((r) => r.id);
  const picked = pickNextWord({
    profileId: ensureProfile(null).id,
    userRating: 1650,
    userRd: 80,
    userVolatility: 0.06,
    includeSynth: true,
    mode: 'adaptive',
    excludeWordIds: otherIds,
  });
  assert.equal(picked?.word.id, liveId);
});

test('POST /api/attempt uses last_attempt_at for inactivity RD decay and cold-only rating_attempts', async () => {
  const db = getDb();
  const profile = ensureProfile(null);
  const thirtyDaysAgo = Date.now() - 30 * 86_400_000;
  // Simulate ensureProfile already refreshing last_seen_at just before submission
  db.prepare(`UPDATE profiles SET rating = 1600, rd = 70, last_seen_at = ?, last_attempt_at = ? WHERE id = ?`).run(
    Date.now(),
    thirtyDaysAgo,
    profile.id,
  );
  const wid = insertWord({ word: 'decaycheck', priorRating: 1550, zipf: 4.2, quality: 0.9 });

  const cookie = `spellmate_pid=${profile.id}`;
  // First (cold) attempt: inactivity decay widens RD beyond 70 before update
  const r1 = await app.request('/api/attempt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      wordId: wid,
      submittedText: 'decaycheck',
      mode: 'adaptive',
      keystrokeTimingsMs: [0, 80, 'bad', -5, 160],
    }),
  });
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.equal(j1.ratingUpdated, true);
  assert.ok(j1.newUserRd > 70, `expected decayed RD > 70, got ${j1.newUserRd}`);
  assert.equal(db.prepare(`SELECT rating_attempts, emp_distinct_users FROM words WHERE id = ?`).get(wid).rating_attempts, 1);
  assert.equal(db.prepare(`SELECT rating_attempts, emp_distinct_users FROM words WHERE id = ?`).get(wid).emp_distinct_users, 1);
  assert.equal(
    db.prepare(`SELECT attempts FROM profile_origin_stats WHERE profile_id = ?`).get(profile.id).attempts,
    1,
  );

  // Immediate review (< 7d): rating_attempts must NOT increment
  const r2 = await app.request('/api/attempt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      wordId: wid,
      submittedText: 'decaycheck',
      mode: 'adaptive',
    }),
  });
  const j2 = await r2.json();
  assert.equal(j2.ratingUpdated, false);
  assert.equal(db.prepare(`SELECT rating_attempts, emp_distinct_users FROM words WHERE id = ?`).get(wid).rating_attempts, 1);
  assert.equal(db.prepare(`SELECT rating_attempts, emp_distinct_users FROM words WHERE id = ?`).get(wid).emp_distinct_users, 1);
  assert.equal(
    db.prepare(`SELECT attempts FROM profile_origin_stats WHERE profile_id = ?`).get(profile.id).attempts,
    2,
  );
});

test('multi-step override-typo rolls back ratings, rating_attempts, and emp_distinct_users cleanly', async () => {
  const db = getDb();
  const profile = ensureProfile(null);
  const startRating = profile.rating;
  const wid1 = insertWord({ word: 'undowordone', priorRating: 1500 });
  const wid2 = insertWord({ word: 'undowordtwo', priorRating: 1500 });
  const cookie = `spellmate_pid=${profile.id}`;

  const submit = async (wordId, text) => {
    const res = await app.request('/api/attempt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ wordId, submittedText: text, mode: 'adaptive' }),
    });
    return res.json();
  };

  const a1 = await submit(wid1, 'undowordone');
  const a2 = await submit(wid2, 'undowordtwo');
  assert.notEqual(Math.round(a2.newUserRating), Math.round(startRating));

  // Undo newest (a2), then undo previous (a1): BOTH must revert!
  const u2 = await (
    await app.request(`/api/attempt/${a2.attemptId}/override-typo`, {
      method: 'POST',
      headers: { Cookie: cookie },
    })
  ).json();
  assert.equal(u2.revertedRating, true);

  const u1 = await (
    await app.request(`/api/attempt/${a1.attemptId}/override-typo`, {
      method: 'POST',
      headers: { Cookie: cookie },
    })
  ).json();
  assert.equal(u1.revertedRating, true);
  assert.equal(Math.round(u1.profile.rating), Math.round(startRating));

  assert.equal(db.prepare(`SELECT rating_attempts, emp_distinct_users FROM words WHERE id = ?`).get(wid1).rating_attempts, 0);
  assert.equal(db.prepare(`SELECT rating_attempts, emp_distinct_users FROM words WHERE id = ?`).get(wid1).emp_distinct_users, 0);
  assert.equal(db.prepare(`SELECT rating_attempts, emp_distinct_users FROM words WHERE id = ?`).get(wid2).rating_attempts, 0);
  assert.equal(db.prepare(`SELECT rating_attempts, emp_distinct_users FROM words WHERE id = ?`).get(wid2).emp_distinct_users, 0);
});

test('stats trends report end-of-day rating instead of MAX', async () => {
  const db = getDb();
  const profile = ensureProfile(null);
  const widWin = insertWord({ word: 'trendwin', priorRating: 1550 });
  const widLoss = insertWord({ word: 'trendloss', priorRating: 1500 });
  const cookie = `spellmate_pid=${profile.id}`;

  await app.request('/api/attempt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ wordId: widWin, submittedText: 'trendwin', mode: 'adaptive' }),
  });
  const afterWin = db.prepare(`SELECT rating FROM profiles WHERE id = ?`).get(profile.id).rating;

  await app.request('/api/attempt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ wordId: widLoss, submittedText: 'wrongspell', mode: 'adaptive' }),
  });
  const afterLoss = db.prepare(`SELECT rating FROM profiles WHERE id = ?`).get(profile.id).rating;
  assert.ok(afterLoss < afterWin);

  const overview = getStatsOverview(profile.id);
  assert.equal(overview.trends.length, 1);
  assert.equal(overview.trends[0].rating, Math.round(afterLoss));
});

test('daily/complete ignores attempts before UTC midnight', async () => {
  const db = getDb();
  const profile = ensureProfile(null);
  const dailyDate = getTodayUtcDate();
  const dayStartMs = Date.parse(`${dailyDate}T00:00:00.000Z`);
  const dailyIds = getDailyWordIds(dailyDate);
  const cookie = `spellmate_pid=${profile.id}`;

  // Insert one attempt 30 minutes before UTC midnight for each daily word
  const ins = db.prepare(
    `INSERT INTO attempts(
       profile_id, word_id, mode, input_device, submitted_text, is_correct,
       error_type, diff_json, span_results_json, created_at
     ) VALUES(?, ?, 'daily', 'keyboard', 'x', 1, 'none', '[]', '[]', ?)`,
  );
  for (const wid of dailyIds) {
    ins.run(profile.id, wid, dayStartMs - 30 * 60_000);
  }

  const res = await app.request('/api/daily/complete', {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(res.status, 400);
});
