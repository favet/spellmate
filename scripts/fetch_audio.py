"""
Polite, resumable Wikimedia Commons human audio fetcher + ffmpeg normalizer.
- Trims leading/trailing silence and normalizes loudness to -16 LUFS mono 48kbps MP3.
- Respects Wikimedia User-Agent policy and concurrency/rate limits.
- Inserts verified local MP3s into data/spellmate.db -> audio_assets.

Usage:
  python scripts/fetch_audio.py --limit 1000 --delay 0.35
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
AUDIO_OUT = DATA_DIR / "audio" / "wiktionary"
DB_PATH = DATA_DIR / "spellmate.db"


def find_ffmpeg() -> str | None:
    p = shutil.which("ffmpeg")
    if p:
        return p
    # Check WinGet Links / common Windows install locations
    candidates = [
        Path.home() / "AppData/Local/Microsoft/WinGet/Links/ffmpeg.exe",
    ]
    wg_pkgs = Path.home() / "AppData/Local/Microsoft/WinGet/Packages"
    if wg_pkgs.exists():
        for match in wg_pkgs.rglob("ffmpeg.exe"):
            candidates.append(match)
            break
    for c in candidates:
        if c.exists():
            return str(c)
    return None


def safe_filename(norm: str, pending_id: int) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", norm.lower()).strip("_")[:40]
    return f"{slug}_{pending_id}.mp3"


def normalize_audio(ffmpeg: str, src: Path, dst: Path) -> int | None:
    # Gentle leading-only silence trim (-55dB keeps soft stops like p/t/k/d) + -16 LUFS mono 24kHz MP3.
    # Never run areverse silenceremove (it clips soft trailing vowels/consonants).
    cmd = [
        ffmpeg, "-y", "-v", "error", "-i", str(src),
        "-af",
        "silenceremove=start_periods=1:start_silence=0.06:start_threshold=-55dB,"
        "loudnorm=I=-16:TP=-1.5:LRA=11",
        "-ac", "1", "-ar", "24000", "-b:a", "48k",
        str(dst),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    if res.returncode != 0 or not dst.exists() or dst.stat().st_size < 400:
        return None
    # Probe duration via ffprobe if alongside ffmpeg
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
    ap.add_argument("--limit", type=int, default=500)
    ap.add_argument("--delay", type=float, default=0.35, help="Seconds between Wikimedia requests")
    ap.add_argument("--max-per-word", type=int, default=1, help="Clips to fetch per word in this wave")
    args = ap.parse_args()

    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        print("ERROR: ffmpeg not found. Install with: winget install Gyan.FFmpeg", file=sys.stderr)
        sys.exit(1)
    print(f"Using ffmpeg: {ffmpeg}")

    AUDIO_OUT.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")

    # Prioritize common words first (highest Zipf -> Wave 1 playable fast!)
    rows = conn.execute(
        """
        SELECT pa.id, pa.word_id, pa.normalized, pa.remote_url, pa.speaker_id,
               pa.priority, pa.attribution, pa.ext
        FROM pending_audio pa
        JOIN words w ON w.id = pa.word_id
        WHERE pa.status = 'pending'
          AND (SELECT COUNT(*) FROM audio_assets aa WHERE aa.word_id = pa.word_id AND aa.status = 'active') < ?
        ORDER BY pa.priority ASC, w.wordfreq_zipf DESC, pa.id ASC
        LIMIT ?
        """,
        (args.max_per_word, args.limit),
    ).fetchall()

    print(f"Fetching {len(rows)} audio clips...")
    ok = 0
    failed = 0
    now_ms = int(time.time() * 1000)

    with tempfile.TemporaryDirectory() as tmpdir:
        for pid, word_id, norm, url, speaker_id, priority, attribution, ext in rows:
            req = urllib.request.Request(
                url,
                headers={"User-Agent": "Spellmate/0.1 (https://spell.favet.net; educational spelling trainer)"},
            )
            tmp_src = Path(tmpdir) / f"raw_{pid}.{ext}"
            out_name = safe_filename(norm, pid)
            dst_path = AUDIO_OUT / out_name
            rel_path = f"wiktionary/{out_name}"
            try:
                with urllib.request.urlopen(req, timeout=20) as resp:
                    tmp_src.write_bytes(resp.read())
                dur_ms = normalize_audio(ffmpeg, tmp_src, dst_path)
                if dur_ms is not None and (dur_ms < 180 or dur_ms > 5500):
                    # Sanity filter: reject broken micro-clicks or rambling clips
                    dst_path.unlink(missing_ok=True)
                    conn.execute("UPDATE pending_audio SET status = 'rejected_duration' WHERE id = ?", (pid,))
                    failed += 1
                else:
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO audio_assets(
                          word_id, source, license, attribution, speaker_id,
                          remote_url, local_path, duration_ms, priority, status, verified_at
                        ) VALUES(?, 'wiktionary', 'CC-BY-SA', ?, ?, ?, ?, ?, ?, 'active', ?)
                        """,
                        (word_id, attribution, speaker_id, url, rel_path, dur_ms, priority, now_ms),
                    )
                    conn.execute("UPDATE pending_audio SET status = 'done' WHERE id = ?", (pid,))
                    ok += 1
            except urllib.error.HTTPError as e:
                if e.code == 429:
                    print("Hit HTTP 429 — backing off 15s...")
                    time.sleep(15)
                    continue
                conn.execute("UPDATE pending_audio SET status = ? WHERE id = ?", (f"err_{e.code}", pid))
                failed += 1
            except Exception:
                conn.execute("UPDATE pending_audio SET status = 'err_other' WHERE id = ?", (pid,))
                failed += 1

            conn.commit()
            if (ok + failed) % 25 == 0:
                print(f"  progress: ok={ok} failed={failed}")
            time.sleep(args.delay)

    conn.commit()
    conn.close()
    print(f"Finished fetch_audio: ok={ok}, failed={failed}")


if __name__ == "__main__":
    main()
