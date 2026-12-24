import type { OriginFamily } from './types.js';

export interface OriginClassification {
  surfaceOrigin: OriginFamily;
  rootChain: string[];
}

const ORIGIN_MAP: Array<{ match: RegExp; family: OriginFamily; code: string }> = [
  { match: /\b(french|anglo-norman|old french|middle french|norman)\b/i, family: 'French', code: 'fr' },
  { match: /\b(ancient greek|greek|koine|hellenistic|new latin.*greek|neo-latin.*greek)\b/i, family: 'Greek', code: 'grc' },
  { match: /\b(latin|medieval latin|late latin|new latin|vulgar latin|post-classical latin)\b/i, family: 'Latin', code: 'la' },
  { match: /\b(old english|anglo-saxon|middle english.*old english|proto-germanic|old norse|norse|dutch|middle dutch|low german)\b/i, family: 'Old English', code: 'ang' },
  { match: /\b(german|high german|yiddish|middle high german)\b/i, family: 'German', code: 'de' },
  { match: /\b(italian|venetian|sicilian|neapolitan)\b/i, family: 'Italian', code: 'it' },
  { match: /\b(spanish|castilian|portuguese)\b/i, family: 'Spanish', code: 'es' },
  { match: /\b(japanese)\b/i, family: 'Japanese', code: 'ja' },
  { match: /\b(arabic|persian|farsi)\b/i, family: 'Arabic', code: 'ar' },
];

// Parses etymology text into:
// - surfaceOrigin: the most recent orthographic donor (drives spelling rules!)
// - rootChain: ordered chain of contributing languages for display
export function classifyOrigin(etymologyText: string | null | undefined): OriginClassification {
  if (!etymologyText || !etymologyText.trim()) {
    return { surfaceOrigin: 'Other', rootChain: [] };
  }

  // Find earliest mentioned language AFTER "from" / "borrowed from" / "via" cues.
  const hits: Array<{ idx: number; family: OriginFamily; code: string }> = [];
  for (const rule of ORIGIN_MAP) {
    const m = rule.match.exec(etymologyText);
    if (m && m.index !== undefined) {
      hits.push({ idx: m.index, family: rule.family, code: rule.code });
    }
  }

  if (hits.length === 0) {
    return { surfaceOrigin: 'Other', rootChain: [] };
  }

  hits.sort((a, b) => a.idx - b.idx);

  // Deduplicate root chain while keeping chronological borrowing order (recent -> ancient)
  const rootChain: string[] = [];
  for (const h of hits) {
    if (!rootChain.includes(h.code)) rootChain.push(h.code);
  }

  // Special case: "From Middle English, from Old French, from Latin" -> surface orthographic donor is French.
  // If the first hit is Old English followed directly by a borrowing cue ("from"/"via"/"borrowed") into
  // another donor (excluding "cognate with" / "akin to" / "related to"), prefer that donor as surfaceOrigin.
  let surface = hits[0].family;
  if (surface === 'Old English' && hits.length > 1) {
    const between = etymologyText.slice(hits[0].idx, hits[1].idx);
    if (
      between.length <= 60 &&
      /\b(?:from|via|borrowed)\b/i.test(between) &&
      !/\b(?:cognate|akin|related|compare)\b/i.test(between)
    ) {
      surface = hits[1].family;
    }
  }
  return { surfaceOrigin: surface, rootChain };
}
