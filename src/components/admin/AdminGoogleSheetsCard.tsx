import { useCallback, useEffect, useState } from 'react';
import { FileSpreadsheet, RefreshCw, Play, CheckCircle2, AlertTriangle, Database } from 'lucide-react';
import { apiFetch } from '../../utils/apiClient';

interface SheetsStatusResponse {
  ok: boolean;
  config: {
    configured: boolean;
    syncEnabled: boolean;
    spreadsheetId: string;
    usingDedicatedSecret: boolean;
    validJson: boolean;
    scope: string;
    missingSecrets: string[];
  };
  outbox: {
    counts: {
      pending: number;
      processing: number;
      retry: number;
      completed: number;
      dead_letter: number;
    };
    recent: Array<{
      eventId: string;
      entityType: string;
      entityId: string;
      operation: string;
      status: string;
      attempts: number;
      maxAttempts: number;
      lastError?: string;
    }>;
    backfillState: {
      phase: string;
      processedUsers: number;
      processedSubscriptions: number;
      summary: { toCreate: number; toUpdate: number; skipped: number; failed: number };
      dryRun: boolean;
      updatedAt: string;
    } | null;
  };
  setupSteps?: string[];
}

export function AdminGoogleSheetsCard({ onToast }: { onToast: (msg: string) => void }) {
  const [status, setStatus] = useState<SheetsStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [inspectSummary, setInspectSummary] = useState<string>('');
  const [error, setError] = useState('');

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch('/api/admin/sheets/status');
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'Google Sheets sync API unavailable on this server.');
      }
      setStatus(data as SheetsStatusResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Google Sheets status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleInspect = async () => {
    setInspecting(true);
    setError('');
    setInspectSummary('');
    try {
      const res = await apiFetch('/api/admin/sheets/inspect');
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Workbook inspection failed.');
      const wb = data.workbook as {
        title?: string;
        missingTabs?: string[];
        tabs?: Array<{ tabName: string; exists: boolean; paymentsColumnIPreserved?: boolean }>;
      };
      const missing = wb.missingTabs?.length ? `Missing tabs: ${wb.missingTabs.join(', ')}.` : 'All 8 tabs verified.';
      const paymentsTab = wb.tabs?.find((t) => t.tabName === 'Payments');
      const colINote =
        paymentsTab?.paymentsColumnIPreserved === true
          ? ' Payments column I preserved.'
          : paymentsTab?.paymentsColumnIPreserved === false
            ? ' Verify Payments column I header.'
            : '';
      setInspectSummary(`${wb.title || 'Workbook'}: ${missing}${colINote}`);
      onToast('Google Sheet structure inspected.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Inspection failed.');
    } finally {
      setInspecting(false);
    }
  };

  const handleRetrySync = async () => {
    setSyncing(true);
    setError('');
    try {
      const res = await apiFetch('/api/admin/sheets/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ retryAllFailed: true, limit: 15 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Manual sync failed.');
      onToast(
        `Sheets sync complete: ${data.processed?.completed ?? 0} synced, ${data.processed?.retried ?? 0} scheduled for retry.`
      );
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Manual sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  const handleBackfill = async (dryRun: boolean, resume: boolean) => {
    setSyncing(true);
    setError('');
    try {
      const res = await apiFetch('/api/admin/sheets/backfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun, resume, batchSize: 20 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Backfill request failed.');
      onToast(
        `${dryRun ? 'Dry-run' : 'Backfill'} batch: create ${data.summary?.toCreate ?? 0}, update ${data.summary?.toUpdate ?? 0}, skipped ${data.summary?.skipped ?? 0}, failed ${data.summary?.failed ?? 0}${data.done ? ' (done)' : ' (more pages available)'}.`
      );
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backfill failed.');
    } finally {
      setSyncing(false);
    }
  };

  const cfg = status?.config;
  const counts = status?.outbox?.counts;

  return (
    <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center">
            <FileSpreadsheet className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-[var(--theme-text-primary)]">
              Direct Google Sheets Sync (API Worker)
            </h3>
            <p className="text-xs text-[var(--theme-text-secondary)]">
              Firestore source of truth · Asia/Yangon business dates · Formula-safe upserts
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadStatus}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="text-xs rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200 px-3 py-2 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {cfg && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="rounded-xl border border-[var(--theme-border)] p-3 space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[var(--theme-text-secondary)]">Connection</span>
              {cfg.configured ? (
                <span className="inline-flex items-center gap-1 font-semibold text-emerald-600">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Configured
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 font-semibold text-amber-600">
                  <AlertTriangle className="w-3.5 h-3.5" /> Secret Missing
                </span>
              )}
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--theme-text-secondary)]">Spreadsheet ID</span>
              <span className="font-mono text-[11px] truncate">{cfg.spreadsheetId}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[var(--theme-text-secondary)]">Sync Enabled</span>
              <span className="font-medium">{cfg.syncEnabled ? 'Yes' : 'No'}</span>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--theme-border)] p-3 grid grid-cols-4 gap-2 text-center">
            <div>
              <div className="text-[11px] text-[var(--theme-text-secondary)]">Pending</div>
              <div className="text-base font-bold">{counts?.pending ?? 0}</div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--theme-text-secondary)]">Retry</div>
              <div className="text-base font-bold text-amber-600">{counts?.retry ?? 0}</div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--theme-text-secondary)]">Failed</div>
              <div className="text-base font-bold text-rose-600">{counts?.dead_letter ?? 0}</div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--theme-text-secondary)]">Synced</div>
              <div className="text-base font-bold text-emerald-600">{counts?.completed ?? 0}</div>
            </div>
          </div>
        </div>
      )}

      {inspectSummary && (
        <div className="text-xs rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200 px-3 py-2">
          {inspectSummary}
        </div>
      )}

      {status?.setupSteps && status.setupSteps.length > 0 && (
        <ul className="text-xs text-[var(--theme-text-secondary)] list-disc pl-5 space-y-1">
          {status.setupSteps.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={handleInspect}
          disabled={inspecting || !cfg?.configured}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-50"
        >
          <Database className="w-3.5 h-3.5" />
          {inspecting ? 'Inspecting...' : 'Inspect Workbook'}
        </button>
        <button
          type="button"
          onClick={handleRetrySync}
          disabled={syncing || !cfg?.configured}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] hover:opacity-90 disabled:opacity-50"
        >
          <Play className="w-3.5 h-3.5" />
          {syncing ? 'Syncing...' : 'Retry Failed & Flush'}
        </button>
        <button
          type="button"
          onClick={() => handleBackfill(true, false)}
          disabled={syncing || !cfg?.configured}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-50"
        >
          Dry-Run Backfill
        </button>
        <button
          type="button"
          onClick={() => handleBackfill(false, true)}
          disabled={syncing || !cfg?.configured}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-50"
        >
          Run / Resume Backfill
        </button>
      </div>
    </div>
  );
}
