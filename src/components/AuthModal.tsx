import { useState } from 'react';
import { X } from 'lucide-react';
import { api } from '../api';
import { Modal } from './Modal';
import type { ProfileDTO } from '../../shared/types';

interface AuthModalProps {
  profile: ProfileDTO;
  onProfileChange: (p: ProfileDTO) => void;
  onClose: () => void;
}

export function AuthModal({ profile, onProfileChange, onClose }: AuthModalProps) {
  const [tab, setTab] = useState<'claim' | 'login'>(profile.handle ? 'login' : 'claim');
  const [handle, setHandle] = useState(profile.handle ?? '');
  const [currentPassphrase, setCurrentPassphrase] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const next =
        tab === 'claim'
          ? await api.registerHandle(
              handle,
              passphrase,
              profile.hasPassword ? currentPassphrase : undefined,
            )
          : await api.loginHandle(handle, passphrase);
      onProfileChange(next);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'failed');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setBusy(true);
    setError(null);
    try {
      const fresh = await api.logout();
      onProfileChange(fresh);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'sign out failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal label="Account" onClose={onClose} maxWidthClass="max-w-sm">
      <div className="mb-4 flex items-center justify-between">
        <span className="text-[#d8dadf]">{profile.handle ? `@${profile.handle}` : 'account'}</span>
        <button
          onClick={onClose}
          className="text-[#6e7380] transition hover:text-[#d8dadf]"
          aria-label="Close"
        >
          <X size={15} />
        </button>
      </div>

      {profile.handle && (
        <div className="mb-4 space-y-3 border-b border-[#2c303a] pb-4">
          <label className="flex cursor-pointer items-center justify-between">
            <span className="text-[#d8dadf]">show on leaderboard</span>
            <input
              type="checkbox"
              checked={profile.showOnLeaderboard}
              onChange={async (e) => {
                try {
                  const next = await api.updatePrefs({ showOnLeaderboard: e.target.checked });
                  onProfileChange(next);
                } catch (err: unknown) {
                  setError(err instanceof Error ? err.message : 'failed to update preference');
                }
              }}
              className="h-3.5 w-3.5 accent-[#e2b714]"
            />
          </label>
          <div className="flex items-center justify-between text-[11px] text-[#6e7380]">
            <span>rating {profile.rating} ±{profile.rd}</span>
            <button
              onClick={handleLogout}
              disabled={busy}
              className="text-[#d96b6b] hover:underline"
            >
              sign out
            </button>
          </div>
        </div>
      )}

      <div className="mb-4 flex gap-5 border-b border-[#2c303a] pb-2 text-xs">
        <button
          type="button"
          onClick={() => {
            setTab('claim');
            setError(null);
          }}
          className={tab === 'claim' ? 'text-[#e2b714]' : 'text-[#6e7380] hover:text-[#d8dadf]'}
        >
          {profile.handle ? 'update handle' : 'claim handle'}
        </button>
        <button
          type="button"
          onClick={() => {
            setTab('login');
            setError(null);
          }}
          className={tab === 'login' ? 'text-[#e2b714]' : 'text-[#6e7380] hover:text-[#d8dadf]'}
        >
          sign in
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3">
        {tab === 'claim' && !profile.handle && (
          <p className="font-sans text-[11px] leading-relaxed text-[#6e7380]">
            Keeps all of your current stats and puts you on the friends leaderboard. No email required.
          </p>
        )}
        <input
          type="text"
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          placeholder="handle (letters, numbers, _ -)"
          autoFocus
          autoComplete="username"
          spellCheck={false}
          className="w-full rounded border border-[#2c303a] bg-[#18191d] px-3 py-2 text-xs text-[#d8dadf] outline-none focus:border-[#e2b714]"
        />
        {tab === 'claim' && profile.hasPassword && (
          <input
            type="password"
            value={currentPassphrase}
            onChange={(e) => setCurrentPassphrase(e.target.value)}
            placeholder="current passphrase"
            autoComplete="current-password"
            className="w-full rounded border border-[#2c303a] bg-[#18191d] px-3 py-2 text-xs text-[#d8dadf] outline-none focus:border-[#e2b714]"
          />
        )}
        <input
          type="password"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          placeholder={tab === 'claim' ? 'new passphrase (min 6 chars)' : 'passphrase'}
          autoComplete={tab === 'claim' ? 'new-password' : 'current-password'}
          className="w-full rounded border border-[#2c303a] bg-[#18191d] px-3 py-2 text-xs text-[#d8dadf] outline-none focus:border-[#e2b714]"
        />
        {error && <p className="text-[11px] text-[#d96b6b]">{error}</p>}
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded bg-[#e2b714] py-2 font-semibold text-[#18191d] transition hover:bg-[#f0c729] disabled:opacity-50"
        >
          {tab === 'claim' ? (profile.handle ? 'save' : 'claim & keep stats') : 'sign in'}
        </button>
      </form>
    </Modal>
  );
}
