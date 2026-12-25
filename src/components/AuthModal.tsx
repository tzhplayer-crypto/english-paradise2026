import React, { useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { BRAND_NAME } from '../constants/branding';
import { BrandLogo } from './BrandLogo';
import {
  getAuthErrorMessage,
  isRecoverableWithRedirectError,
  type GoogleSignInMode,
} from '../firebase';

export function AuthModal() {
  const {
    authModalOpen,
    setAuthModalOpen,
    redirectAuthError,
    clearRedirectAuthError,
    signIn,
    signInWithEmail,
    registerWithEmail,
  } = useApp();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState('');
  const [error, setError] = useState('');
  const [showRedirectFallback, setShowRedirectFallback] = useState(false);
  const inFlightRef = useRef(false);

  if (!authModalOpen) return null;

  const displayedError = error || redirectAuthError || '';

  const resetErrors = () => {
    setError('');
    setShowRedirectFallback(false);
    if (redirectAuthError) clearRedirectAuthError();
  };

  const handleClose = () => {
    if (inFlightRef.current) return;
    resetErrors();
    setAuthModalOpen(false);
  };

  const handleGoogleSignIn = async (requestedMode?: GoogleSignInMode) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    setBusyLabel(
      requestedMode === 'redirect' ? 'Redirecting to Google...' : 'Opening Google Sign-In...'
    );
    resetErrors();
    try {
      await signIn(requestedMode);
    } catch (err) {
      setError(getAuthErrorMessage(err));
      setShowRedirectFallback(requestedMode !== 'redirect' && isRecoverableWithRedirectError(err));
    } finally {
      inFlightRef.current = false;
      setBusy(false);
      setBusyLabel('');
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlightRef.current) return;
    resetErrors();
    if (mode === 'register' && displayName.trim().length < 2) {
      setError('Please enter your full name.');
      return;
    }
    if (!email.trim() || password.length < 6) {
      setError('Enter a valid email address and a password of at least 6 characters.');
      return;
    }

    inFlightRef.current = true;
    setBusy(true);
    setBusyLabel('Please wait...');
    try {
      if (mode === 'register') {
        await registerWithEmail(displayName, email, password);
      } else {
        await signInWithEmail(email, password);
      }
    } catch (err) {
      setError(getAuthErrorMessage(err));
    } finally {
      inFlightRef.current = false;
      setBusy(false);
      setBusyLabel('');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 dark:bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl max-w-md w-full p-6 sm:p-8 relative shadow-xl max-h-[90vh] overflow-y-auto text-[var(--theme-text-primary)]">
        <button
          type="button"
          onClick={handleClose}
          disabled={busy}
          aria-label="Close sign in modal"
          className="absolute top-5 right-5 p-2 rounded-lg text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-50"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-3 pr-10">
          <BrandLogo className="w-12 h-12 object-contain bg-transparent shrink-0" width={48} height={48} />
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
            disabled={busy}
            onClick={() => {
              setMode('login');
              resetErrors();
            }}
            className={`min-h-[38px] text-xs font-semibold rounded-lg transition-colors disabled:opacity-60 ${
              mode === 'login'
                ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                : 'text-[var(--theme-text-secondary)]'
            }`}
          >
            Login
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMode('register');
              resetErrors();
            }}
            className={`min-h-[38px] text-xs font-semibold rounded-lg transition-colors disabled:opacity-60 ${
              mode === 'register'
                ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                : 'text-[var(--theme-text-secondary)]'
            }`}
          >
            Register
          </button>
        </div>

        {displayedError && (
          <div className="mb-4 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-700 dark:text-rose-200 space-y-2">
            <p>{displayedError}</p>
            {showRedirectFallback && (
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleGoogleSignIn('popup')}
                  className="px-3 py-1.5 rounded-md border border-rose-300 dark:border-rose-700 bg-white dark:bg-rose-950/80 text-[11px] font-semibold text-rose-800 dark:text-rose-100 hover:opacity-90 disabled:opacity-50"
                >
                  Retry Google Sign-In
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleGoogleSignIn('redirect')}
                  className="px-3 py-1.5 rounded-md bg-[#0F2342] dark:bg-amber-600 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
                >
                  Use Redirect Sign-In
                </button>
              </div>
            )}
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
                disabled={busy}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Your full name"
                className="w-full min-h-[42px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none disabled:opacity-60"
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
              disabled={busy}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="student@example.com"
              className="w-full min-h-[42px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none disabled:opacity-60"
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
              disabled={busy}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 6 characters"
              className="w-full min-h-[42px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none disabled:opacity-60"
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
              ? busyLabel || 'Please wait...'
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
          onClick={() => void handleGoogleSignIn()}
          className="w-full min-h-[44px] py-2.5 px-4 border border-[var(--theme-border)] bg-[var(--theme-card-bg)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-60 text-[var(--theme-text-primary)] text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-3"
        >
          <span>{busy ? busyLabel || 'Connecting...' : 'Continue with Google'}</span>
        </button>

        <p className="mt-5 text-xs text-[var(--theme-text-secondary)] text-center">
          Logging in alone does not unlock paid lessons. Submit your 10,000 MMK one-time transfer
          for administrator verification.
        </p>
      </div>
    </div>
  );
}
