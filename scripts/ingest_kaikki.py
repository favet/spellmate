"""
Spellmate Wave-based Kaikki/Wiktionary English corpus ingest pipeline.

Features:
- Streams Kaikki.org English JSONL (.gz) WITHOUT unpacking the 24.8 GB multilingual dump to disk.
- Filters strictly to English entries (lang_code == 'en') with real headwords and definitions.
- Enriches with wordfreq Zipf frequency scores (1.0 - 7.0) and optional CMUdict-IPA fallback.
- Extracts en-US / General-American human Wikimedia Commons / Lingua Libre audio URLs + attribution.
- Extracts UK/alternate variant forms (cancelled/canceled, colour/color, etc.) for helpful strict-US callouts.
- Idempotently writes words + audio candidates into data/spellmate.db (run tagger afterwards via Node).

Usage:
  python scripts/ingest_kaikki.py --download --limit 25000
  python scripts/ingest_kaikki.py --input data/kaikki-en.jsonl.gz --limit 50000
"""

from __future__ import annotations

import argparse
import gzip
import json
import os
import re
import sqlite3
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
DB_PATH = DATA_DIR / "spellmate.db"
DEFAULT_KAIKKI_URL = "https://kaikki.org/dictionary/English/kaikki.org-dictionary-English.jsonl"
WORD_RE = re.compile(r"^[a-z][a-z'\-]{2,28}[a-z]$")

US_TAGS = {"US", "General-American", "en-US", "American"}
UK_TAGS = {"UK", "Received-Pronunciation", "British", "en-GB"}
REGIONAL_US_RE = re.compile(
    r"En-us-(ne|ga|nc|sc|ny|tx|la|al|ms|in|va|wi|mn|ca|oh|pa|nj|ma|me|fl|ky|tn|ar|ok|mo|wa|or|co|ut|il|mi|md|dc|ct|vt|nh|ri|de|hi|ak|id|mt|wy|nd|sd|ks|ia|wv|az|nm|nv|se|sw|mw|south|north|midwest|boston|nyc|texas|inland|cali|appal)-",
    re.I,
)


def estimate_syllables(word: str, ipa: str | None) -> int:
    if ipa:
        # Rough syllable count from IPA vowel nuclei
        cleaned = re.sub(r"[ˈˌ./\[\]\sː]", "", ipa)
        groups = re.findall(r"[aeiouɑæɔəɛɪʊʌɝɚ]+", cleaned)
        if groups:
            return max(1, len(groups))
    cleaned = re.sub(r"[^a-z]", "", word.lower())
    groups = re.findall(r"[aeiouy]+", cleaned)
    return max(1, len(groups) - (1 if cleaned.endswith("e") and len(groups) > 1 else 0))


def normalize_phonetic_key(ipa: str | None) -> str | None:
    if not ipa:
        return None
    s = ipa.strip().strip("/[]")
    s = s.replace("ː", "").replace(".", "").replace(" ", "")
    return s if len(s) >= 2 else None


def extract_variants(entry: dict[str, Any], headword: str) -> list[str]:
    out: set[str] = set()
    hw_l = headword.lower()
    for f in entry.get("forms") or []:
        tags = set(f.get("tags") or [])
        form = (f.get("form") or "").strip().lower()
        if not form or form == hw_l or not WORD_RE.match(form):
            continue
        # Strictly exclude generic "alternative" tag (Wiktionary uses it for archaic, slang, and misspellings like "vinegarette"/"teh"!).
        if tags & {"British", "UK", "Commonwealth", "Canada", "Australia"} and not (
            tags & {"obsolete", "archaic", "misspelling", "nonstandard", "eye-dialect", "slang"}
        ):
            out.add(form)
    # Common productive US->UK spelling diffs
    if "ize" in hw_l:
        out.add(hw_l.replace("ize", "ise"))
    if hw_l.endswith("or") and len(hw_l) > 4:
        if any(hw_l.endswith(x) for x in ("olor", "avor", "onor", "umor", "abor")):
            out.add(hw_l[:-2] + "our")
    if hw_l.endswith("er") and any(hw_l.endswith(x) for x in ("nter", "ter", "ber")):
        pass
    out.discard(hw_l)
    return sorted(out)[:6]


