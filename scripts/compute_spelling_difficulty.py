"""
Intrinsic English spelling-difficulty model trained directly on Spellmate's corpus.

Learns empirical Phoneme -> Grapheme probabilities P(grapheme | phoneme) via EM
(forward-backward alignment allowing 1 phoneme -> 0..3 letters and 2 phonemes -> 1 letter
like /ks/ -> 'x', /ju/ -> 'u', /kw/ -> 'qu') over all active words with IPA (~32k words).

Computes per-word:
  - pg_surprisal: information-theoretic spelling unpredictability in bits
  - prior_rating: immutable intrinsic spelling difficulty mapped onto the 700..2250 scale
  - difficulty_tier: corpus decile (1 = easiest 10% of playable, 10 = hardest 10%)
  - quality_score: 0..1 prompt suitability (prefers real words, patterns, cloze, Zipf >= 2.2)

Does NOT overwrite live empirical counters or require thousands of human solves.
Run with --apply to write results into data/spellmate.db; without --apply runs a dry audit.
"""

from __future__ import annotations

import argparse
import math
import re
import sqlite3
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "data" / "spellmate.db"

# Multi-char US IPA tokens (longest match first)
# Keep r-colored vowel units together so "air"/"ear"/"or"/"ar" align naturally!
MULTI_PHONEMES = [
    "tʃ", "dʒ", "eɪ", "aɪ", "ɔɪ", "aʊ", "oʊ", "ɪə", "ɛə", "ʊə",
    "ɑɹ", "ɔɹ", "ɪɹ", "ɛɹ", "ʊɹ", "ɑr", "ɔr", "ɪr", "ɛr", "ʊr",
]
# Strip tie bars (\u0361, \u035c), syllabic marks (\u0329), stress, dots, length, brackets, etc.
# NOTE: \u0361 was previously missing, breaking ALL 2,606 t͡ʃ / d͡ʒ words (jokes, jurisdiction, general, etc.)!
STRIP_IPA = re.compile(r"[/\[\]ˈˌ.ːˑ\s\-~#ʔʲʰʼ̯̩̃̈\u0361\u035c\u0329\u032f\u0303\u0308]")
# Optional parenthesized IPA chunks: keep rhotic (ɹ)/(r) and written stops (t)/(k)/(d)/(b) for alignment, drop optional (ə)/(j)
PAREN_KEEP = re.compile(r"\(([ɹrtkdb])\)")
PAREN_OTHER = re.compile(r"\([^)]*\)")

# Normalize equivalent US IPA symbols so counts don't fragment
IPA_MAP = {
    "ɹ": "r",
    "ɾ": "t",
    "ɡ": "g",
    "ɜ": "ɝ",
    "ɚ": "ɚ",
    "ɐ": "ə",
    "ᵻ": "ɪ",
    "ɨ": "ɪ",
    "ʉ": "u",
    "ɒ": "ɑ",
    "ɔ": "ɔ",
    "ʍ": "w",
}

VOWEL_PHONES = {"ə", "ɛ", "ɪ", "ʊ", "æ", "ɑ", "ɔ", "ʌ", "a", "e", "i", "o", "u", "ɝ", "ɚ",
                "eɪ", "aɪ", "ɔɪ", "aʊ", "oʊ", "ɪə", "ɛə", "ʊə", "ɑr", "ɔr", "ɪr", "ɛr", "ʊr"}
CONSONANT_PHONES = {"b", "d", "f", "g", "h", "j", "k", "l", "m", "n", "p", "r", "s", "t", "v", "w", "z", "ŋ", "θ", "ð", "ʃ", "ʒ", "tʃ", "dʒ"}

MAX_G_LEN = 4  # allow digraphs/trigraphs/quads like 'ough', 'eaux', 'tion'
MAX_P_LEN = 2  # allow 'x' -> /ks/, 'qu' -> /kw/, 'u' -> /ju/

# Valid (1..2)-phoneme pairs for 2->1 alignments (keeps EM clean & fast)
VALID_P2 = {
    ("k", "s"), ("g", "z"), ("k", "w"), ("j", "u"), ("j", "ʊ"),
    ("j", "ə"), ("j", "ɚ"), ("t", "s"), ("k", "ʃ"), ("g", "ʒ"),
    ("w", "ʌ"), ("w", "ə"), ("ə", "l"), ("ə", "n"), ("ə", "r"),
    ("ə", "m"), ("ɪ", "n"), ("ɪ", "l"),
}

