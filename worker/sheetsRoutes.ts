import type { Hono, MiddlewareHandler } from 'hono';
import { mintServiceAccountFirestoreToken } from './firebaseAuth.ts';
import { resolveCallerMembership } from './firestoreClient.ts';
import {
  createGoogleSheetsClient,
  getGoogleSheetsSpreadsheetId,
  inspectGoogleSheetsConfig,
  inspectWorkbookStructure,
  mintGoogleSheetsAccessToken,
  SheetsApiError,
} from './googleSheets.ts';
import {
  enqueueSheetsSubscriptionSync,
  processDueSheetsOutbox,
  runSheetsHistoricalBackfill,
} from './sheetsOutbox.ts';
import {
  listSheetsOutboxStatus,
  manageSheetsBackfillState,
  retrySheetsOutboxEvents,
} from './stateClient.ts';
import {
  isValidFirestoreId,
  type VerifiedFirebaseCaller,
  type WorkerEnv,
} from './types.ts';

type WorkerApp = Hono<{
  Bindings: WorkerEnv;
  Variables: { verifiedCaller: VerifiedFirebaseCaller };
}>;

/**
 * Registers strictly admin-only Google Sheets integration diagnostics,
 * live workbook inspection, manual outbox retry/sync, and cursor-paginated
 * historical backfill routes.
 */
export function registerGoogleSheetsRoutes(
  app: WorkerApp,
  requireAuth: MiddlewareHandler<{
    Bindings: WorkerEnv;
    Variables: { verifiedCaller: VerifiedFirebaseCaller };
  }>
): void {
  // 1. GET /api/admin/sheets/status
  app.get('/api/admin/sheets/status', requireAuth, async (c) => {
    try {
      const caller = c.get('verifiedCaller');
      const membership = await resolveCallerMembership(c.env, caller);
      if (!membership.isAdmin) {
        return c.json(
          { error: 'Only authorized administrators can view Google Sheets sync status.' },
          403
        );
      }
      const config = inspectGoogleSheetsConfig(c.env);
      const outbox = await listSheetsOutboxStatus(c.env, 25);
      return c.json({
        ok: true,
        config,
        outbox,
        setupSteps: config.configured
          ? []
          : [
              'Create a Google Cloud Service Account and enable the Google Sheets API.',
              'Share spreadsheet 1MaEpCkGT5qIPXmDZanV6z1y5nplIlWmA with the service account email as Editor.',
              'Store the JSON key in Worker secret GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON via wrangler secret put.',
            ],
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Unable to load Google Sheets status.' },
        500
      );
    }
  });

  // 2. GET /api/admin/sheets/inspect — read-only check of live workbook tabs/headers/formulas
  app.get('/api/admin/sheets/inspect', requireAuth, async (c) => {
    try {
      const caller = c.get('verifiedCaller');
      const membership = await resolveCallerMembership(c.env, caller);
      if (!membership.isAdmin) {
        return c.json(
          { error: 'Only authorized administrators can inspect the Google Sheet structure.' },
          403
        );
      }
      const config = inspectGoogleSheetsConfig(c.env);
      if (!config.configured) {
        return c.json(
          {
            ok: false,
            error: 'GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON is not configured on this Worker.',
            config,
          },
          503
        );
      }
      const accessToken = await mintGoogleSheetsAccessToken(c.env);
      if (!accessToken) {
        return c.json({ ok: false, error: 'Unable to mint Google Sheets OAuth token.' }, 503);
      }
      const client = createGoogleSheetsClient(getGoogleSheetsSpreadsheetId(c.env), accessToken);
      const workbook = await inspectWorkbookStructure(client);
      return c.json({ ok: true, spreadsheetId: config.spreadsheetId, workbook });
    } catch (err) {
      const status = err instanceof SheetsApiError ? err.status || 502 : 500;
      return c.json(
        { error: err instanceof Error ? err.message : 'Unable to inspect Google Sheet.' },
        (status >= 400 && status <= 599 ? status : 500) as 400 | 401 | 403 | 404 | 422 | 429 | 500 | 502 | 503
      );
    }
  });

  // 3. POST /api/admin/sheets/sync — safe manual retry & outbox flush
  app.post('/api/admin/sheets/sync', requireAuth, async (c) => {
    try {
      const caller = c.get('verifiedCaller');
      const membership = await resolveCallerMembership(c.env, caller);
      if (!membership.isAdmin) {
        return c.json(
          { error: 'Only authorized administrators can trigger Google Sheets sync.' },
          403
        );
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        eventId?: string;
        retryAllFailed?: boolean;
        subscriptionId?: string;
        userId?: string;
        limit?: number;
      };

      let resetCount = 0;
      if (body.eventId && typeof body.eventId === 'string') {
        const res = await retrySheetsOutboxEvents(c.env, { eventId: body.eventId.trim() });
        resetCount = res.resetCount;
      } else if (body.retryAllFailed === true) {
        const res = await retrySheetsOutboxEvents(c.env, { retryAllFailed: true });
        resetCount = res.resetCount;
      }

      if (body.subscriptionId && isValidFirestoreId(body.subscriptionId)) {
        await enqueueSheetsSubscriptionSync(c.env, {
          subscriptionId: body.subscriptionId,
          userId:
            body.userId && isValidFirestoreId(body.userId) ? body.userId : undefined,
          eventType: 'Payment Submitted',
          newStatus: 'manual_sync',
          actor: caller.email || caller.uid,
          source: 'admin_manual',
          eventKey: `manual_${Date.now()}`,
        });
      }

      const processed = await processDueSheetsOutbox(c.env, {
        limit: Math.max(1, Math.min(25, Number(body.limit || 10))),
      });
      return c.json({ ok: true, resetCount, processed });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Unable to run Google Sheets sync.' },
        500
      );
    }
  });

  // 4. POST /api/admin/sheets/backfill — cursor-paginated, dryRun & resumable
  app.post('/api/admin/sheets/backfill', requireAuth, async (c) => {
    try {
      const caller = c.get('verifiedCaller');
      const membership = await resolveCallerMembership(c.env, caller);
      if (!membership.isAdmin) {
        return c.json(
          { error: 'Only authorized administrators can run Google Sheets historical backfill.' },
          403
        );
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        dryRun?: boolean;
        resume?: boolean;
        reset?: boolean;
        batchSize?: number;
      };

      if (body.reset === true) {
        await manageSheetsBackfillState(c.env, 'reset');
        return c.json({ ok: true, reset: true });
      }

      const firestoreToken =
        (await mintServiceAccountFirestoreToken(c.env).catch(() => null)) || caller.idToken;
      const result = await runSheetsHistoricalBackfill(c.env, {
        firestoreToken,
        dryRun: body.dryRun === true,
        resume: body.resume === true,
        batchSize: typeof body.batchSize === 'number' ? body.batchSize : 20,
      });
      return c.json(result);
    } catch (err) {
      const status = err instanceof SheetsApiError ? err.status || 502 : 500;
      return c.json(
        { error: err instanceof Error ? err.message : 'Historical backfill failed.' },
        (status >= 400 && status <= 599 ? status : 500) as 400 | 401 | 403 | 404 | 422 | 429 | 500 | 502 | 503
      );
    }
  });
}
