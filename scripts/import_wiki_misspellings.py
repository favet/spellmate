"""
Imports Wikipedia:Lists_of_common_misspellings/For_machines (CC BY-SA 4.0)
into data/spellmate.db:
- Saves raw misspelling -> correction pairs in `common_misspellings`.
- Tags matching words in `words` with `is_common_misspelling = 1` and `common_typos_json`.
- Inserts any missing lowercase single-word target spellings that exist in Misaki GOLD/SILVER
  with wordfreq Zipf priors so our audio pipeline covers them directly.
"""

from __future__ import annotations

import json
import re
import sqlite3
import time
import urllib.request
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "data" / "spellmate.db"
API_URL = (
    "https://en.wikipedia.org/w/api.php?action=query"
    "&titles=Wikipedia:Lists_of_common_misspellings/For_machines"
    "&prop=revisions&rvprop=content&rvslots=main&format=json"
)
WORD_RE = re.compile(r"^[a-z][a-z'\-]{2,28}[a-z]$")


def main() -> None:
    from misaki.en import Lexicon
    from wordfreq import zipf_frequency

    print("Fetching Wikipedia:Lists_of_common_misspellings/For_machines ...")
    req = urllib.request.Request(API_URL, headers={"User-Agent": "Spellmate/0.1 (https://spell.favet.net)"})
    data = json.loads(urllib.request.urlopen(req, timeout=25).read().decode("utf-8"))
    page = next(iter(data["query"]["pages"].values()))
    text = page["revisions"][0]["slots"]["main"]["*"]

    # Extract misspelling->correction pairs (handles comma-separated valid options by taking first lowercase match)
    pairs: list[tuple[str, str]] = []
    by_target: dict[str, set[str]] = defaultdict(set)

    for m in re.finditer(r"^\s*([a-zA-Z'\-]+)->([a-zA-Z'\- ,]+?)\s*$", text, re.M):
        wrong = m.group(1).strip()
        right_raw = m.group(2).strip()
        # Skip proper nouns (capitalized targets)
        first_right = right_raw.split(",")[0].strip()
        if not first_right or first_right[0].isupper():
            continue
        w_l = wrong.lower()
        r_l = first_right.lower()
        if w_l == r_l or not WORD_RE.match(r_l) or " " in r_l:
            continue
        pairs.append((w_l, r_l))
        by_target[r_l].add(w_l)

    print(f"Parsed {len(pairs)} lowercase single-word misspelling pairs across {len(by_target)} unique target words.")

    lex = Lexicon(british=False)
    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")

    # Non-destructive column additions
    cols = {r[1] for r in conn.execute("PRAGMA table_info(words)").fetchall()}
    if "is_common_misspelling" not in cols:
        conn.execute("ALTER TABLE words ADD COLUMN is_common_misspelling INTEGER NOT NULL DEFAULT 0")
    if "common_typos_json" not in cols:
        conn.execute("ALTER TABLE words ADD COLUMN common_typos_json TEXT NOT NULL DEFAULT '[]'")

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS common_misspellings (
          misspelling TEXT NOT NULL,
          correct_word TEXT NOT NULL,
          PRIMARY KEY (misspelling, correct_word)
        )
        """
    )
    conn.executemany(
        "INSERT OR IGNORE INTO common_misspellings(misspelling, correct_word) VALUES(?, ?)",
        pairs,
    )

    now_ms = int(time.time() * 1000)
    matched_existing = 0
    inserted_new = 0
    skipped_no_misaki = 0
    already_playable = 0

    for target, wrongs in sorted(by_target.items()):
        typos_json = json.dumps(sorted(wrongs)[:10])
        row = conn.execute("SELECT id, status FROM words WHERE normalized = ?", (target,)).fetchone()
        if row:
            wid = row[0]
            conn.execute(
                "UPDATE words SET status = 'active', is_common_misspelling = 1, common_typos_json = ? WHERE id = ?",
                (typos_json, wid),
            )
            matched_existing += 1
            cnt = conn.execute(
                "SELECT COUNT(*) FROM audio_assets WHERE word_id = ? AND status = 'active'", (wid,)
            ).fetchone()[0]
            if cnt > 0:
                already_playable += 1
        else:
            # Only insert new words that exist cleanly in Misaki GOLD or SILVER (so audio is 100% phoneme-accurate)
            if target not in lex.golds and target not in lex.silvers:
                skipped_no_misaki += 1
                continue
            zipf = float(zipf_frequency(target, "en"))
            if zipf < 1.2:
                skipped_no_misaki += 1
                continue
            freq_comp = 2150 - max(0.5, min(6.5, zipf)) * 200
            len_comp = max(0, len(target) - 5) * 24
            rating = round(max(800, min(2200, freq_comp + len_comp + 40)))
            conn.execute(
                """
                INSERT OR IGNORE INTO words(
                  headword, normalized, wordfreq_zipf, irregularity_score,
                  rating, rd, status, is_common_misspelling, common_typos_json,
                  tagger_version, created_at
                ) VALUES(?, ?, ?, 0.8, ?, 220, 'active', 1, ?, 1, ?)
                """,
                (target, target, zipf, rating, typos_json, now_ms),
            )
            inserted_new += 1

    conn.commit()
    total_common = conn.execute("SELECT COUNT(*) FROM words WHERE is_common_misspelling = 1 AND status = 'active'").fetchone()[0]
    need_audio = conn.execute("""
        SELECT COUNT(*) FROM words w
        WHERE w.is_common_misspelling = 1 AND w.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM audio_assets a WHERE a.word_id = w.id AND a.status = 'active')
    """).fetchone()[0]
    conn.close()

    print(f"Matched existing DB words: {matched_existing} (already playable: {already_playable})")
    print(f"Inserted new Misaki-verified words: {inserted_new} (skipped no Misaki / low Zipf: {skipped_no_misaki})")
    print(f"Total active Wikipedia common misspellings in DB: {total_common} | Need audio: {need_audio}")


if __name__ == "__main__":
    main()
