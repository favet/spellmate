export type AudioSource = 'wiktionary' | 'kokoro_ipa' | 'manual';
export type InputDevice = 'keyboard' | 'touch';
export type PracticeMode = 'adaptive' | 'daily' | 'crucible' | 'list';

export type ErrorType =
  | 'none'
  | 'uk_variant'
  | 'missed_double'
  | 'extra_double'
  | 'vowel_swap'
  | 'suffix_confusion'
  | 'silent_omission'
  | 'orthographic_transposition'
  | 'soft_typo'
  | 'omission'
  | 'insertion'
  | 'substitution'
  | 'give_up';

export type OriginFamily =
  | 'Latin'
  | 'Greek'
  | 'French'
  | 'Old English'
  | 'German'
  | 'Italian'
  | 'Spanish'
  | 'Japanese'
  | 'Arabic'
  | 'Other';

export interface DiffSegment {
  type: 'equal' | 'insert' | 'delete' | 'transpose';
  text: string;
}

export interface WordPatternMatch {
  patternId: string;
  name: string;
  category: PatternCategory;
  ruleTip: string;
  spanStart: number;
  spanEnd: number;
}

export type PatternCategory = 'vowel' | 'consonant' | 'suffix' | 'silent' | 'phoneme' | 'doubling';

export interface SpanResult {
  patternId: string;
  matched: boolean;
}

export interface AudioAssetDTO {
  id: number;
  source: AudioSource;
  license: string;
  attribution: string;
  speakerId: string | null;
  url: string;
  durationMs: number | null;
}

export interface PromptWordDTO {
  wordId: number;
  // NEVER reveal headword, origin, ipa, or pattern tags before submission!
  length: number;
  hasSpacesOrHyphen: boolean;
  isHomophone: boolean;
  homophoneClue: string | null;
  pos: string | null;
  contextSentence: string | null;
  contextDefinition: string | null;
  audio: AudioAssetDTO;
  candidateCount: number;
  mode: PracticeMode;
  dailyStep?: number;
  dailyTotal?: number;
  dailyDate?: string;
  dailyNumber?: number;
  dailyBand?: 1 | 2 | 3 | 4 | 5;
  dailyBandLabel?: string;
  dailyPoints?: number;
  selectionReason?: string;
  hintAvailable: {
    definition: boolean;
    sentence: boolean;
  };
}

export interface RevealDTO {
  wordId: number;
  headword: string;
  pos: string | null;
  definition: string | null;
  exampleSentence: string | null;
  ipaUs: string | null;
  surfaceOrigin: OriginFamily;
  rootChain: string[];
  patterns: WordPatternMatch[];
  acceptedVariants: string[];
  wordfreqZipf: number;
  wordRating: number;
  wordTier?: number;
  audioSource: AudioSource;
  audioAttribution: string;
}

export interface AttemptResultDTO {
  attemptId: number;
  isCorrect: boolean;
  isUkVariant: boolean;
  ukVariantNote: string | null;
  isSoftTypo: boolean;
  matchedCommonTypo?: boolean;
  ratingUpdated?: boolean;
  errorType: ErrorType;
  diff: DiffSegment[];
  spanResults: SpanResult[];
  requiresRetype: boolean;
  fsrsRating: number;
  eloDelta: number;
  newUserRating: number;
  newUserRd: number;
  nextDueDays: number | null;
  reveal: RevealDTO;
  keystrokePauseAlert: number | null;
}

export interface ProfilePrefs {
  includeSynth: boolean;
  showContext: boolean;
}

export interface ProfileDTO {
  id: string;
  handle: string | null;
  rating: number;
  rd: number;
  workingTier?: number;
  hasSyncCode: boolean;
  hasPassword: boolean;
  showOnLeaderboard: boolean;
  bestStreak: number;
  prefs: ProfilePrefs;
  totalAttempts: number;
  masteredCount: number;
}

export interface LeaderboardEntryDTO {
  rank: number;
  handle: string;
  isMe: boolean;
  rating: number;
  rd: number;
  accuracy: number;
  totalAttempts: number;
  attempts7d: number;
  bestStreak: number;
  avgActiveCps: number | null;
}

export interface DailyLeaderboardEntryDTO {
  rank: number;
  handle: string;
  isMe: boolean;
  score: number;
  maxScore: number;
  correct: number;
  total: number;
  elapsedMs: number;
  ratingAfter: number;
}

export interface MyDailySummaryDTO {
  dailyDate: string;
  dailyNumber: number;
  score: number;
  maxScore: number;
  correct: number;
  total: number;
  elapsedMs: number;
  results: Array<boolean | null>;
  rank: number | null;
}

export interface LeaderboardDTO {
  dailyDate: string;
  dailyNumber: number;
  overall: LeaderboardEntryDTO[];
  daily: DailyLeaderboardEntryDTO[];
  myDailyCompleted: boolean;
  myDaily: MyDailySummaryDTO | null;
}

export interface PatternStatDTO {
  patternId: string;
  name: string;
  category: PatternCategory;
  ruleTip: string;
  attempts: number;
  errors: number;
  smoothedErrorRate: number;
  avgActiveMsPerChar: number | null;
  masteryScore: number; // 0..100
}

export interface OriginStatDTO {
  origin: OriginFamily;
  attempts: number;
  errors: number;
  accuracy: number;
  smoothedErrorRate: number;
  avgActiveMsPerChar: number | null;
}

export interface ErrorStatDTO {
  errorType: ErrorType;
  count: number;
}

export interface TrendPointDTO {
  date: string;
  attempts: number;
  accuracy: number;
  avgActiveCps: number | null;
  rating: number;
}

export interface OverrideTypoResultDTO {
  ok: boolean;
  revertedRating: boolean;
  profile: ProfileDTO;
}

export interface DailyCompleteResultDTO {
  ok: boolean;
  dailyDate: string;
  dailyNumber: number;
  score: number;
  maxScore: number;
  correct: number;
  total: number;
  elapsedMs: number;
  results: Array<boolean | null>;
  rank: number | null;
  alreadyRecorded: boolean;
}

export interface CorpusItemDTO {
  id: number;
  headword: string;
  pos: string | null;
  surface_origin: string;
  ipa_us: string | null;
  wordfreq_zipf: number;
  rating: number;
  rating_attempts: number;
  audio_source: string | null;
}

export interface CorpusResponseDTO {
  items: CorpusItemDTO[];
  total: number;
  offset: number;
  limit: number;
}

export interface WordDetailDTO {
  wordId: number;
  headword: string;
  pos: string | null;
  definition: string | null;
  exampleSentence: string | null;
  ipaUs: string | null;
  surfaceOrigin: OriginFamily;
  rootChain: string[];
  patterns: WordPatternMatch[];
  wordRating: number;
}

export interface FragileWordDTO {
  wordId: number;
  headword: string;
  surfaceOrigin: OriginFamily;
  attempts: number;
  errors: number;
  backspacesAvg: number;
  medianLatencyMs: number | null;
  wordRating: number;
  charPausesMs: number[];
}

export interface StatsOverviewDTO {
  profile: ProfileDTO;
  corpusTotal: number;
  corpusHumanCount: number;
  corpusSynthCount: number;
  keyboardBaselineMsPerChar: number | null;
  touchBaselineMsPerChar: number | null;
  overallAccuracy: number;
  recent7dAccuracy: number;
  streakDays: number;
  patterns: PatternStatDTO[];
  origins: OriginStatDTO[];
  errors: ErrorStatDTO[];
  trends: TrendPointDTO[];
  fragileWords: FragileWordDTO[];
}
