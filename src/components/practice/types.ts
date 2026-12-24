import type { AudioSource, DiffSegment } from '../../../shared/types';

export interface SessionLogItem {
  wordId: number;
  audioId: number;
  audioUrl: string;
  audioSource: AudioSource;
  headword: string;
  submittedText?: string;
  diff?: DiffSegment[];
  isCorrect: boolean;
  flagged: boolean;
  dailyBand?: 1 | 2 | 3 | 4 | 5;
  dailyBandLabel?: string;
  dailyPoints?: number;
  matchedCommonTypo?: boolean;
}

export function formatDurationSec(ms: number): string {
  const s = ms / 1000;
  return s >= 60 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${s.toFixed(1)}s`;
}
