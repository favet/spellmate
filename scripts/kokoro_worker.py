"""
Background IPA-locked Kokoro-82M neural audio worker (Python 3.12 venv).

Uses Kokoro KModel directly (zero spacy / zero raw-text G2P guessing!) and sources
exact Kokoro-native phoneme tokens from Misaki's 178k-word GOLD US English lexicon
(or 186k silver lexicon) — guaranteeing vowel-aligned stress placement (`ˈ` before vowel,
exact `ᵊ`/`A`/`I`/`O`/`W`/`Y` tokens) that matches Kokoro-82M's training distribution.

Usage:
  .venv/Scripts/python.exe scripts/kokoro_worker.py --limit 200
  .venv/Scripts/python.exe scripts/kokoro_worker.py --regenerate --limit 100
"""

from __future__ import annotations

import argparse
import re
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

from fetch_audio import find_ffmpeg, normalize_audio

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
AUDIO_OUT = DATA_DIR / "audio" / "kokoro"
DB_PATH = DATA_DIR / "spellmate.db"


def resolve_kokoro_phonemes(word: str, pos: str | None, ipa_us: str | None, golds: dict, silvers: dict) -> tuple[str | None, str]:
    """Return (phoneme_string, source_tag) in Kokoro's EXACT trained alphabet."""
    w = word.strip().lower()
    # 1) Misaki GOLD lexicon (178k curated entries with exact Kokoro stress placement!)
    entry = golds.get(w) or golds.get(word.strip())
    if entry is not None:
        if isinstance(entry, str):
            return entry, "misaki_gold"
        if isinstance(entry, dict):
            # Prefer DEFAULT or matching POS
            if pos and pos.upper() in entry:
                return entry[pos.upper()], "misaki_gold"
            if "DEFAULT" in entry:
                return entry["DEFAULT"], "misaki_gold"
            return next(iter(entry.values())), "misaki_gold"

    # 2) Misaki SILVER lexicon (186k entries)
    s_entry = silvers.get(w)
    if s_entry is not None:
        if isinstance(s_entry, str):
            return s_entry, "misaki_silver"
        if isinstance(s_entry, dict):
            return entry_or_default(s_entry, pos), "misaki_silver"

    # Strictly require Misaki GOLD or SILVER for automated bulk synthesis
    # (prevents messy Wiktionary parenthesized/dual-pronunciation IPA hallucinations).
    return None, "missing_misaki"


def entry_or_default(d: dict, pos: str | None) -> str:
    if pos and pos.upper() in d:
        return d[pos.upper()]
    return d.get("DEFAULT") or next(iter(d.values()))


