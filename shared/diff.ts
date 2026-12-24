import { diffChars } from 'diff';
import type { DiffSegment, ErrorType, SpanResult, WordPatternMatch } from './types.js';

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u', 'y']);
const ORTHOGRAPHIC_SWAPS = new Set(['ie', 'ei', 'au', 'ua', 'ou', 'uo', 'ea', 'ae', 'eo', 'oe']);

const QWERTY_POS: Record<string, [number, number]> = {
  q: [0, 0], w: [0, 1], e: [0, 2], r: [0, 3], t: [0, 4], y: [0, 5], u: [0, 6], i: [0, 7], o: [0, 8], p: [0, 9],
  a: [1, 0.25], s: [1, 1.25], d: [1, 2.25], f: [1, 3.25], g: [1, 4.25], h: [1, 5.25], j: [1, 6.25], k: [1, 7.25], l: [1, 8.25],
  z: [2, 0.75], x: [2, 1.75], c: [2, 2.75], v: [2, 3.75], b: [2, 4.75], n: [2, 5.75], m: [2, 6.75],
};

function isQwertyAdjacent(a: string, b: string): boolean {
  const pa = QWERTY_POS[a.toLowerCase()];
  const pb = QWERTY_POS[b.toLowerCase()];
  if (!pa || !pb) return false;
  const dist = Math.hypot(pa[0] - pb[0], pa[1] - pb[1]);
  return dist <= 1.5;
}

export function normalizeAttempt(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ');
}

export function computeDiffSegments(target: string, submitted: string): DiffSegment[] {
  const trans = findSingleTransposition(target, submitted);
  if (trans) {
    const segs: DiffSegment[] = [];
    if (trans.idx > 0) segs.push({ type: 'equal', text: target.slice(0, trans.idx) });
    segs.push({ type: 'transpose', text: submitted.slice(trans.idx, trans.idx + 2) });
    if (trans.idx + 2 < target.length) segs.push({ type: 'equal', text: target.slice(trans.idx + 2) });
    return segs;
  }

  const parts = diffChars(target, submitted);
  const segs: DiffSegment[] = [];
  for (const p of parts) {
    if (p.added) {
      segs.push({ type: 'insert', text: p.value });
    } else if (p.removed) {
      segs.push({ type: 'delete', text: p.value });
    } else {
      segs.push({ type: 'equal', text: p.value });
    }
  }
  return segs;
}

// Evaluates each orthographic pattern span independently so multi-pattern words
// don't poison stats on patterns the user actually spelled right.
export function computeSpanResults(
  target: string,
  submitted: string,
  patterns: WordPatternMatch[],
): SpanResult[] {
  if (patterns.length === 0) return [];
  const tNorm = normalizeAttempt(target);
  const sNorm = normalizeAttempt(submitted);

  if (tNorm === sNorm) {
    return patterns.map((p) => ({ patternId: p.patternId, matched: true }));
  }

  // Build per-target-character matched boolean array from diffChars
  const parts = diffChars(tNorm, sNorm);
  const matchedChars: boolean[] = [];
  for (const p of parts) {
    if (p.added) continue; // insertions don't consume target indices
    for (let i = 0; i < p.value.length; i++) {
      matchedChars.push(!p.removed);
    }
  }

  return patterns.map((p) => {
    const start = Math.max(0, p.spanStart);
    const end = Math.min(matchedChars.length, p.spanEnd);
    let ok = start < end;
    for (let i = start; i < end; i++) {
      if (!matchedChars[i]) {
        ok = false;
        break;
      }
    }
    return { patternId: p.patternId, matched: ok };
  });
}

function findSingleTransposition(target: string, submitted: string): { idx: number; pair: string } | null {
  if (target.length !== submitted.length) return null;
  const diffs: number[] = [];
  for (let i = 0; i < target.length; i++) {
    if (target[i] !== submitted[i]) diffs.push(i);
  }
  if (diffs.length === 2 && diffs[1] === diffs[0] + 1) {
    const i = diffs[0];
    if (target[i] === submitted[i + 1] && target[i + 1] === submitted[i]) {
      return { idx: i, pair: target[i] + target[i + 1] };
    }
  }
  return null;
}

export interface ClassificationResult {
  isCorrect: boolean;
  isUkVariant: boolean;
  ukVariantNote: string | null;
  isSoftTypo: boolean;
  errorType: ErrorType;
  diff: DiffSegment[];
  spanResults: SpanResult[];
}

