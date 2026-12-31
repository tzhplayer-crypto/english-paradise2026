import {
  ALL_EXPECTED_SHEET_TABS,
  buildCustomerSheetRowWrites,
  buildDynamicColumnMap,
  buildMembershipHistorySheetRowWrites,
  buildPaymentSheetRowWrites,
  columnIndexToA1,
  DEFAULT_GOOGLE_SHEETS_SPREADSHEET_ID,
  GOOGLE_SHEETS_API_SCOPE,
  PAYMENTS_PAYMENT_METHOD_COL_INDEX,
  sanitizeSheetText,
  SHEET_TABS,
  type DiscoveredSheetColumnMap,
  type MembershipHistoryEventPayload,
  type SheetCellWrite,
} from '../src/utils/googleSheetsMapping.ts';
import type { MembershipPlan, MembershipSubscription, UserProfile } from '../src/types.ts';
import type { WorkerEnv } from './types.ts';

const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
const SHEETS_FETCH_TIMEOUT_MS = 15_000;

interface ParsedServiceAccount {
  client_email: string;
  private_key: string;
  project_id?: string;
  token_uri?: string;
}

export interface GoogleSheetsConfigInspection {
  configured: boolean;
  syncEnabled: boolean;
  spreadsheetId: string;
  spreadsheetIdSource: 'env' | 'default';
  usingDedicatedSecret: boolean;
  validJson: boolean;
  hasClientEmail: boolean;
  hasPrivateKey: boolean;
  serviceAccountEmail?: string;
  projectId?: string;
  scope: string;
  missingSecrets: string[];
}

export class SheetsApiError extends Error {
  status: number;
  retryable: boolean;
  constructor(status: number, message: string, retryable?: boolean) {
    super(message);
    this.status = status;
    this.retryable =
      typeof retryable === 'boolean'
        ? retryable
        : status === 429 || status >= 500 || status === 0;
  }
}

let cachedSheetsToken: {
  cacheKey: string;
  accessToken: string;
  expiresAtMs: number;
} | null = null;

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlEncodeString(value: string): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(value));
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\\n/g, '')
    .replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function getGoogleSheetsSpreadsheetId(env: Partial<WorkerEnv>): string {
  const raw = (env.GOOGLE_SHEETS_SPREADSHEET_ID || '').trim();
  return raw || DEFAULT_GOOGLE_SHEETS_SPREADSHEET_ID;
}

function getRawSheetsServiceAccountJson(env: Partial<WorkerEnv>): {
  raw: string;
  usingDedicatedSecret: boolean;
} {
  const dedicated = (env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON || '').trim();
  if (dedicated) {
    return { raw: dedicated, usingDedicatedSecret: true };
  }
  return { raw: '', usingDedicatedSecret: false };
}

/**
 * Returns strictly zero-secret diagnostic info about Google Sheets Worker configuration.
 */