# Known hard pattern weights (mirrors shared/patterns.ts)
PATTERN_WEIGHTS = {
    "ou_ow_ugh": 1.8, "sede_cede_ceed": 1.8, "silent_ps_pn_mn": 1.7,
    "french_endings": 1.7, "single_after_prefix": 1.5, "soft_g_c": 1.5,
    "able_ible": 1.5, "ant_ent": 1.5, "cious_tious": 1.5,
    "ch_as_k": 1.4, "ch_as_sh": 1.4, "silent_rh": 1.4, "silent_b_t_h": 1.4,
    "ie_ei": 1.3, "greek_y": 1.3, "double_c": 1.3, "double_m": 1.3,
    "double_r": 1.3, "silent_kn_gn_wr": 1.3, "ary_ery_ory": 1.3,
    "double_s": 1.2, "ph_as_f": 1.1, "tion_sion_cian": 1.1,
    "eu_ew": 1.0, "ui_ue_oe": 1.0, "double_l": 1.0, "double_p_t_n": 1.0,
    "qu_trap": 1.0, "ar_er_or": 1.0, "x_ks_gz": 0.9, "au_aw_al": 0.8,
    "schwa_ar_er_or": 0.6, "ea_ee_trap": 0.5,
}


def tokenize_ipa(ipa_raw: str | None) -> list[str]:
    if not ipa_raw:
        return []
    first = re.split(r"[,;]", ipa_raw)[0]
    # Keep rhotic US (ɹ)/(r) and optional stops matching written letters, drop other optionals
    first = PAREN_KEEP.sub(r"\1", first)
    first = PAREN_OTHER.sub("", first)
    s = STRIP_IPA.sub("", first)
    # Normalize Unicode g/r inside digraphs before MULTI_PHONEMES check
    s = s.replace("ɡ", "g")
    tokens: list[str] = []
    i = 0
    while i < len(s):
        matched = None
        for mp in MULTI_PHONEMES:
            if s.startswith(mp, i):
                if mp.endswith("ɹ"):
                    matched = IPA_MAP.get(mp[0], mp[0]) + "r"
                elif mp.endswith("r") and mp[0] in "ɑɔɪɛʊ":
                    matched = IPA_MAP.get(mp[0], mp[0]) + "r"
                else:
                    matched = mp
                i += len(mp)
                break
        if matched:
            tokens.append(matched)
        else:
            ch = IPA_MAP.get(s[i], s[i])
            if ch.isalpha() or ch in "əɛɪʊæɑɔʌŋθðʃʒɝɚ":
                tokens.append(ch)
            i += 1
    return tokens


def clean_letters(word: str) -> str:
    return re.sub(r"[^a-z]", "", word.lower())


def is_phoneme_grapheme_compatible(p: str, g: str) -> bool:
    """Prevent crazy cross-class alignments like /ɑ/ -> 'com' or /ə/ -> 'ras'."""
    if p == "<SIL>" or "+" in p:
        return True
    has_vowel = any(ch in "aeiouy" for ch in g)
    if p in VOWEL_PHONES:
        # Vowel phoneme chunk must contain a vowel letter (allow 'gh', 'r', 'w', 'l' inside vowel digraphs like 'igh', 'air', 'aw', 'al')
        if not has_vowel:
            return False
        # Don't let vowel swallow arbitrary consonants like 'com' or 'ras' (allow r-colored 'ar','er','or','air','ear','ir','ur','oor','our' and 'gh','w','l')
        non_v = [ch for ch in g if ch not in "aeiouy"]
        allowed = "rw" if not p.endswith("r") and p not in ("ɝ", "ɚ") else "rwh"
        if p in ("aɪ", "eɪ", "ɔ", "ɑ", "oʊ", "u", "ʊ"):
            allowed += "ghlw"
        if p == "ə":
            allowed += "lr"
        if len(non_v) > 2 or any(ch not in allowed for ch in non_v):
            return False
        return True
    if p in CONSONANT_PHONES:
        # Consonant chunk can have a trailing silent 'e' (ce, ge, se, ze, te, fe, ke, de, me, ne, le, re, ve, pe, be)
        # or 'ti'/'ci'/'si' for /ʃ/, 'ge'/'gi'/'dg' for /dʒ/, 'qu' for /k/, 'gu'/'gh' for /g/
        if not has_vowel:
            return True
        if g in ("ce", "ge", "se", "ze", "te", "fe", "ke", "de", "me", "ne", "le", "re", "ve", "pe", "be", "ti", "ci", "si", "gi", "qu", "gu", "cy", "gy", "sy", "che", "she", "the", "dge", "gne", "kne", "pne", "que", "tte", "lle", "sse", "nne", "mme", "rre", "cce", "phe"):
            return True
        # Semivowels /w/ and /j/ are frequently spelled 'u' (persuade, language, suite) or 'i' (onion, opinion)
        if p == "w" and g == "u":
            return True
        if p == "j" and g in ("i", "y", "u"):
            return True
        return False
    return True


