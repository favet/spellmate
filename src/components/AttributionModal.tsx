import { X } from 'lucide-react';
import { Modal } from './Modal';

export function AttributionModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal label="Licenses and attribution" onClose={onClose} maxWidthClass="max-w-md">
      <div className="leading-relaxed">
        <div className="mb-4 flex items-center justify-between">
          <span className="text-[#d8dadf]">licenses &amp; attribution</span>
          <button
            onClick={onClose}
            className="text-[#6e7380] transition hover:text-[#d8dadf]"
            aria-label="Close"
          >
            <X size={15} />
          </button>
        </div>

        <div className="space-y-3 font-sans">
          <p>
            <span className="text-[#d8dadf]">Lexicon &amp; IPA:</span> English Wiktionary via{' '}
            <a
              href="https://kaikki.org"
              target="_blank"
              rel="noreferrer"
              className="text-[#78b7d9] underline underline-offset-2"
            >
              Kaikki.org
            </a>{' '}
            (CC BY-SA 4.0).
          </p>
          <p>
            <span className="text-[#d8dadf]">Common Misspellings:</span>{' '}
            <a
              href="https://en.wikipedia.org/wiki/Wikipedia:Lists_of_common_misspellings"
              target="_blank"
              rel="noreferrer"
              className="text-[#78b7d9] underline underline-offset-2"
            >
              Wikipedia: Lists of common misspellings
            </a>{' '}
            (CC BY-SA 4.0).
          </p>
          <p>
            <span className="text-[#d8dadf]">Human Audio (Backup):</span>{' '}
            <a
              href="https://commons.wikimedia.org"
              target="_blank"
              rel="noreferrer"
              className="text-[#78b7d9] underline underline-offset-2"
            >
              Wikimedia Commons
            </a>{' '}
            standard <span className="font-mono text-[10px]">En-us-</span> recordings (CC BY-SA / CC0 / public
            domain). Clip attribution is shown on reveal.
          </p>
          <p>
            <span className="text-[#d8dadf]">Primary Studio Audio:</span> Kokoro-82M (Apache 2.0) locked to
            verified dictionary IPA / Misaki lexicon for consistent <span className="font-mono text-[10px]">en-US</span>{' '}
            pronunciation. Toggleable in words settings.
          </p>
          <p>
            <span className="text-[#d8dadf]">Frequency &amp; Scheduling:</span> wordfreq (CC BY-SA 4.0 /
            Apache 2.0) and ts-fsrs (MIT) with Glicko-2 rating.
          </p>
        </div>
      </div>
    </Modal>
  );
}
