import test from 'node:test';
import assert from 'node:assert/strict';

import { classifyAttempt, computeDiffSegments, computeSpanResults, normalizeAttempt } from '../dist-server/shared/diff.js';
import { maskWordInText } from '../dist-server/shared/mask.js';
import { classifyOrigin } from '../dist-server/shared/origin.js';
import { tagWordPatterns } from '../dist-server/shared/patterns.js';
import {
  applyInactivityRdDecay,
  expectedPassProbability,
  targetOpponentRatingForPassProb,
  updateGlicko2,
} from '../dist-server/shared/rating.js';
import { computeInitialWordRating, estimateIrregularity } from '../dist-server/shared/irregularity.js';

test('normalizeAttempt trims, lowercases, and normalizes quotes/dashes/spaces', () => {
  assert.equal(normalizeAttempt('  Laissez\u2013Faire  '), 'laissez-faire');
  assert.equal(normalizeAttempt('don\u2019t   know'), "don't know");
});

test('computeDiffSegments emits transpose segment for single adjacent swap', () => {
  const segs = computeDiffSegments('receive', 'recieve');
  assert.deepEqual(segs, [
    { type: 'equal', text: 'rec' },
    { type: 'transpose', text: 'ie' },
    { type: 'equal', text: 've' },
  ]);
});

test('classifyAttempt accepts UK variant with en-US callout', () => {
  const res = classifyAttempt({
    target: 'color',
    submitted: 'colour',
    acceptedVariants: ['colour'],
    patterns: [],
  });
  assert.equal(res.isCorrect, true);
  assert.equal(res.isUkVariant, true);
  assert.match(res.ukVariantNote ?? '', /preferred en-US is "color"/);
});

test('classifyAttempt flags orthographic ie/ei swap vs fast QWERTY typo', () => {
  const ortho = classifyAttempt({
    target: 'receive',
    submitted: 'recieve',
    acceptedVariants: [],
    patterns: [],
  });
  assert.equal(ortho.isCorrect, false);
  assert.equal(ortho.errorType, 'orthographic_transposition');
  assert.equal(ortho.isSoftTypo, false);

  const qwerty = classifyAttempt({
    target: 'separate',
    submitted: 'srparate',
    acceptedVariants: [],
    patterns: [],
  });
  assert.equal(qwerty.isSoftTypo, true);
  assert.equal(qwerty.errorType, 'soft_typo');
});

test('classifyAttempt detects missed double and extra double', () => {
  const missed = classifyAttempt({
    target: 'accommodate',
    submitted: 'acommodate',
    acceptedVariants: [],
    patterns: [],
  });
  assert.equal(missed.errorType, 'missed_double');

  const extra = classifyAttempt({
    target: 'separate',
    submitted: 'sepparate',
    acceptedVariants: [],
    patterns: [],
  });
  assert.equal(extra.errorType, 'extra_double');
});

test('computeSpanResults scores pattern spans independently', () => {
  const patterns = tagWordPatterns('conscientious', '/ˌkɑːn.ʃiˈɛn.ʃəs/');
  assert.ok(patterns.length >= 2);
  const res = computeSpanResults('conscientious', 'conscientious', patterns);
  assert.ok(res.every((r) => r.matched));
});

test('maskWordInText masks exact words, inflections, stems, smart quotes, and variants', () => {
  assert.equal(
    maskWordInText('separate', 'Keep them in separate bowls.'),
    'Keep them in ________ bowls.',
  );
  assert.equal(
    maskWordInText('receive', 'You are receiving a notice.'),
    'You are ________ a notice.',
  );
  assert.equal(
    maskWordInText("can't", 'I can\u2019t quite get it to work.'),
    'I ________ quite get it to work.',
  );
  assert.equal(
    maskWordInText('color', 'The colour looks bright.', ['colour']),
    'The ________ looks bright.',
  );
  assert.equal(maskWordInText('accommodate', 'Synonyms: adapt, fit'), null);
  assert.equal(maskWordInText('preferring', 'present participle and gerund of prefer'), null);
  assert.equal(maskWordInText('united', 'simple past and past participle of unite'), null);
  assert.equal(maskWordInText('helps', 'third-person singular simple present indicative of help'), null);
  assert.equal(maskWordInText('largest', 'superlative form of large: most large'), null);
  assert.equal(maskWordInText('talking', 'The action of the verb talk.'), null);
  assert.equal(maskWordInText('traditional', 'Of, relating to, or derived from tradition.'), null);
  assert.equal(maskWordInText('financial', 'Related to finance.'), null);
  assert.equal(maskWordInText('oxford', 'Alternative letter-case form of Oxford (cloth)'), null);
  assert.equal(maskWordInText('exam', 'Clipping of examination, especially when meaning "test".'), null);
  assert.equal(maskWordInText('comparable', 'Able to be compared (to).'), null);
  assert.equal(maskWordInText('separate', 'Forming or viewed as a unit apart or by itself.'), 'Forming or viewed as a unit apart or by itself.');
});

