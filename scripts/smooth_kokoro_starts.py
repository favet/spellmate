"""
Prepends 180ms clean digital silence + 18ms soft fade-in to existing Kokoro MP3 clips
so Web Audio / Bluetooth DACs never clip abrupt initial plosives (p/t/k/b/d/g).
Cache-busts filenames to *_p4.mp3 so browsers immediately fetch the smoothed clip.
"""

from __future__ import annotations

import os
import sqlite3
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from fetch_audio import find_ffmpeg

ROOT = Path(__file__).resolve().parent.parent
AUDIO_DIR = ROOT / "data" / "audio"
DB_PATH = ROOT / "data" / "spellmate.db"


def process_one(ffmpeg: str, aid: int, rel_path: str) -> tuple[int, str, str, int | None] | None:
    if rel_path.endswith("_p4.mp3"):
        return None
    src = AUDIO_DIR / rel_path
    if not src.exists():
        return None
    new_rel = rel_path.replace(".mp3", "_p4.mp3")
    dst = AUDIO_DIR / new_rel
    cmd = [
        ffmpeg, "-y", "-v", "error", "-i", str(src),
        "-af", "adelay=180|180,afade=t=in:st=0.18:d=0.018,apad=pad_dur=0.10",
        "-ac", "1", "-ar", "24000", "-b:a", "48k",
        str(dst),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=20)
    if res.returncode != 0 or not dst.exists() or dst.stat().st_size < 400:
        dst.unlink(missing_ok=True)
        return None
    # Get new duration quickly via ffprobe
    ffprobe = str(Path(ffmpeg).with_name("ffprobe.exe" if os.name == "nt" else "ffprobe"))
    dur_ms = None
    if Path(ffprobe).exists():
        pr = subprocess.run(
            [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(dst)],
            capture_output=True, text=True, timeout=10,
        )
        try:
            dur_ms = int(float(pr.stdout.strip()) * 1000)
        except Exception:
            dur_ms = None
    return (aid, rel_path, new_rel, dur_ms)


def main() -> None:
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        raise SystemExit("ffmpeg not found")
    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")

    rows = conn.execute(
        "SELECT id, local_path FROM audio_assets WHERE source = 'kokoro_ipa' AND status = 'active' AND local_path NOT LIKE '%_p4.mp3'"
    ).fetchall()
    print(f"Smoothing starts on {len(rows)} Kokoro clips (8 threads)...")

    ok = 0
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=8) as ex:
        futs = [ex.submit(process_one, ffmpeg, aid, lp) for aid, lp in rows]
        for fut in as_completed(futs):
            res = fut.result()
            if not res:
                continue
            aid, old_rel, new_rel, dur_ms = res
            conn.execute(
                "UPDATE audio_assets SET local_path = ?, duration_ms = COALESCE(?, duration_ms) WHERE id = ?",
                (new_rel, dur_ms, aid),
            )
            (AUDIO_DIR / old_rel).unlink(missing_ok=True)
            ok += 1
            if ok % 250 == 0:
                conn.commit()
                print(f"  smoothed {ok}/{len(rows)} ({time.time()-t0:.1f}s)", flush=True)

    conn.commit()
    conn.close()
    print(f"Done smoothing {ok} clips in {time.time()-t0:.1f}s!")


if __name__ == "__main__":
    main()
