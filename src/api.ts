import type {
  AttemptResultDTO,
  AudioAssetDTO,
  CorpusResponseDTO,
  DailyCompleteResultDTO,
  InputDevice,
  LeaderboardDTO,
  MyDailySummaryDTO,
  OverrideTypoResultDTO,
  PracticeMode,
  ProfileDTO,
  ProfilePrefs,
  PromptWordDTO,
  StatsOverviewDTO,
  WordDetailDTO,
} from '../shared/types';

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const ct = res.headers.get('content-type') || '';
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    if (ct.includes('application/json')) {
      const data = await res.json().catch(() => null);
      if (data?.error) msg = data.error;
    }
    throw new Error(msg);
  }
  if (!ct.includes('application/json')) {
    throw new Error('Unexpected response format (session may have changed — reload page).');
  }
  return (await res.json()) as T;
}

export const api = {
  health: () => apiFetch<{ ok: boolean; words: number; clips: number }>('/api/health'),
  getProfile: () => apiFetch<ProfileDTO>('/api/profile'),
  updatePrefs: (patch: Partial<ProfilePrefs> & { showOnLeaderboard?: boolean }) =>
    apiFetch<ProfileDTO>('/api/profile/prefs', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  registerHandle: (handle: string, passphrase: string, currentPassphrase?: string) =>
    apiFetch<ProfileDTO>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ handle, passphrase, currentPassphrase }),
    }),
  loginHandle: (handle: string, passphrase: string) =>
    apiFetch<ProfileDTO>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ handle, passphrase }),
    }),
  logout: () => apiFetch<ProfileDTO>('/api/auth/logout', { method: 'POST' }),
  getDailyStatus: () =>
    apiFetch<{
      dailyDate: string;
      dailyNumber: number;
      maxScore: number;
      myDaily: MyDailySummaryDTO | null;
    }>('/api/daily/status'),
  getLeaderboard: () => apiFetch<LeaderboardDTO>('/api/leaderboard'),
  completeDaily: () =>
    apiFetch<DailyCompleteResultDTO>('/api/daily/complete', {
      method: 'POST',
    }),
  generateSyncCode: () => apiFetch<{ syncCode: string }>('/api/profile/sync-code', { method: 'POST' }),
  linkSyncCode: (syncCode: string) =>
    apiFetch<ProfileDTO>('/api/profile/link', {
      method: 'POST',
      body: JSON.stringify({ syncCode }),
    }),
  nextPrompts: (params: {
    mode: PracticeMode;
    count?: number;
    focusPatternId?: string;
    focusOrigin?: string;
    excludeWordIds?: number[];
  }) =>
    apiFetch<{ prompts: PromptWordDTO[] }>('/api/session/next', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  getHint: (wordId: number, type: 'definition' | 'sentence') =>
    apiFetch<{ type: string; text: string | null }>(`/api/word/${wordId}/hint?type=${type}`),
  submitAttempt: (payload: {
    wordId: number;
    audioAssetId?: number;
    mode: PracticeMode;
    inputDevice: InputDevice;
    submittedText: string;
    gaveUp?: boolean;
    hintsUsed?: number;
    audioReplays?: number;
    audioDurationMs?: number | null;
    recallLatencyMs?: number | null;
    activeTypingMs?: number | null;
    backspaceCount?: number;
    keystrokeTimingsMs?: number[];
    isRetypeCorrection?: boolean;
  }) =>
    apiFetch<AttemptResultDTO>('/api/attempt', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  overrideTypo: (attemptId: number) =>
    apiFetch<OverrideTypoResultDTO>(`/api/attempt/${attemptId}/override-typo`, { method: 'POST' }),
  flagAudio: (audioId: number, reason = 'bad_pronunciation') =>
    apiFetch<{
      ok: boolean;
      nextClip: AudioAssetDTO | null;
      remainingCount: number;
      excludedAttempts: number;
      revertedRating: boolean;
      profile: ProfileDTO;
    }>(`/api/audio/${audioId}/flag`, { method: 'POST', body: JSON.stringify({ reason }) }),
  getStats: () => apiFetch<StatsOverviewDTO>('/api/stats'),
  getList: () =>
    apiFetch<{
      items: Array<{
        id: number;
        headword: string;
        surface_origin: string;
        ipa_us: string | null;
        rating: number;
        status: string;
        clip_count: number;
        audio_source: string | null;
      }>;
    }>('/api/lists'),
  addToList: (words: string[]) =>
    apiFetch<{ added: string[]; queuedSynth: string[]; missing: string[] }>('/api/lists', {
      method: 'POST',
      body: JSON.stringify({ words }),
    }),
  removeFromList: (wordId: number) => apiFetch<{ ok: boolean }>(`/api/lists/${wordId}`, { method: 'DELETE' }),
  getWordDetail: (wordId: number) => apiFetch<WordDetailDTO>(`/api/word/${wordId}/detail`),
  searchCorpus: (params: {
    q?: string;
    origin?: string;
    audio?: 'all' | 'human' | 'synth';
    sort?: 'rating_asc' | 'rating_desc' | 'zipf_desc' | 'alpha';
    limit?: number;
    offset?: number;
  } = {}) => {
    const p = new URLSearchParams();
    if (params.q) p.set('q', params.q);
    if (params.origin) p.set('origin', params.origin);
    if (params.audio && params.audio !== 'all') p.set('audio', params.audio);
    if (params.sort) p.set('sort', params.sort);
    if (params.limit !== undefined) p.set('limit', String(params.limit));
    if (params.offset !== undefined) p.set('offset', String(params.offset));
    return apiFetch<CorpusResponseDTO>(`/api/corpus?${p.toString()}`);
  },
};