test('classifyOrigin prefers borrowing donor after Old English when cued by from/via', () => {
  const borrowed = classifyOrigin('From Old English, from Old French, from Latin');
  assert.equal(borrowed.surfaceOrigin, 'French');
  assert.deepEqual(borrowed.rootChain, ['ang', 'fr', 'la']);

  const cognate = classifyOrigin('From Old English wæter, cognate with German Wasser');
  assert.equal(cognate.surfaceOrigin, 'Old English');
});

test('tagWordPatterns uses IPA guards to avoid false positives', () => {
  const quiet = tagWordPatterns('quiet', '/ˈkwaɪ.ət/');
  assert.equal(quiet.some((p) => p.patternId === 'ie_ei'), false);

  const architect = tagWordPatterns('architect', '/ˈɑːɹ.kɪ.tɛkt/');
  assert.equal(architect.some((p) => p.patternId === 'ch_as_k'), true);
  assert.equal(architect.some((p) => p.patternId === 'ch_as_sh'), false);
});

test('Glicko-2 updates move rating in the expected direction and stay bounded', () => {
  const user = { rating: 1400, rd: 250, volatility: 0.06 };
  const word = { rating: 1500, rd: 200, volatility: 0.06 };
  const p = expectedPassProbability(user, word);
  assert.ok(p > 0 && p < 0.5);

  const win = updateGlicko2(user, word, 1);
  const loss = updateGlicko2(user, word, 0);
  assert.ok(win.rating > user.rating);
  assert.ok(loss.rating < user.rating);
  assert.ok(win.rd < user.rd);
});

test('irregularity and initial rating respond to frequency and origin', () => {
  const commonIrreg = estimateIrregularity('color', '/ˈkʌl.ɚ/', []);
  const trapIrreg = estimateIrregularity('conscientious', '/ˌkɑːn.ʃiˈɛn.ʃəs/', ['single_after_prefix', 'cious_tious']);
  assert.ok(trapIrreg > commonIrreg);

  const easy = computeInitialWordRating({
    headword: 'color',
    wordfreqZipf: 5.4,
    irregularityScore: commonIrreg,
    patternCount: 0,
    surfaceOrigin: 'French',
  });
  const hard = computeInitialWordRating({
    headword: 'autochthonous',
    wordfreqZipf: 1.9,
    irregularityScore: 2.0,
    patternCount: 3,
    surfaceOrigin: 'Greek',
  });
  assert.ok(hard.rating > easy.rating);
});

test('targetOpponentRatingForPassProb inverts expectedPassProbability accurately', () => {
  const user = { rating: 1700, rd: 70, volatility: 0.06 };
  const wordRd = 220;
  for (const target of [0.75, 0.82, 0.89]) {
    const oppR = targetOpponentRatingForPassProb(user, wordRd, target);
    const actual = expectedPassProbability(user, { rating: oppR, rd: wordRd, volatility: 0.06 });
    assert.ok(Math.abs(actual - target) < 0.01, `target=${target} actual=${actual}`);
  }
});

test('applyInactivityRdDecay widens RD after extended absence without shrinking or overflowing', () => {
  const now = Date.now();
  const base = { rating: 1650, rd: 70, volatility: 0.06 };
  assert.equal(applyInactivityRdDecay(base, now - 6 * 3600_000, now).rd, 70);
  const after30d = applyInactivityRdDecay(base, now - 30 * 86_400_000, now);
  assert.ok(after30d.rd > 70 && after30d.rd <= 350);
  assert.equal(after30d.rating, 1650);
});
