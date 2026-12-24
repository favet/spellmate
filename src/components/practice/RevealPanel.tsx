import type { AttemptResultDTO, PracticeMode } from '../../../shared/types';

interface RevealPanelProps {
  result: AttemptResultDTO;
  mode: PracticeMode;
  overrideUsed: boolean;
  overrideNote: string | null;
  onOverrideTypo: () => void;
}

export function RevealPanel({
  result,
  mode,
  overrideUsed,
  overrideNote,
  onOverrideTypo,
}: RevealPanelProps) {
  if (result.isCorrect) {
    return (
      <>
        <div className="animate-in mt-2.5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[11px]">
          <span className="tabular-nums font-medium text-[#68c29e]">
            {result.ratingUpdated === false
              ? 'review'
              : (() => {
                  const d = Math.round(result.eloDelta);
                  return d >= 0 ? `+${d}` : `${d}`;
                })()}
          </span>
          {result.keystrokePauseAlert !== null && (
            <span className="text-[#8e93a0]">
              · paused at{' '}
              <span className="font-mono text-[#d9a441]">
                ‘{result.reveal.headword[result.keystrokePauseAlert] ?? ''}’
              </span>
            </span>
          )}
          {result.nextDueDays !== null && (
            <span className="text-[#4e5360]">
              · {result.nextDueDays === 0 ? 'review today' : `in ${result.nextDueDays}d`}
            </span>
          )}
          {result.reveal.wordTier !== undefined && (
            <span className="font-mono text-[10px] text-[#4e5360]">· T{result.reveal.wordTier}</span>
          )}
          {result.ukVariantNote && (
            <div className="mt-1 w-full text-center text-[11px] text-[#78b7d9]">
              {result.ukVariantNote}
            </div>
          )}
        </div>

        <div className="animate-in mt-5 w-full max-w-md space-y-2 text-center">
          {result.reveal.definition && (
            <p className="font-sans text-[13px] leading-relaxed text-[#b4b8c2]">
              {result.reveal.pos && (
                <span className="mr-1.5 font-mono text-[10px] tracking-wide text-[#585d6b]">
                  {result.reveal.pos}
                </span>
              )}
              {result.reveal.definition}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[11px] text-[#6e7380]">
            {result.reveal.ipaUs && (
              <span className="font-ipa tracking-[0.01em] text-[#7d8290]">
                {result.reveal.ipaUs}
              </span>
            )}
            {result.reveal.surfaceOrigin !== 'Other' && (
              <>
                {result.reveal.ipaUs && <span className="text-[#343843]">·</span>}
                <span className="font-mono text-[10px] text-[#8e93a0]">
                  {result.reveal.surfaceOrigin.toLowerCase()}
                </span>
              </>
            )}
            {result.reveal.rootChain.length > 1 && (
              <span className="font-mono text-[10px] text-[#4e5360]">
                ({result.reveal.rootChain.join(' ← ')})
              </span>
            )}
          </div>

          {result.reveal.patterns.length > 0 && (
            <div className="flex flex-wrap items-center justify-center gap-1.5 pt-0.5">
              {result.reveal.patterns.map((p) => (
                <span
                  key={p.patternId}
                  title={p.ruleTip}
                  className="cursor-help rounded-[3px] border border-[#2a2e38] bg-[#1d1f25] px-1.5 py-0.5 font-mono text-[10px] text-[#8e93a0]"
                >
                  {p.name.toLowerCase()}
                </span>
              ))}
            </div>
          )}

          {result.reveal.audioSource !== 'kokoro_ipa' && result.reveal.audioAttribution && (
            <p className="truncate pt-0.5 text-[10px] text-[#464a55]">
              {result.reveal.audioAttribution}
            </p>
          )}
        </div>
      </>
    );
  }

  const failed = result.reveal.patterns.find(
    (p) => result.spanResults.find((s) => s.patternId === p.patternId)?.matched === false,
  );

  return (
    <div className="animate-in mt-5 w-full max-w-md space-y-3 text-center">
      {/* Clean, unbroken correct spelling — never mash strikethroughs between letters */}
      <div className="flex flex-col items-center gap-1">
        <div className="text-2xl font-medium tracking-wide text-[#68c29e] sm:text-3xl">
          {result.reveal.headword}
        </div>
        {result.diff.some((d) => d.type !== 'equal') && (
          <div className="flex flex-wrap items-center justify-center gap-x-1 font-mono text-[11px] text-[#6e7380]">
            <span>missed:</span>
            {result.diff
              .filter((d) => d.type !== 'equal')
              .slice(0, 6)
              .map((seg, i) => (
                <span
                  key={i}
                  className={
                    seg.type === 'delete'
                      ? 'rounded-[2px] bg-[#68c29e]/15 px-1 text-[#68c29e]'
                      : seg.type === 'transpose'
                        ? 'rounded-[2px] bg-[#d9a441]/15 px-1 text-[#d9a441]'
                        : 'rounded-[2px] bg-[#d96b6b]/15 px-1 text-[#d96b6b] line-through'
                  }
                >
                  {seg.text}
                </span>
              ))}
          </div>
        )}
      </div>

      <div className="tabular-nums flex flex-wrap items-center justify-center gap-x-2 text-[11px] text-[#6e7380]">
        {result.reveal.ipaUs && (
          <span className="font-ipa text-[#7d8290]">{result.reveal.ipaUs}</span>
        )}
        {result.reveal.surfaceOrigin !== 'Other' && (
          <>
            {result.reveal.ipaUs && <span className="text-[#343843]">·</span>}
            <span className="font-mono text-[10px] text-[#8e93a0]">
              {result.reveal.surfaceOrigin.toLowerCase()}
            </span>
          </>
        )}
        <span className="text-[#343843]">·</span>
        <span className="font-medium text-[#d96b6b]">
          {result.ratingUpdated === false ? 'review' : Math.round(result.eloDelta)}
        </span>
        {result.reveal.wordTier !== undefined && (
          <>
            <span className="text-[#343843]">·</span>
            <span className="font-mono text-[10px] text-[#585d6b]">T{result.reveal.wordTier}</span>
          </>
        )}
      </div>

      {result.matchedCommonTypo && (
        <p className="font-mono text-[10px] text-[#d9a441]">classic misspelling</p>
      )}

      {result.ukVariantNote && (
        <p className="text-xs text-[#78b7d9]">{result.ukVariantNote}</p>
      )}

      {result.isSoftTypo && !overrideUsed && mode !== 'daily' && (
        <div className="flex items-center justify-center gap-2 text-[11px] text-[#d9a441]">
          <span>typing slip?</span>
          <button
            type="button"
            onClick={onOverrideTypo}
            className="underline underline-offset-2 hover:text-white"
          >
            undo &amp; exclude
          </button>
        </div>
      )}
      {overrideUsed && overrideNote && (
        <p className="text-[11px] text-[#68c29e]">{overrideNote}</p>
      )}

      {result.reveal.definition && (
        <p className="font-sans text-[13px] leading-relaxed text-[#b4b8c2]">
          {result.reveal.pos && (
            <span className="mr-1.5 font-mono text-[10px] tracking-wide text-[#585d6b]">
              {result.reveal.pos}
            </span>
          )}
          {result.reveal.definition}
        </p>
      )}

      {failed && (
        <p className="font-sans text-[11px] leading-relaxed text-[#8e93a0]">
          <span className="mr-1.5 rounded-[3px] border border-[#d96b6b]/35 bg-[#d96b6b]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#e08b8b]">
            {failed.name.toLowerCase()}
          </span>
          {failed.ruleTip}
        </p>
      )}

      {result.reveal.audioSource !== 'kokoro_ipa' && result.reveal.audioAttribution && (
        <p className="truncate text-[10px] text-[#464a55]">
          {result.reveal.audioAttribution}
        </p>
      )}
    </div>
  );
}
