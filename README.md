<div align="center">

# spellmate

**Minimal-dark, keyboard-first adaptive English spelling trainer.**

[spell.favet.net](https://spell.favet.net) · TypeScript · React 19 · Hono · SQLite · Kokoro-82M

</div>

---

## Highlights

- **Strict `en-US` audio pipeline** — Primary studio voice powered by **IPA/Misaki-locked Kokoro-82M** (synthesized from verified dictionary IPA, never blind raw-text TTS), paired with normalized CC-BY-SA human recordings from Wiktionary / Wikimedia Commons. Supports pitch-preserved `0.8×` / `1×` / `1.2×` replay and quorum-based clip flagging (`F2`).
- **Adaptive scheduling & rating** — Pure TypeScript **Glicko-2** ratings for both learners and words (with inactivity RD decay, cold-attempt gating, and `emp_distinct_users` protection against small-sample word drift) combined with **`ts-fsrs`** spaced repetition and contrastive pattern interleaving.
- **Span-level orthographic diagnostics** — IPA-guarded grapheme pattern tagging (`shared/patterns.ts`), `surface_origin` vs. `root_chain` etymology, accepted US/UK spelling variants with preferred `en-US` callouts, diff highlighting with transposition detection, QWERTY soft-typo tagging, per-character hesitation tracking, and retype-on-miss.
- **Multiple practice modes** — `adaptive` (default `count: 1` with prefetch-on-reveal), `placement` (12-word calibration), `daily` (shared UTC Daily 10 + leaderboard), `blitz` (20-word sprint), `crucible` (targeted pattern/origin drills), and custom word lists.
- **Frictionless identity & cross-device play** — Separate `keyboard` and `touch` pace baselines, `autocorrect="off"` / `spellcheck="false"`, anonymous cookie profiles, Sync Code linking, and optional handle + passphrase accounts for leaderboards.

---

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Enter` | Start session / submit / advance to next word |
| `Tab` | Replay audio |
| `↓` | Replay at `0.8×` speed |
| `Shift + Tab` | Show definition hint |
| `↑` | Show masked cloze sentence hint |
| `Esc` | Reveal answer (give up) / close flag menu |
| `F2` | Flag current audio clip |
| `F1` | Toggle shortcuts modal |

---

## Architecture

```text
spellmate/
├── shared/          # Pure TypeScript domain logic (shared by client & server)
│   ├── diff.ts      # Normalization, char diff, transposition, error classifier
│   ├── irregularity.ts
│   ├── mask.ts      # Stem- and variant-aware clue sanitizer (anti-spoiler)
│   ├── origin.ts    # Etymology surface-origin & root-chain parser
│   ├── patterns.ts  # IPA-guarded orthographic trap patterns & confusable pairs
│   ├── rating.ts    # Glicko-2 math, inactivity RD decay, inverse-logit targeting
│   └── types.ts     # API DTOs
├── server/          # Hono HTTP server + Node built-in SQLite (WAL mode)
│   ├── db.ts        # Schema, non-destructive migrations, triggers, indexes
│   ├── http.ts      # Cookies, rate limiting, FSRS card helpers
│   ├── index.ts     # API mounting, SPA static hosting, graceful shutdown
│   ├── profiles.ts  # Anonymous profiles, scrypt passphrases, sync codes
│   ├── selector.ts  # Adaptive word selection, FSRS review, Daily 10
│   ├── stats.ts     # Materialized pattern/origin stats, baselines, trends
│   ├── seed.ts      # Starter trap words & pattern re-tagger
│   └── routes/      # audio, auth, lists, session, stats
├── src/             # React 19 + Vite + Tailwind v4 frontend
│   ├── api.ts
│   ├── hooks/       # useAudioQueue, usePracticeSession, usePracticeShortcuts
│   └── components/  # PracticeView (+ practice/), StatsView, WordsView, LeaderboardView
├── scripts/         # Offline corpus, audio, difficulty, and backup tooling
└── tests/           # Node test runner suite (shared logic + isolated SQLite/route tests)
```

- **Zero external DB server** — Uses Node's built-in `node:sqlite` (`DatabaseSync`) in WAL mode with `has_audio` triggers and composite indexes for low-latency word selection.
- **Anti-spoiler contract** — Pre-submission prompts never expose the headword, IPA, etymology, or pattern tags; clues are masked via `shared/mask.ts`.
- **Safe undo** — One-click typo override atomically rolls back stats, FSRS card state, Glicko-2 ratings, streaks, and word counters when eligible.

---

## Quick Start

Requires **Node.js 22.15+** (with built-in `node:sqlite`).

```bash
npm install
npm run build      # Builds Vite frontend (dist/) and server (dist-server/)
npm run seed       # Seeds starter trap words and tags orthographic pattern spans
npm start          # Serves API, audio, and SPA on http://127.0.0.1:8045
```

### Development & Verification

```bash
npm run dev          # Vite dev server on :5175 (proxies /api and /audio to :8045)
npm run dev:server   # Watch-mode TypeScript server
npm run typecheck    # Type-checks client, shared, and server
npm test             # Compiles server and runs tests/*.test.mjs
node scripts/backup_db.mjs   # Safe online SQLite backup via VACUUM INTO
```

---

## Expanding the Corpus & Audio

Offline Python tooling lives in `scripts/` (PyTorch/Kokoro requires Python 3.12):

```bash
# 1. Stream Kaikki English JSONL (CC BY-SA 4.0) with wordfreq Zipf scores
python scripts/ingest_kaikki.py --download --limit 50000

# 2. Fetch & loudness-normalize human en-US Wikimedia audio (-16 LUFS)
python scripts/fetch_audio.py --limit 5000 --delay 0.35

# 3. Synthesize IPA-locked studio audio with Kokoro-82M (bypasses raw-text G2P)
uv venv .venv --python 3.12
uv pip install --python .venv/Scripts/python.exe kokoro soundfile wordfreq
.venv/Scripts/python.exe scripts/kokoro_worker.py --limit 300

# 4. Run the authoritative TypeScript pattern tagger
npm run seed
```

---

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address |
| `PORT` | `8045` | HTTP listen port |
| `SPELLMATE_DB_PATH` | `data/spellmate.db` | Optional override for SQLite database path |

The server binds to `127.0.0.1:8045` and is designed to sit behind a reverse proxy or tunnel (e.g., Cloudflare Tunnel) serving HTTPS.

---

## Data & Audio Attribution

- Dictionary entries, IPA, and etymologies: [Kaikki.org](https://kaikki.org/) / Wiktionary (**CC BY-SA 4.0**)
- Human pronunciation recordings: Wiktionary / Wikimedia Commons / Lingua Libre (**CC BY-SA**)
- Studio pronunciation voice: [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) driven strictly by verified Misaki / dictionary IPA
- Common misspellings list: Wikipedia `Lists_of_common_misspellings/For_machines` (**CC BY-SA 4.0**)
- Word frequency priors: [`wordfreq`](https://github.com/rspeer/wordfreq)
