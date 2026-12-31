import { useCallback, useEffect, useState } from 'react';
import { FileSpreadsheet, RefreshCw, Play, CheckCircle2, AlertTriangle, Database } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { apiFetch, getDeviceSessionHeaders, resolveApiUrl } from '../../utils/apiClient';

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

async function parseSheetsJsonResponse(res: Response, fallbackMessage: string): Promise<Record<string, unknown>> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    if (res.status === 404) {
      throw new Error(
        'Google Sheets sync endpoint is not available on this server. Ensure the Cloudflare API Worker (english-paradise-api) is deployed and VITE_API_BASE_URL points to it.'
      );
    }
    throw new Error(`Unexpected non-JSON response (HTTP ${res.status}) from Google Sheets API.`);
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const errText = typeof data?.error === 'string' && data.error.trim() ? data.error : fallbackMessage;
    throw new Error(errText);
  }
  return data;
}

export function AdminGoogleSheetsCard({ onToast }: { onToast: (msg: string) => void }) {
  const { firebaseUser, isAdmin } = useApp();
  const [status, setStatus] = useState<SheetsStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [inspectSummary, setInspectSummary] = useState<string>('');
  const [error, setError] = useState('');

  const buildAuthHeaders = useCallback(
    async (withJsonContentType = false): Promise<Record<string, string>> => {
      if (!firebaseUser) {
        throw new Error('Administrator sign-in is required to access Google Sheets sync.');
      }
      const token = await firebaseUser.getIdToken();
      return {
        Authorization: `Bearer ${token}`,
        ...getDeviceSessionHeaders(firebaseUser.uid),
        ...(withJsonContentType ? { 'Content-Type': 'application/json' } : {}),
      };
    },
    [firebaseUser]
  );

  const loadStatus = useCallback(async () => {
    if (!firebaseUser || !isAdmin) return;
    setLoading(true);
    setError('');
    try {
      const headers = await buildAuthHeaders();
      const res = await apiFetch(resolveApiUrl('/api/admin/sheets/status'), {
        headers,
        cache: 'no-store',
      });
      const data = await parseSheetsJsonResponse(
        res,
        'Google Sheets sync API unavailable on this server.'
      );
      setStatus(data as unknown as SheetsStatusResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Google Sheets status.');
    } finally {
      setLoading(false);
    }
  }, [firebaseUser, isAdmin, buildAuthHeaders]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleInspect = async () => {
    setInspecting(true);
    setError('');
    setInspectSummary('');
    try {
      const headers = await buildAuthHeaders();
      const res = await apiFetch(resolveApiUrl('/api/admin/sheets/inspect'), {
        headers,
        cache: 'no-store',
      });
      const data = await parseSheetsJsonResponse(res, 'Workbook inspection failed.');
      const wb = (data.workbook || {}) as {
        title?: string;
        missingTabs?: string[];
        tabs?: Array<{
          tabName: string;
          exists: boolean;
          paymentsColumnJPreserved?: boolean;
          paymentsColumnIPreserved?: boolean;
        }>;
      };
      const missing = wb.missingTabs?.length ? `Missing tabs: ${wb.missingTabs.join(', ')}.` : 'All 8 tabs verified.';
      const paymentsTab = wb.tabs?.find((t) => t.tabName === 'Payments');
      const paymentsColumnJPreserved =
        typeof paymentsTab?.paymentsColumnJPreserved === 'boolean'
          ? paymentsTab.paymentsColumnJPreserved
          : paymentsTab?.paymentsColumnIPreserved;
      const colJNote =
        paymentsColumnJPreserved === true
          ? ' Payments column J preserved.'
          : paymentsColumnJPreserved === false
            ? ' Verify Payments column J header.'
            : '';
      setInspectSummary(`${wb.title || 'Workbook'}: ${missing}${colJNote}`);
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
      const headers = await buildAuthHeaders(true);
      const res = await apiFetch(resolveApiUrl('/api/admin/sheets/sync'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ retryAllFailed: true, limit: 15 }),
      });
      const data = await parseSheetsJsonResponse(res, 'Manual sync failed.');
      const processed = (data.processed || {}) as { completed?: number; retried?: number };
      onToast(
        `Sheets sync complete: ${processed.completed ?? 0} synced, ${processed.retried ?? 0} scheduled for retry.`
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
      const headers = await buildAuthHeaders(true);
      const res = await apiFetch(resolveApiUrl('/api/admin/sheets/backfill'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ dryRun, resume, batchSize: 20 }),
      });
      const data = await parseSheetsJsonResponse(res, 'Backfill request failed.');
      const summary = (data.summary || {}) as {
        toCreate?: number;
        toUpdate?: number;
        skipped?: number;
        failed?: number;
      };
      onToast(
        `${dryRun ? 'Dry-run' : 'Backfill'} batch: create ${summary.toCreate ?? 0}, update ${summary.toUpdate ?? 0}, skipped ${summary.skipped ?? 0}, failed ${summary.failed ?? 0}${data.done ? ' (done)' : ' (more pages available)'}.`
      );
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backfill failed.');
    } finally {
      setSyncing(false);
    }
  };

  if (!isAdmin || !firebaseUser) return null;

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
