import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Loader2, MailCheck, RefreshCw, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import { BRAND_NAME } from '../constants/branding';
import { BrandLogo } from './BrandLogo';
import {
  getAuthErrorMessage,
  isRecoverableWithRedirectError,
  type GoogleSignInMode,
} from '../firebase';
import {
  isGmailAddress,
  requestRegistrationOtp,
  verifyRegistrationOtpAndCreateAccount,
} from '../utils/otpAuthClient';

function formatCountdownMMSS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function AuthModal() {
  const {
    authModalOpen,
    setAuthModalOpen,
    redirectAuthError,
    clearRedirectAuthError,
    signIn,
    signInWithEmail,
    completeOtpRegistration,
  } = useApp();
  const { t, language } = useLanguage();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [registerStep, setRegisterStep] = useState<'details' | 'otp'>('details');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [expiresInSec, setExpiresInSec] = useState(0);
  const [resendCooldownSec, setResendCooldownSec] = useState(0);
  const [otpNotice, setOtpNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState('');
  const [error, setError] = useState('');
  const [showRedirectFallback, setShowRedirectFallback] = useState(false);
  const inFlightRef = useRef(false);

  // Tick expiration and resend cooldown countdowns while on OTP step
  useEffect(() => {
    if (!authModalOpen || mode !== 'register' || registerStep !== 'otp') return;
    if (expiresInSec <= 0 && resendCooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setExpiresInSec((prev) => (prev > 0 ? prev - 1 : 0));
      setResendCooldownSec((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [authModalOpen, expiresInSec, mode, registerStep, resendCooldownSec]);

  if (!authModalOpen) return null;

  const displayedError = error || redirectAuthError || '';

  const resetErrors = () => {
    setError('');
    setOtpNotice('');
    setShowRedirectFallback(false);
    if (redirectAuthError) clearRedirectAuthError();
  };

  const resetOtpStep = () => {
    setRegisterStep('details');
    setOtpCode('');
    setChallengeId('');
    setMaskedEmail('');
    setExpiresInSec(0);
    setResendCooldownSec(0);
    setOtpNotice('');
  };

  const handleClose = () => {
    if (inFlightRef.current) return;
    resetErrors();
    resetOtpStep();
    setAuthModalOpen(false);
  };

  const handleGoogleSignIn = async (requestedMode?: GoogleSignInMode) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    setBusyLabel(
      requestedMode === 'redirect' ? t('auth.redirectingGoogle') : t('auth.openingGoogle')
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

  const sendOtpChallenge = async (isResend: boolean) => {
    if (inFlightRef.current) return;
    resetErrors();

    const cleanName = displayName.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (cleanName.length < 2) {
      setError(t('auth.errNameRequired'));
      return;
    }
    if (!isGmailAddress(cleanEmail)) {
      setError(t('auth.errGmailRequired'));
      return;
    }
    if (password.length < 6) {
      setError(t('auth.errEmailPassword'));
      return;
    }

    inFlightRef.current = true;
    setBusy(true);
    setBusyLabel(t('auth.sendingOtp'));
    try {
      const res = await requestRegistrationOtp({
        email: cleanEmail,
        language: language === 'my' ? 'my' : 'en',
      });
      if (!res.ok) {
        if (typeof res.retryAfterSeconds === 'number' && res.retryAfterSeconds > 0) {
          setResendCooldownSec(res.retryAfterSeconds);
        }
        setError(res.error || t('auth.otpDeliveryUnavailable'));
        return;
      }

      setChallengeId(res.challengeId);
      setMaskedEmail(res.maskedEmail);
      setExpiresInSec(res.expiresInSeconds);
      setResendCooldownSec(res.resendCooldownSeconds);
      setOtpCode('');
      setRegisterStep('otp');
      if (isResend) {
        setOtpNotice(t('auth.otpResentNotice', { email: res.maskedEmail }));
      }
    } catch {
      setError(t('auth.otpDeliveryUnavailable'));
    } finally {
      inFlightRef.current = false;
      setBusy(false);
      setBusyLabel('');
    }
  };

  const handleOtpVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlightRef.current) return;
    resetErrors();

    const digits = otpCode.replace(/\D+/g, '').slice(0, 6);
    if (digits.length !== 6) {
      setError(t('auth.errOtpFormat'));
      return;
    }
    if (expiresInSec <= 0) {
      setError(t('auth.otpExpiredLabel'));
      return;
    }
    if (!challengeId) {
      resetOtpStep();
      setError(t('auth.otpExpiredLabel'));
      return;
    }

    inFlightRef.current = true;
    setBusy(true);
    setBusyLabel(t('auth.verifyingOtp'));
    try {
      const res = await verifyRegistrationOtpAndCreateAccount({
        challengeId,
        email: email.trim().toLowerCase(),
        otp: digits,
        displayName: displayName.trim(),
        password,
      });
      if (!res.ok) {
        if (res.code === 'OTP_EXPIRED' || res.code === 'OTP_SUPERSEDED') {
          setExpiresInSec(0);
        }
        setError(res.error);
        return;
      }

      await completeOtpRegistration({
        uid: res.uid,
        email: res.email,
        displayName: res.displayName,
        password,
        deviceSessionId: res.deviceSessionId,
        customToken: res.customToken,
      });
      setPassword('');
      resetOtpStep();
    } catch (err) {
      setError(getAuthErrorMessage(err));
    } finally {
      inFlightRef.current = false;
      setBusy(false);
      setBusyLabel('');
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlightRef.current) return;
    if (mode === 'register') {
      await sendOtpChallenge(false);
      return;
    }
    resetErrors();
    if (!email.trim() || password.length < 6) {
      setError(t('auth.errEmailPassword'));
      return;
    }

    inFlightRef.current = true;
    setBusy(true);
    setBusyLabel(t('common.pleaseWait'));
    try {
      await signInWithEmail(email, password);
    } catch (err) {
      setError(getAuthErrorMessage(err));
    } finally {
      inFlightRef.current = false;
      setBusy(false);
      setBusyLabel('');
    }
  };

  const isOtpView = mode === 'register' && registerStep === 'otp';

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 dark:bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl max-w-md w-full p-6 sm:p-8 relative shadow-xl max-h-[90vh] overflow-y-auto text-[var(--theme-text-primary)]">
        <button
          type="button"
          onClick={handleClose}
          disabled={busy}
          aria-label={t('auth.closeLabel')}
          className="absolute top-5 right-5 p-2 rounded-lg text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-50"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-3 pr-10">
          <BrandLogo className="w-12 h-12 object-contain bg-transparent shrink-0" width={48} height={48} />
          <div>
            <p className="text-xs font-semibold text-[var(--theme-accent)]">
              {t('auth.accessBadge')}
            </p>
            <span className="text-xs font-medium text-[var(--theme-text-secondary)]">
              {BRAND_NAME}
            </span>
          </div>
        </div>

        <h2 className="font-display text-2xl font-semibold text-[var(--theme-text-primary)] mb-2">
          {isOtpView
            ? t('auth.otpTitle')
            : mode === 'login'
              ? t('auth.signInTitle', { brand: BRAND_NAME })
              : t('auth.registerTitle')}
        </h2>

        {!isOtpView && (
          <p className="text-sm text-[var(--theme-text-secondary)] mb-5 leading-relaxed">
            {t('auth.modalDesc')}
          </p>
        )}

        {!isOtpView && (
          <div className="grid grid-cols-2 gap-1 p-1 bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] rounded-xl mb-5">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setMode('login');
                resetErrors();
                resetOtpStep();
              }}
              className={`min-h-[38px] text-xs font-semibold rounded-lg transition-colors disabled:opacity-60 ${
                mode === 'login'
                  ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                  : 'text-[var(--theme-text-secondary)]'
              }`}
            >
              {t('auth.loginTab')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setMode('register');
                resetErrors();
                resetOtpStep();
              }}
              className={`min-h-[38px] text-xs font-semibold rounded-lg transition-colors disabled:opacity-60 ${
                mode === 'register'
                  ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                  : 'text-[var(--theme-text-secondary)]'
              }`}
            >
              {t('auth.registerTab')}
            </button>
          </div>
        )}

        {displayedError && (
          <div
            role="alert"
            className="mb-4 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-700 dark:text-rose-200 space-y-2"
          >
            <p>{displayedError}</p>
            {showRedirectFallback && (
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleGoogleSignIn('popup')}
                  className="px-3 py-1.5 rounded-md border border-rose-300 dark:border-rose-700 bg-white dark:bg-rose-950/80 text-[11px] font-semibold text-rose-800 dark:text-rose-100 hover:opacity-90 disabled:opacity-50"
                >
                  {t('auth.retryGoogle')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleGoogleSignIn('redirect')}
                  className="px-3 py-1.5 rounded-md bg-[#0F2342] dark:bg-amber-600 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
                >
                  {t('auth.useRedirectSignIn')}
                </button>
              </div>
            )}
          </div>
        )}

        {otpNotice && (
          <div className="mb-4 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{otpNotice}</span>
          </div>
        )}

        {isOtpView ? (
          <form onSubmit={handleOtpVerifySubmit} className="space-y-4">
            <div className="p-3.5 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-[var(--theme-accent)]/12 text-[var(--theme-accent)] flex items-center justify-center shrink-0">
                <MailCheck className="w-5 h-5" />
              </div>
              <div className="space-y-1 text-xs leading-relaxed text-[var(--theme-text-secondary)]">
                <p className="text-[var(--theme-text-primary)] font-medium">
                  {t('auth.otpSubtitle', { email: maskedEmail || email.trim() })}
                </p>
                <p>{t('auth.spamTip')}</p>
              </div>
            </div>

            <div>
              <label
                htmlFor="auth-otp-code"
                className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5"
              >
                {t('auth.otpLabel')}
              </label>
              <input
                id="auth-otp-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
                autoFocus
                disabled={busy}
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D+/g, '').slice(0, 6))}
                placeholder={t('auth.otpPlaceholder')}
                className="w-full min-h-[52px] px-4 py-2 text-center font-mono text-2xl font-bold tracking-[0.35em] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-xl focus:border-blue-500 focus:outline-none disabled:opacity-60"
              />
              <div className="mt-2 flex items-center justify-between text-xs">
                <span
                  className={
                    expiresInSec > 0
                      ? 'text-[var(--theme-text-secondary)] font-medium'
                      : 'text-rose-600 dark:text-rose-400 font-semibold'
                  }
                >
                  {expiresInSec > 0
                    ? t('auth.otpExpiresIn', { time: formatCountdownMMSS(expiresInSec) })
                    : t('auth.otpExpiredLabel')}
                </span>
                <button
                  type="button"
                  disabled={busy || resendCooldownSec > 0}
                  onClick={() => void sendOtpChallenge(true)}
                  className="inline-flex items-center gap-1 font-semibold text-[var(--theme-accent)] hover:underline disabled:text-[var(--theme-text-secondary)] disabled:no-underline disabled:opacity-70"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busy && busyLabel === t('auth.sendingOtp') ? 'animate-spin' : ''}`} />
                  <span>
                    {resendCooldownSec > 0
                      ? t('auth.resendCountdown', { seconds: String(resendCooldownSec) })
                      : t('auth.resendOtpBtn')}
                  </span>
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={busy || otpCode.length !== 6 || expiresInSec <= 0}
              style={{
                backgroundColor: 'var(--theme-button-bg)',
                color: 'var(--theme-button-text)',
              }}
              className="w-full min-h-[44px] py-2.5 px-4 disabled:opacity-60 text-sm font-semibold rounded-lg hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-2"
            >
              {busy && <Loader2 className="w-4 h-4 animate-spin shrink-0" />}
              <span>{busy ? busyLabel || t('auth.verifyingOtp') : t('auth.verifyOtpBtn')}</span>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => {
                resetErrors();
                resetOtpStep();
              }}
              className="w-full min-h-[40px] py-2 px-3 rounded-lg border border-[var(--theme-border)] text-xs font-semibold text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{t('auth.changeEmailBtn')}</span>
            </button>
          </form>
        ) : (
          <>
            <form onSubmit={handleEmailSubmit} className="space-y-3 mb-4">
              {mode === 'register' && (
                <div>
                  <label
                    htmlFor="auth-name"
                    className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1"
                  >
                    {t('auth.fullNameLabel')}
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    required
                    disabled={busy}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={t('auth.fullNamePlaceholder')}
                    className="w-full min-h-[42px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none disabled:opacity-60"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="auth-email"
                  className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1"
                >
                  {t('auth.emailLabel')}
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  disabled={busy}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={mode === 'register' ? 'name@gmail.com' : t('auth.emailPlaceholder')}
                  className="w-full min-h-[42px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none disabled:opacity-60"
                />
                {mode === 'register' && (
                  <p className="mt-1 text-[11px] leading-relaxed text-[var(--theme-text-secondary)]">
                    {t('auth.gmailHint')}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="auth-password"
                  className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1"
                >
                  {t('auth.passwordLabel')}
                </label>
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={6}
                  disabled={busy}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t('auth.passwordPlaceholder')}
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
                className="w-full min-h-[44px] py-2.5 px-4 disabled:opacity-60 text-sm font-semibold rounded-lg hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-2"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin shrink-0" />}
                <span>
                  {busy
                    ? busyLabel || t('common.pleaseWait')
                    : mode === 'login'
                      ? t('auth.signInEmailBtn')
                      : t('auth.sendOtpBtn')}
                </span>
              </button>
            </form>

            <div className="relative my-4 flex items-center justify-center">
              <div className="border-t border-[var(--theme-border)] w-full" />
              <span className="bg-[var(--theme-card-bg)] px-3 text-[11px] text-[var(--theme-text-secondary)] uppercase font-semibold">
                {t('common.or')}
              </span>
              <div className="border-t border-[var(--theme-border)] w-full" />
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleGoogleSignIn()}
              className="w-full min-h-[44px] py-2.5 px-4 border border-[var(--theme-border)] bg-[var(--theme-card-bg)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-60 text-[var(--theme-text-primary)] text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-3"
            >
              <span>{busy ? busyLabel || t('auth.connecting') : t('auth.continueGoogle')}</span>
            </button>

            <p className="mt-5 text-xs text-[var(--theme-text-secondary)] text-center">
              {t('auth.footerNotice')}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