export function classifyAttempt(params: {
  target: string;
  submitted: string;
  acceptedVariants: string[];
  patterns: WordPatternMatch[];
  keystrokeTimingsMs?: number[];
  gaveUp?: boolean;
}): ClassificationResult {
  const target = normalizeAttempt(params.target);
  const submitted = normalizeAttempt(params.submitted);
  const diff = computeDiffSegments(target, submitted);
  const spanResults = computeSpanResults(target, submitted, params.patterns);

  if (params.gaveUp) {
    return {
      isCorrect: false,
      isUkVariant: false,
      ukVariantNote: null,
      isSoftTypo: false,
      errorType: 'give_up',
      diff,
      spanResults: params.patterns.map((p) => ({ patternId: p.patternId, matched: false })),
    };
  }

  if (submitted === target) {
    return {
      isCorrect: true,
      isUkVariant: false,
      ukVariantNote: null,
      isSoftTypo: false,
      errorType: 'none',
      diff,
      spanResults,
    };
  }

  // Accept genuine standard US/UK variants (e.g. cancelled/canceled, colour/color, judgement/judgment)
  // without penalizing or forcing retype, while still surfacing the preferred en-US spelling.
  const variantMatch = params.acceptedVariants.find((v) => normalizeAttempt(v) === submitted);
  if (variantMatch) {
    return {
      isCorrect: true,
      isUkVariant: true,
      ukVariantNote: `accepted variant — preferred en-US is "${target}".`,
      isSoftTypo: false,
      errorType: 'none',
      diff,
      spanResults,
    };
  }

  // Check transposition: orthographic vowel swap (e.g. recieve) vs fast QWERTY slip
  const trans = findSingleTransposition(target, submitted);
  if (trans) {
    const isOrtho = ORTHOGRAPHIC_SWAPS.has(trans.pair);
    const timings = params.keystrokeTimingsMs ?? [];
    const gap =
      timings.length > trans.idx + 1 ? timings[trans.idx + 1] - timings[trans.idx] : null;
    const isFastRoll = gap !== null && gap < 95;
    if (!isOrtho && (isFastRoll || !VOWELS.has(trans.pair[0]))) {
      return {
        isCorrect: false,
        isUkVariant: false,
        ukVariantNote: null,
        isSoftTypo: true,
        errorType: 'soft_typo',
        diff,
        spanResults,
      };
    }
    return {
      isCorrect: false,
      isUkVariant: false,
      ukVariantNote: null,
      isSoftTypo: false,
      errorType: 'orthographic_transposition',
      diff,
      spanResults,
    };
  }

  // Check single-char adjacent QWERTY substitution slip
  if (target.length === submitted.length) {
    const diffs: number[] = [];
    for (let i = 0; i < target.length; i++) {
      if (target[i] !== submitted[i]) diffs.push(i);
    }
    if (diffs.length === 1) {
      const i = diffs[0];
      const tc = target[i];
      const sc = submitted[i];
      if (VOWELS.has(tc) && VOWELS.has(sc)) {
        return {
          isCorrect: false,
          isUkVariant: false,
          ukVariantNote: null,
          isSoftTypo: false,
          errorType: i >= target.length - 4 ? 'suffix_confusion' : 'vowel_swap',
          diff,
          spanResults,
        };
      }
      if (isQwertyAdjacent(tc, sc)) {
        return {
          isCorrect: false,
          isUkVariant: false,
          ukVariantNote: null,
          isSoftTypo: true,
          errorType: 'soft_typo',
          diff,
          spanResults,
        };
      }
    }
  }

  // Check missed double / extra double
  const deleted = diff.filter((d) => d.type === 'delete').map((d) => d.text);
  const inserted = diff.filter((d) => d.type === 'insert').map((d) => d.text);

  if (deleted.length === 1 && inserted.length === 0 && deleted[0].length === 1) {
    const ch = deleted[0];
    if (target.includes(ch + ch)) {
      return {
        isCorrect: false,
        isUkVariant: false,
        ukVariantNote: null,
        isSoftTypo: false,
        errorType: 'missed_double',
        diff,
        spanResults,
      };
    }
    if (['k', 'g', 'w', 'b', 'p', 't', 'h', 'l', 'c'].includes(ch)) {
      return {
        isCorrect: false,
        isUkVariant: false,
        ukVariantNote: null,
        isSoftTypo: false,
        errorType: 'silent_omission',
        diff,
        spanResults,
      };
    }
    return {
      isCorrect: false,
      isUkVariant: false,
      ukVariantNote: null,
      isSoftTypo: false,
      errorType: 'omission',
      diff,
      spanResults,
    };
  }

  if (inserted.length === 1 && deleted.length === 0 && inserted[0].length === 1) {
    const ch = inserted[0];
    if (submitted.includes(ch + ch)) {
      return {
        isCorrect: false,
        isUkVariant: false,
        ukVariantNote: null,
        isSoftTypo: false,
        errorType: 'extra_double',
        diff,
        spanResults,
      };
    }
    return {
      isCorrect: false,
      isUkVariant: false,
      ukVariantNote: null,
      isSoftTypo: false,
      errorType: 'insertion',
      diff,
      spanResults,
    };
  }

  // Suffix check: failed span belongs to a suffix pattern
  const failedSuffix = spanResults.some((sr) => {
    if (sr.matched) return false;
    const p = params.patterns.find((m) => m.patternId === sr.patternId);
    return p?.category === 'suffix';
  });
  if (failedSuffix) {
    return {
      isCorrect: false,
      isUkVariant: false,
      ukVariantNote: null,
      isSoftTypo: false,
      errorType: 'suffix_confusion',
      diff,
      spanResults,
    };
  }

  // General vowel swap vs substitution
  const delStr = deleted.join('');
  const insStr = inserted.join('');
  if (delStr && insStr && [...delStr].every((c) => VOWELS.has(c)) && [...insStr].every((c) => VOWELS.has(c))) {
    return {
      isCorrect: false,
      isUkVariant: false,
      ukVariantNote: null,
      isSoftTypo: false,
      errorType: 'vowel_swap',
      diff,
      spanResults,
    };
  }

  return {
    isCorrect: false,
    isUkVariant: false,
    ukVariantNote: null,
    isSoftTypo: false,
    errorType: 'substitution',
    diff,
    spanResults,
  };
}
