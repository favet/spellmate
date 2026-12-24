// Bulletproof clue sanitizer: guarantees the target word (and its inflections,
// prefixed/suffixed relatives, consonant-doubled forms, and hyphenated parts)
// NEVER appear in any pre-submit sentence, definition, or hint.

const WIKT_META_PREFIX_RE =
  /^\s*(?:near-?synonyms?|synonyms?|antonyms?|holonyms?|meronyms?|hyponyms?|hypernyms?|coordinate terms?|derived terms?|related terms?|see also|usage notes?)\s*:/i;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildStemCandidates(word: string): string[] {
  const w = word.toLowerCase().trim();
  const stems = new Set<string>();
  if (!w) return [];
  stems.add(w);

  // British <-> American -ize/-ise variants (e.g. capitalization <-> capitalisation)
  if (w.includes('iz')) stems.add(w.replace(/iz(e|ed|es|ing|er|ers|ation|ations|able)/g, 'is$1'));
  if (w.includes('is')) stems.add(w.replace(/is(e|ed|es|ing|er|ers|ation|ations|able)/g, 'iz$1'));

  const addWithAlternations = (s: string) => {
    if (s.length < 4) return;
    stems.add(s);
    // i <-> y / stripped-i alternations (airworthiness->airworthi->airworthy/airworth,
    // beautiful->beauti->beauty, controversial->controversi->controversy, embodiment->embodi->embody)
    if (s.endsWith('i') && s.length >= 5) {
      const noI = s.slice(0, -1);
      if (noI.length >= 4) {
        stems.add(noI);
        stems.add(noI + 'y');
      }
    }
    // Dropped final 'e' (active->activ, artifice->artific, avarice->avaric, office->offic)
    if (s.endsWith('e') && s.length >= 5) {
      const noE = s.slice(0, -1);
      if (noE.length >= 4) stems.add(noE);
    }
    // Dropped -at(e)/-at(ing) vowel for -ation words (deflation->deflat, agitation->agitat, creation->creat)
    if (s.endsWith('at') && s.length >= 5) {
      stems.add(s);
    }
    if (s.endsWith('a') && s.length >= 5) {
      const noA = s.slice(0, -1);
      if (noA.length >= 4) stems.add(noA);
    }
  };

  // Strip common English derivational/inflectional endings (BFS, trying all matching
  // suffixes so e.g. actively -> active is kept instead of only actively -> act, and
  // airworthiness -> airworthi -> airworthy is always caught).
  const SUFFIXES = [
    'ifications', 'ification', 'izations', 'ization', 'isations', 'isation',
    'ations', 'ation', 'itions', 'ition', 'ability', 'ibility',
    'ously', 'ively', 'ically', 'ially', 'ments', 'ment', 'ness',
    'ities', 'ity', 'ious', 'eous', 'ions', 'ion', 'ings', 'ing',
    'ers', 'er', 'est', 'ies', 'ied', 'ier', 'ily', 'ial',
    'ive', 'ous', 'ful', 'less', 'able', 'ible', 'ary', 'ery', 'ory',
    'ize', 'ise', 'ify', 'ant', 'ent', 'ance', 'ence',
    'ed', 'es', 'ly', 'al', 'ic', 'en', 's', 'e', 'y', 'i',
  ];

  let queue = Array.from(stems);
  const visited = new Set<string>(queue);
  for (let depth = 0; depth < 3; depth++) {
    const nextQueue: string[] = [];
    for (const cur of queue) {
      for (const suf of SUFFIXES) {
        if (cur.endsWith(suf)) {
          const next = cur.slice(0, -suf.length);
          if (next.length >= 4 && !visited.has(next)) {
            visited.add(next);
            addWithAlternations(next);
            nextQueue.push(next);
          }
        }
      }
    }
    if (nextQueue.length === 0) break;
    queue = nextQueue;
  }

  // Handle dropped final 'e' (receive -> receiv, diverse -> divers, scarce -> scarc, fertile -> fertil)
  if (w.length >= 5 && w.endsWith('e')) {
    const noE = w.slice(0, -1);
    if (noE.length >= 4) stems.add(noE);
  }
  // Handle -ity/-ility/-ied/-ly alternations (capability->capabilit, diversity->divers, scarcity->scarc, married->marri, typically->typical)
  if (w.length >= 6 && w.endsWith('ity')) {
    const base = w.slice(0, -3);
    if (base.length >= 4) stems.add(base);
    if (w.endsWith('ility')) stems.add(w.slice(0, -1)); // capabilit / probabilit
  }
  if (w.length >= 6 && w.endsWith('ied')) {
    stems.add(w.slice(0, -3) + 'i'); // marri -> marriage
    stems.add(w.slice(0, -3) + 'y'); // marri -> marry
  }
  if (w.length >= 6 && w.endsWith('ally')) {
    stems.add(w.slice(0, -2)); // typically -> typical
  }
  // Handle -ation / -ition where stem ends with consonant+at/it (deflation -> deflat -> deflating)
  if (w.length >= 7 && (w.endsWith('ation') || w.endsWith('ition'))) {
    const stem = w.slice(0, -3); // deflat / competit
    if (stem.length >= 5) stems.add(stem);
  }
  // Handle -i plurals (octopi -> octop, alumni -> alumn, stimuli -> stimul, paparazzi -> paparazz, gelati -> gelat)
  if (w.length >= 5 && w.endsWith('i') && !w.endsWith('ii')) {
    stems.add(w.slice(0, -1));
  }
  // Handle simple plural 's' for >=5 char words (others->other, things->thing, cookies->cookie)
  if (w.length >= 5 && w.endsWith('s') && !w.endsWith('ss')) {
    stems.add(w.slice(0, -1));
  }

  // Handle consonant-doubling / single-to-double (stop -> stopp, excel -> excell, commit -> committ)
  if (w.length >= 4 && /[aeiou][bcdfgklmnprstvz]$/.test(w)) {
    stems.add(w + w[w.length - 1]);
  }
  // Handle double-to-single stem (stopping -> stop, referred -> refer)
  for (const s of Array.from(stems)) {
    if (s.length >= 5 && /([bcdfgklmnprstvz])\1$/.test(s)) {
      const single = s.slice(0, -1);
      if (single.length >= 4) stems.add(single);
    }
  }

  return Array.from(stems).sort((a, b) => b.length - a.length);
}

