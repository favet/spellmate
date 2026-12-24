import { useCallback, useMemo, useRef, useState } from 'react';

interface PlaybackTiming {
  audioDurationMs: number | null;
  endedAt: number | null;
}

export function useAudioQueue() {
  const ctxRef = useRef<AudioContext | null>(null);
  const bufferCacheRef = useRef<Map<string, AudioBuffer>>(new Map());
  const inflightRef = useRef<Map<string, Promise<AudioBuffer | undefined>>>(new Map());
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const htmlAudioRef = useRef<HTMLAudioElement | null>(null);
  const playTokenRef = useRef(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const timingRef = useRef<PlaybackTiming>({ audioDurationMs: null, endedAt: null });

  const ensureContext = useCallback(() => {
    if (!ctxRef.current) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AC) ctxRef.current = new AC();
    }
    return ctxRef.current;
  }, []);

  const unlock = useCallback(async () => {
    const ctx = ensureContext();
    if (ctx && ctx.state === 'suspended') {
      await ctx.resume().catch(() => undefined);
    }
  }, [ensureContext]);

  const loadBuffer = useCallback(
    async (url: string): Promise<AudioBuffer | undefined> => {
      if (!url) return undefined;
      const cached = bufferCacheRef.current.get(url);
      if (cached) return cached;
      const inflight = inflightRef.current.get(url);
      if (inflight) return inflight;

      const ctx = ensureContext();
      if (!ctx) return undefined;

      const promise = (async () => {
        try {
          const res = await fetch(url, { credentials: 'same-origin' });
          if (!res.ok) return undefined;
          const arr = await res.arrayBuffer();
          const decoded = await ctx.decodeAudioData(arr.slice(0));
          if (bufferCacheRef.current.size > 60) {
            const firstKey = bufferCacheRef.current.keys().next().value;
            if (firstKey) bufferCacheRef.current.delete(firstKey);
          }
          bufferCacheRef.current.set(url, decoded);
          return decoded;
        } catch {
          return undefined;
        } finally {
          inflightRef.current.delete(url);
        }
      })();

      inflightRef.current.set(url, promise);
      return promise;
    },
    [ensureContext],
  );

  const preload = useCallback(
    (url: string) => {
      void loadBuffer(url);
    },
    [loadBuffer],
  );

  const stop = useCallback(() => {
    playTokenRef.current += 1;
    if (sourceRef.current) {
      sourceRef.current.onended = null;
      try {
        sourceRef.current.stop();
      } catch {
        // ignore
      }
      sourceRef.current = null;
    }
    if (htmlAudioRef.current) {
      const el = htmlAudioRef.current;
      el.onloadedmetadata = null;
      el.onplay = null;
      el.onended = null;
      el.onerror = null;
      el.pause();
      el.currentTime = 0;
      el.removeAttribute('src');
      el.load();
      htmlAudioRef.current = null;
    }
    setIsPlaying(false);
  }, []);

  const play = useCallback(
    async (url: string, isInitial = false, playbackRate = 1): Promise<number | null> => {
      stop();
      const myToken = playTokenRef.current;
      const safeRate = Math.min(1.5, Math.max(0.65, playbackRate));
      setAudioError(null);

      // Resume AudioContext synchronously from user gesture when possible
      const ctx = ensureContext();
      if (ctx && ctx.state === 'suspended') {
        await ctx.resume().catch(() => undefined);
      }

      if (isInitial) {
        timingRef.current = { audioDurationMs: null, endedAt: null };
      }

      // Use HTMLAudioElement when slow/fast playback is requested so pitch is preserved
      const preferHtmlForPitch = Math.abs(safeRate - 1) > 0.01;

      if (!preferHtmlForPitch && ctx && myToken === playTokenRef.current) {
        const buf = await loadBuffer(url);
        if (myToken !== playTokenRef.current) return null;
        if (buf) {
          if (ctx.state === 'suspended') {
            await ctx.resume().catch(() => undefined);
          }
          const durationMs = Math.round((buf.duration * 1000) / safeRate);
          if (isInitial) timingRef.current.audioDurationMs = durationMs;
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.playbackRate.value = safeRate;
          src.connect(ctx.destination);
          sourceRef.current = src;
          setIsPlaying(true);
          src.onended = () => {
            if (myToken !== playTokenRef.current) return;
            if (sourceRef.current === src) {
              sourceRef.current = null;
              setIsPlaying(false);
            }
            if ((isInitial || timingRef.current.endedAt === null) && timingRef.current.endedAt === null) {
              timingRef.current.endedAt = performance.now();
            }
          };
          src.start(0);
          return durationMs;
        }
      }

      // HTMLAudioElement path (preserves pitch for slow/fast replay, and acts as fallback)
      return await new Promise<number | null>((resolve) => {
        if (myToken !== playTokenRef.current) {
          resolve(null);
          return;
        }
        let settled = false;
        const finish = (ms: number | null) => {
          if (settled) return;
          settled = true;
          resolve(ms);
        };
        const trackEnd = isInitial || timingRef.current.endedAt === null;

        const el = new Audio(url);
        el.playbackRate = safeRate;
        if ('preservesPitch' in el) {
          (el as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = true;
        }
        htmlAudioRef.current = el;
        el.onloadedmetadata = () => {
          if (myToken !== playTokenRef.current) {
            finish(null);
            return;
          }
          const ms = Number.isFinite(el.duration) ? Math.round((el.duration * 1000) / safeRate) : null;
          if (isInitial || timingRef.current.audioDurationMs === null) {
            timingRef.current.audioDurationMs = ms;
          }
          finish(ms);
        };
        el.onplay = () => {
          if (myToken === playTokenRef.current) setIsPlaying(true);
        };
        el.onended = () => {
          if (myToken !== playTokenRef.current) return;
          if (htmlAudioRef.current === el) {
            htmlAudioRef.current = null;
            setIsPlaying(false);
          }
          if (trackEnd && timingRef.current.endedAt === null) {
            timingRef.current.endedAt = performance.now();
          }
        };
        el.onerror = () => {
          if (myToken !== playTokenRef.current) {
            finish(null);
            return;
          }
          if (htmlAudioRef.current === el) {
            htmlAudioRef.current = null;
            setIsPlaying(false);
          }
          setAudioError('Could not load audio clip.');
          finish(null);
        };
        el.play().catch(() => {
          if (myToken !== playTokenRef.current) {
            finish(null);
            return;
          }
          if (htmlAudioRef.current === el) {
            htmlAudioRef.current = null;
            setIsPlaying(false);
          }
          setAudioError('Tap the speaker icon to enable audio playback.');
          finish(null);
        });
      });
    },
    [ensureContext, loadBuffer, stop],
  );

  return useMemo(
    () => ({
      isPlaying,
      audioError,
      timingRef,
      unlock,
      preload,
      play,
      stop,
    }),
    [isPlaying, audioError, unlock, preload, play, stop],
  );
}
