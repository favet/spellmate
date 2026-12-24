import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Plus, Search, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { CorpusItemDTO, ProfileDTO } from '../../shared/types';

interface WordsViewProps {
  profile: ProfileDTO;
  onProfileChange: (p: ProfileDTO) => void;
  onPracticeList: () => void;
}

const ORIGINS = [
  'Latin',
  'Greek',
  'French',
  'Old English',
  'German',
  'Italian',
  'Spanish',
  'Arabic',
  'Japanese',
  'Other',
];

const PAGE_SIZE = 40;
type SortOption = 'rating_asc' | 'rating_desc' | 'zipf_desc' | 'alpha';

function Switch({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-4 py-2 text-left"
    >
      <div>
        <div className="text-xs text-[#d8dadf]">{label}</div>
        {hint && <div className="mt-0.5 text-[11px] text-[#6e7380]">{hint}</div>}
      </div>
      <span
        className={`relative h-4 w-8 shrink-0 rounded-full transition-colors ${
          checked ? 'bg-[#e2b714]' : 'bg-[#2c303a]'
        }`}
      >
        <span
          className={`absolute top-0.5 h-3 w-3 rounded-full bg-[#18191d] transition-transform ${
            checked ? 'translate-x-4' : 'translate-x-0.5'
          }`}
        />
      </span>
    </button>
  );
}