export function inspectGoogleSheetsConfig(env: Partial<WorkerEnv>): GoogleSheetsConfigInspection {
  const envSpreadsheetId = (env.GOOGLE_SHEETS_SPREADSHEET_ID || '').trim();
  const spreadsheetId = envSpreadsheetId || DEFAULT_GOOGLE_SHEETS_SPREADSHEET_ID;
  const spreadsheetIdSource: 'env' | 'default' = envSpreadsheetId ? 'env' : 'default';
  const syncEnabledRaw = (env.GOOGLE_SHEETS_SYNC_ENABLED || '').trim().toLowerCase();
  const { raw, usingDedicatedSecret } = getRawSheetsServiceAccountJson(env);
  const missingSecrets: string[] = [];

  if (!raw) {
    missingSecrets.push('GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON');
    return {
      configured: false,
      syncEnabled: false,
      spreadsheetId,
      spreadsheetIdSource,
      usingDedicatedSecret: false,
      validJson: false,
      hasClientEmail: false,
      hasPrivateKey: false,
      scope: GOOGLE_SHEETS_API_SCOPE,
      missingSecrets,
    };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<ParsedServiceAccount>;
    const cleanEmail =
      typeof parsed.client_email === 'string' ? parsed.client_email.trim() : '';
    const hasClientEmail = cleanEmail.includes('@');
    const cleanProjectId =
      typeof parsed.project_id === 'string' ? parsed.project_id.trim() : '';
    const hasPrivateKey =
      typeof parsed.private_key === 'string' && parsed.private_key.includes('PRIVATE KEY');
    const configured = hasClientEmail && hasPrivateKey;
    if (!configured) {
      missingSecrets.push('GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON (invalid client_email/private_key)');
    }
    // Enabled by default once the dedicated secret is configured unless explicitly set to "false"
    const syncEnabled = configured && syncEnabledRaw !== 'false';
    return {
      configured,
      syncEnabled,
      spreadsheetId,
      spreadsheetIdSource,
      usingDedicatedSecret,
      validJson: true,
      hasClientEmail,
      hasPrivateKey,
      ...(hasClientEmail ? { serviceAccountEmail: cleanEmail } : {}),
      ...(cleanProjectId ? { projectId: cleanProjectId } : {}),
      scope: GOOGLE_SHEETS_API_SCOPE,
      missingSecrets,
    };
  } catch {
    missingSecrets.push('GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON (invalid JSON)');
    return {
      configured: false,
      syncEnabled: false,
      spreadsheetId,
      spreadsheetIdSource,
      usingDedicatedSecret,
      validJson: false,
      hasClientEmail: false,
      hasPrivateKey: false,
      scope: GOOGLE_SHEETS_API_SCOPE,
      missingSecrets,
    };
  }
}

/**
 * Mints a short-lived Google OAuth2 access token scoped strictly to Google Sheets API v4
 * using Web Crypto RS256 JWT assertion. Never exposes credentials or private keys.
 */
