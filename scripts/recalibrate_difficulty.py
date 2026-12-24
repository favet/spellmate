"""
Common-sense spelling difficulty recalibration (1-10 difficulty_tier + Glicko-2 prior).
Combines:
- Word familiarity (wordfreq Zipf frequency)
- Real Wikipedia common-misspelling status (everyday traps like definitely/separate/supersede get bumped!)
- Orthographic pattern traps (silent clusters, double consonants, suffixes, ie/ei, ch=/k/ or /ʃ/)
- Surface donor language (French/Greek > German/Italian/Arabic/Japanese > Latin > Old English)
- Spelling-to-IPA divergence (irregularity_score)

Only updates `rating` for words with `rating_attempts = 0` so live crowdsourced calibration is preserved.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "data" / "spellmate.db"


def rating_to_tier(r: int) -> int:
    if r < 950: return 1
    if r < 1120: return 2
    if r < 1270: return 3
    if r < 1410: return 4
    if r < 1550: return 5
    if r < 1690: return 6
    if r < 1820: return 7
    if r < 1960: return 8
    if r < 2100: return 9
    return 10


def compute_difficulty(
    word: str,
    zipf: float,
    irreg: float,
    origin: str,
    is_common_miss: int,
    pat_count: int,
) -> tuple[int, int]:
    length = len(word.replace("-", "").replace("'", ""))

    # Ultra-high-frequency simple function words stay genuinely easy (650-850)
    if zipf >= 6.0 and pat_count == 0 and not is_common_miss:
        r = max(650, min(850, round(980 - (zipf - 5.5) * 140 + length * 12)))
        return r, rating_to_tier(r)

    # Familiarity anchor: Zipf 5.5 (believe) -> ~1020; Zipf 4.0 (accommodate) -> ~1320; Zipf 2.0 -> ~1720; Zipf 0.5 -> ~2020
    freq_score = 2120 - max(0.3, min(6.2, zipf)) * 200

    # Length contributes moderately (don't blindly punish long regular words!)
    len_bonus = max(0, length - 5) * 20

    # Trap signals (patterns + spelling-to-IPA divergence + real Wikipedia misspelling proof!)
    trap_bonus = min(320, irreg * 72 + min(pat_count, 5) * 24)
    common_trap_bonus = 95 if is_common_miss else 0

    origin_bonus = (
        75 if origin in ("French", "Greek")
        else 55 if origin in ("German", "Italian", "Arabic", "Japanese", "Spanish")
        else 30 if origin == "Latin"
        else 0
    )

    rating = round(max(650, min(2300, freq_score + len_bonus + trap_bonus + common_trap_bonus + origin_bonus)))
    return rating, rating_to_tier(rating)


def main() -> None:
    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")

    cols = {r[1] for r in conn.execute("PRAGMA table_info(words)").fetchall()}
    if "difficulty_tier" not in cols:
        conn.execute("ALTER TABLE words ADD COLUMN difficulty_tier INTEGER NOT NULL DEFAULT 5")

    rows = conn.execute("""
        SELECT w.id, w.normalized, w.wordfreq_zipf, w.irregularity_score,
               w.surface_origin, w.is_common_misspelling, w.rating_attempts,
               (SELECT COUNT(*) FROM word_patterns wp WHERE wp.word_id = w.id)
        FROM words w
    """).fetchall()

    updates = []
    tier_counts = {t: 0 for t in range(1, 11)}
    for wid, norm, zipf, irreg, orig, is_cm, r_att, pat_cnt in rows:
        rating, tier = compute_difficulty(norm, zipf, irreg, orig, is_cm, pat_cnt)
        tier_counts[tier] += 1
        if r_att == 0:
            updates.append((rating, tier, wid))
        else:
            updates.append((None, tier, wid))

    conn.execute("BEGIN")
    for rating, tier, wid in updates:
        if rating is not None:
            conn.execute("UPDATE words SET rating = ?, difficulty_tier = ? WHERE id = ?", (rating, tier, wid))
        else:
            conn.execute("UPDATE words SET difficulty_tier = ? WHERE id = ?", (tier, wid))
    conn.commit()

    print(f"Recalibrated {len(updates)} words across 1-10 difficulty tiers:")
    for t in range(1, 11):
        print(f"  T{t:2}: {tier_counts[t]:5} words")

    print("\nBenchmark sanity check:")
    bms = [
        'the','and','believe','weird','receive','separate','definitely','necessary','calendar',
        'noticeable','accommodate','embarrass','occurrence','consensus','supersede','inoculate',
        'conscience','conscientious','pharaoh','precede','bureaucracy','bourgeoisie','acquiesce',
        'connoisseur','sacrilegious','logorrhea','chthonic','synecdoche','appoggiatura','stichomythia'
    ]
    for w in bms:
        r = conn.execute(
            "SELECT headword, rating, difficulty_tier, is_common_misspelling, surface_origin FROM words WHERE normalized=?",
            (w,),
        ).fetchone()
        if r:
            cm = " [wiki]" if r[3] else ""
            print(f"  T{r[2]:<2} r={int(r[1]):4}  {r[0]:16} ({r[4]}){cm}")
    conn.close()


if __name__ == "__main__":
    main()
