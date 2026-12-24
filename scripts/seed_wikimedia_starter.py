"""
Official Wiktionary + Wikimedia Commons batched human audio fetcher for Spellmate.
- Queries en.wiktionary.org in batches of 20 titles to discover real human audio files.
- Resolves direct upload.wikimedia.org URLs via commons.wikimedia.org imageinfo API.
- Prioritizes verified en-US recordings (En-us-*.ogg / en-us-*.ogg), skipping UK/AU/IE-only speakers.
- Normalizes every clip with ffmpeg (silence trim + -16 LUFS + 24kHz mono 48kbps MP3).
"""

from __future__ import annotations

import json
import re
import sqlite3
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from fetch_audio import find_ffmpeg, normalize_audio

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
AUDIO_OUT = DATA_DIR / "audio" / "wiktionary"
DB_PATH = DATA_DIR / "spellmate.db"
UA = "Spellmate/0.1 (https://spell.favet.net; educational spelling trainer)"

AUDIO_EXT_RE = re.compile(r"\.(ogg|oga|mp3|wav)$", re.I)
US_NAME_RE = re.compile(r"^File:[Ee]n-us-", re.I)
NON_US_RE = re.compile(
    r"(en-uk|en-gb|en-au|en-ca|en-nz|en-ie|uk[-_]|au[-_]|"
    r"en-us-(ne|ga|nc|sc|ny|tx|la|al|ms|in|va|wi|mn|ca|oh|pa|nj|ma|me|fl|ky|tn|ar|ok|mo|wa|or|co|ut|il|mi|md|dc|ct|vt|nh|ri|de|hi|ak|id|mt|wy|nd|sd|ks|ia|wv|az|nm|nv|se|sw|mw|south|north|midwest|boston|nyc|texas|inland|cali|appal)-)",
    re.I,
)


def api_get(url: str) -> dict | None:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code == 429:
            print("  HTTP 429 backoff 10s...")
            time.sleep(10)
        return None
    except Exception:
        return None


def chunked(seq: list, size: int):
    for i in range(0, len(seq), size):
        yield seq[i : i + size]


