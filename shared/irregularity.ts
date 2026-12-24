import { PATTERN_DEFS } from './patterns.js';
import type { OriginFamily } from './types.js';

// Estimates intrinsic spelling-to-sound irregularity and seeds an initial Glicko-2 word difficulty prior.
// Higher Zipf frequency = more common = easier prior; more trap patterns / mismatch = harder prior.
export function estimateIrregularity(
  headword: string,
  ipaUs: string | null | undefined,
  patternIds: string[],
): number {
  const letters = headword.replace(/[^a-z]/gi, '').length || 1;
  const ipaLen = ipaUs
    ? ipaUs.replace(/[\/\[\]ˈˌ.\sː]/g, '').length
    : Math.max(1, letters * 0.85);

  // Silent-letter / digraph divergence ratio
  const lengthRatio = Math.abs(letters - ipaLen) / Math.max(letters, 1);

  const patternWeight = patternIds.reduce((sum, id) => {
    const def = PATTERN_DEFS.find((p) => p.id === id);
    return sum + (def ? def.weight : 0.5);
  }, 0);

  return Number((lengthRatio * 2.5 + patternWeight * 0.45).toFixed(3));
}

export function computeInitialWordRating(params: {
  headword: string;
  wordfreqZipf: number;
  irregularityScore: number;
  patternCount: number;
  surfaceOrigin: OriginFamily;
}): { rating: number; rd: number } {
  const { headword, wordfreqZipf, irregularityScore, patternCount, surfaceOrigin } = params;
  const len = headword.replace(/[^a-z]/gi, '').length;

  // Base from frequency: Zipf 6.0 (very common) -> ~950; Zipf 4.0 -> ~1350; Zipf 2.0 -> ~1750; Zipf 1.0 -> ~1950
  const freqComponent = 2150 - Math.max(0.5, Math.min(6.5, wordfreqZipf)) * 200;
  const lenComponent = Math.max(0, len - 5) * 24;
  const irregComponent = irregularityScore * 65 + Math.min(patternCount, 5) * 18;

  const originBonus =
    surfaceOrigin === 'French' || surfaceOrigin === 'Greek'
      ? 55
      : surfaceOrigin === 'German' || surfaceOrigin === 'Italian' || surfaceOrigin === 'Arabic'
        ? 45
        : surfaceOrigin === 'Latin'
          ? 25
          : 0;

  const rating = Math.round(Math.max(800, Math.min(2200, freqComponent + lenComponent + irregComponent + originBonus)));
  return { rating, rd: 220 };
}
