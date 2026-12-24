import {
  getWorkerAdminEmail,
  type StoredAdminEmailConfig,
  type WorkerEnv,
} from './types.ts';
import {
  base64UrlToBytes,
  escapeHtml,
  isValidEmailAddress,
} from './paymentValidation.ts';
import { getGmailConfigDiagnostics, sendEmailViaGmailApi } from './gmail.ts';
import { stateKvGet, stateKvSet } from './stateClient.ts';

const ADMIN_EMAIL_CONFIG_KV_KEY = 'setting:admin_email_config';

export interface EmailSetupDiagnostics {
  deliveryProvider: 'gmail-api';
  gmailSendConfigured: boolean;
  gmailConnected: boolean;
  gmailSendScopeGranted: boolean;
  gmailReconnectRequired: boolean;
  connectedEmail?: string;
  fromEmail: string;
  adminNotificationEmail: string;
  enabled: boolean;
  requiredScopes: string[];
  missingEnvVars: string[];
  setupSteps: string[];
}

export async function readAdminEmailConfig(env: WorkerEnv): Promise<StoredAdminEmailConfig> {
  const envEmail = (env.ADMIN_NOTIFICATION_EMAIL || '').trim();
  const gmailDiag = await getGmailConfigDiagnostics(env);
  const connectedEmail = (gmailDiag.connectedEmail || '').trim();
  const adminEmail = getWorkerAdminEmail(env);

  const fallbackEmail = isValidEmailAddress(envEmail)
    ? envEmail
    : isValidEmailAddress(connectedEmail)
      ? connectedEmail
      : isValidEmailAddress(adminEmail)
        ? adminEmail
        : 'tzhplayer6@gmail.com';

  const saved = await stateKvGet<StoredAdminEmailConfig>(env, ADMIN_EMAIL_CONFIG_KV_KEY).catch(
    () => null
  );
  if (saved && isValidEmailAddress(String(saved.notificationEmail || ''))) {
    return {
      notificationEmail: String(saved.notificationEmail).trim(),
      enabled: saved.enabled !== false,
      updatedAt: typeof saved.updatedAt === 'string' ? saved.updatedAt : '',
      updatedBy: typeof saved.updatedBy === 'string' ? saved.updatedBy : undefined,
    };
  }

  return {
    notificationEmail: fallbackEmail,
    enabled: true,
    updatedAt: '',
  };
}

export async function writeAdminEmailConfig(
  env: WorkerEnv,
  config: StoredAdminEmailConfig
): Promise<void> {
  await stateKvSet(env, ADMIN_EMAIL_CONFIG_KV_KEY, config);
}

export async function getEmailSetupDiagnostics(env: WorkerEnv): Promise<EmailSetupDiagnostics> {
  const cfg = await readAdminEmailConfig(env);
  const gmailDiag = await getGmailConfigDiagnostics(env);

  const missingEnvVars = [...gmailDiag.missingEnvVars];
  const setupSteps = [...gmailDiag.setupSteps];
  if (gmailDiag.readyToSend && !cfg.enabled) {
    setupSteps.push(
      'Payment notification emails are currently paused in Admin Settings. Enable notifications to deliver payment screenshots automatically.'
    );
  }

  return {
    deliveryProvider: 'gmail-api',
    gmailSendConfigured: gmailDiag.readyToSend,
    gmailConnected: gmailDiag.oauthSessionConnected || gmailDiag.refreshTokenEnvConfigured,
    gmailSendScopeGranted: gmailDiag.sendScopeGranted,
    gmailReconnectRequired: gmailDiag.reconnectRequired,
    connectedEmail: gmailDiag.connectedEmail,
    fromEmail: gmailDiag.connectedEmail || cfg.notificationEmail,
    adminNotificationEmail: cfg.notificationEmail,
    enabled: cfg.enabled,
    requiredScopes: gmailDiag.requiredScopes,
    missingEnvVars,
    setupSteps,
  };
}

const SAMPLE_TEST_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

export async function sendTestNotificationEmail(
  env: WorkerEnv,
  recipientEmail: string,
  adminDashboardUrl: string,
  triggeredByEmail: string
) {
  const cleanRecipient = recipientEmail.replace(/[\r\n\0]+/g, ' ').trim();
  if (!isValidEmailAddress(cleanRecipient)) {
    return {
      ok: false,
      recipient: cleanRecipient,
      error: 'Configured Admin notification email address is invalid.',
    };
  }

  const sampleBytes = base64UrlToBytes(
    SAMPLE_TEST_PNG_BASE64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
  );
  const nowIso = new Date().toISOString();

  return sendEmailViaGmailApi(env, {
    to: cleanRecipient,
    subject: 'English Paradise – New Lifetime Membership Payment Request (Test Email)',
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; max-width: 600px; margin: 0 auto; padding: 20px;">
        <h2 style="color: #0F2342; margin-top: 0;">English Paradise Payment Email Notification Test</h2>
        <p style="font-size: 14px; color: #334155;">
          This is a live verification test sent via your connected Admin Gmail API by <strong>${escapeHtml(triggeredByEmail)}</strong> at <code>${escapeHtml(nowIso)}</code>.
        </p>
        <p style="font-size: 14px; color: #334155;">
          A sample PNG attachment (<code>test-payment-screenshot.png</code>) is included to confirm in-memory screenshot attachment delivery directly to your Admin Gmail inbox.
        </p>
        <a href="${escapeHtml(adminDashboardUrl)}" style="display: inline-block; background: #0F2342; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 13px; padding: 10px 16px; border-radius: 8px;">
          Open Admin Membership Requests
        </a>
      </div>
    `,
    text: [
      'English Paradise Payment Email Notification Test',
      `Triggered by: ${triggeredByEmail}`,
      `Timestamp: ${nowIso}`,
      `Admin Dashboard: ${adminDashboardUrl}`,
      'Sample attachment included: test-payment-screenshot.png',
    ].join('\n'),
    attachment: {
      filename: 'test-payment-screenshot.png',
      bytes: sampleBytes,
      mimeType: 'image/png',
    },
  });
}