def main() -> None:
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        print("ERROR: ffmpeg not found.", file=sys.stderr)
        sys.exit(1)
    print(f"Using ffmpeg: {ffmpeg}")

    AUDIO_OUT.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")

    rows = conn.execute(
        """
        SELECT w.id, w.normalized
        FROM words w
        WHERE w.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM audio_assets a WHERE a.word_id = w.id AND a.status = 'active')
        ORDER BY w.wordfreq_zipf DESC
        """
    ).fetchall()

    print(f"Resolving Wiktionary audio files for {len(rows)} words...")
    word_to_files: dict[str, tuple[int, list[tuple[int, str]]]] = {}
    all_needed_files: set[str] = set()

    for batch in chunked(rows, 20):
        titles_param = "|".join(norm for _, norm in batch)
        url = (
            "https://en.wiktionary.org/w/api.php?action=query&prop=images"
            f"&imlimit=500&format=json&titles={urllib.parse.quote(titles_param)}"
        )
        data = api_get(url)
        if not data:
            continue
        norm_to_id = {norm: wid for wid, norm in batch}
        for page in (data.get("query", {}).get("pages") or {}).values():
            title = (page.get("title") or "").lower()
            if title not in norm_to_id:
                continue
            cands: list[tuple[int, str]] = []
            for img in page.get("images") or []:
                ft = img.get("title") or ""
                if not AUDIO_EXT_RE.search(ft):
                    continue
                if NON_US_RE.search(ft):
                    continue
                if US_NAME_RE.match(ft):
                    cands.append((1, ft))
            cands.sort(key=lambda x: x[0])
            if cands:
                picked = cands[:2]
                word_to_files[title] = (norm_to_id[title], picked)
                for _, ft in picked:
                    all_needed_files.add(ft)
        time.sleep(0.25)

    print(f"Found audio candidates for {len(word_to_files)}/{len(rows)} words ({len(all_needed_files)} files).")

    file_info: dict[str, tuple[str, str]] = {}
    file_list = sorted(all_needed_files)
    for batch in chunked(file_list, 30):
        titles_param = "|".join(batch)
        url = (
            "https://commons.wikimedia.org/w/api.php?action=query&prop=imageinfo"
            "&iiprop=url|extmetadata&format=json"
            f"&titles={urllib.parse.quote(titles_param)}"
        )
        data = api_get(url)
        if not data:
            continue
        norm_map = {
            n["to"]: n["from"]
            for n in (data.get("query", {}).get("normalized") or [])
        }
        for page in (data.get("query", {}).get("pages") or {}).values():
            ft = page.get("title") or ""
            infos = page.get("imageinfo") or []
            if not infos:
                continue
            ii = infos[0]
            dl_url = ii.get("url")
            if not dl_url:
                continue
            meta = ii.get("extmetadata") or {}
            artist_raw = (meta.get("Artist") or {}).get("value") or "Wikimedia contributor"
            artist = re.sub(r"<[^>]+>", "", artist_raw).strip()[:60]
            lic = ((meta.get("LicenseShortName") or {}).get("value") or "CC-BY-SA").strip()
            file_info[ft] = (dl_url, f"Wikimedia Commons — {artist} ({lic})")
            if ft in norm_map:
                file_info[norm_map[ft]] = file_info[ft]
        time.sleep(0.2)

    print(f"Resolved {len(file_info)} direct download URLs. Downloading & normalizing...")
    ok = 0
    failed = 0
    now_ms = int(time.time() * 1000)

    with tempfile.TemporaryDirectory() as tmpdir:
        for norm, (word_id, cands) in sorted(word_to_files.items()):
            for prio, ft in cands:
                meta = file_info.get(ft)
                if not meta:
                    continue
                dl_url, attribution = meta
                ext = Path(urllib.parse.urlparse(dl_url).path).suffix.lstrip(".") or "ogg"
                slug = re.sub(r"[^a-z0-9]+", "_", norm).strip("_")[:40]
                out_name = f"{slug}_{word_id}_p{prio}_{abs(hash(ft)) % 10000}.mp3"
                dst_path = AUDIO_OUT / out_name
                rel_path = f"wiktionary/{out_name}"
                tmp_src = Path(tmpdir) / f"src_{word_id}_{prio}.{ext}"

                try:
                    req = urllib.request.Request(dl_url, headers={"User-Agent": UA})
                    with urllib.request.urlopen(req, timeout=20) as resp:
                        tmp_src.write_bytes(resp.read())
                    dur_ms = normalize_audio(ffmpeg, tmp_src, dst_path)
                    if dur_ms is not None and 150 <= dur_ms <= 5500:
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO audio_assets(
                              word_id, source, license, attribution, speaker_id,
                              remote_url, local_path, duration_ms, priority, status, verified_at
                            ) VALUES(?, 'wiktionary', 'CC-BY-SA', ?, ?, ?, ?, ?, ?, 'active', ?)
                            """,
                            (word_id, attribution, ft[:48], dl_url, rel_path, dur_ms, prio, now_ms),
                        )
                        ok += 1
                    else:
                        dst_path.unlink(missing_ok=True)
                        failed += 1
                except urllib.error.HTTPError as e:
                    if e.code == 429:
                        print("  HTTP 429 — sleeping 15s...")
                        time.sleep(15)
                    failed += 1
                except Exception:
                    failed += 1

                conn.commit()
                if (ok + failed) % 20 == 0:
                    print(f"  progress: ok={ok} failed={failed}")
                time.sleep(0.18)

    conn.commit()
    conn.close()
    print(f"Done! Saved {ok} normalized human clips (failed={failed}).")


if __name__ == "__main__":
    main()
