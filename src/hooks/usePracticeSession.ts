import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { normalizeAttempt } from '../../shared/diff';
import {
  computeDailyScore,
  DAILY_MAX_SCORE,
  DAILY_TOTAL,
  getDailyPointsForIndex,
} from '../../shared/daily';
import { useAudioQueue } from './useAudioQueue';
import type { SessionLogItem } from '../components/practice/types';
import type {
  AttemptResultDTO,
  InputDevice,
  MyDailySummaryDTO,
  PracticeMode,
  ProfileDTO,
  PromptWordDTO,
} from '../../shared/types';

export { DAILY_TOTAL };
const SLOTS_KEY = 'spellmate:showSlots';

interface UsePracticeSessionParams {
  profile: ProfileDTO;
  mode: PracticeMode;
  focusPatternId?: string;
  focusOrigin?: string;
  onProfileChange: (p: ProfileDTO) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}

export function getTargetCountForMode(mode: PracticeMode): number | null {
  if (mode === 'daily') return DAILY_TOTAL;
  return null;
}

export function usePracticeSession({
  profile,
  mode,
  focusPatternId,
  focusOrigin,
  onProfileChange,
  inputRef,
}: UsePracticeSessionParams) {
  const audio = useAudioQueue();

  const [started, setStarted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [emptyCorpus, setEmptyCorpus] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [queue, setQueue] = useState<PromptWordDTO[]>([]);
  const current = queue[0] ?? null;

  const [typed, setTyped] = useState('');
  const [retypeMode, setRetypeMode] = useState(false);
  const [retypeError, setRetypeError] = useState(false);
  const [shakeTick, setShakeTick] = useState(0);
  const [result, setResult] = useState<AttemptResultDTO | null>(null);
  const [overrideUsed, setOverrideUsed] = useState(false);
  const [overrideNote, setOverrideNote] = useState<string | null>(null);
  const [flagMenuOpen, setFlagMenuOpen] = useState(false);

  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [showSlots, setShowSlots] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SLOTS_KEY) === '1';
    } catch {
      return false;
    }
  });

  const [defHint, setDefHint] = useState<string | null>(null);
  const [sentHint, setSentHint] = useState<string | null>(null);
  const [hintsUsed, setHintsUsed] = useState(0);
  const [replays, setReplays] = useState(0);
  const [flagNotice, setFlagNotice] = useState<string | null>(null);
  const [dailyDate, setDailyDate] = useState<string | undefined>(undefined);
  const [dailyNumber, setDailyNumber] = useState<number | undefined>(undefined);
  const [dailyScore, setDailyScore] = useState(0);
  const [dailyResults, setDailyResults] = useState<Array<boolean | null>>([]);
  const [dailyRank, setDailyRank] = useState<number | null>(null);
  const [dailyAlreadyRecorded, setDailyAlreadyRecorded] = useState(false);
  const [myDailyStatus, setMyDailyStatus] = useState<MyDailySummaryDTO | null>(null);
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);
  const [wordElapsedBaseMs, setWordElapsedBaseMs] = useState(0);
  const [flashOkTick, setFlashOkTick] = useState(0);
  const [lastCorrectFeedback, setLastCorrectFeedback] = useState<{
    wordId: number;
    audioId: number;
    headword: string;
    label: string;
    note: string | null;
    pauseChar: string | null;
    flagged: boolean;
  } | null>(null);
  const promptShownAtRef = useRef<number | null>(null);

  const [sessionStep, setSessionStep] = useState(0);
  const [streak, setStreak] = useState(0);
  const [bestStreak, setBestStreak] = useState(0);
  const [sessionStats, setSessionStats] = useState<{
    correct: number;
    total: number;
    elapsedMsSum: number;
    startRating: number;
  }>({
    correct: 0,
    total: 0,
    elapsedMsSum: 0,
    startRating: profile.rating,
  });
  const [sessionLog, setSessionLog] = useState<SessionLogItem[]>([]);
  const [flaggedAudioIds, setFlaggedAudioIds] = useState<Set<number>>(new Set());
  const [summaryOpen, setSummaryOpen] = useState(false);

  const firstKeyAtRef = useRef<number | null>(null);
  const keyTimingsRef = useRef<number[]>([]);
  const backspacesRef = useRef(0);
  const inputDeviceRef = useRef<InputDevice>('keyboard');
  const recentIdsRef = useRef<number[]>([]);
  const sessionTokenRef = useRef(0);
  const prefetchRef = useRef<Promise<PromptWordDTO | null> | null>(null);

  useEffect(() => {
    if (window.matchMedia?.('(pointer: coarse)').matches) {
      inputDeviceRef.current = 'touch';
    }
  }, []);

  useEffect(() => {
    if (mode !== 'daily' || started) return;
    let alive = true;
    api
      .getDailyStatus()
      .then((res) => {
        if (!alive) return;
        setDailyDate(res.dailyDate);
        setDailyNumber(res.dailyNumber);
        setMyDailyStatus(res.myDaily);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [mode, started]);

  // Subtle live stopwatch for Daily mode (counts recall + typing, freezes on reveal).
  useEffect(() => {
    if (!started || summaryOpen || mode !== 'daily' || !current || result) {
      return;
    }
    promptShownAtRef.current = performance.now();
    const id = window.setInterval(() => {
      const start = promptShownAtRef.current;
      if (start !== null) {
        setLiveElapsedMs(wordElapsedBaseMs + Math.max(0, Math.round(performance.now() - start)));
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [current, mode, result, started, summaryOpen, wordElapsedBaseMs]);

  const stopRef = useRef(audio.stop);
  stopRef.current = audio.stop;
  useEffect(() => {
    return () => {
      stopRef.current();
    };
  }, []);

  const toggleSlots = useCallback(() => {
    setShowSlots((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SLOTS_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
    inputRef.current?.focus();
  }, [inputRef]);

  const resetWordTelemetry = useCallback(() => {
    firstKeyAtRef.current = null;
    keyTimingsRef.current = [];
    backspacesRef.current = 0;
    setTyped('');
    setDefHint(null);
    setSentHint(null);
    setHintsUsed(0);
    setReplays(0);
    setFlagNotice(null);
    setFlagMenuOpen(false);
    setRetypeError(false);
    setOverrideUsed(false);
    setOverrideNote(null);
  }, []);

  const fetchOne = useCallback(
    async (currentWordId: number | null, activeMode: PracticeMode = mode) => {
      const exclude = [
        ...recentIdsRef.current.slice(-15),
        ...(currentWordId !== null ? [currentWordId] : []),
      ];
      const res = await api.nextPrompts({
        mode: activeMode,
        count: 1,
        focusPatternId,
        focusOrigin,
        excludeWordIds: exclude,
      });
      const prompt = res.prompts[0] ?? null;
      if (prompt) audio.preload(prompt.audio.url);
      return prompt;
    },
    [audio, focusOrigin, focusPatternId, mode],
  );

  const schedulePrefetch = useCallback(
    (currentWordId: number | null, nextStep: number) => {
      if (mode === 'daily') return;
      const targetTotal = getTargetCountForMode(mode);
      if (targetTotal !== null && nextStep >= targetTotal) return;
      const token = sessionTokenRef.current;
      const p = fetchOne(currentWordId, mode)
        .then((prompt) => (sessionTokenRef.current === token ? prompt : null))
        .catch(() => null);
      prefetchRef.current = p;
    },
    [fetchOne, mode],
  );

  const modeKey = `${mode}:${focusPatternId ?? ''}:${focusOrigin ?? ''}`;
  const lastModeKeyRef = useRef(modeKey);

  const startSession = useCallback(
    async (overrideMode?: PracticeMode) => {
      const activeMode = overrideMode ?? mode;
      const token = sessionTokenRef.current + 1;
      sessionTokenRef.current = token;
      prefetchRef.current = null;
      lastModeKeyRef.current = `${activeMode}:${focusPatternId ?? ''}:${focusOrigin ?? ''}`;
      setStarted(true);
      setLoading(true);
      setErrorMsg(null);
      setSummaryOpen(false);
      setResult(null);
      setRetypeMode(false);
      setSessionStep(0);
      setStreak(0);
      setBestStreak(0);
      setDailyDate(undefined);
      setDailyScore(0);
      setDailyResults([]);
      setDailyRank(null);
      setDailyAlreadyRecorded(false);
      setLiveElapsedMs(0);
      setWordElapsedBaseMs(0);
      setLastCorrectFeedback(null);
      promptShownAtRef.current = null;
      setSessionStats({
        correct: 0,
        total: 0,
        elapsedMsSum: 0,
        startRating: profile.rating,
      });
      setSessionLog([]);
      setFlaggedAudioIds(new Set());
      recentIdsRef.current = [];
      resetWordTelemetry();
      await audio.unlock();

      try {
        const res = await api.nextPrompts({
          mode: activeMode,
          count: activeMode === 'daily' ? DAILY_TOTAL : 1,
          focusPatternId,
          focusOrigin,
          excludeWordIds: [],
        });
        if (sessionTokenRef.current !== token) return;
        if (res.prompts.length === 0) {
          setEmptyCorpus(true);
          setQueue([]);
        } else {
          setEmptyCorpus(false);
          setQueue(res.prompts);
          if (activeMode === 'daily') {
            setDailyDate(res.prompts[0].dailyDate);
            setDailyNumber(res.prompts[0].dailyNumber);
          }
          for (const p of res.prompts) audio.preload(p.audio.url);
          audio.play(res.prompts[0].audio.url, true, playbackRate);
          setTimeout(() => inputRef.current?.focus(), 40);
        }
      } catch (err: unknown) {
        if (sessionTokenRef.current !== token) return;
        setErrorMsg(err instanceof Error ? err.message : 'failed to load prompts');
      } finally {
        if (sessionTokenRef.current === token) setLoading(false);
      }
    },
    [audio, focusOrigin, focusPatternId, inputRef, mode, playbackRate, profile.rating, resetWordTelemetry],
  );

  useEffect(() => {
    if (lastModeKeyRef.current !== modeKey) {
      lastModeKeyRef.current = modeKey;
      if (started) startSession();
    }
  }, [modeKey, started, startSession]);

  const advanceNext = useCallback(async (stepOverride?: number) => {
    const activeStep = stepOverride ?? sessionStep;
    const totalTarget = getTargetCountForMode(mode);
    if (totalTarget !== null && activeStep >= totalTarget) {
      setSummaryOpen(true);
      audio.stop();
      if (mode === 'daily') {
        const res = await api.completeDaily().catch(() => null);
        if (res) {
          setDailyDate(res.dailyDate);
          setDailyNumber(res.dailyNumber);
          setDailyRank(res.rank);
          setDailyAlreadyRecorded(res.alreadyRecorded);
          // Only overwrite stats with locked score on FIRST completion (never silently erase a practice replay!)
          if (!res.alreadyRecorded) {
            setDailyScore(res.score);
            setDailyResults(res.results);
            setSessionStats((s) => ({
              ...s,
              correct: res.correct,
              total: res.total,
              elapsedMsSum: res.elapsedMs,
            }));
          }
        } else {
          setDailyScore(computeDailyScore(dailyResults, true));
        }
      }
      const updated = await api.getProfile().catch(() => null);
      if (updated) onProfileChange(updated);
      return;
    }

    const token = sessionTokenRef.current;
    const prevWordId = current?.wordId ?? null;
    if (prevWordId !== null) recentIdsRef.current.push(prevWordId);
    setResult(null);
    setRetypeMode(false);
    resetWordTelemetry();

    if (mode === 'daily') {
      const nextQueue = queue.slice(1);
      if (nextQueue.length === 0) {
        setEmptyCorpus(true);
        return;
      }
      setQueue(nextQueue);
      audio.play(nextQueue[0].audio.url, true, playbackRate);
      setTimeout(() => inputRef.current?.focus(), 20);
      return;
    }

    const pendingPrefetch = prefetchRef.current;
    prefetchRef.current = null;
    setLoading(true);
    try {
      const nextPrompt =
        (pendingPrefetch ? await pendingPrefetch : null) ?? (await fetchOne(prevWordId, mode));
      if (sessionTokenRef.current !== token) return;
      if (!nextPrompt) {
        setEmptyCorpus(true);
        setQueue([]);
      } else {
        setQueue([nextPrompt]);
        audio.play(nextPrompt.audio.url, true, playbackRate);
        setTimeout(() => inputRef.current?.focus(), 20);
      }
    } catch (err: unknown) {
      if (sessionTokenRef.current !== token) return;
      setErrorMsg(err instanceof Error ? err.message : 'failed to load next word');
    } finally {
      if (sessionTokenRef.current === token) setLoading(false);
    }
  }, [
    audio,
    current,
    fetchOne,
    inputRef,
    mode,
    onProfileChange,
    playbackRate,
    queue,
    resetWordTelemetry,
    sessionStep,
  ]);

  const handleReplay = useCallback(
    (overrideRate?: number) => {
      if (!current) return;
      setReplays((r) => r + 1);
      audio.play(current.audio.url, false, overrideRate ?? playbackRate);
      inputRef.current?.focus();
    },
    [audio, current, inputRef, playbackRate],
  );

  const handleHint = useCallback(
    async (type: 'definition' | 'sentence') => {
      if (!current || result) return;
      if (type === 'definition' && defHint) return;
      if (type === 'sentence' && sentHint) return;
      try {
        const res = await api.getHint(current.wordId, type);
        if (res.text) {
          if (type === 'definition') setDefHint(res.text);
          else setSentHint(res.text);
          setHintsUsed((h) => h + 1);
        }
      } catch {
        // ignore hint lookup errors
      }
      inputRef.current?.focus();
    },
    [current, defHint, inputRef, result, sentHint],
  );

  const handleFlagAudio = useCallback(
    async (targetAudioId?: number, reason = 'bad_pronunciation', isCurrentWord = true) => {
      const aid = targetAudioId ?? current?.audio.id;
      if (!aid) return;
      setFlagMenuOpen(false);
      try {
        const res = await api.flagAudio(aid, reason);
        setFlaggedAudioIds((prev) => new Set(prev).add(aid));
        if (res.profile) onProfileChange(res.profile);

        // In Daily mode, flagging reports bad audio for review WITHOUT voiding score or skipping the word.
        if (mode === 'daily') {
          setSessionLog((log) =>
            log.map((item) => (item.audioId === aid ? { ...item, flagged: true } : item)),
          );
          if (isCurrentWord && current && aid === current.audio.id) {
            if (!result && res.nextClip) {
              const updated = { ...current, audio: res.nextClip, candidateCount: res.remainingCount };
              setQueue((q) => [updated, ...q.slice(1)]);
              setFlagNotice('reported audio — rotated clip');
              audio.play(res.nextClip.url, false, playbackRate);
            } else {
              setFlagNotice('reported audio for review');
            }
            inputRef.current?.focus();
          }
          return;
        }

        setLastCorrectFeedback((prev) =>
          prev && prev.audioId === aid ? { ...prev, flagged: true } : prev,
        );

        // Practice modes: exclude flagged word from session tallies (pure state updates outside setter!)
        const hitIdx = sessionLog.findIndex((item) => item.audioId === aid);
        const hit = hitIdx >= 0 ? sessionLog[hitIdx] : undefined;
        if (hit && !hit.flagged) {
          setSessionStats((s) => ({
            ...s,
            correct: Math.max(0, s.correct - (hit.isCorrect ? 1 : 0)),
            total: Math.max(0, s.total - 1),
          }));
          setSessionLog((log) =>
            log.map((item) => (item.audioId === aid ? { ...item, flagged: true } : item)),
          );
        }

        if (isCurrentWord && current && aid === current.audio.id) {
          // If the user already submitted this word (e.g. stuck in retype-on-miss or reveal),
          // NEVER force them to retype a word whose audio was broken — cancel retype and skip ahead!
          if (result) {
            setRetypeMode(false);
            setRetypeError(false);
            await advanceNext();
            return;
          }
          if (res.nextClip) {
            const updated = { ...current, audio: res.nextClip, candidateCount: res.remainingCount };
            setQueue((q) => [updated, ...q.slice(1)]);
            setFlagNotice(`flagged (${reason.replace(/_/g, ' ')}) — rotated clip`);
            audio.play(res.nextClip.url, false, playbackRate);
          } else {
            setFlagNotice(`flagged (${reason.replace(/_/g, ' ')}) — skipped`);
            await advanceNext();
            return;
          }
          inputRef.current?.focus();
        }
      } catch {
        if (isCurrentWord) setFlagNotice('flag failed');
      }
    },
    [advanceNext, audio, current, inputRef, mode, onProfileChange, playbackRate, result, sessionLog, sessionStep],
  );

  const handleOverrideTypo = useCallback(async () => {
    if (!result) return;
    try {
      const res = await api.overrideTypo(result.attemptId);
      setOverrideUsed(true);
      setOverrideNote(res.revertedRating ? 'excluded & rating reverted' : 'excluded from stats');
      onProfileChange(res.profile);
      if (current) schedulePrefetch(current.wordId, sessionStep);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'override failed');
    }
    inputRef.current?.focus();
  }, [current, inputRef, onProfileChange, result, schedulePrefetch, sessionStep]);

  const handleSubmit = useCallback(
    async (gaveUp = false) => {
      if (!current || loading || submitting) return;

      if (result && !retypeMode) {
        advanceNext();
        return;
      }

      if (result && retypeMode) {
        if (normalizeAttempt(typed) === normalizeAttempt(result.reveal.headword)) {
          api
            .submitAttempt({
              wordId: current.wordId,
              audioAssetId: current.audio.id,
              mode,
              inputDevice: inputDeviceRef.current,
              submittedText: typed,
              isRetypeCorrection: true,
            })
            .catch(() => undefined);
          advanceNext();
        } else {
          setRetypeError(true);
          setShakeTick((t) => t + 1);
          setTyped('');
          inputRef.current?.focus();
        }
        return;
      }

      if (!gaveUp && !typed.trim()) return;

      const now = performance.now();
      const firstKey = firstKeyAtRef.current;
      const audioDur = audio.timingRef.current.audioDurationMs;
      const audioEnd = audio.timingRef.current.endedAt;

      const recallLatencyMs =
        firstKey !== null && audioEnd !== null ? Math.max(0, Math.round(firstKey - audioEnd)) : null;
      const activeTypingMs =
        firstKey !== null && !gaveUp ? Math.max(0, Math.round(now - firstKey)) : null;

      const nextStep = sessionStep + 1;

      setSubmitting(true);
      setErrorMsg(null);
      try {
        const res = await api.submitAttempt({
          wordId: current.wordId,
          audioAssetId: current.audio.id,
          mode,
          inputDevice: inputDeviceRef.current,
          submittedText: gaveUp ? '' : typed,
          gaveUp,
          hintsUsed,
          audioReplays: replays,
          audioDurationMs: audioDur,
          recallLatencyMs,
          activeTypingMs,
          backspaceCount: backspacesRef.current,
          keystrokeTimingsMs: keyTimingsRef.current,
        });

        const wordTimeMs = (recallLatencyMs ?? 0) + (activeTypingMs ?? 0);
        setWordElapsedBaseMs((b) => b + wordTimeMs);
        setLiveElapsedMs((b) => Math.max(b, wordElapsedBaseMs + wordTimeMs));

        const nextDailyResults =
          mode === 'daily' ? [...dailyResults, res.isCorrect] : dailyResults;
        const pts = current.dailyPoints ?? getDailyPointsForIndex(sessionStep);
        if (mode === 'daily') {
          setDailyResults(nextDailyResults);
          if (res.isCorrect) setDailyScore((sc) => sc + pts);
        }

        setSessionStats((s) => ({
          ...s,
          correct: s.correct + (res.isCorrect ? 1 : 0),
          total: s.total + 1,
          elapsedMsSum: s.elapsedMsSum + wordTimeMs,
        }));
        setSessionLog((log) => [
          ...log,
          {
            wordId: current.wordId,
            audioId: current.audio.id,
            audioUrl: current.audio.url,
            audioSource: current.audio.source,
            headword: res.reveal.headword,
            submittedText: gaveUp ? '' : typed.trim(),
            diff: res.diff,
            isCorrect: res.isCorrect,
            flagged: flaggedAudioIds.has(current.audio.id),
            dailyBand: current.dailyBand,
            dailyBandLabel: current.dailyBandLabel,
            dailyPoints: mode === 'daily' ? pts : undefined,
            matchedCommonTypo: res.matchedCommonTypo,
          },
        ]);
        onProfileChange({
          ...profile,
          rating: res.newUserRating,
          rd: res.newUserRd,
          totalAttempts: profile.totalAttempts + 1,
        });

        if (res.isCorrect) {
          setStreak(streak + 1);
          setBestStreak((b) => Math.max(b, streak + 1));
          const deltaLabel =
            mode === 'daily'
              ? `+${pts}`
              : res.ratingUpdated === false
                ? 'review'
                : (() => {
                    const d = Math.round(res.eloDelta);
                    return d >= 0 ? `+${d}` : `${d}`;
                  })();
          setLastCorrectFeedback({
            wordId: current.wordId,
            audioId: current.audio.id,
            headword: res.reveal.headword,
            label: deltaLabel,
            note: res.ukVariantNote,
            pauseChar:
              res.keystrokePauseAlert !== null
                ? res.reveal.headword[res.keystrokePauseAlert] ?? null
                : null,
            flagged: false,
          });
          setFlashOkTick((t) => t + 1);
          setSessionStep(nextStep);
          if (mode === 'daily' && nextStep >= DAILY_TOTAL) {
            setDailyScore(computeDailyScore(nextDailyResults, true));
          }
          // Skip the reveal splash on correct answers and jump straight to the next word.
          await advanceNext(nextStep);
          return;
        }

        setResult(res);
        setSessionStep(nextStep);
        setStreak(0);
        setShakeTick((t) => t + 1);
        setLastCorrectFeedback(null);

        // Prefetch the single next word immediately during reveal using the updated rating/context.
        schedulePrefetch(current.wordId, nextStep);

        if (res.requiresRetype) {
          setRetypeMode(true);
          setTyped('');
          setRetypeError(false);
          setTimeout(() => inputRef.current?.focus(), 30);
        }
      } catch (err: unknown) {
        setErrorMsg(err instanceof Error ? err.message : 'submit failed');
      } finally {
        setSubmitting(false);
      }
    },
    [
      advanceNext,
      audio,
      current,
      dailyResults,
      flaggedAudioIds,
      hintsUsed,
      inputRef,
      loading,
      mode,
      onProfileChange,
      profile,
      replays,
      result,
      retypeMode,
      schedulePrefetch,
      sessionStep,
      streak,
      submitting,
      typed,
      wordElapsedBaseMs,
    ],
  );

  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const val = e.target.value;
      const now = performance.now();
      if (!result && firstKeyAtRef.current === null && val.length > 0) {
        firstKeyAtRef.current = now;
      }
      if (!result && firstKeyAtRef.current !== null && val.length > typed.length) {
        keyTimingsRef.current.push(Math.round(now - firstKeyAtRef.current));
      }
      if (!result && val.length < typed.length) {
        backspacesRef.current += typed.length - val.length;
      }
      setTyped(val);
      if (retypeError) setRetypeError(false);
    },
    [result, retypeError, typed.length],
  );

  const recordKeystroke = useCallback(
    (key: string) => {
      const now = performance.now();
      if (key === 'Backspace') {
        if (!result && typed.length > 0) backspacesRef.current += 1;
        setTyped((prev) => prev.slice(0, -1));
      } else {
        if (!result && firstKeyAtRef.current === null) firstKeyAtRef.current = now;
        if (!result && firstKeyAtRef.current !== null) {
          keyTimingsRef.current.push(Math.round(now - firstKeyAtRef.current));
        }
        setTyped((prev) => prev + key);
      }
      if (retypeError) setRetypeError(false);
    },
    [result, retypeError, typed.length],
  );

  return {
    audio,
    started,
    loading,
    submitting,
    emptyCorpus,
    errorMsg,
    setErrorMsg,
    current,
    typed,
    retypeMode,
    retypeError,
    shakeTick,
    result,
    overrideUsed,
    overrideNote,
    flagMenuOpen,
    setFlagMenuOpen,
    playbackRate,
    setPlaybackRate,
    showSlots,
    toggleSlots,
    defHint,
    sentHint,
    replays,
    flagNotice,
    dailyDate,
    dailyNumber,
    dailyScore,
    dailyMaxScore: DAILY_MAX_SCORE,
    dailyResults,
    dailyRank,
    dailyAlreadyRecorded,
    myDailyStatus,
    liveElapsedMs,
    flashOkTick,
    lastCorrectFeedback,
    sessionStep,
    streak,
    bestStreak,
    sessionStats,
    sessionLog,
    flaggedAudioIds,
    summaryOpen,
    startSession,
    advanceNext,
    handleReplay,
    handleHint,
    handleFlagAudio,
    handleOverrideTypo,
    handleSubmit,
    handleInputChange,
    recordKeystroke,
  };
}
