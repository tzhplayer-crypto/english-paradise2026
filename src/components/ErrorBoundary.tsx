import React from 'react';
import { BRAND_NAME } from '../constants/branding';
import { readStoredLanguage, translate } from '../i18n';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || translate(readStoredLanguage(), 'error.unexpected'),
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('Application ErrorBoundary:', error, info);
  }

  render() {
    if (this.state.hasError) {
      const lang = readStoredLanguage();
      let friendly = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message);
        if (parsed && parsed.error) {
          friendly = `Database access issue (${parsed.operationType} on ${parsed.path || 'unknown'}): ${parsed.error}`;
        }
      } catch {
        // Not a JSON FirestoreErrorInfo
      }

      return (
        <div className="min-h-screen bg-[var(--theme-page-bg)] text-[var(--theme-text-primary)] flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-8">
            <p className="text-xs font-medium text-[var(--theme-accent)] mb-2">
              {translate(lang, 'error.recovery')}
            </p>
            <h1 className="text-2xl font-semibold text-[var(--theme-text-primary)] mb-3">
              {translate(lang, 'error.interruptedTitle')}
            </h1>
            <p className="text-sm text-[var(--theme-text-secondary)] mb-6 break-words">
              {friendly}
            </p>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                window.location.reload();
              }}
              style={{
                backgroundColor: 'var(--theme-button-bg)',
                color: 'var(--theme-button-text)',
              }}
              className="px-5 py-2.5 text-sm font-medium rounded-lg hover:opacity-90 transition-opacity"
            >
              {translate(lang, 'error.reloadBrand', { brand: BRAND_NAME })}
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