export async function mintGoogleSheetsAccessToken(env: Partial<WorkerEnv>): Promise<string | null> {
  const { raw } = getRawSheetsServiceAccountJson(env);
  if (!raw) return null;

  let sa: ParsedServiceAccount;
  try {
    const parsed = JSON.parse(raw) as Partial<ParsedServiceAccount>;
    if (
      typeof parsed.client_email !== 'string' ||
      !parsed.client_email.includes('@') ||
      typeof parsed.private_key !== 'string' ||
      !parsed.private_key.includes('PRIVATE KEY')
    ) {
      return null;
    }
    sa = {
      client_email: parsed.client_email.trim(),
      private_key: parsed.private_key,
      token_uri:
        typeof parsed.token_uri === 'string' &&
        /^https:\/\/oauth2\.googleapis\.com\//i.test(parsed.token_uri)
          ? parsed.token_uri
          : GOOGLE_OAUTH_TOKEN_URL,
    };
  } catch {
    return null;
  }

  const nowMs = Date.now();
  const cacheKey = `${sa.client_email}:${GOOGLE_SHEETS_API_SCOPE}`;
  if (
    cachedSheetsToken &&
    cachedSheetsToken.cacheKey === cacheKey &&
    cachedSheetsToken.expiresAtMs - nowMs > 60_000
  ) {
    return cachedSheetsToken.accessToken;
  }

  const iat = Math.floor(nowMs / 1000);
  const exp = iat + 3600;
  const headerB64 = base64UrlEncodeString(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimB64 = base64UrlEncodeString(
    JSON.stringify({
      iss: sa.client_email,
      scope: GOOGLE_SHEETS_API_SCOPE,
      aud: sa.token_uri || GOOGLE_OAUTH_TOKEN_URL,
      iat,
      exp,
    })
  );
  const signingInput = `${headerB64}.${claimB64}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signatureBuf = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const assertion = `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(signatureBuf))}`;

  const tokenResp = await fetch(sa.token_uri || GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!tokenResp.ok) {
    const errText = await tokenResp.text().catch(() => '');
    throw new SheetsApiError(
      tokenResp.status,
      `Google Sheets OAuth token exchange failed (HTTP ${tokenResp.status}): ${errText.slice(0, 160)}`,
      tokenResp.status === 429 || tokenResp.status >= 500
    );
  }

  const tokenData = (await tokenResp.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
  };
  if (!tokenData.access_token) {
    throw new SheetsApiError(502, 'Google Sheets OAuth response missing access_token.', true);
  }

  const expiresInMs = Math.max(60, Number(tokenData.expires_in || 3600)) * 1000;
  cachedSheetsToken = {
    cacheKey,
    accessToken: tokenData.access_token,
    expiresAtMs: nowMs + expiresInMs,
  };
  return tokenData.access_token;
}

export function clearGoogleSheetsTokenCacheForTest(): void {
  cachedSheetsToken = null;
}

function escapeSheetRange(tabName: string, a1SubRange?: string): string {
  const escaped = tabName.replace(/'/g, "''");
  const quoted = `'${escaped}'`;
  return a1SubRange ? `${quoted}!${a1SubRange}` : quoted;
}

export interface SheetsHttpClient {
  getSpreadsheetMeta(): Promise<{ title: string; sheetTitles: string[] }>;
  getValues(tabName: string, a1Range: string, renderOption?: 'FORMATTED_VALUE' | 'UNFORMATTED_VALUE' | 'FORMULA'): Promise<unknown[][]>;
  batchUpdateValues(data: Array<{ range: string; values: unknown[][] }>, valueInputOption?: 'USER_ENTERED' | 'RAW'): Promise<void>;
}

/**
 * Creates a thin Google Sheets API v4 REST client authenticated via Service Account bearer token.
 */
export function createGoogleSheetsClient(
  spreadsheetId: string,
  accessToken: string,
  fetchFn: typeof fetch = fetch
): SheetsHttpClient {
  async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetchFn(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          ...(init?.headers || {}),
        },
        signal: AbortSignal.timeout(SHEETS_FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      throw new SheetsApiError(
        0,
        err instanceof Error ? `Google Sheets network error: ${err.message.slice(0, 160)}` : 'Google Sheets network error',
        true
      );
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let formattedDetail = errText.slice(0, 320);
      try {
        const parsed = JSON.parse(errText) as {
          error?: {
            status?: string;
            message?: string;
            details?: Array<{ reason?: string; metadata?: Record<string, string> }>;
          };
        };
        const apiErr = parsed?.error;
        if (apiErr && typeof apiErr === 'object') {
          const parts: string[] = [];
          if (typeof apiErr.status === 'string' && apiErr.status.trim()) {
            parts.push(apiErr.status.trim());
          }
          const reasons = (apiErr.details || [])
            .map((d) => (typeof d?.reason === 'string' ? d.reason.trim() : ''))
            .filter(Boolean);
          if (reasons.length > 0) {
            parts.push(`reason=${reasons.join(',')}`);
          }
          if (typeof apiErr.message === 'string' && apiErr.message.trim()) {
            parts.push(apiErr.message.trim());
          }
          if (parts.length > 0) {
            formattedDetail = parts.join(' - ').slice(0, 360);
          }
        }
      } catch {
        // Keep truncated plain-text error response
      }
      throw new SheetsApiError(
        res.status,
        `Google Sheets API error (HTTP ${res.status}): ${formattedDetail}`,
        res.status === 429 || res.status >= 500
      );
    }
    return (await res.json()) as T;
  }

  return {
    async getSpreadsheetMeta() {
      const qs = new URLSearchParams({ fields: 'properties.title,sheets.properties.title' });
      const data = await requestJson<{
        properties?: { title?: string };
        sheets?: Array<{ properties?: { title?: string } }>;
      }>(`${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}?${qs.toString()}`);
      return {
        title: data.properties?.title || '',
        sheetTitles: (data.sheets || [])
          .map((s) => s.properties?.title || '')
          .filter(Boolean),
      };
    },

    async getValues(tabName, a1Range, renderOption = 'FORMATTED_VALUE') {
      const fullRange = escapeSheetRange(tabName, a1Range);
      const qs = new URLSearchParams({ valueRenderOption: renderOption });
      const data = await requestJson<{ values?: unknown[][] }>(
        `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(fullRange)}?${qs.toString()}`
      );
      return Array.isArray(data.values) ? data.values : [];
    },

    async batchUpdateValues(dataEntries, valueInputOption = 'USER_ENTERED') {
      if (dataEntries.length === 0) return;
      await requestJson(`${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`, {
        method: 'POST',
        body: JSON.stringify({
          valueInputOption,
          data: dataEntries,
        }),
      });
    },
  };
}

export interface SheetTabInspection {
  tabName: string;
  exists: boolean;
  headerRowNumber?: number;
  headers?: string[];
  formulaColumns?: string[];
  mappedFields?: Record<string, string>;
  keyColumn?: string;
  paymentsColumnJPreserved?: boolean;
  /** @deprecated Backward-compatible alias for older clients; checks Column J (index 9). */
  paymentsColumnIPreserved?: boolean;
  dataRowCount?: number;
}

/**
 * READ-ONLY workbook inspector: confirms exact tabs exist, discovers header rows,
 * identifies formula columns (protected from overwrites), and returns mapped A1 letters.
 */
export async function inspectWorkbookStructure(
  client: SheetsHttpClient
): Promise<{
  title: string;
  foundTabs: string[];
  missingTabs: string[];
  tabs: SheetTabInspection[];
}> {
  const meta = await client.getSpreadsheetMeta();
  const titleSet = new Set(meta.sheetTitles);
  const missingTabs = ALL_EXPECTED_SHEET_TABS.filter((t) => !titleSet.has(t));

  const tabs: SheetTabInspection[] = [];
  for (const tabName of ALL_EXPECTED_SHEET_TABS) {
    if (!titleSet.has(tabName)) {
      tabs.push({ tabName, exists: false });
      continue;
    }

    if (
      tabName === SHEET_TABS.CUSTOMERS ||
      tabName === SHEET_TABS.PAYMENTS ||
      tabName === SHEET_TABS.MEMBERSHIP_HISTORY
    ) {
      const [values, formulas] = await Promise.all([
        client.getValues(tabName, 'A1:AZ20', 'FORMATTED_VALUE'),
        client.getValues(tabName, 'A1:AZ20', 'FORMULA'),
      ]);
      const colMap = buildDynamicColumnMap(tabName, values, formulas);
      const mappedFields: Record<string, string> = {};
      for (const [k, idx] of Object.entries(colMap.fieldToCol)) {
        mappedFields[k] = columnIndexToA1(idx);
      }
      const inspection: SheetTabInspection = {
        tabName,
        exists: true,
        headerRowNumber: colMap.headerRowIndex + 1,
        headers: colMap.headers,
        formulaColumns: colMap.formulaColumns.map(columnIndexToA1),
        mappedFields,
        keyColumn: colMap.keyColumnIndex >= 0 ? columnIndexToA1(colMap.keyColumnIndex) : undefined,
        dataRowCount: Math.max(0, values.length - (colMap.headerRowIndex + 1)),
      };
      if (tabName === SHEET_TABS.PAYMENTS) {
        const isColumnJPreserved =
          colMap.fieldToCol.paymentMethod === PAYMENTS_PAYMENT_METHOD_COL_INDEX;
        inspection.paymentsColumnJPreserved = isColumnJPreserved;
        inspection.paymentsColumnIPreserved = isColumnJPreserved;
      }
      tabs.push(inspection);
    } else {
      const sample = await client.getValues(tabName, 'A1:Z10', 'FORMULA');
      const formulaCols = new Set<string>();
      for (const row of sample) {
        if (!Array.isArray(row)) continue;
        row.forEach((cell, idx) => {
          if (typeof cell === 'string' && cell.trim().startsWith('=')) {
            formulaCols.add(columnIndexToA1(idx));
          }
        });
      }
      tabs.push({
        tabName,
        exists: true,
        formulaColumns: Array.from(formulaCols),
      });
    }
  }

  return {
    title: meta.title,
    foundTabs: meta.sheetTitles,
    missingTabs,
    tabs,
  };
}

/**
 * Loads dynamic column map and existing key->rowNumber index for a writable tab.
 */
export async function loadTabIndex(
  client: SheetsHttpClient,
  tabName:
    | typeof SHEET_TABS.CUSTOMERS
    | typeof SHEET_TABS.PAYMENTS
    | typeof SHEET_TABS.MEMBERSHIP_HISTORY
): Promise<{
  colMap: DiscoveredSheetColumnMap;
  keyToRowNumber: Map<string, number>;
  nextEmptyRowNumber: number;
}> {
  const [headerSample, formulaSample] = await Promise.all([
    client.getValues(tabName, 'A1:AZ20', 'FORMATTED_VALUE'),
    client.getValues(tabName, 'A1:AZ50', 'FORMULA'),
  ]);
  const colMap = buildDynamicColumnMap(tabName, headerSample, formulaSample);
  if (colMap.keyColumnIndex < 0) {
    throw new SheetsApiError(
      422,
      `Could not find primary key column in "${tabName}" header row (row ${colMap.headerRowIndex + 1}).`,
      false
    );
  }

  const keyColLetter = columnIndexToA1(colMap.keyColumnIndex);
  const startDataRow = colMap.headerRowIndex + 2; // 1-based sheet row
  const keyColumnValues = await client.getValues(
    tabName,
    `${keyColLetter}${startDataRow}:${keyColLetter}`,
    'FORMATTED_VALUE'
  );

  const keyToRowNumber = new Map<string, number>();
  let lastOccupiedOffset = -1;
  for (let i = 0; i < keyColumnValues.length; i++) {
    const raw = Array.isArray(keyColumnValues[i]) ? String(keyColumnValues[i][0] ?? '').trim() : '';
    if (raw) {
      keyToRowNumber.set(raw, startDataRow + i);
      lastOccupiedOffset = i;
    }
  }

  return {
    colMap,
    keyToRowNumber,
    nextEmptyRowNumber: startDataRow + lastOccupiedOffset + 1,
  };
}

/**
 * Writes ONLY mapped, non-formula individual cells using `values:batchUpdate`,
 * guaranteeing existing formulas, formatting, and unrelated columns remain completely intact.
 */
export async function upsertRowCells(
  client: SheetsHttpClient,
  tabName: string,
  rowNumber: number,
  writes: SheetCellWrite[],
  formulaColumns: number[]
): Promise<void> {
  const formulaSet = new Set(formulaColumns);
  const batchData: Array<{ range: string; values: unknown[][] }> = [];
  for (const cell of writes) {
    if (formulaSet.has(cell.colIndex)) continue;
    const colLetter = columnIndexToA1(cell.colIndex);
    batchData.push({
      range: escapeSheetRange(tabName, `${colLetter}${rowNumber}`),
      values: [[cell.value]],
    });
  }
  await client.batchUpdateValues(batchData, 'USER_ENTERED');
}

export async function upsertCustomerToSheet(
  client: SheetsHttpClient,
  user: Partial<UserProfile>,
  userSubscriptions: MembershipSubscription[],
  opts?: { now?: Date; fallbackPlans?: MembershipPlan[]; dryRun?: boolean }
): Promise<'created' | 'updated' | 'skipped'> {
  const uid = String(user.uid || '').trim();
  if (!uid) return 'skipped';

  const index = await loadTabIndex(client, SHEET_TABS.CUSTOMERS);
  const { keyValue, writes } = buildCustomerSheetRowWrites(index.colMap, user, userSubscriptions, opts);
  if (!keyValue || writes.length === 0) return 'skipped';

  const existingRow = index.keyToRowNumber.get(keyValue);
  if (opts?.dryRun) {
    return existingRow ? 'updated' : 'created';
  }
  const targetRow = existingRow ?? index.nextEmptyRowNumber;
  await upsertRowCells(client, SHEET_TABS.CUSTOMERS, targetRow, writes, index.colMap.formulaColumns);
  return existingRow ? 'updated' : 'created';
}

export type CustomerNameOnlySheetResult =
  | 'updated'
  | 'skipped_not_found'
  | 'skipped_no_name_col'
  | 'skipped_formula_col'
  | 'skipped_invalid';

/**
 * Updates ONLY the customer's Name cell in an existing `Customers` tab row matched
 * by permanent Customer ID / Firebase UID.
 * - Never appends a new row when the UID is absent.
 * - Never modifies email, status, plan, tier, dates, updatedAt, or any other column.
 * - Never overwrites a formula column.
 */
export async function updateCustomerNameOnlyInSheet(
  client: SheetsHttpClient,
  uid: string,
  displayName: string,
  opts?: { dryRun?: boolean }
): Promise<{ status: CustomerNameOnlySheetResult; rowNumber?: number; colLetter?: string }> {
  const cleanUid = String(uid || '').trim();
  const cleanName = String(displayName || '').trim();
  if (!cleanUid || !cleanName) {
    return { status: 'skipped_invalid' };
  }

  const index = await loadTabIndex(client, SHEET_TABS.CUSTOMERS);
  const nameColIndex = index.colMap.fieldToCol.name;
  if (typeof nameColIndex !== 'number' || nameColIndex < 0) {
    return { status: 'skipped_no_name_col' };
  }
  if (index.colMap.formulaColumns.includes(nameColIndex)) {
    return { status: 'skipped_formula_col' };
  }

  const existingRow = index.keyToRowNumber.get(cleanUid);
  if (!existingRow) {
    return { status: 'skipped_not_found' };
  }

  const colLetter = columnIndexToA1(nameColIndex);
  if (opts?.dryRun) {
    return { status: 'updated', rowNumber: existingRow, colLetter };
  }

  const safeValue = sanitizeSheetText(cleanName);
  await upsertRowCells(
    client,
    SHEET_TABS.CUSTOMERS,
    existingRow,
    [{ colIndex: nameColIndex, value: safeValue }],
    index.colMap.formulaColumns
  );
  return { status: 'updated', rowNumber: existingRow, colLetter };
}

export async function upsertPaymentToSheet(
  client: SheetsHttpClient,
  sub: Partial<MembershipSubscription>,
  opts?: { now?: Date; dryRun?: boolean }
): Promise<'created' | 'updated' | 'skipped'> {
  const subId = String(sub.id || '').trim();
  if (!subId) return 'skipped';

  const index = await loadTabIndex(client, SHEET_TABS.PAYMENTS);
  const { keyValue, writes } = buildPaymentSheetRowWrites(index.colMap, sub, opts);
  if (!keyValue || writes.length === 0) return 'skipped';

  const existingRow = index.keyToRowNumber.get(keyValue);
  if (opts?.dryRun) {
    return existingRow ? 'updated' : 'created';
  }
  const targetRow = existingRow ?? index.nextEmptyRowNumber;
  await upsertRowCells(client, SHEET_TABS.PAYMENTS, targetRow, writes, index.colMap.formulaColumns);
  return existingRow ? 'updated' : 'created';
}

export async function upsertMembershipHistoryEventToSheet(
  client: SheetsHttpClient,
  event: MembershipHistoryEventPayload,
  opts?: { dryRun?: boolean }
): Promise<'created' | 'updated' | 'skipped'> {
  if (!event.eventId) return 'skipped';
  const index = await loadTabIndex(client, SHEET_TABS.MEMBERSHIP_HISTORY);
  const existingRow = index.keyToRowNumber.get(event.eventId);
  // History events are strictly idempotent — never duplicate an existing eventId.
  if (existingRow) return 'skipped';

  const { writes } = buildMembershipHistorySheetRowWrites(index.colMap, event);
  if (writes.length === 0) return 'skipped';
  if (opts?.dryRun) return 'created';

  await upsertRowCells(
    client,
    SHEET_TABS.MEMBERSHIP_HISTORY,
    index.nextEmptyRowNumber,
    writes,
    index.colMap.formulaColumns
  );
  return 'created';
}