def normalize_kokoro(ffmpeg: str, src: Path, dst: Path) -> int | None:
    # Prepend 180ms clean silence + 18ms soft fade-in so Bluetooth/Web Audio never clip initial plosives!
    # Add 150ms tail pad and gentle peak-safe loudness without single-pass loudnorm pumping.
    cmd = [
        ffmpeg, "-y", "-v", "error", "-i", str(src),
        "-af",
        "adelay=180|180,afade=t=in:st=0.18:d=0.018,apad=pad_dur=0.12,"
        "volume=1.15,alimiter=limit=0.92:attack=5:release=50",
        "-ac", "1", "-ar", "24000", "-b:a", "48k",
        str(dst),
    ]
    import subprocess, os
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    if res.returncode != 0 or not dst.exists() or dst.stat().st_size < 400:
        return None
    ffprobe = str(Path(ffmpeg).with_name("ffprobe.exe" if os.name == "nt" else "ffprobe"))
    if Path(ffprobe).exists():
        pr = subprocess.run(
            [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(dst)],
            capture_output=True, text=True, timeout=10,
        )
        try:
            return int(float(pr.stdout.strip()) * 1000)
        except Exception:
            return None
    return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=100)
    ap.add_argument("--voice", default="af_heart")
    ap.add_argument("--speed", type=float, default=0.90)
    ap.add_argument("--regenerate", action="store_true", help="Re-synthesize existing kokoro_ipa clips")
    args = ap.parse_args()

    try:
        import torch
        import soundfile as sf
        from huggingface_hub import hf_hub_download
        from kokoro import KModel
        from misaki.en import Lexicon
    except ImportError as e:
        print(f"ERROR: missing dependency in Python 3.12 venv: {e}", file=sys.stderr)
        sys.exit(1)

    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        print("ERROR: ffmpeg not found.", file=sys.stderr)
        sys.exit(1)

    AUDIO_OUT.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")

    if args.regenerate:
        rows = conn.execute(
            """
            SELECT w.id, w.normalized, w.pos, w.ipa_us
            FROM words w
            JOIN audio_assets a ON a.word_id = w.id AND a.source = 'kokoro_ipa'
            GROUP BY w.id
            LIMIT ?
            """,
            (args.limit,),
        ).fetchall()
    else:
        rows = conn.execute(
            """
            SELECT q.word_id, w.normalized, w.pos, COALESCE(q.ipa_us, w.ipa_us)
            FROM synth_queue q
            JOIN words w ON w.id = q.word_id
            WHERE q.status = 'pending'
            LIMIT ?
            """,
            (args.limit,),
        ).fetchall()
        if len(rows) < args.limit:
            # Fill any active word lacking a studio kokoro_ipa clip (so ALL playable words have uniform studio audio!)
            extra_human = conn.execute(
                """
                SELECT w.id, w.normalized, w.pos, w.ipa_us
                FROM words w
                WHERE w.status = 'active'
                  AND w.normalized NOT LIKE '% %'
                  AND EXISTS (SELECT 1 FROM audio_assets a WHERE a.word_id = w.id AND a.status = 'active' AND a.source = 'wiktionary')
                  AND NOT EXISTS (SELECT 1 FROM audio_assets a WHERE a.word_id = w.id AND a.status = 'active' AND a.source = 'kokoro_ipa')
                ORDER BY w.is_common_misspelling DESC, w.wordfreq_zipf DESC
                LIMIT ?
                """,
                (args.limit - len(rows),),
            ).fetchall()
            rows.extend(extra_human)

        if len(rows) < args.limit:
            # 1) Prioritize real Wikipedia common misspellings first!
            common_rows = conn.execute(
                """
                SELECT w.id, w.normalized, w.pos, w.ipa_us
                FROM words w
                WHERE w.status = 'active'
                  AND w.is_common_misspelling = 1
                  AND w.normalized NOT LIKE '% %'
                  AND NOT EXISTS (SELECT 1 FROM audio_assets a WHERE a.word_id = w.id AND a.status = 'active')
                ORDER BY w.wordfreq_zipf DESC
                LIMIT ?
                """,
                (args.limit - len(rows),),
            ).fetchall()
            rows.extend(common_rows)

        if len(rows) < args.limit:
            # 2) Then fill with high-value pattern words (Zipf 2.0-5.2)
            extra = conn.execute(
                """
                SELECT w.id, w.normalized, w.pos, w.ipa_us
                FROM words w
                WHERE w.status = 'active'
                  AND w.is_common_misspelling = 0
                  AND w.normalized NOT LIKE '% %'
                  AND LENGTH(w.normalized) >= 5
                  AND w.wordfreq_zipf BETWEEN 2.0 AND 5.2
                  AND EXISTS (SELECT 1 FROM word_patterns wp WHERE wp.word_id = w.id)
                  AND NOT EXISTS (SELECT 1 FROM audio_assets a WHERE a.word_id = w.id AND a.status = 'active')
                  AND NOT EXISTS (SELECT 1 FROM pending_audio p WHERE p.word_id = w.id AND p.status = 'pending')
                ORDER BY w.irregularity_score DESC, w.wordfreq_zipf DESC
                LIMIT ?
                """,
                (args.limit - len(rows),),
            ).fetchall()
            rows.extend(extra)

    if not rows:
        print("Nothing to synthesize.")
        return

    print(f"Loading Misaki GOLD lexicon + Kokoro-82M KModel ({len(rows)} words)...")
    lex = Lexicon(british=False)
    model = KModel(repo_id="hexgrad/Kokoro-82M").eval()
    voice_path = hf_hub_download("hexgrad/Kokoro-82M", filename=f"voices/{args.voice}.pt")
    pack = torch.load(voice_path, weights_only=True)
    vocab = model.vocab

    now_ms = int(time.time() * 1000)
    ok = 0
    failed = 0

    with tempfile.TemporaryDirectory() as tmpdir:
        for word_id, norm, pos, ipa_us in rows:
            raw_ps, p_src = resolve_kokoro_phonemes(norm, pos, ipa_us, lex.golds, lex.silvers)
            if not raw_ps:
                conn.execute(
                    "UPDATE synth_queue SET status = 'error', attempts = attempts + 1, last_error = ?, updated_at = ? WHERE word_id = ?",
                    (p_src, now_ms, word_id),
                )
                conn.commit()
                failed += 1
                continue
            ps = "".join(ch for ch in raw_ps if ch in vocab)
            token_ids = [vocab[ch] for ch in ps]
            if not token_ids:
                conn.execute(
                    "UPDATE synth_queue SET status = 'error', attempts = attempts + 1, last_error = 'no_tokens', updated_at = ? WHERE word_id = ?",
                    (now_ms, word_id),
                )
                conn.commit()
                failed += 1
                continue

            slug = re.sub(r"[^a-z0-9]+", "_", norm.lower()).strip("_")[:40]
            # Cache-bust suffix so browsers fetch the clean v3 clip immediately
            out_name = f"{slug}_{word_id}_v3.mp3"
            dst_path = AUDIO_OUT / out_name
            rel_path = f"kokoro/{out_name}"
            wav_tmp = Path(tmpdir) / f"{word_id}.wav"

            try:
                ref_idx = min(len(pack) - 1, max(0, len(token_ids) - 1))
                input_ids = torch.LongTensor([[0, *token_ids, 0]])
                with torch.no_grad():
                    aud, _ = model.forward_with_tokens(input_ids, pack[ref_idx], args.speed)
                sf.write(str(wav_tmp), aud.cpu().numpy(), 24000)
                dur_ms = normalize_kokoro(ffmpeg, wav_tmp, dst_path)
                if dur_ms is None or dur_ms < 160 or dur_ms > 5500:
                    dst_path.unlink(missing_ok=True)
                    raise RuntimeError(f"Unexpected duration: {dur_ms}")

                if args.regenerate:
                    # Remove old broken clip rows & files for this word's kokoro_ipa
                    old_paths = conn.execute(
                        "SELECT local_path FROM audio_assets WHERE word_id = ? AND source = 'kokoro_ipa'",
                        (word_id,),
                    ).fetchall()
                    for (op,) in old_paths:
                        if op != rel_path:
                            (DATA_DIR / "audio" / op).unlink(missing_ok=True)
                    conn.execute(
                        "DELETE FROM audio_assets WHERE word_id = ? AND source = 'kokoro_ipa'",
                        (word_id,),
                    )

                conn.execute(
                    """
                    INSERT OR REPLACE INTO audio_assets(
                      word_id, source, license, attribution, speaker_id,
                      remote_url, local_path, duration_ms, priority, status, verified_at
                    ) VALUES(?, 'kokoro_ipa', 'Apache-2.0', ?, ?, NULL, ?, ?, 20, 'active', ?)
                    """,
                    (
                        word_id,
                        f"Kokoro-82M ({p_src}, {args.voice}, Apache 2.0)",
                        args.voice,
                        rel_path,
                        dur_ms,
                        now_ms,
                    ),
                )
                conn.execute(
                    "UPDATE synth_queue SET status = 'done', updated_at = ? WHERE word_id = ?",
                    (now_ms, word_id),
                )
                conn.commit()
                ok += 1
                print(f"  ok {norm:18} [{p_src}] /{ps}/ ({dur_ms}ms)")
            except Exception as e:
                conn.execute(
                    "UPDATE synth_queue SET status = 'error', attempts = attempts + 1, last_error = ?, updated_at = ? WHERE word_id = ?",
                    (str(e)[:200], now_ms, word_id),
                )
                conn.commit()
                failed += 1

    conn.close()
    print(f"Done! Synthesized {ok} clips via Misaki GOLD lexicon (failed={failed}).")


if __name__ == "__main__":
    main()