export function WordsView({ profile, onProfileChange, onPracticeList }: WordsViewProps) {
  const [inbox, setInbox] = useState<
    Array<{
      id: number;
      headword: string;
      surface_origin: string;
      ipa_us: string | null;
      rating: number;
      status: string;
      clip_count: number;
      audio_source: string | null;
    }>
  >([]);
  const [pasteText, setPasteText] = useState('');
  const [adding, setAdding] = useState(false);
  const [addResult, setAddResult] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [prefError, setPrefError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [originFilter, setOriginFilter] = useState('');
  const [audioFilter, setAudioFilter] = useState<'all' | 'human' | 'synth'>('all');
  const [sort, setSort] = useState<SortOption>('rating_asc');
  const [corpusLoading, setCorpusLoading] = useState(false);
  const [corpusError, setCorpusError] = useState<string | null>(null);
  const [corpus, setCorpus] = useState<CorpusItemDTO[]>([]);
  const [corpusTotal, setCorpusTotal] = useState(0);

  const [syncCode, setSyncCode] = useState<string | null>(null);
  const [linkInput, setLinkInput] = useState('');
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [syncErr, setSyncErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const debounceRef = useRef<number | null>(null);

  const loadInbox = useCallback(async () => {
    try {
      const res = await api.getList();
      setInbox(res.items);
      setListError(null);
    } catch (err: unknown) {
      setListError(err instanceof Error ? err.message : 'failed to load list');
    }
  }, []);

  const loadCorpus = useCallback(
    async (opts: {
      q: string;
      origin: string;
      audio: 'all' | 'human' | 'synth';
      sort: SortOption;
      offset?: number;
      append?: boolean;
    }) => {
      setCorpusLoading(true);
      setCorpusError(null);
      try {
        const res = await api.searchCorpus({
          q: opts.q,
          origin: opts.origin,
          audio: opts.audio,
          sort: opts.sort,
          limit: PAGE_SIZE,
          offset: opts.offset ?? 0,
        });
        setCorpusTotal(res.total);
        setCorpus((prev) => (opts.append ? [...prev, ...res.items] : res.items));
      } catch (err: unknown) {
        setCorpusError(err instanceof Error ? err.message : 'search failed');
        if (!opts.append) {
          setCorpus([]);
          setCorpusTotal(0);
        }
      } finally {
        setCorpusLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    loadInbox();
    loadCorpus({ q: '', origin: '', audio: 'all', sort: 'rating_asc' });
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [loadCorpus, loadInbox]);

  const inboxSet = useMemo(() => new Set(inbox.map((i) => i.headword.toLowerCase())), [inbox]);

  const handleSearchChange = (val: string) => {
    setQuery(val);
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      loadCorpus({ q: val, origin: originFilter, audio: audioFilter, sort });
    }, 180);
  };

  const handleAddWords = async (e: React.FormEvent) => {
    e.preventDefault();
    const words = pasteText
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (words.length === 0 || adding) return;
    setAdding(true);
    setAddError(null);
    setAddResult(null);
    try {
      const res = await api.addToList(words);
      const parts: string[] = [];
      if (res.added.length) parts.push(`${res.added.length} ready`);
      if (res.queuedSynth.length) parts.push(`${res.queuedSynth.length} queued`);
      if (res.missing.length) parts.push(`${res.missing.length} missing ipa`);
      setAddResult(parts.join(' · ') || 'none added');
      setPasteText('');
      await loadInbox();
    } catch (err: unknown) {
      setAddError(err instanceof Error ? err.message : 'failed to add words');
    } finally {
      setAdding(false);
    }
  };

  const handleQuickAdd = async (word: string) => {
    setListError(null);
    try {
      await api.addToList([word]);
      await loadInbox();
    } catch (err: unknown) {
      setListError(err instanceof Error ? err.message : `failed to add "${word}"`);
    }
  };

  const handleRemove = async (wordId: number) => {
    setListError(null);
    try {
      await api.removeFromList(wordId);
      await loadInbox();
    } catch (err: unknown) {
      setListError(err instanceof Error ? err.message : 'failed to remove word');
    }
  };

  const handleUpdatePref = async (patch: Parameters<typeof api.updatePrefs>[0]) => {
    setPrefError(null);
    try {
      const updated = await api.updatePrefs(patch);
      onProfileChange(updated);
    } catch (err: unknown) {
      setPrefError(err instanceof Error ? err.message : 'failed to save preference');
    }
  };

  const handleGenerateSync = async () => {
    setSyncErr(null);
    try {
      const res = await api.generateSyncCode();
      setSyncCode(res.syncCode);
      setSyncMsg('code generated (replaces previous)');
      const updated = await api.getProfile();
      onProfileChange(updated);
    } catch (err: unknown) {
      setSyncErr(err instanceof Error ? err.message : 'failed');
    }
  };

  const handleLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkInput.trim()) return;
    setSyncErr(null);
    setSyncMsg(null);
    try {
      const updated = await api.linkSyncCode(linkInput.trim());
      onProfileChange(updated);
      setLinkInput('');
      setSyncMsg('linked');
      loadInbox();
    } catch (err: unknown) {
      setSyncErr(err instanceof Error ? err.message : 'invalid code');
    }
  };

  const handleCopy = () => {
    if (!syncCode) return;
    navigator.clipboard?.writeText(syncCode).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  const hasMore = corpus.length < corpusTotal;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-10 px-5 py-8">
      {/* Personal Word List */}
      <section>
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <h2 className="text-xs text-[#d8dadf]">
            list <span className="tabular-nums text-[#464a55]">({inbox.length})</span>
          </h2>
          {inbox.some((i) => i.clip_count > 0) && (
            <button onClick={onPracticeList} className="text-xs text-[#e2b714] transition hover:text-white">
              drill list
            </button>
          )}
        </div>

        <form onSubmit={handleAddWords} className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="supersede, inoculate, acquiesce..."
            className="flex-1 rounded-[4px] border border-[#2c303a] bg-[#1e2026] px-3 py-2 text-xs text-[#d8dadf] placeholder-[#464a55] outline-none focus:border-[#e2b714]/70"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
          />
          <button
            type="submit"
            disabled={adding}
            className="rounded-[4px] border border-[#2c303a] bg-[#22252d] px-4 py-2 text-xs text-[#d8dadf] transition hover:border-[#e2b714]/60 hover:text-[#e2b714] disabled:opacity-50"
          >
            {adding ? 'adding...' : 'add'}
          </button>
        </form>
        {addResult && <p className="mt-2 text-[11px] text-[#68c29e]">{addResult}</p>}
        {(addError || listError) && (
          <p className="mt-2 text-[11px] text-[#d96b6b]">{addError || listError}</p>
        )}

        {inbox.length > 0 && (
          <div className="mt-4 divide-y divide-[#22252d] border-t border-b border-[#22252d]">
            {inbox.map((item) => (
              <div key={item.id} className="flex items-center justify-between py-2 text-xs">
                <div className="flex items-center gap-4">
                  <span className="text-[#d8dadf]">{item.headword}</span>
                  <span className="text-[11px] text-[#6e7380]">{item.surface_origin.toLowerCase()}</span>
                  <span
                    className={`text-[10px] ${
                      item.audio_source === 'kokoro_ipa'
                        ? 'text-[#78b7d9]'
                        : item.audio_source
                          ? 'text-[#68c29e]'
                          : 'text-[#d9a441]'
                    }`}
                  >
                    {item.audio_source === 'kokoro_ipa'
                      ? 'synth'
                      : item.audio_source
                        ? 'human'
                        : item.status === 'needs_ipa'
                          ? 'needs ipa'
                          : 'queued'}
                  </span>
                </div>
                <button
                  onClick={() => handleRemove(item.id)}
                  className="text-[#464a55] transition hover:text-[#d96b6b]"
                  aria-label={`Remove ${item.headword}`}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Corpus Explorer */}
      <section className="border-t border-[#252830] pt-8">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-4">
            <h2 className="text-xs text-[#d8dadf]">
              corpus <span className="tabular-nums text-[#464a55]">({corpusTotal.toLocaleString()})</span>
            </h2>
            <div className="flex items-center gap-3 text-[11px]">
              {(['all', 'human', 'synth'] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => {
                    setAudioFilter(f);
                    loadCorpus({ q: query, origin: originFilter, audio: f, sort });
                  }}
                  className={`transition ${
                    audioFilter === f ? 'text-[#e2b714]' : 'text-[#464a55] hover:text-[#9ba0ad]'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search size={12} className="absolute left-2.5 top-2.5 text-[#464a55]" />
              <input
                type="text"
                value={query}
                onChange={(e) => handleSearchChange(e.target.value)}
                placeholder="prefix..."
                className="w-36 rounded-[4px] border border-[#2c303a] bg-[#1e2026] py-1.5 pl-7 pr-2.5 text-xs text-[#d8dadf] placeholder-[#464a55] outline-none focus:border-[#e2b714]/70 sm:w-44"
              />
            </div>
            <select
              value={originFilter}
              onChange={(e) => {
                const next = e.target.value;
                setOriginFilter(next);
                loadCorpus({ q: query, origin: next, audio: audioFilter, sort });
              }}
              className="rounded-[4px] border border-[#2c303a] bg-[#1e2026] px-2.5 py-1.5 text-xs text-[#d8dadf] outline-none focus:border-[#e2b714]/70"
            >
              <option value="">all origins</option>
              {ORIGINS.map((o) => (
                <option key={o} value={o}>
                  {o.toLowerCase()}
                </option>
              ))}
            </select>
            <select
              value={sort}
              onChange={(e) => {
                const next = e.target.value as SortOption;
                setSort(next);
                loadCorpus({ q: query, origin: originFilter, audio: audioFilter, sort: next });
              }}
              aria-label="Sort corpus"
              className="rounded-[4px] border border-[#2c303a] bg-[#1e2026] px-2.5 py-1.5 text-xs text-[#d8dadf] outline-none focus:border-[#e2b714]/70"
            >
              <option value="rating_asc">rating ↑</option>
              <option value="rating_desc">rating ↓</option>
              <option value="zipf_desc">most common</option>
              <option value="alpha">a–z</option>
            </select>
          </div>
        </div>

        {corpusError && <p className="mb-3 text-[11px] text-[#d96b6b]">{corpusError}</p>}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#252830] text-[11px] text-[#464a55]">
                <th className="py-2 pr-3 font-normal">word</th>
                <th className="py-2 pr-3 font-normal">origin</th>
                <th className="hidden py-2 pr-3 font-normal sm:table-cell">ipa</th>
                <th className="py-2 pr-3 font-normal">zipf</th>
                <th className="py-2 pr-3 font-normal">rating</th>
                <th className="py-2 pr-3 font-normal">audio</th>
                <th className="py-2 text-right font-normal">list</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#202229]">
              {corpus.map((w) => {
                const inList = inboxSet.has(w.headword.toLowerCase());
                return (
                  <tr key={w.id} className="text-[#9ba0ad] transition hover:bg-[#1e2026]/60">
                    <td className="py-2 pr-3 text-[#d8dadf]">{w.headword}</td>
                    <td className="py-2 pr-3 text-[11px] text-[#6e7380]">
                      {w.surface_origin.toLowerCase()}
                    </td>
                    <td className="hidden py-2 pr-3 text-[11px] text-[#6e7380] sm:table-cell">
                      {w.ipa_us || '—'}
                    </td>
                    <td className="tabular-nums py-2 pr-3 text-[11px]">{w.wordfreq_zipf.toFixed(1)}</td>
                    <td className="tabular-nums py-2 pr-3 text-[11px] text-[#e2b714]">
                      {Math.round(w.rating)}
                    </td>
                    <td className="py-2 pr-3 text-[11px]">
                      <span
                        className={w.audio_source === 'kokoro_ipa' ? 'text-[#78b7d9]' : 'text-[#68c29e]'}
                      >
                        {w.audio_source === 'kokoro_ipa' ? 'synth' : w.audio_source ? 'human' : '—'}
                      </span>
                    </td>
                    <td className="py-2 text-right">
                      {inList ? (
                        <Check size={12} className="ml-auto text-[#68c29e]" />
                      ) : (
                        <button
                          onClick={() => handleQuickAdd(w.headword)}
                          title={`add ${w.headword}`}
                          className="ml-auto flex items-center text-[#464a55] transition hover:text-[#e2b714]"
                        >
                          <Plus size={13} />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!corpusLoading && corpus.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-[#464a55]">
                    no matching words
                  </td>
                </tr>
              )}
              {corpusLoading && corpus.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-[#464a55]">
                    searching...
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {hasMore && (
          <div className="mt-4 flex justify-center">
            <button
              type="button"
              disabled={corpusLoading}
              onClick={() =>
                loadCorpus({
                  q: query,
                  origin: originFilter,
                  audio: audioFilter,
                  sort,
                  offset: corpus.length,
                  append: true,
                })
              }
              className="rounded-[4px] border border-[#2c303a] bg-[#22252d] px-4 py-1.5 text-xs text-[#9ba0ad] transition hover:border-[#e2b714]/60 hover:text-[#e2b714] disabled:opacity-50"
            >
              {corpusLoading
                ? 'loading...'
                : `load more (${corpus.length}/${corpusTotal.toLocaleString()})`}
            </button>
          </div>
        )}
      </section>

      {/* Preferences & Sync */}
      <section className="grid gap-10 border-t border-[#252830] pt-8 md:grid-cols-2">
        <div>
          <h2 className="mb-3 text-xs text-[#d8dadf]">preferences</h2>
          <div className="divide-y divide-[#22252d]">
            <Switch
              checked={profile.prefs.showContext !== false}
              onChange={(checked) => handleUpdatePref({ showContext: checked })}
              label="show context clues"
              hint="masked sentence or definition while spelling (no penalty)"
            />
            <Switch
              checked={profile.prefs.includeSynth}
              onChange={(checked) => handleUpdatePref({ includeSynth: checked })}
              label="include studio voice"
              hint="primary Kokoro-82M voice locked to Misaki / dictionary IPA (turn off for human-only)"
            />
          </div>
          {prefError && <p className="mt-2 text-[11px] text-[#d96b6b]">{prefError}</p>}
        </div>

        <div>
          <h2 className="mb-3 text-xs text-[#d8dadf]">sync</h2>
          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={handleGenerateSync}
              className="rounded-[4px] border border-[#2c303a] bg-[#22252d] px-3 py-1.5 text-xs text-[#d8dadf] transition hover:border-[#e2b714]/60 hover:text-[#e2b714]"
            >
              {profile.hasSyncCode ? 'new code' : 'generate code'}
            </button>
            {syncCode && (
              <button
                onClick={handleCopy}
                className="flex items-center gap-1.5 text-xs text-[#e2b714]"
              >
                {syncCode} {copied ? <Check size={12} /> : <Copy size={12} />}
              </button>
            )}
          </div>
          <form onSubmit={handleLink} className="mt-3 flex gap-2">
            <input
              type="text"
              value={linkInput}
              onChange={(e) => setLinkInput(e.target.value)}
              placeholder="enter code to link device"
              className="flex-1 rounded-[4px] border border-[#2c303a] bg-[#1e2026] px-3 py-1.5 text-xs text-[#d8dadf] placeholder-[#464a55] outline-none focus:border-[#e2b714]/70"
            />
            <button
              type="submit"
              className="rounded-[4px] border border-[#2c303a] bg-[#22252d] px-3 py-1.5 text-xs text-[#e2b714] transition hover:border-[#e2b714]/60"
            >
              link
            </button>
          </form>
          {syncMsg && <p className="mt-2 text-[11px] text-[#68c29e]">{syncMsg}</p>}
          {syncErr && <p className="mt-2 text-[11px] text-[#d96b6b]">{syncErr}</p>}
        </div>
      </section>
    </div>
  );
}
