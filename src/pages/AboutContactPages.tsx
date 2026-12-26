import React, { useState } from 'react';
import { CheckCircle2, Mail, MapPin, Phone } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import { containsMyanmarScript, getBurmeseContactField } from '../i18n/burmeseCms';
import { VisualPageRenderer } from '../components/VisualPageRenderer';

export function AboutPage() {
  const { sitePages } = useApp();
  const { t } = useLanguage();
  const aboutPage = sitePages.find((p) => p.slug === 'about' || p.id === 'about');

  if (aboutPage) {
    return (
      <main>
        <VisualPageRenderer page={aboutPage} />
      </main>
    );
  }

  return (
    <main className="max-w-[900px] mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-6">
      <h1 className="font-display text-3xl sm:text-4xl font-semibold text-[var(--theme-text-primary)]">
        {t('about.fallbackTitle')}
      </h1>
      <p className="text-base text-[var(--theme-text-secondary)] leading-relaxed">
        {t('about.fallbackDesc')}
      </p>
    </main>
  );
}

export function ContactPage() {
  const { siteSettings, burmeseContent, sendContactMessage } = useApp();
  const { language, t } = useLanguage();
  const contactText = (
    field: 'kicker' | 'title' | 'subtitle' | 'officeAddress' | 'receivedTitle' | 'receivedDesc',
    fallback: string
  ) => (language === 'my' ? getBurmeseContactField(burmeseContent, field) : undefined) || fallback;
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!name.trim() || !email.includes('@') || !subject.trim() || !message.trim()) {
      setError(t('contact.errIncomplete'));
      return;
    }
    setBusy(true);
    try {
      await sendContactMessage({
        name: name.trim(),
        email: email.trim(),
        subject: subject.trim(),
        message: message.trim(),
      });
      setSent(true);
      setName('');
      setEmail('');
      setSubject('');
      setMessage('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contact.errSend'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="max-w-[1120px] mx-auto px-4 sm:px-6 py-10 sm:py-14 min-w-0">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12">
        <div className="lg:col-span-5 space-y-6 min-w-0 break-words">
          <div>
            <p className={`text-xs font-semibold text-[var(--theme-accent)] mb-2 ${containsMyanmarScript(contactText('kicker', t('contact.kicker'))) ? 'myanmar-script' : ''}`}>
              {contactText('kicker', t('contact.kicker'))}
            </p>
            <h1 className={`font-display text-[clamp(1.75rem,4vw,2.35rem)] leading-tight font-semibold text-[var(--theme-text-primary)] mb-3 ${containsMyanmarScript(contactText('title', t('contact.title'))) ? 'myanmar-script' : ''}`}>
              {contactText('title', t('contact.title'))}
            </h1>
            <p className={`text-sm text-[var(--theme-text-secondary)] leading-relaxed ${containsMyanmarScript(contactText('subtitle', t('contact.subtitle'))) ? 'myanmar-script' : ''}`}>
              {contactText('subtitle', t('contact.subtitle'))}
            </p>
          </div>

          <div className="space-y-4 pt-4 border-t border-[var(--theme-border)] text-sm text-[var(--theme-text-secondary)]">
            <div className="flex items-start gap-3">
              <Mail className="w-4 h-4 text-[var(--theme-text-primary)] mt-1 shrink-0" />
              <div className="min-w-0">
                <div className="font-semibold text-[var(--theme-text-primary)]">{t('contact.emailLabel')}</div>
                <div className="break-all">{siteSettings.contactEmail}</div>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Phone className="w-4 h-4 text-[var(--theme-text-primary)] mt-1 shrink-0" />
              <div className="min-w-0">
                <div className="font-semibold text-[var(--theme-text-primary)]">{t('contact.phoneLabel')}</div>
                <div className="font-mono-tabular break-all">{siteSettings.contactPhone}</div>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <MapPin className="w-4 h-4 text-[var(--theme-text-primary)] mt-1 shrink-0" />
              <div className="min-w-0">
                <div className="font-semibold text-[var(--theme-text-primary)]">{t('contact.officeLabel')}</div>
                <div className="break-words">{contactText('officeAddress', siteSettings.contactAddress || '')}</div>
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 min-w-0">
          <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-8">
            {sent ? (
              <div className="py-10 text-center space-y-3">
                <CheckCircle2 className="w-10 h-10 text-emerald-700 dark:text-emerald-400 mx-auto" />
                <h2 className="text-xl font-semibold text-[var(--theme-text-primary)]">
                  {contactText('receivedTitle', t('contact.receivedTitle'))}
                </h2>
                <p className="text-sm text-[var(--theme-text-secondary)] max-w-md mx-auto">
                  {contactText('receivedDesc', t('contact.receivedDesc'))}
                </p>
                <button
                  type="button"
                  onClick={() => setSent(false)}
                  className="min-h-[44px] px-4 py-2 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-sm font-semibold rounded-lg mt-2"
                >
                  {t('contact.sendAnother')}
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-5">
                {error && (
                  <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-700 dark:text-rose-200">
                    {error}
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                      {t('contact.fullNameLabel')}
                    </label>
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={t('contact.fullNamePlaceholder')}
                      className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                      {t('contact.emailAddressLabel')}
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={t('contact.emailPlaceholder')}
                      className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                    {t('contact.subjectLabel')}
                  </label>
                  <input
                    type="text"
                    required
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder={t('contact.subjectPlaceholder')}
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                    {t('contact.messageLabel')}
                  </label>
                  <textarea
                    rows={5}
                    required
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder={t('contact.messagePlaceholder')}
                    className="w-full px-3.5 py-2.5 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full sm:w-auto min-h-[46px] px-6 py-3 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-sm font-semibold rounded-lg disabled:opacity-60 transition-opacity"
                >
                  {busy ? t('contact.sendingBtn') : t('contact.sendBtn')}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