def pick_best_ipa(sounds: list[dict[str, Any]]) -> str | None:
    us_ipa = None
    any_ipa = None
    for s in sounds:
        ipa = s.get("ipa")
        if not ipa:
            continue
        tags = set(s.get("tags") or [])
        if tags & US_TAGS:
            us_ipa = ipa
            break
        if any_ipa is None and not (tags & UK_TAGS):
            any_ipa = ipa
    return us_ipa or any_ipa


def extract_audio_candidates(sounds: list[dict[str, Any]], headword: str) -> list[dict[str, Any]]:
    cands: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    for s in sounds:
        mp3 = s.get("mp3_url")
        ogg = s.get("ogg_url")
        url = mp3 or ogg
        if not url or url in seen_urls:
            continue
        tags = set(s.get("tags") or [])
        audio_name = str(s.get("audio") or "")
        fname = (audio_name or Path(url).name).lower()
        # Exact canonical General American allowlist (no region infixes, no -unstressed, no phrase mismatches, no LL-)
        w_esc = re.escape(headword.lower().replace(" ", "[-_ ]").replace("-", "[-_ ]"))
        exact_re = re.compile(rf"^en-us-{w_esc}\.(?:ogg|oga|mp3|wav)$")
        var_re = re.compile(rf"^en-us-{w_esc}[-_]?(?:adj|noun|verb|adv|stressed|[0-9])\.(?:ogg|oga|mp3|wav)$")
        if exact_re.match(fname):
            priority = 2 if mp3 else 2
        elif var_re.match(fname):
            priority = 3
        else:
            continue
        is_us = True

        seen_urls.add(url)
        speaker = None
        m = re.search(r"LL-Q1860\s*\(eng\)-([^-]+)-", audio_name)
        if m:
            speaker = f"LL:{m.group(1)}"
        elif "En-us-" in audio_name:
            speaker = "En-us-wiki"

        priority = 1 if (is_us and mp3) else 2 if is_us else 4
        attribution = f"Wikimedia Commons / Wiktionary ({speaker or 'volunteer'}, CC-BY-SA)"
        cands.append(
            {
                "remote_url": url,
                "speaker_id": speaker,
                "priority": priority,
                "attribution": attribution,
                "ext": "mp3" if mp3 else "ogg",
                "filename": audio_name or Path(url).name,
            }
        )
    cands.sort(key=lambda c: c["priority"])
    return cands[:3]


def classify_origin_py(etymology: str | None) -> tuple[str, list[str]]:
    if not etymology:
        return "Other", []
    rules = [
        (r"\b(french|anglo-norman|old french|middle french|norman)\b", "French", "fr"),
        (r"\b(ancient greek|greek|koine|hellenistic)\b", "Greek", "grc"),
        (r"\b(latin|medieval latin|late latin|new latin|vulgar latin)\b", "Latin", "la"),
        (r"\b(old english|anglo-saxon|proto-germanic|old norse|norse|dutch)\b", "Old English", "ang"),
        (r"\b(german|high german|yiddish)\b", "German", "de"),
        (r"\b(italian|venetian|sicilian)\b", "Italian", "it"),
        (r"\b(spanish|castilian|portuguese)\b", "Spanish", "es"),
        (r"\b(japanese)\b", "Japanese", "ja"),
        (r"\b(arabic|persian|farsi)\b", "Arabic", "ar"),
    ]
    hits = []
    for pat, fam, code in rules:
        m = re.search(pat, etymology, re.I)
        if m:
            hits.append((m.start(), fam, code))
    if not hits:
        return "Other", []
    hits.sort(key=lambda x: x[0])
    chain = []
    for _, _, code in hits:
        if code not in chain:
            chain.append(code)
    return hits[0][1], chain


