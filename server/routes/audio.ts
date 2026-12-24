import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { AUDIO_DIR, getDb, safeJsonParse } from '../db.js';
import { getAudioCandidates } from '../selector.js';
import { ensureProfile, toProfileDTO } from '../profiles.js';
import { excludeAttempt } from './session.js';
import { resolveProfile } from '../http.js';

const FLAG_QUARANTINE_THRESHOLD = 3;
const AUDIO_ROOT_PREFIX = AUDIO_DIR.endsWith(path.sep) ? AUDIO_DIR : `${AUDIO_DIR}${path.sep}`;

export const audioRoutes = new Hono();

// Quorum-based public-safe F2 audio flagging: mutes immediately for this user and rotates clip
audioRoutes.post('/api/audio/:id/flag', async (c) => {
  const profile = resolveProfile(c);
  const db = getDb();
  const assetId = Number(c.req.param('id'));
  const body = (await c.req.json().catch(() => ({}))) as { reason?: string };

  const asset = db.prepare(`SELECT id, word_id, flag_votes FROM audio_assets WHERE id = ?`).get(assetId) as
    | { id: number; word_id: number; flag_votes: number }
    | undefined;
  if (!asset) return c.json({ error: 'Audio clip not found' }, 404);

  const inserted = db
    .prepare(
      `INSERT OR IGNORE INTO audio_flags(profile_id, audio_asset_id, reason, created_at)
       VALUES(?, ?, ?, ?)`,
    )
    .run(profile.id, assetId, String(body.reason || 'bad_pronunciation').slice(0, 64), Date.now());

  if (Number(inserted.changes) > 0) {
    const newVotes = asset.flag_votes + 1;
    const status = newVotes >= FLAG_QUARANTINE_THRESHOLD ? 'quarantined' : 'active';
    db.prepare(`UPDATE audio_assets SET flag_votes = ?, status = ? WHERE id = ?`).run(newVotes, status, assetId);
  }

  // Exclude graded PRACTICE attempts scored with the flagged audio clip.
  // In Daily mode, record the flag for review without voiding score or reverting rating (anti-cheat!).
  const affectedAttempts = db
    .prepare(
      `SELECT id FROM attempts
       WHERE profile_id = ? AND audio_asset_id = ? AND mode != 'daily'
         AND is_retype_correction = 0 AND is_typo_override = 0
       ORDER BY id DESC`,
    )
    .all(profile.id, assetId) as Array<{ id: number }>;

  let excludedAttempts = 0;
  let revertedRating = false;
  for (const att of affectedAttempts) {
    const out = excludeAttempt(profile.id, att.id, { allowDaily: false });
    if (out.ok && !out.alreadyExcluded) {
      excludedAttempts += 1;
      if (out.revertedRating) revertedRating = true;
    }
  }

  const prefs = safeJsonParse<{ includeSynth?: boolean }>(profile.prefs_json, {});
  const remaining = getAudioCandidates(profile.id, asset.word_id, prefs.includeSynth !== false);
  const nextClip = remaining[0]
    ? {
        id: remaining[0].id,
        source: remaining[0].source,
        license: remaining[0].license,
        attribution: remaining[0].attribution,
        speakerId: remaining[0].speaker_id,
        url: `/audio/${remaining[0].local_path.replace(/\\/g, '/')}`,
        durationMs: remaining[0].duration_ms,
      }
    : null;

  return c.json({
    ok: true,
    nextClip,
    remainingCount: remaining.length,
    excludedAttempts,
    revertedRating,
    profile: toProfileDTO(ensureProfile(profile.id)),
  });
});

// Streamed immutable audio serving with ETag/304, HTTP Range support (Safari/iOS), and strict traversal guard
audioRoutes.get('/audio/*', (c) => {
  const rel = c.req.path.replace(/^\/audio\//, '');
  if (!rel || rel.includes('..') || !/^[a-z0-9_./-]+\.(mp3|ogg|wav)$/i.test(rel)) {
    return c.text('Invalid audio path', 400);
  }
  const full = path.resolve(AUDIO_DIR, rel);
  if (!full.startsWith(AUDIO_ROOT_PREFIX)) {
    return c.text('Invalid audio path', 400);
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
    if (!stat.isFile()) return c.text('Not found', 404);
  } catch {
    return c.text('Not found', 404);
  }

  const ext = path.extname(full).toLowerCase();
  const mime = ext === '.ogg' ? 'audio/ogg' : ext === '.wav' ? 'audio/wav' : 'audio/mpeg';
  const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const baseHeaders: Record<string, string> = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'ETag': etag,
    'X-Content-Type-Options': 'nosniff',
  };

  if (c.req.header('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }

  const rangeHeader = c.req.header('range');
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      return new Response(null, {
        status: 416,
        headers: { ...baseHeaders, 'Content-Range': `bytes */${stat.size}` },
      });
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(stat.size - 1, Number(match[2])) : stat.size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
      return new Response(null, {
        status: 416,
        headers: { ...baseHeaders, 'Content-Range': `bytes */${stat.size}` },
      });
    }
    const stream = Readable.toWeb(fs.createReadStream(full, { start, end })) as ReadableStream;
    return new Response(stream, {
      status: 206,
      headers: {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Content-Length': String(end - start + 1),
      },
    });
  }

  const stream = Readable.toWeb(fs.createReadStream(full)) as ReadableStream;
  return new Response(stream, {
    status: 200,
    headers: {
      ...baseHeaders,
      'Content-Length': String(stat.size),
    },
  });
});
