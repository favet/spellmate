import { X } from 'lucide-react';
import type { PracticeMode } from '../../../shared/types';

interface ModeBarProps {
  mode: PracticeMode;
  focusPatternId?: string;
  focusOrigin?: string;
  onModeChange: (mode: PracticeMode, opts?: { focusPatternId?: string; focusOrigin?: string }) => void;
}

export function ModeBar({ mode, focusPatternId, focusOrigin, onModeChange }: ModeBarProps) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-5 text-xs">
      {(
        [
          { id: 'adaptive', label: 'adaptive' },
          { id: 'daily', label: 'daily' },
          { id: 'placement', label: 'placement' },
          { id: 'blitz', label: 'blitz' },
        ] as const
      ).map((m) => (
        <button
          key={m.id}
          onClick={() => onModeChange(m.id)}
          className={`transition ${
            mode === m.id ? 'text-[#e2b714]' : 'text-[#6e7380] hover:text-[#d8dadf]'
          }`}
        >
          {m.label}
        </button>
      ))}
      {(mode === 'crucible' || mode === 'list') && (
        <span className="flex items-center gap-1.5 text-[#e2b714]">
          <span>{mode === 'list' ? 'list' : focusPatternId || focusOrigin}</span>
          <button
            onClick={() => onModeChange('adaptive')}
            title="exit focus"
            aria-label="Exit focus mode"
            className="text-[#6e7380] transition hover:text-[#d8dadf]"
          >
            <X size={12} />
          </button>
        </span>
      )}
    </div>
  );
}