def possible_steps(p_len: int, g_len: int, phones: list[str], letters: str, i: int, j: int):
    # 1 phoneme -> 1..MAX_G_LEN letters (with phonetic class compatibility!)
    if i < p_len:
        p = phones[i]
        max_dg = min(MAX_G_LEN, g_len - j)
        for dg in range(1, max_dg + 1):
            g = letters[j : j + dg]
            if is_phoneme_grapheme_compatible(p, g):
                yield (1, dg, p, g)
        # 2 phonemes -> 1..2 letters (e.g. ks -> x, kw -> qu, ju -> u)
        if i + 1 < p_len and (p, phones[i + 1]) in VALID_P2:
            p2 = f"{p}+{phones[i+1]}"
            for dg in (1, 2):
                if j + dg <= g_len:
                    yield (2, dg, p2, letters[j : j + dg])
    # Silent letter: 0 phonemes -> 1 letter
    if j < g_len:
        yield (0, 1, "<SIL>", letters[j : j + 1])


def init_prob(p: str, g: str) -> float:
    """Lightly informed initialization so EM converges to linguistically sane alignments."""
    if p == "<SIL>":
        if g in "eghkpwbcntl":
            return 0.02
        return 0.002
    if len(g) == 1:
        if p == g:
            return 0.55
        if (p == "k" and g in "ck") or (p == "s" and g in "sc") or (p == "f" and g == "f") or (p == "dʒ" and g in "jg") or (p == "tʃ" and g == "c") or (p == "ʒ" and g == "s") or (p == "ʃ" and g in "sct"):
            return 0.30
        if p in VOWEL_PHONES and g in "aeiouy":
            return 0.16
        return 0.01
    if len(g) == 2:
        if p in ("tʃ", "dʒ", "ʃ", "θ", "ð", "ŋ", "f", "k", "s", "r", "n", "m") and g in ("ch", "sh", "th", "ng", "ph", "ck", "dg", "ti", "ci", "si", "qu", "wh", "rh", "kn", "gn", "wr", "pn", "ps", "mn", "sc", "ce", "ge", "se"):
            return 0.15
        if p in VOWEL_PHONES and g in ("ai", "ay", "ea", "ee", "ei", "ie", "oa", "oo", "ou", "ow", "au", "aw", "oi", "oy", "ue", "ui", "eu", "ew", "oe", "ae", "er", "ar", "or", "ir", "ur"):
            return 0.12
        if g[0] == g[1] and (p == g[0] or (p == "k" and g == "cc")):
            return 0.12
        if p == "k+s" and g == "x":
            return 0.45
        if p == "k+w" and g == "qu":
            return 0.55
        return 0.006
    if len(g) == 3:
        if p.endswith("r") and g in ("air", "ear", "are", "ere", "ore", "oor", "our", "eir", "oar"):
            return 0.10
        return 0.002
    return 0.0008