def make_cloze(word: str, sentence: str | None) -> str | None:
    if not sentence:
        return None
    escaped = re.escape(word)
    pat = re.compile(rf"\b{escaped}(?:s|es|ed|ing|d)?\b", re.I)
    if not pat.search(sentence):
        return None
    return pat.sub("________", sentence)


def download_kaikki(dest: Path, url: str) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Downloading {url} -> {dest} ...")
    req = urllib.request.Request(url, headers={"User-Agent": "spellmate-ingest/1.0 (spell.favet.net)"})
    with urllib.request.urlopen(req, timeout=60) as resp, open(dest, "wb") as out:
        total = int(resp.headers.get("Content-Length") or 0)
        done = 0
        last_print = 0.0
        while True:
            chunk = resp.read(1024 * 512)
            if not chunk:
                break
            out.write(chunk)
            done += len(chunk)
            now = time.time()
            if now - last_print > 3.0:
                mb = done / (1024 * 1024)
                tot_str = f" / {total / (1024 * 1024):.0f} MB" if total else ""
                print(f"  {mb:.1f}{tot_str}")
                last_print = now
    print(f"Done downloading ({done / (1024 * 1024):.1f} MB).")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", type=Path, default=DATA_DIR / "kaikki-en.jsonl")
    ap.add_argument("--download", action="store_true", help="Download Kaikki English JSONL first")
    ap.add_argument("--url", default=DEFAULT_KAIKKI_URL)
    ap.add_argument("--limit", type=int, default=40000, help="Max English words with audio to import")
    ap.add_argument("--min-zipf", type=float, default=1.4, help="Minimum wordfreq Zipf score")
    args = ap.parse_args()

    try:
        from wordfreq import zipf_frequency
    except ImportError:
        zipf_frequency = None
        print("WARN: wordfreq not installed; defaulting Zipf to 3.0. Install with: pip install wordfreq")

    if args.download and not args.input.exists():
        download_kaikki(args.input, args.url)

    if not args.input.exists():
        print(f"ERROR: Input file not found: {args.input}", file=sys.stderr)
        sys.exit(1)

    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")

    # Optional: store pending Wikimedia URLs in a staging table so fetch_audio.py can resume politely
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS pending_audio (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          word_id INTEGER NOT NULL,
          normalized TEXT NOT NULL,
          remote_url TEXT NOT NULL,
          speaker_id TEXT,
          priority INTEGER NOT NULL DEFAULT 2,
          attribution TEXT NOT NULL,
          ext TEXT NOT NULL DEFAULT 'mp3',
          status TEXT NOT NULL DEFAULT 'pending',
          UNIQUE(word_id, remote_url)
        )
        """
    )

    opener = gzip.open if str(args.input).endswith(".gz") else open
    now_ms = int(time.time() * 1000)
    seen_words: dict[str, int] = {}
    imported = 0
    queued_clips = 0
    scanned = 0

    print(f"Streaming {args.input} (limit={args.limit}, min_zipf={args.min_zipf}) ...")
    with opener(args.input, "rt", encoding="utf-8") as fh:
        for line in fh:
            scanned += 1
            if scanned % 10000 == 0:
                conn.commit()
            if scanned % 100000 == 0:
                print(f"  scanned {scanned:,} | imported {imported:,} | audio_urls {queued_clips:,}", flush=True)
            if imported >= args.limit:
                break
            try:
                entry = json.loads(line)
            except json.JSONDecodeError:
                continue

            if entry.get("lang_code") != "en":
                continue
            headword = (entry.get("word") or "").strip()
            norm = headword.lower()
            if not WORD_RE.match(norm) or norm != headword:
                # Skip capitalized proper nouns and weird punctuation
                continue
            if norm in seen_words:
                continue

            pos = entry.get("pos") or ""
            if pos in {"name", "symbol", "character", "punct", "abbrev"}:
                continue

            senses = entry.get("senses") or []
            gloss = None
            example = None
            for s in senses:
                if not gloss and s.get("glosses"):
                    g = s["glosses"][0].strip()
                    if g and len(g) > 3 and "Alternative spelling of" not in g and "Misspelling of" not in g:
                        gloss = g[:280]
                if not example and s.get("examples"):
                    ex = (s["examples"][0].get("text") or "").strip()
                    if 12 <= len(ex) <= 220:
                        example = ex
                if gloss and example:
                    break
            if not gloss:
                continue

            sounds = entry.get("sounds") or []
            audio_cands = extract_audio_candidates(sounds, headword)
            ipa = pick_best_ipa(sounds)
            if not audio_cands and not ipa:
                continue

            zipf = float(zipf_frequency(norm, "en")) if zipf_frequency else 3.0
            if zipf < args.min_zipf and not audio_cands:
                continue

            etym = entry.get("etymology_text")
            surface_origin, root_chain = classify_origin_py(etym)
            variants = extract_variants(entry, headword)
            syllables = estimate_syllables(norm, ipa)
            phon_key = normalize_phonetic_key(ipa)
            cloze = make_cloze(norm, example)

            # Initial Glicko-2 rating prior from Zipf + length + origin
            freq_comp = 2150 - max(0.5, min(6.5, zipf)) * 200
            len_comp = max(0, len(norm) - 5) * 24
            orig_bonus = 55 if surface_origin in ("French", "Greek") else 45 if surface_origin in ("German", "Italian", "Arabic") else 25 if surface_origin == "Latin" else 0
            rating = round(max(800, min(2200, freq_comp + len_comp + orig_bonus)))

            word_form = "inflected" if any(t in pos for t in ("form",)) else ("phrase" if " " in norm or "-" in norm else "stem")
            status = "active" if (audio_cands or ipa) else "needs_ipa"

            cur = conn.execute(
                """
                INSERT INTO words(
                  headword, normalized, pos, definition, example_sentence, cloze_sentence,
                  ipa_us, syllables, phonetic_key, surface_origin, root_chain_json,
                  word_form_type, accepted_variants_json, wordfreq_zipf, irregularity_score,
                  rating, rd, status, tagger_version, created_at
                ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.5, ?, 220, ?, 1, ?)
                ON CONFLICT(normalized) DO UPDATE SET
                  ipa_us = COALESCE(words.ipa_us, excluded.ipa_us),
                  definition = COALESCE(words.definition, excluded.definition),
                  example_sentence = COALESCE(words.example_sentence, excluded.example_sentence),
                  cloze_sentence = COALESCE(words.cloze_sentence, excluded.cloze_sentence),
                  phonetic_key = COALESCE(words.phonetic_key, excluded.phonetic_key),
                  wordfreq_zipf = excluded.wordfreq_zipf
                """,
                (
                    norm, norm, pos or None, gloss, example, cloze,
                    ipa, syllables, phon_key, surface_origin, json.dumps(root_chain),
                    word_form, json.dumps(variants), zipf, rating, status, now_ms,
                ),
            )
            row = conn.execute("SELECT id FROM words WHERE normalized = ?", (norm,)).fetchone()
            if not row:
                continue
            word_id = row[0]
            seen_words[norm] = word_id
            imported += 1

            for cand in audio_cands:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO pending_audio(
                      word_id, normalized, remote_url, speaker_id, priority, attribution, ext, status
                    ) VALUES(?, ?, ?, ?, ?, ?, ?, 'pending')
                    """,
                    (
                        word_id, norm, cand["remote_url"], cand["speaker_id"],
                        cand["priority"], cand["attribution"], cand["ext"],
                    ),
                )
                queued_clips += 1

    conn.commit()
    conn.close()
    print(f"Finished! scanned={scanned:,} imported={imported:,} queued_audio_urls={queued_clips:,}")


if __name__ == "__main__":
    main()
