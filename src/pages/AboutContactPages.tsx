import React, { useState } from 'react';
import { CheckCircle2, Mail, MapPin, Phone } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { VisualPageRenderer } from '../components/VisualPageRenderer';

export function AboutPage() {
  const { sitePages } = useApp();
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
        About English Paradise
      </h1>
      <p className="text-base text-[var(--theme-text-secondary)] leading-relaxed">
        English Paradise delivers structured CEFR A1–C2 education with real teacher-reviewed writing assignments.
      </p>
    </main>
  );
}

export function ContactPage() {
  const { siteSettings, sendContactMessage } = useApp();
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
      setError('Please complete all fields with a valid email address.');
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
      setError(err instanceof Error ? err.message : 'Unable to send message right now.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="max-w-[1120px] mx-auto px-4 sm:px-6 py-10 sm:py-14 min-w-0">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12">
        <div className="lg:col-span-5 space-y-6 min-w-0 break-words">
          <div>
            <p className="text-xs font-semibold text-[var(--theme-accent)] mb-2">Get in Touch</p>
            <h1 className="font-display text-[clamp(1.75rem,4vw,2.35rem)] leading-tight font-semibold text-[var(--theme-text-primary)] mb-3">
              Contact Academic Admissions
            </h1>
            <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">
              Questions about placement testing, corporate cohort memberships, or IELTS writing coaching? Send us a direct note.
            </p>
          </div>

          <div className="space-y-4 pt-4 border-t border-[var(--theme-border)] text-sm text-[var(--theme-text-secondary)]">
            <div className="flex items-start gap-3">
              <Mail className="w-4 h-4 text-[var(--theme-text-primary)] mt-1 shrink-0" />
              <div className="min-w-0">
                <div className="font-semibold text-[var(--theme-text-primary)]">Email</div>
                <div className="break-all">{siteSettings.contactEmail}</div>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Phone className="w-4 h-4 text-[var(--theme-text-primary)] mt-1 shrink-0" />
              <div className="min-w-0">
                <div className="font-semibold text-[var(--theme-text-primary)]">Telephone</div>
                <div className="font-mono-tabular break-all">{siteSettings.contactPhone}</div>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <MapPin className="w-4 h-4 text-[var(--theme-text-primary)] mt-1 shrink-0" />
              <div className="min-w-0">
                <div className="font-semibold text-[var(--theme-text-primary)]">Campus Office</div>
                <div className="break-words">{siteSettings.contactAddress}</div>
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 min-w-0">
          <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-8">
            {sent ? (
              <div className="py-10 text-center space-y-3">
                <CheckCircle2 className="w-10 h-10 text-emerald-700 dark:text-emerald-400 mx-auto" />
                <h2 className="text-xl font-semibold text-[var(--theme-text-primary)]">Message Received</h2>
                <p className="text-sm text-[var(--theme-text-secondary)] max-w-md mx-auto">
                  Thank you for writing to English Paradise. Our admissions coordinator will respond within one business day.
                </p>
                <button
                  type="button"
                  onClick={() => setSent(false)}
                  className="min-h-[44px] px-4 py-2 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-sm font-semibold rounded-lg mt-2"
                >
                  Send Another Inquiry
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
                      Full Name
                    </label>
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Your name"
                      className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                      Email Address
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                    Subject
                  </label>
                  <input
                    type="text"
                    required
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="Course inquiry, IELTS Writing, Membership..."
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                    Message
                  </label>
                  <textarea
                    rows={5}
                    required
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="Tell us about your learning goals..."
                    className="w-full px-3.5 py-2.5 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full sm:w-auto min-h-[46px] px-6 py-3 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-sm font-semibold rounded-lg disabled:opacity-60 transition-opacity"
                >
                  {busy ? 'Sending...' : 'Send Message'}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