def train_pg_model(pairs: list[tuple[str, list[str]]], iters: int = 4):
    """Run pruned EM (Viterbi-hard + soft count smoothing) to learn P(g | p)."""
    # Use Viterbi alignment per iteration -> blazingly fast & crisp for 32k English words!
    # First seed log-probs analytically, then run EM-Viterbi updates.
    probs: dict[str, dict[str, float]] = defaultdict(dict)
    totals: dict[str, float] = defaultdict(float)

    def get_p(p: str, g: str) -> float:
        if p in probs and g in probs[p]:
            return probs[p][g]
        if probs:
            # Tiny smoothed backoff for unseen pairs
            return 1e-5
        return init_prob(p, g)

    # Track silence penalty so silent letters aren't abused to dodge real mappings
    SIL_PRIOR = 0.025
    LEN_PENALTY = {1: 0.0, 2: 0.25, 3: 1.4, 4: 2.6}

    for it in range(iters):
        counts: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
        p_totals: dict[str, float] = defaultdict(float)

        for letters, phones in pairs:
            L = len(letters)
            P = len(phones)
            if L == 0 or P == 0 or L > 26 or P > 24:
                continue
            # DP max log-prob
            NEG_INF = -1e18
            dp = [[NEG_INF] * (L + 1) for _ in range(P + 1)]
            bp: list[list[tuple[int, int, str, str] | None]] = [[None] * (L + 1) for _ in range(P + 1)]
            dp[0][0] = 0.0

            for i in range(P + 1):
                row = dp[i]
                for j in range(L + 1):
                    cur = row[j]
                    if cur <= NEG_INF * 0.5:
                        continue
                    # Enforce slack bound to prevent crazy alignments
                    for di, dj, p, g in possible_steps(P, L, phones, letters, i, j):
                        if p == "<SIL>":
                            sc = math.log(max(1e-6, get_p(p, g) * SIL_PRIOR))
                        else:
                            # Mild length preference to avoid swallowing neighbors into quads
                            lp = LEN_PENALTY.get(dj, 3.0)
                            if di == 2:
                                lp -= 0.15 if g in ("x", "qu", "u", "xi", "xc") else 0.7
                            sc = math.log(max(1e-6, get_p(p, g))) - lp
                        nv = cur + sc
                        if nv > dp[i + di][j + dj]:
                            dp[i + di][j + dj] = nv
                            bp[i + di][j + dj] = (i, j, p, g)

            if dp[P][L] <= NEG_INF * 0.5:
                continue
            # Backtrace
            i, j = P, L
            while i > 0 or j > 0:
                step = bp[i][j]
                if step is None:
                    break
                pi, pj, p, g = step
                counts[p][g] += 1.0
                p_totals[p] += 1.0
                i, j = pi, pj

        # M-step with Dirichlet/add-alpha smoothing
        new_probs: dict[str, dict[str, float]] = {}
        new_totals: dict[str, float] = {}
        for p, gmap in counts.items():
            vocab_k = max(12, len(gmap))
            alpha = 0.15
            denom = p_totals[p] + alpha * vocab_k
            new_probs[p] = {g: (c + alpha) / denom for g, c in gmap.items()}
            new_totals[p] = p_totals[p]
        probs = new_probs
        totals = new_totals
        # Count silent usage ratio for sanity logging
        sil_c = totals.get("<SIL>", 0.0)
        all_c = sum(totals.values())
        print(f"  EM iter {it+1}/{iters}: {len(probs)} phoneme symbols, silent share={100*sil_c/max(1,all_c):.2f}%")

    return probs, totals


def compute_phoneme_entropies(probs: dict[str, dict[str, float]]) -> dict[str, float]:
    """Conditional entropy H(G | p) in bits: captures genuine choice ambiguity like /ə/ -> a/e/i/o/u."""
    ent: dict[str, float] = {}
    for p, gmap in probs.items():
        h = 0.0
        for pr in gmap.values():
            if pr > 1e-6:
                h -= pr * math.log2(pr)
        ent[p] = h
    return ent


