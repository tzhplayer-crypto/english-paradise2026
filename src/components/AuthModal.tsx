import React, { useState } from 'react';
import { X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { BRAND_NAME } from '../constants/branding';
import { BrandLogo } from './BrandLogo';
import { getAuthErrorMessage } from '../firebase';

export function AuthModal() {
  const { authModalOpen, setAuthModalOpen, signIn, signInWithEmail, registerWithEmail } = useApp();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!authModalOpen) return null;

  const handleGoogleSignIn = async () => {
    setBusy(true);
    setError('');
    try {
      await signIn();
    } catch (err) {
      setError(getAuthErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (mode === 'register' && displayName.trim().length < 2) {
      setError('Please enter your full name.');
      return;
    }
    if (!email.trim() || password.length < 6) {
      setError('Enter a valid email address and a password of at least 6 characters.');
      return;
    }

    setBusy(true);
    try {
      if (mode === 'register') {
        await registerWithEmail(displayName, email, password);
      } else {
        await signInWithEmail(email, password);
      }
    } catch (err) {
      setError(getAuthErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 dark:bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl max-w-md w-full p-6 sm:p-8 relative shadow-xl max-h-[90vh] overflow-y-auto text-[var(--theme-text-primary)]">
        <button
          type="button"
          onClick={() => setAuthModalOpen(false)}
          aria-label="Close sign in modal"
          className="absolute top-5 right-5 p-2 rounded-lg text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-3 pr-10">
          <BrandLogo className="w-10 h-10 rounded-xl object-contain shrink-0" width={40} height={40} />
          <div>
            <p className="text-xs font-semibold text-[var(--theme-accent)]">
              Student & Instructor Access
            </p>
            <span className="text-xs font-medium text-[var(--theme-text-secondary)]">
              {BRAND_NAME}
            </span>
          </div>
        </div>
        <h2 className="font-display text-2xl font-semibold text-[var(--theme-text-primary)] mb-2">
          {mode === 'login' ? `Sign in to ${BRAND_NAME}` : 'Create Student Account'}
        </h2>
        <p className="text-sm text-[var(--theme-text-secondary)] mb-5 leading-relaxed">
          Register or sign in to submit payment verification and unlock Lifetime Membership lessons.
          New student accounts start inactive until verified by an administrator.
        </p>

        <div className="grid grid-cols-2 gap-1 p-1 bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] rounded-xl mb-5">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError('');
            }}
            className={`min-h-[38px] text-xs font-semibold rounded-lg transition-colors ${
              mode === 'login'
                ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                : 'text-[var(--theme-text-secondary)]'
            }`}
          >
            Login
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError('');
            }}
            className={`min-h-[38px] text-xs font-semibold rounded-lg transition-colors ${
              mode === 'register'
                ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                : 'text-[var(--theme-text-secondary)]'
            }`}
          >
            Register
          </button>
        </div>

        {error && (
          <div className="mb-4 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-700 dark:text-rose-200">
            {error}
          </div>
        )}

        <form onSubmit={handleEmailSubmit} className="space-y-3 mb-4">
          {mode === 'register' && (
            <div>
              <label
                htmlFor="auth-name"
                className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1"
              >
                Full Name
              </label>
              <input
                id="auth-name"
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Your full name"
                className="w-full min-h-[42px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="auth-email"
              className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1"
            >
              Email Address
            </label>
            <input
              id="auth-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="student@example.com"
              className="w-full min-h-[42px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="auth-password"
              className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1"
            >
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 6 characters"
              className="w-full min-h-[42px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            style={{
              backgroundColor: 'var(--theme-button-bg)',
              color: 'var(--theme-button-text)',
            }}
            className="w-full min-h-[44px] py-2.5 px-4 disabled:opacity-60 text-sm font-semibold rounded-lg hover:opacity-90 transition-opacity"
          >
            {busy
              ? 'Please wait...'
              : mode === 'login'
                ? 'Sign In with Email'
                : 'Create Free Account (Inactive)'}
          </button>
        </form>

        <div className="relative my-4 flex items-center justify-center">
          <div className="border-t border-[var(--theme-border)] w-full" />
          <span className="bg-[var(--theme-card-bg)] px-3 text-[11px] text-[var(--theme-text-secondary)] uppercase font-semibold">
            or
          </span>
          <div className="border-t border-[var(--theme-border)] w-full" />
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={handleGoogleSignIn}
          className="w-full min-h-[44px] py-2.5 px-4 border border-[var(--theme-border)] bg-[var(--theme-card-bg)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-60 text-[var(--theme-text-primary)] text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-3"
        >
          <span>{busy ? 'Connecting...' : 'Continue with Google'}</span>
        </button>

        <p className="mt-5 text-xs text-[var(--theme-text-secondary)] text-center">
          Logging in alone does not unlock paid lessons. Submit your 10,000 MMK one-time transfer
          for administrator verification.
        </p>
      </div>
    </div>
  );
}
