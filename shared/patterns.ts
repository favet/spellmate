import type { PatternCategory, WordPatternMatch } from './types.js';

// Bump whenever pattern rules change so the idempotent re-tagger refreshes DB spans.
export const TAGGER_VERSION = 2;

export interface PatternDef {
  id: string;
  name: string;
  category: PatternCategory;
  ruleTip: string;
  regex: RegExp;
  // Optional IPA guard so grapheme regex doesn't fire false positives (e.g. "quiet" vs "ie/ei", "echo" vs "chair")
  ipaRequired?: RegExp;
  ipaExcluded?: RegExp;
  weight: number; // contribution to irregularity/difficulty prior
}

export const PATTERN_DEFS: PatternDef[] = [
  // Vowel / Digraph traps
  {
    id: 'ie_ei',
    name: 'ie / ei',
    category: 'vowel',
    ruleTip: 'Long /iː/ is usually "ie" except after "c" (receive), or "ei" when sounding like /eɪ/ (neighbor).',
    regex: /ie(?!s$)|ei/i,
    ipaExcluded: /aɪ\.?ə|ɪ\.?ə/, // excludes hiatus like "quiet", "science"
    weight: 1.3,
  },
  {
    id: 'ea_ee_trap',
    name: 'ea / ee',
    category: 'vowel',
    ruleTip: 'English splits long /iː/ across "ea" and "ee"; check word family links (e.g. discrete vs discreet).',
    regex: /ea|ee/i,
    ipaRequired: /i|ɛ/,
    weight: 0.5,
  },
  {
    id: 'au_aw_al',
    name: 'au / aw',
    category: 'vowel',
    ruleTip: 'Mid-word /ɔː/ or /ɑː/ frequently hides behind "au" (gauge, nausea, caucus).',
    regex: /au|aw/i,
    weight: 0.8,
  },
  {
    id: 'ou_ow_ugh',
    name: 'ough / augh',
    category: 'vowel',
    ruleTip: '"ough" represents six distinct sounds in Old English words—memorize by sound family.',
    regex: /ough|augh/i,
    weight: 1.8,
  },
  {
    id: 'greek_y',
    name: 'Greek y',
    category: 'vowel',
    ruleTip: 'Greek-origin words use "y" inside a syllable for /ɪ/ or /aɪ/ (rhythm, syllable, synonym).',
    regex: /[bcdfghjklmnpqrstvwxz]y[bcdfghjklmnpqrstvwxz]/i,
    ipaRequired: /ɪ|aɪ|ə/,
    weight: 1.3,
  },
  {
    id: 'eu_ew',
    name: 'eu / ew',
    category: 'vowel',
    ruleTip: 'Greek prefixes often spell /juː/ as "eu" (euphemism, pseudonym, maneuver).',
    regex: /eu/i,
    weight: 1.0,
  },
  {
    id: 'schwa_ar_er_or',
    name: 'schwa a/e/i',
    category: 'vowel',
    ruleTip: 'Unstressed vowels collapse to /ə/—lean on related stressed forms (e.g. define → definitely).',
    regex: /[aeiou][bcdfghjklmnpqrstvwxz]{1,2}[aeiou]/i,
    ipaRequired: /ə/,
    weight: 0.6,
  },
  {
    id: 'ui_ue_oe',
    name: 'ui / ue / oe',
    category: 'vowel',
    ruleTip: 'French/Greek loan digraphs like "ui", "ue", "oe" disguise plain /uː/ or /iː/ sounds (maneuver, queue).',
    regex: /ui|ue|oe/i,
    weight: 1.0,
  },

  // Consonant doubling & assimilated prefixes
  {
    id: 'double_c',
    name: 'double cc',
    category: 'doubling',
    ruleTip: 'Latin "ad-/ob-/sub-" assimilates into "cc" before hard /k/ or /ks/ (accommodate, broccoli, occur).',
    regex: /cc/i,
    weight: 1.3,
  },
  {
    id: 'double_m',
    name: 'double mm',
    category: 'doubling',
    ruleTip: 'Watch for double "m" after short vowels or Latin "com-/im-" (accommodate, dilemma, millennium).',
    regex: /mm/i,
    weight: 1.3,
  },
  {
    id: 'double_r',
    name: 'double rr',
    category: 'doubling',
    ruleTip: 'Stressed CVC roots double "r" before vowel suffixes (embarrass, occurrence, referred).',
    regex: /rr/i,
    weight: 1.3,
  },
  {
    id: 'double_s',
    name: 'double ss',
    category: 'doubling',
    ruleTip: 'Single vs double "s" shifts voicing and marks Latin roots (necessary, consensus, harass, possess).',
    regex: /ss(?!$)|(?<!ne)ss$/i,
    weight: 1.2,
  },
  {
    id: 'double_l',
    name: 'double ll',
    category: 'doubling',
    ruleTip: 'US English often keeps single "l" in inflections (canceled) but keeps "ll" in Latin stems (millennium, parallel).',
    regex: /ll/i,
    weight: 1.0,
  },
  {
    id: 'double_p_t_n',
    name: 'double p/t/n',
    category: 'doubling',
    ruleTip: 'Watch consonant doubling boundaries in Latin prefixes (apparent, committee, connoisseur, inoculate).',
    regex: /pp|tt|nn/i,
    weight: 1.0,
  },
  {
    id: 'single_after_prefix',
    name: 'sc cluster',
    category: 'consonant',
    ruleTip: 'Silent "c" after "s" appears in Latin/French roots before e/i (conscience, fascinate, miscellaneous).',
    regex: /sc[eiy]/i,
    ipaRequired: /s|ʃ/,
    weight: 1.5,
  },

  // Phoneme-to-grapheme traps
  {
    id: 'ch_as_k',
    name: 'ch = /k/',
    category: 'phoneme',
    ruleTip: '"ch" pronounced /k/ almost always signals a Greek root (architect, chaos, psychology, stomach).',
    regex: /ch/i,
    ipaRequired: /k/,
    weight: 1.4,
  },
  {
    id: 'ch_as_sh',
    name: 'ch = /ʃ/',
    category: 'phoneme',
    ruleTip: '"ch" pronounced /ʃ/ almost always signals a French borrowing (chandelier, brochure, chauffeur, niche).',
    regex: /ch/i,
    ipaRequired: /ʃ/,
    weight: 1.4,
  },
  {
    id: 'ph_as_f',
    name: 'ph = /f/',
    category: 'phoneme',
    ruleTip: 'Greek-origin /f/ is spelled "ph" (philosophy, phenomenon, sphere, rhythm-family).',
    regex: /ph/i,
    ipaRequired: /f/,
    weight: 1.1,
  },
  {
    id: 'qu_trap',
    name: 'qu / -que',
    category: 'phoneme',
    ruleTip: 'French "-que" spells final /k/ (plaque, critique, boutique, grotesque); "qu" can hide /k/ (mosquito, conquer, queue).',
    regex: /que$|^qu(?:eue|iche|ay)|conquer|mosquito|liquor|croquet|bouquet|etiquette|marque/i,
    weight: 1.1,
  },
  {
    id: 'soft_g_c',
    name: 'soft c / g',
    category: 'phoneme',
    ruleTip: '"c"/"g" stay soft before e/i/y; keep "e" after them when adding "-able"/"-ous" (noticeable, courageous).',
    regex: /[cg][ei]able|[cg]eous/i,
    weight: 1.5,
  },
  {
    id: 'x_ks_gz',
    name: 'x cluster',
    category: 'phoneme',
    ruleTip: '"x" hides /ks/, /gz/, or initial /z/ (xylophone, exaggerate, auxiliary).',
    regex: /x/i,
    weight: 0.9,
  },

  // Silent letters
  {
    id: 'silent_kn_gn_wr',
    name: 'kn / gn / wr',
    category: 'silent',
    ruleTip: 'Old English/Latin initial clusters drop the first consonant (knack, gnarl, wrench, paradigm).',
    regex: /^kn|^wr|^gn|gn$/i,
    ipaExcluded: /^[/\[]?[ˈˌ]?(?:kn|ɡn|gn|wr)/i, // exclude pronounced foreign clusters (e.g. knaidel /knaɪdəl/)
    weight: 1.3,
  },
  {
    id: 'silent_ps_pn_mn',
    name: 'ps / pn / mn',
    category: 'silent',
    ruleTip: 'Greek initial clusters drop the first consonant (psychology, pneumonia, mnemonic, subtle).',
    regex: /^ps|^pn|^mn|mn$/i,
    weight: 1.7,
  },
  {
    id: 'silent_rh',
    name: 'rh cluster',
    category: 'silent',
    ruleTip: 'Greek borrowings spell aspirated /r/ as "rh" (rhythm, rhetoric, hemorrhage, diarrhea).',
    regex: /rh/i,
    weight: 1.4,
  },
  {
    id: 'silent_b_t_h',
    name: 'silent b/t/h',
    category: 'silent',
    ruleTip: 'Silent consonants preserved from Latin/French etymology (subtle, receipt, debt, castle, mortgage).',
    regex: /debt|doubt|subtle|indict|mortgage|receipt|limb|lamb|comb|tomb|bomb|dumb|thumb|numb|climb|crumb|plumb|womb|succumb|coulomb|stle|^(?:li|fa|gli|ha|cha|chri|moi|so|o)ften|^(?:li|fa|gli|ha|cha|chri|moi)sten|^pt|gh$/i,
    weight: 1.4,
  },

  // Suffixes & endings
  {
    id: 'able_ible',
    name: '-able / -ible',
    category: 'suffix',
    ruleTip: 'Complete English roots usually take "-able"; incomplete Latin stems usually take "-ible" (visible, edible).',
    regex: /(able|ible)$/i,
    weight: 1.5,
  },
  {
    id: 'ant_ent',
    name: '-ant / -ent',
    category: 'suffix',
    ruleTip: 'Pair "-ant" with "-ance/-ancy" and "-ent" with "-ence/-ency" (persistent → persistence).',
    regex: /(ant|ent|ance|ence|ancy|ency)$/i,
    weight: 1.5,
  },
  {
    id: 'ary_ery_ory',
    name: '-ary / -ery / -ory',
    category: 'suffix',
    ruleTip: 'Unstressed endings sound identical in US English—check whether the base word ends in "-or" or "-ar".',
    regex: /(ary|ery|ory)$/i,
    weight: 1.3,
  },
  {
    id: 'cious_tious',
    name: '-cious / -tious',
    category: 'suffix',
    ruleTip: 'Roots ending in "-ce" take "-cious" (grace → gracious); roots ending in "-tion" take "-tious" (ambition → ambitious).',
    regex: /(cious|tious|xious|ceous)$/i,
    weight: 1.5,
  },
  {
    id: 'tion_sion_cian',
    name: '-tion / -sion / -cian',
    category: 'suffix',
    ruleTip: 'People/jobs take "-cian" (physician); "-d/-s/-l/-r" stems take "-sion"; most verbs take "-tion".',
    regex: /(tion|sion|cian|ssion)$/i,
    weight: 1.1,
  },
  {
    id: 'ar_er_or',
    name: '-ar / -er / -or',
    category: 'suffix',
    ruleTip: 'Latin agent nouns favor "-or" (calendar exception!); everyday English nouns favor "-er".',
    regex: /(ar|or)$/i,
    ipaRequired: /ɚ|ər|ə/,
    weight: 1.0,
  },
  {
    id: 'sede_cede_ceed',
    name: '-sede / -cede / -ceed',
    category: 'suffix',
    ruleTip: 'Only "supersede" uses "-sede"; only "exceed/proceed/succeed" use "-ceed"; all others use "-cede".',
    regex: /(sede|cede|ceed)$/i,
    weight: 1.8,
  },
  {
    id: 'french_endings',
    name: '-eur / -ette / -oir',
    category: 'suffix',
    ruleTip: 'French loanword endings preserve non-English spelling (entrepreneur, silhouette, repertoire, bourgeoisie).',
    regex: /(eur|ette|oir|oire|eau|eaux|oise|ois)$/i,
    weight: 1.7,
  },
];

export const PATTERN_MAP = new Map(PATTERN_DEFS.map((p) => [p.id, p]));

// Contrastive interleaving pairs: mixing confusable rules beats blocked repetition.
export const CONFUSABLE_PATTERN_GROUPS: Record<string, string[]> = {
  able_ible: ['ant_ent', 'ary_ery_ory'],
  ant_ent: ['able_ible', 'ary_ery_ory'],
  ary_ery_ory: ['able_ible', 'ar_er_or'],
  ar_er_or: ['ary_ery_ory', 'schwa_ar_er_or'],
  sede_cede_ceed: ['double_s', 'single_after_prefix'],
  double_s: ['sede_cede_ceed', 'single_after_prefix'],
  single_after_prefix: ['double_s', 'sede_cede_ceed'],
  ie_ei: ['ea_ee_trap', 'ui_ue_oe'],
  ea_ee_trap: ['ie_ei'],
  ui_ue_oe: ['eu_ew', 'ie_ei'],
  eu_ew: ['ui_ue_oe', 'greek_y'],
  greek_y: ['ie_ei', 'ph_as_f'],
  ch_as_k: ['ch_as_sh', 'ph_as_f'],
  ch_as_sh: ['ch_as_k', 'french_endings'],
  ph_as_f: ['ch_as_k', 'greek_y'],
  silent_ps_pn_mn: ['silent_kn_gn_wr', 'silent_rh'],
  silent_kn_gn_wr: ['silent_ps_pn_mn', 'silent_b_t_h'],
  silent_rh: ['silent_ps_pn_mn', 'greek_y'],
  silent_b_t_h: ['silent_kn_gn_wr', 'ou_ow_ugh'],
  double_c: ['double_m', 'double_r'],
  double_m: ['double_c', 'double_p_t_n'],
  double_r: ['double_c', 'double_l'],
  double_l: ['double_r', 'double_p_t_n'],
  double_p_t_n: ['double_m', 'double_c'],
  french_endings: ['qu_trap', 'ch_as_sh'],
  qu_trap: ['french_endings', 'ch_as_k'],
  soft_g_c: ['cious_tious', 'able_ible'],
  cious_tious: ['tion_sion_cian', 'soft_g_c'],
  tion_sion_cian: ['cious_tious'],
};

export function tagWordPatterns(headword: string, ipaUs: string | null | undefined): WordPatternMatch[] {
  const ipa = ipaUs ?? '';
  const matches: WordPatternMatch[] = [];

  for (const def of PATTERN_DEFS) {
    if (def.ipaRequired && (!ipa || !def.ipaRequired.test(ipa))) continue;
    if (def.ipaExcluded && ipa && def.ipaExcluded.test(ipa)) continue;

    const m = def.regex.exec(headword);
    if (m && m.index !== undefined) {
      matches.push({
        patternId: def.id,
        name: def.name,
        category: def.category,
        ruleTip: def.ruleTip,
        spanStart: m.index,
        spanEnd: m.index + m[0].length,
      });
    }
  }

  return matches;
}