def score_word_surprisal(
    letters: str,
    phones: list[str],
    probs: dict[str, dict[str, float]],
    entropies: dict[str, float],
) -> tuple[float, float, float, list[str]]:
    """Return (excess_bits, peak_slot_bits, mean_bits, alignment_debug) in bits."""
    L = len(letters)
    P = len(phones)
    if L == 0 or P == 0:
        return 0.0, 0.0, 0.0, []

    NEG_INF = -1e18
    dp = [[NEG_INF] * (L + 1) for _ in range(P + 1)]
    bp: list[list[tuple[int, int, str, str, float] | None]] = [[None] * (L + 1) for _ in range(P + 1)]
    dp[0][0] = 0.0

    for i in range(P + 1):
        row = dp[i]
        for j in range(L + 1):
            cur = row[j]
            if cur <= NEG_INF * 0.5:
                continue
            for di, dj, p, g in possible_steps(P, L, phones, letters, i, j):
                prob = probs.get(p, {}).get(g, 1e-5)
                if p == "<SIL>":
                    # Common silent final 'e' is mild; rare silent consonants (p/b/g/t/c/h) are real traps
                    base_bits = 1.8 if (g == "e" and j == L - 1) else 4.2 if g in "bcghklmnptw" else 4.5
                    bits = base_bits + min(1.5, -math.log2(max(1e-4, prob)) * 0.2)
                else:
                    surp = min(8.5, -math.log2(max(1e-6, prob)))
                    # Blend local surprisal (is THIS spelling rare?) with phoneme entropy H(G|p) (is ANY spelling guessable?)
                    h_p = entropies.get(p, 1.0)
                    bits = 0.62 * surp + 0.38 * h_p
                    if di == 2 and g not in ("x", "qu", "u", "eu", "ew", "m", "n", "l"):
                        bits += 1.4
                nv = cur - bits
                if nv > dp[i + di][j + dj]:
                    dp[i + di][j + dj] = nv
                    bp[i + di][j + dj] = (i, j, p, g, bits)

    if dp[P][L] <= NEG_INF * 0.5:
        return 0.0, 0.0, 0.0, []

    slot_bits: list[float] = []
    dbg: list[str] = []
    i, j = P, L
    while i > 0 or j > 0:
        step = bp[i][j]
        if step is None:
            break
        pi, pj, p, g, bits = step
        slot_bits.append(bits)
        dbg.append(f"{p}->{g}({bits:.1f})")
        i, j = pi, pj

    dbg.reverse()
    total_bits = sum(slot_bits)
    # Excess bits above a regular predictable English phoneme (~1.15 bits/slot)
    excess = sum(max(0.0, b - 1.15) for b in slot_bits)
    peak = max(slot_bits) if slot_bits else 0.0
    mean_b = total_bits / max(1, len(slot_bits))
    return excess, peak, mean_b, dbg


