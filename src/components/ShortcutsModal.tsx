import { X } from 'lucide-react';
import { Modal } from './Modal';

const SHORTCUTS: Array<{ keys: string; label: string }> = [
  { keys: 'tab', label: 'replay audio' },
  { keys: '↓', label: 'slow replay (0.8×)' },
  { keys: 'shift+tab', label: 'definition hint' },
  { keys: '↑', label: 'cloze hint' },
  { keys: 'enter', label: 'submit / next' },
  { keys: 'esc', label: 'reveal answer' },
  { keys: 'f2', label: 'flag bad audio' },
  { keys: 'f1', label: 'shortcuts' },
];

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal label="Keyboard shortcuts" onClose={onClose} maxWidthClass="max-w-sm" closeKeys={['Escape', 'F1']}>
      <div className="mb-4 flex items-center justify-between text-xs">
        <span className="text-[#d8dadf]">shortcuts</span>
        <button
          onClick={onClose}
          className="text-[#6e7380] transition hover:text-[#d8dadf]"
          aria-label="Close"
        >
          <X size={15} />
        </button>
      </div>

      <div className="space-y-2 text-xs">
        {SHORTCUTS.map((s) => (
          <div key={s.label} className="flex items-center justify-between gap-4">
            <span className="text-[#9ba0ad]">{s.label}</span>
            <kbd>{s.keys}</kbd>
          </div>
        ))}
      </div>
    </Modal>
  );
}