export function isUsableClueText(text: string | null | undefined): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (trimmed.length < 4) return false;
  if (WIKT_META_PREFIX_RE.test(trimmed)) return false;
  return true;
}

export function maskWordInText(
  headword: string,
  text: string | null | undefined,
  extraWords: string[] = [],
): string | null {
  if (!isUsableClueText(text)) return null;
  const hw = headword.trim().toLowerCase().replace(/[\u2018\u2019]/g, "'");
  if (!hw) return text!.trim();

  // Normalize curly apostrophes/dashes before masking so "can’t" matches "can't"
  let out = text!.trim().replace(/[\u2018\u2019]/g, "'").replace(/[\u2013\u2014]/g, '-');

  const targets = [
    hw,
    ...extraWords
      .map((w) => w.trim().toLowerCase().replace(/[\u2018\u2019]/g, "'"))
      .filter(Boolean),
  ];

  for (const term of targets) {
    // 1) Exact match with arbitrary leading/trailing letters for words >= 4 chars
    //    (catches impossible, dioxygen, downwards, courtyard, superfine, psychopathic, fencepost, etc.)
    //    For short words (<=3 chars), match exact word boundary only to avoid blanking the whole sentence.
    const parts = term.split(/[\s\-']+/).filter(Boolean);
    const fullEsc = escapeRe(term);
    if (term.length >= 4) {
      out = out.replace(new RegExp(`\\b[a-z']*${fullEsc}[a-z']*\\b`, 'gi'), '________');
    } else {
      out = out.replace(
        new RegExp(`\\b${fullEsc}(?:s|es|ed|ing|er|est|ly|d|r)?\\b`, 'gi'),
        '________',
      );
    }

    // 2) Mask individual parts of hyphenated/multi-word terms (e.g. know-how, feel-good, break-in)
    if (parts.length > 1) {
      for (const part of parts) {
        if (part.length >= 4) {
          const pStems = buildStemCandidates(part);
          for (const st of pStems) {
            out = out.replace(new RegExp(`\\b[a-z]*${escapeRe(st)}[a-z]*\\b`, 'gi'), '________');
          }
        } else if (part.length >= 3) {
          out = out.replace(new RegExp(`\\b${escapeRe(part)}\\b`, 'gi'), '________');
        }
      }
    }

    // 3) Mask derived/inflected stem variants for single words >= 4 chars
    if (parts.length === 1 && term.length >= 4) {
      const stems = buildStemCandidates(term);
      for (const st of stems) {
        if (st.length >= 5) {
          out = out.replace(new RegExp(`\\b[a-z]*${escapeRe(st)}[a-z]*\\b`, 'gi'), '________');
        } else if (st.length === 4) {
          // For 4-char stems, match prefix-or-suffix closely (avoid nuking unrelated words like 'their' for 'the')
          out = out.replace(
            new RegExp(`\\b${escapeRe(st)}(?:s|es|ed|ing|er|ers|est|ly|d|r|al|ic|y|i|e|en|ness|ment|ion|ation|able|ible|ous|ive|ity|ance|ence|ant|ent|ize|ise|ify|ward|wards|yard|post|fine|time|us|o|a)?\\b`, 'gi'),
            '________',
          );
        }
      }
    }
  }

  // Collapse adjacent blanks cleanly (e.g. "________-________" or "________ ________")
  out = out.replace(/(?:________[\s\-]*){2,}/g, '________ ');
  out = out.replace(/\s+/g, ' ').trim();

  // Final safety check: if any target (>=4 chars) still somehow appears anywhere, redact it
  for (const term of targets) {
    if (term.length >= 4 && out.toLowerCase().includes(term)) {
      out = out.replace(new RegExp(escapeRe(term), 'gi'), '________');
    }
  }

  // Drop tautological circular / Wiktionary form-of definitions left empty after masking
  // (e.g. "present participle and gerund of ________", "simple past and past participle of ________",
  // "third-person singular simple present indicative of ________", "comparative form of ________: more ________",
  // "The action of the verb to ________.", "Of, relating to, or derived from ________.")
  // Also reject raw grammatical form-of definitions even when the lemma differs (e.g. irregular verbs
  // like "simple past and past participle of go").
  const FORM_OF_STUB_RE =
    /^(?:an?\s+|the\s+|________\s+)?(?:(?:first|second|third)[- ]person\s+)?(?:singular|plural|simple\s+past|past\s+tense|past\s+participle|past|present\s+participle|present\s+indicative|present|simple\s+present|indicative|subjunctive|imperative|infinitive|gerund|comparative|superlative|diminutive|augmentative|reflexive|attributive|abbreviation|initialism|acronym|contraction|clipping|obsolete|archaic|dated|nonstandard|misspelling|uncommon|alternative(?:\s+letter-case|\s+case)?|us|u\.s\.|uk|u\.k\.|american(?:\s+and\s+oxford\s+british)?(?:\s+english)?(?:\s+standard)?|british(?:\s+english)?(?:\s+standard)?|commonwealth|canadian|australian|variant|eye[- ]?dialect|spelling|form|tense|person)(?:[\s,/]+(?:and|or)?[\s,/]*(?:first|second|third)[- ]person|[\s,/]+(?:and|or)?[\s,/]*(?:singular|plural|simple\s+past|past\s+tense|past\s+participle|past|present\s+participle|present\s+indicative|present|simple\s+present|indicative|subjunctive|imperative|infinitive|gerund|comparative|superlative|diminutive|augmentative|reflexive|attributive|abbreviation|initialism|acronym|contraction|clipping|obsolete|archaic|dated|nonstandard|misspelling|uncommon|alternative(?:\s+letter-case|\s+case)?|us|u\.s\.|uk|u\.k\.|american|british|english|standard|variant|eye[- ]?dialect|spelling|form|tense|person))*\s+(?:of|for)\s+(?:the\s+|an?\s+|to\s+)?(?:________|[a-z][a-z'\-]*)(?:\s*(?:[:;,.(\-+]|and\s+(?:________|[a-z]+)|is\.?|\+\s*[a-z]+).*)?$/i;

  const TAUTOLOGICAL_DEF_RE = [
    /^(?:the\s+)?(?:state|condition|quality|act|action|process|instance|fact|property|result|sound|manner|habit|practice|ability|capacity|act\s+or\s+instance)\s+of\s+(?:being|having|becoming|making|doing|feeling|giving|taking|the\s+verb(?:\s+to)?|something\s+that|one\s+who|a\s+person\s+who)?\s*(?:an?\s+|the\s+|to\s+)?________[.,;:\s]*$/i,
    /^(?:in\s+(?:an?|the)\s+)?________\s+manner[.,;:\s]*$/i,
    FORM_OF_STUB_RE,
    /^(?:of(?:,\s*|\s+or\s+|\s+and\s+|\s+)|relating\s+to|pertaining\s+to|derived\s+from|associated\s+with|connected\s+(?:to|with)|characterized\s+by|characterised\s+by|possessing|exhibiting|providing|resembling|like|related\s+to|referring\s+to)(?:[\s,]+(?:or|and|relating\s+to|pertaining\s+to|derived\s+from|associated\s+with|connected\s+with|of))*\s+(?:an?\s+|the\s+)?________[.,;:\s]*$/i,
    /^(?:able|capable|possible|impossible|likely|unlikely|easy|hard|difficult|ready|suitable|intended|meant|used|fit|made)\s+to\s+(?:be\s+)?________(?:\s*\([^)]*\))?[.,;:\s]*$/i,
    /^(?:one\s+who|someone\s+who|something\s+that|that\s+which|a\s+person\s+who)\s+________[.,;:\s]*$/i,
    /^(?:most|more|less|least)\s+________[.,;:\s]*$/i,
    /^(?:a|an|the)\s+________[.,;:\s]*$/i,
    /^________[.,;:\s]*$/,
  ];
  if (TAUTOLOGICAL_DEF_RE.some((re) => re.test(out))) {
    return null;
  }

  // If masking left almost no readable clue text, drop it cleanly
  if (out.replace(/[_\s.,;:()'"“”\-]/g, '').length < 4) return null;
  return out;
}
