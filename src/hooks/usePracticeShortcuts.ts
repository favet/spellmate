import { useEffect } from 'react';
import type { AttemptResultDTO, PracticeMode } from '../../shared/types';

interface UsePracticeShortcutsParams {
  started: boolean;
  summaryOpen: boolean;
  emptyCorpus: boolean;
  flagMenuOpen: boolean;
  result: AttemptResultDTO | null;
  retypeMode: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onModeChange: (mode: PracticeMode) => void;
  onStart: (overrideMode?: PracticeMode) => void;
  onAdvanceNext: () => void;
  onReplay: (overrideRate?: number) => void;
  onHint: (type: 'definition' | 'sentence') => void;
  onFlagAudio: () => void;
  onCloseFlagMenu: () => void;
  onSubmit: (gaveUp?: boolean) => void;
  onRecordKeystroke: (key: string) => void;
}

export function usePracticeShortcuts({
  started,
  summaryOpen,
  emptyCorpus,
  flagMenuOpen,
  result,
  retypeMode,
  inputRef,
  onModeChange,
  onStart,
  onAdvanceNext,
  onReplay,
  onHint,
  onFlagAudio,
  onCloseFlagMenu,
  onSubmit,
  onRecordKeystroke,
}: UsePracticeShortcutsParams) {
  useEffect(() => {
    if (started && !summaryOpen && !emptyCorpus) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (document.querySelector('[role="dialog"]')) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if (target && target.closest('header, footer')) return;
      if ((summaryOpen || emptyCorpus) && target && target.tagName === 'BUTTON') return;
      e.preventDefault();
      if (!started) {
        onStart();
      } else if (summaryOpen) {
        onStart('adaptive');
        onModeChange('adaptive');
      } else if (emptyCorpus) {
        onModeChange('adaptive');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [emptyCorpus, onModeChange, onStart, started, summaryOpen]);

  useEffect(() => {
    if (!started || summaryOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const targetEl = e.target as HTMLElement | null;
      const isOtherField =
        targetEl &&
        targetEl !== inputRef.current &&
        (targetEl.tagName === 'INPUT' ||
          targetEl.tagName === 'TEXTAREA' ||
          targetEl.tagName === 'SELECT');
      if (isOtherField) return;
      if (document.querySelector('[role="dialog"]')) return;

      if (e.key === 'Tab') {
        e.preventDefault();
        if (e.shiftKey) onHint('definition');
        else onReplay();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        onHint('sentence');
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        onReplay(0.8);
      } else if (e.key === 'F2') {
        e.preventDefault();
        onFlagAudio();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (flagMenuOpen) onCloseFlagMenu();
        else if (!result) onSubmit(true);
      } else if (e.key === 'Enter' && result && !retypeMode) {
        e.preventDefault();
        onAdvanceNext();
      } else if (
        document.activeElement !== inputRef.current &&
        (e.key.length === 1 || e.key === 'Backspace')
      ) {
        const el = inputRef.current;
        if (!el || el.disabled) return;
        e.preventDefault();
        el.focus();
        onRecordKeystroke(e.key);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    flagMenuOpen,
    inputRef,
    onAdvanceNext,
    onCloseFlagMenu,
    onFlagAudio,
    onHint,
    onRecordKeystroke,
    onReplay,
    onSubmit,
    result,
    retypeMode,
    started,
    summaryOpen,
  ]);
}