def compute_intrinsic_rating(
    *,
    headword: str,
    word_form_type: str,
    zipf: float,
    has_ipa: bool,
    excess_bits: float,
    peak_bits: float,
    mean_bits: float,
    pattern_weight: float,
    pattern_count: int,
    is_homophone: bool,
    is_common_miss: bool,
    origin: str,
    has_cloze: bool,
) -> tuple[int, float, float]:
    """
    Returns (prior_rating, pg_surprisal_score, quality_score).
    Strongly driven by actual sound->spelling unpredictability (PG surprisal + IPA-guarded patterns),
    NOT linear character count!
    """
    letters = clean_letters(headword)
    length = len(letters)

    # 1) Spelling unpredictability (PG feedback surprisal + entropy)
    # Never let contractions with apostrophes (you're, they're, it's, can't) get corrupted by stripped punctuation
    is_contraction = "'" in headword
    if has_ipa and mean_bits > 0 and not is_contraction:
        norm_excess = excess_bits / max(1.0, (length / 7.0) ** 0.55)
        pg_score = norm_excess * 0.40 + peak_bits * 0.55 + mean_bits * 1.15
    elif is_contraction:
        pg_score = 3.5
    else:
        # Missing IPA: never give a discount below regular words — use neutral median baseline (~5.6) + patterns
        pg_score = 5.6 + pattern_weight * 1.15

    # 2) Pattern trap reinforcement (ignore trivial trailing '-ness' on double_s!)
    pat_score = min(3.8, pattern_weight * 0.65)

    # 3) Homophone / sound-alike trap (discreet/discrete, principal/principle)
    homo_score = 0.9 if is_homophone else 0.0

    # 4) Origin opacity (only subtle nudge when paired with non-native patterns)
    origin_score = (
        0.75 if origin in ("French", "Greek") and pattern_count > 0
        else 0.6 if origin in ("German", "Italian", "Arabic", "Japanese")
        else 0.25 if origin == "Latin" and pattern_count >= 2
        else 0.0
    )

    # 5) Capped, tiny morphological complexity (max +1.0 even for 16-letter words!)
    len_score = min(1.0, max(0.0, math.log(max(4, length) / 5.0) * 0.85))

    # 6) Familiarity adjustment (Zipf strongly predicts whole-word visual entrenchment!)
    # zipf = 0 means ABSENT from wordfreq (strictly rarer than zipf=1.2!), NOT medium-rare!
    if zipf > 0:
        freq_score = (3.6 - max(1.2, min(6.2, zipf))) * 2.55
        if zipf >= 5.8 and pattern_count == 0:
            freq_score -= 1.8
    else:
        freq_score = 7.4

    # Mild Wikipedia misspelling credit (since ~53% of playable is flagged)
    wiki_score = 0.55 if is_common_miss and (pattern_count > 0 or pg_score >= 5.5) else 0.0

    raw = pg_score + pat_score + homo_score + origin_score + len_score + freq_score + wiki_score

    # Map cleanly onto the 750..2250 fixed ruler (centered near ~1500 for Glicko-2's midpoint!)
    rating = round(max(750, min(2250, 1080 + raw * 58)))

    # Quality score (0..1) for default rotation preference (NOT difficulty!)
    q = 0.30
    if word_form_type == "stem":
        q += 0.15
    if zipf >= 2.6:
        q += 0.20
    elif zipf >= 2.1:
        q += 0.10
    elif zipf == 0:
        q -= 0.25
    else:
        q -= 0.12
    if pattern_count >= 1:
        q += 0.15
    if is_common_miss:
        q += 0.10
    if has_cloze:
        q += 0.10
    if "-" in headword or " " in headword or "'" in headword:
        q -= 0.30
    # Softly penalize ultra-long scientific/jargon words in default pool
    if length >= 16 and zipf < 2.2:
        q -= 0.20
    q = round(max(0.0, min(1.0, q)), 3)

    return rating, round(pg_score, 3), q


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", help="Write computed values back into data/spellmate.db")
    parser.add_argument("--iters", type=int, default=4)
    args = parser.parse_args()

    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")

    print("Loading active words with IPA for EM training...")
    train_rows = conn.execute(
        "SELECT headword, ipa_us FROM words WHERE status = 'active' AND ipa_us IS NOT NULL AND LENGTH(ipa_us) > 0"
    ).fetchall()
    train_pairs = []
    for hw, ipa in train_rows:
        letters = clean_letters(hw)
        phones = tokenize_ipa(ipa)
        if letters and phones and len(letters) <= 26 and len(phones) <= 24:
            train_pairs.append((letters, phones))
    print(f"Training PG model on {len(train_pairs)} words...")
    probs, _ = train_pg_model(train_pairs, iters=args.iters)
    entropies = compute_phoneme_entropies(probs)

    # Sanity check learned mappings for tricky phonemes
    print("\nLearned top P(grapheme | phoneme) samples (+ entropy H):")
    for ph in ("f", "ʃ", "k", "i", "ə", "oʊ", "eɪ", "ɛr", "<SIL>"):
        if ph in probs:
            top = sorted(probs[ph].items(), key=lambda x: -x[1])[:6]
            print(f"  /{ph}/ (H={entropies[ph]:.2f}) -> " + ", ".join(f"{g}:{p:.2f}" for g, p in top))

    # Load all words for scoring
    pat_rows = conn.execute("SELECT word_id, pattern_id FROM word_patterns").fetchall()
    pat_map: dict[int, list[str]] = defaultdict(list)
    for wid, pid in pat_rows:
        pat_map[wid].append(pid)

    homo_rows = conn.execute(
        "SELECT phonetic_key, COUNT(*) FROM words WHERE status = 'active' AND phonetic_key IS NOT NULL GROUP BY phonetic_key HAVING COUNT(*) > 1"
    ).fetchall()
    homo_keys = {k for k, _ in homo_rows}

    playable_ids = {
        r[0] for r in conn.execute(
            "SELECT DISTINCT w.id FROM words w JOIN audio_assets a ON a.word_id = w.id AND a.status = 'active' WHERE w.status = 'active'"
        ).fetchall()
    }

    words = conn.execute(
        """SELECT id, headword, ipa_us, word_form_type, wordfreq_zipf, phonetic_key,
                  is_common_misspelling, surface_origin, cloze_sentence, rating, difficulty_tier
           FROM words"""
    ).fetchall()

    results = []
    playable_ratings = []
    dbg_map = {}
    for wid, hw, ipa, wft, zipf, pkey, is_cm, orig, cloze, old_r, old_t in words:
        letters = clean_letters(hw)
        phones = tokenize_ipa(ipa)
        has_ipa = bool(letters and phones and len(letters) <= 26 and len(phones) <= 24)
        excess, peak, mean_b, dbg = score_word_surprisal(letters, phones, probs, entropies) if has_ipa else (0.0, 0.0, 0.0, [])
        pats = pat_map.get(wid, [])
        # Don't treat predictable suffix '-ness' as a deceptive 'double_s' trap (e.g. airworthiness, laziness)
        eff_pats = [
            pid for pid in pats
            if not (pid == "double_s" and hw.lower().endswith("ness") and hw.lower().count("ss") == 1)
        ]
        pw = sum(PATTERN_WEIGHTS.get(pid, 0.5) for pid in eff_pats)
        new_r, pg_s, qual = compute_intrinsic_rating(
            headword=hw,
            word_form_type=wft or "stem",
            zipf=float(zipf or 0.0),
            has_ipa=has_ipa,
            excess_bits=excess,
            peak_bits=peak,
            mean_bits=mean_b,
            pattern_weight=pw,
            pattern_count=len(eff_pats),
            is_homophone=bool(pkey and pkey in homo_keys),
            is_common_miss=bool(is_cm),
            origin=orig or "Other",
            has_cloze=bool(cloze),
        )
        results.append((wid, hw, old_r, new_r, pg_s, qual, wid in playable_ids))
        if wid in playable_ids:
            playable_ratings.append(new_r)
        dbg_map[hw.lower()] = (excess, peak, mean_b, dbg, old_r, new_r, pg_s, qual, float(zipf or 0.0))

    # Compute honest corpus deciles (T1 = easiest 10% of playable, T10 = hardest 10% of playable)
    playable_ratings.sort()
    n_p = len(playable_ratings)
    cutoffs = [playable_ratings[min(n_p - 1, int(n_p * q / 10))] for q in range(1, 10)]
    print(f"\nPlayable decile cutoffs (n={n_p}): {cutoffs}")

    def to_tier(r: int) -> int:
        for i, c in enumerate(cutoffs):
            if r < c:
                return i + 1
        return 10

    bms = [
        "the", "focus", "decide", "clearly", "believe", "cheeseburger", "airworthiness",
        "typescript", "unchallengeable", "separate", "definitely", "necessary", "calendar",
        "weird", "receive", "principle", "principal", "precede", "discreet", "subtle",
        "mortgage", "pneumonia", "pharaoh", "liaison", "accommodate", "embarrass",
        "conscience", "conscientious", "bureaucracy", "bourgeoisie", "supersede",
        "sacrilegious", "chrysalis", "knaidel", "amendments", "larvae", "corvette",
    ]
    print("\nBenchmark before -> after (PG surprisal):")
    print(f"  {'word':16} {'old':>4} {'new':>4} {'T':>2} {'pg':>5} {'q':>4} {'z':>4}  top_traps")
    for w in bms:
        if w in dbg_map:
            ex, pk, mn, dbg, old_r, new_r, pg_s, q, z = dbg_map[w]
            tier = to_tier(new_r)
            hard = " ".join(s for s in dbg if float(s.split("(")[1][:-1]) >= 2.5)[:38]
            print(f"  {w:16} {int(old_r):4} {int(new_r):4} T{tier:<1} {pg_s:5.2f} {q:4.2f} {z:4.2f}  {hard}")

    # Retrospective check against all real graded attempts (using pre-attempt prev_word_rating to avoid leakage!)
    print("\nRetrospective accuracy by NEW rating bucket (all real graded attempts):")
    atts = conn.execute(
        """SELECT a.word_id, a.is_correct, a.prev_word_rating, w.wordfreq_zipf
           FROM attempts a JOIN words w ON w.id = a.word_id
           WHERE a.is_retype_correction = 0 AND a.is_typo_override = 0"""
    ).fetchall()
    by_wid = {wid: (old_r, new_r, pg_s) for wid, _, old_r, new_r, pg_s, _, _ in results}
    def auc(scores_labels):
        pos = [s for s, y in scores_labels if y == 0]  # miss = positive
        neg = [s for s, y in scores_labels if y == 1]
        if not pos or not neg:
            return 0.0
        wins = 0.0
        for p in pos:
            for n in neg:
                if p > n: wins += 1.0
                elif p == n: wins += 0.5
        return wins / (len(pos) * len(neg))

    old_noleak_sl = [(pr, ok) for _, ok, pr, _ in atts if pr is not None]
    new_sl = [(by_wid[w][1], ok) for w, ok, _, _ in atts if w in by_wid]
    new_same_sl = [(by_wid[w][1], ok) for w, ok, pr, _ in atts if pr is not None and w in by_wid]
    pg_sl = [(by_wid[w][2], ok) for w, ok, _, _ in atts if w in by_wid]
    zipf_sl = [(-(z if z and z > 0 else 0.5), ok) for _, ok, _, z in atts]
    print(f"  Predict-miss ROC AUC (all n={len(atts)}): zipf-only = {auc(zipf_sl):.3f} | PG-only = {auc(pg_sl):.3f} | NEW prior = {auc(new_sl):.3f}")
    print(f"  Predict-miss ROC AUC (zero-leak subset n={len(old_noleak_sl)}): OLD prev_rating = {auc(old_noleak_sl):.3f} | NEW prior = {auc(new_same_sl):.3f}")

    buckets: dict[int, list[int]] = defaultdict(list)
    for w, ok, _, _ in atts:
        if w in by_wid:
            b = to_tier(by_wid[w][1])
            buckets[b].append(ok)
    for t in sorted(buckets):
        arr = buckets[t]
        print(f"  T{t:<2}: n={len(arr):3} | actual_acc={100*sum(arr)/len(arr):5.1f}%")

    if args.apply:
        print("\nApplying new static difficulty columns to data/spellmate.db...")
        cols = {r[1] for r in conn.execute("PRAGMA table_info(words)").fetchall()}
        for col, ddl in [
            ("pg_surprisal", "REAL NOT NULL DEFAULT 0"),
            ("prior_rating", "REAL NOT NULL DEFAULT 1500"),
            ("quality_score", "REAL NOT NULL DEFAULT 0.5"),
            ("emp_distinct_users", "INTEGER NOT NULL DEFAULT 0"),
        ]:
            if col not in cols:
                conn.execute(f"ALTER TABLE words ADD COLUMN {col} {ddl}")

        # Count distinct users per word from real attempts
        du_rows = conn.execute(
            """SELECT word_id, COUNT(DISTINCT profile_id) FROM attempts
               WHERE is_retype_correction = 0 AND is_typo_override = 0
               GROUP BY word_id"""
        ).fetchall()
        du_map = dict(du_rows)

        conn.execute("BEGIN")
        # Reset live `rating` to immutable `prior_rating` for words with <15 distinct users
        # so single-player swings (e.g. chrysalis +132, precede +300) are wiped clean!
        for wid, _, _, new_r, pg_s, qual, _ in results:
            tier = to_tier(new_r)
            du = du_map.get(wid, 0)
            conn.execute(
                """UPDATE words SET
                     pg_surprisal = ?,
                     prior_rating = ?,
                     quality_score = ?,
                     difficulty_tier = ?,
                     emp_distinct_users = ?,
                     rating = CASE WHEN ? < 15 THEN ? ELSE rating END,
                     rd = CASE WHEN ? < 15 THEN 220 ELSE rd END
                   WHERE id = ?""",
                (pg_s, new_r, qual, tier, du, du, new_r, du, wid),
            )
        conn.commit()
        print(f"Updated {len(results)} words. Single-user rating swings reset cleanly.")

        # Also store decile cutoffs in meta for TypeScript runtime
        import json
        conn.execute(
            "INSERT INTO meta(key, value) VALUES('tier_cutoffs_json', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (json.dumps(cutoffs),),
        )
        conn.commit()
    conn.close()


if __name__ == "__main__":
    main()
