import fs from 'fs';
import path from 'path';
import type { Request } from 'express';
import { ADMIN_EMAIL } from './auth.ts';
import {
  getGmailConfigDiagnostics,
  sendEmailViaGmailApi,
} from './gmail.ts';

export const MAX_PAYMENT_SCREENSHOT_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_PAYMENT_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
export const ALLOWED_PAYMENT_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const PRIVATE_EMAIL_CONFIG_PATH = process.env.VERCEL
  ? path.resolve('/tmp', 'eclub4u-admin-email-config.json')
  : path.resolve(process.cwd(), 'uploads', 'private', 'admin-email-config.json');

export interface StoredAdminEmailConfig {
  notificationEmail: string;
  enabled: boolean;
  updatedAt: string;
  updatedBy?: string;
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmailAddress(email: string): boolean {
  const clean = email.trim();
  return clean.length >= 3 && clean.length <= 200 && SIMPLE_EMAIL_RE.test(clean);
}

function stripHeaderControls(value: string): string {
  return value.replace(/[\r\n\0]+/g, ' ').trim();
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function validatePaymentScreenshotBuffer(
  buffer: Buffer,
  originalName: string,
  mimeType: string
): { valid: true; ext: string; normalizedMime: string } | { valid: false; error: string } {
  if (!buffer || buffer.length === 0) {
    return { valid: false, error: 'Payment screenshot file is empty.' };
  }
  if (buffer.length > MAX_PAYMENT_SCREENSHOT_BYTES) {
    return {
      valid: false,
      error: 'Payment screenshot exceeds the 5 MB maximum file size limit.',
    };
  }

  const ext = path.extname(originalName || '').toLowerCase();
  const mime = (mimeType || '').toLowerCase();
  if (!ALLOWED_PAYMENT_IMAGE_EXTENSIONS.has(ext) && !ALLOWED_PAYMENT_IMAGE_MIMES.has(mime)) {
    return {
      valid: false,
      error: 'Unsupported image format. Allowed formats: JPG, JPEG, PNG, and WebP.',
    };
  }

  const isJpeg =
    buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;
  const isWebp =
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  if (isJpeg) {
    return { valid: true, ext: ext === '.jpeg' ? '.jpeg' : '.jpg', normalizedMime: 'image/jpeg' };
  }
  if (isPng) {
    return { valid: true, ext: '.png', normalizedMime: 'image/png' };
  }
  if (isWebp) {
    return { valid: true, ext: '.webp', normalizedMime: 'image/webp' };
  }

  return {
    valid: false,
    error: 'The uploaded file is not a valid JPG, PNG, or WebP image.',
  };
}

export function readServerAdminEmailConfig(): StoredAdminEmailConfig {
  const envEmail = (process.env.ADMIN_NOTIFICATION_EMAIL || '').trim();
  const connectedEmail = (getGmailConfigDiagnostics().connectedEmail || '').trim();
  const fallbackEmail = isValidEmailAddress(envEmail)
    ? envEmail
    : isValidEmailAddress(connectedEmail)
      ? connectedEmail
      : isValidEmailAddress(ADMIN_EMAIL)
        ? ADMIN_EMAIL
        : 'tzhplayer6@gmail.com';

  try {
    if (fs.existsSync(PRIVATE_EMAIL_CONFIG_PATH)) {
      const raw = fs.readFileSync(PRIVATE_EMAIL_CONFIG_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredAdminEmailConfig>;
      if (parsed && isValidEmailAddress(String(parsed.notificationEmail || ''))) {
        return {
          notificationEmail: String(parsed.notificationEmail).trim(),
          enabled: parsed.enabled !== false,
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
          updatedBy: typeof parsed.updatedBy === 'string' ? parsed.updatedBy : undefined,
        };
      }
    }
  } catch {
    // Fall back to env/default if file unreadable
  }

  return {
    notificationEmail: fallbackEmail,
    enabled: true,
    updatedAt: '',
  };
}

export function writeServerAdminEmailConfig(config: StoredAdminEmailConfig): void {
  const dir = path.dirname(PRIVATE_EMAIL_CONFIG_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(PRIVATE_EMAIL_CONFIG_PATH, JSON.stringify(config, null, 2), 'utf8');
}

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

export function getEmailSetupDiagnostics(): EmailSetupDiagnostics {
  const cfg = readServerAdminEmailConfig();
  const gmailDiag = getGmailConfigDiagnostics();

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

export function resolveAppBaseUrl(req?: Request): string {
  const envUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl && envUrl !== 'MY_APP_URL' && /^https?:\/\//i.test(envUrl)) {
    return envUrl;
  }
  if (req) {
    const proto =
      (typeof req.headers['x-forwarded-proto'] === 'string'
        ? req.headers['x-forwarded-proto'].split(',')[0].trim()
        : '') || req.protocol || 'https';
    const host =
      (typeof req.headers['x-forwarded-host'] === 'string'
        ? req.headers['x-forwarded-host'].split(',')[0].trim()
        : '') || req.get('host');
    if (host) {
      return `${proto}://${host}`;
    }
  }
  return 'http://localhost:3000';
}

export interface PaymentEmailPayload {
  subscriptionId: string;
  planId: string;
  planName: string;
  durationLabel: string;
  studentName: string;
  studentEmail: string;
  transactionId?: string;
  paymentDate: string;
  submittedAt: string;
  amount: number;
  currency: string;
  paymentMethod?: string;
  adminDashboardUrl: string;
  screenshot?: {
    buffer: Buffer;
    filename: string;
    mimeType: string;
  };
}

export interface EmailSendResult {
  ok: boolean;
  emailId?: string;
  recipient: string;
  fromEmail?: string;
  httpStatus?: number;
  error?: string;
  reconnectRequired?: boolean;
  missingEnvVars?: string[];
  setupSteps?: string[];
}

async function sendViaGmail(params: {
  to: string;
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  attachment?: {
    filename: string;
    buffer: Buffer;
    mimeType: string;
  };
}): Promise<EmailSendResult> {
  const cleanRecipient = stripHeaderControls(params.to);

  if (!isValidEmailAddress(cleanRecipient)) {
    return {
      ok: false,
      recipient: cleanRecipient,
      error: 'Configured Admin notification email address is invalid.',
    };
  }

  return sendEmailViaGmailApi({
    to: cleanRecipient,
    replyTo: params.replyTo && isValidEmailAddress(params.replyTo) ? stripHeaderControls(params.replyTo) : undefined,
    subject: stripHeaderControls(params.subject),
    html: params.html,
    text: params.text,
    attachment: params.attachment,
  });
}

export async function sendPaymentNotificationEmail(
  payload: PaymentEmailPayload
): Promise<EmailSendResult> {
  const cfg = readServerAdminEmailConfig();
  if (!cfg.enabled) {
    return {
      ok: false,
      recipient: cfg.notificationEmail,
      error: 'Admin payment email notifications are currently paused in Admin Settings.',
    };
  }

  const isLifetime = payload.planId === 'plan_lifetime';
  const subject = isLifetime
    ? 'English Paradise – New Lifetime Membership Payment Request'
    : `English Paradise – New ${stripHeaderControls(payload.planName)} Payment Request`;

  const amountLabel = `${Number(payload.amount).toLocaleString()} ${payload.currency}`;
  const reviewUrl = payload.adminDashboardUrl;

  const textLines = [
    'English Paradise — New Membership Payment Request',
    '====================================================',
    `Status: PENDING ADMIN VERIFICATION (Not yet approved)`,
    '',
    `Student Name: ${payload.studentName}`,
    `Student Email: ${payload.studentEmail}`,
    `Plan: ${payload.planName}${payload.durationLabel ? ` (${payload.durationLabel})` : ''}`,
    `Amount: ${amountLabel}`,
    payload.transactionId ? `Transaction ID / Reference: ${payload.transactionId}` : '',
    `Payment Date: ${payload.paymentDate}`,
    payload.paymentMethod ? `Payment Method: ${payload.paymentMethod}` : '',
    `Submission Date: ${payload.submittedAt}`,
    `Payment Request ID: ${payload.subscriptionId}`,
    `Payment Screenshot Attached: ${payload.screenshot ? `Yes (${payload.screenshot.filename})` : 'No'}`,
    '',
    `Review & Approve in Admin Dashboard:`,
    reviewUrl,
  ].filter(Boolean);

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; max-width: 640px; margin: 0 auto; padding: 24px; background: #f8fafc;">
      <div style="background: #0F2342; color: #ffffff; padding: 20px 24px; border-radius: 12px 12px 0 0;">
        <div style="font-size: 12px; font-weight: 700; color: #f59e0b; letter-spacing: 0.06em; text-transform: uppercase;">
          Pending Verification
        </div>
        <h1 style="margin: 6px 0 0; font-size: 20px; line-height: 1.3;">
          ${escapeHtml(subject)}
        </h1>
      </div>
      <div style="background: #ffffff; border: 1px solid #e2e8f0; border-top: none; border-radius: 0 0 12px 12px; padding: 24px;">
        <p style="margin: 0 0 16px; font-size: 14px; color: #334155;">
          A student submitted a membership payment verification request. This account remains <strong>pending</strong> until you verify the attached screenshot and approve it in the Admin Dashboard.
        </p>
        <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 20px;">
          <tr>
            <td style="padding: 8px 0; color: #64748b; width: 42%; border-bottom: 1px solid #f1f5f9;">Student Name</td>
            <td style="padding: 8px 0; font-weight: 600; border-bottom: 1px solid #f1f5f9;">${escapeHtml(payload.studentName)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #64748b; border-bottom: 1px solid #f1f5f9;">Student Email</td>
            <td style="padding: 8px 0; border-bottom: 1px solid #f1f5f9;">${escapeHtml(payload.studentEmail)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #64748b; border-bottom: 1px solid #f1f5f9;">Plan</td>
            <td style="padding: 8px 0; font-weight: 600; border-bottom: 1px solid #f1f5f9;">${escapeHtml(payload.planName)}${payload.durationLabel ? ` (${escapeHtml(payload.durationLabel)})` : ''}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #64748b; border-bottom: 1px solid #f1f5f9;">Amount</td>
            <td style="padding: 8px 0; font-weight: 700; color: #0f2342; border-bottom: 1px solid #f1f5f9;">${escapeHtml(amountLabel)}</td>
          </tr>
          ${
            payload.transactionId
              ? `<tr>
            <td style="padding: 8px 0; color: #64748b; border-bottom: 1px solid #f1f5f9;">Transaction ID</td>
            <td style="padding: 8px 0; font-family: ui-monospace, monospace; font-weight: 700; border-bottom: 1px solid #f1f5f9;">${escapeHtml(payload.transactionId)}</td>
          </tr>`
              : ''
          }
          <tr>
            <td style="padding: 8px 0; color: #64748b; border-bottom: 1px solid #f1f5f9;">Payment Date</td>
            <td style="padding: 8px 0; border-bottom: 1px solid #f1f5f9;">${escapeHtml(payload.paymentDate)}</td>
          </tr>
          ${
            payload.paymentMethod
              ? `<tr>
            <td style="padding: 8px 0; color: #64748b; border-bottom: 1px solid #f1f5f9;">Payment Method</td>
            <td style="padding: 8px 0; border-bottom: 1px solid #f1f5f9;">${escapeHtml(payload.paymentMethod)}</td>
          </tr>`
              : ''
          }
          <tr>
            <td style="padding: 8px 0; color: #64748b; border-bottom: 1px solid #f1f5f9;">Submission Date</td>
            <td style="padding: 8px 0; border-bottom: 1px solid #f1f5f9;">${escapeHtml(payload.submittedAt)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #64748b; border-bottom: 1px solid #f1f5f9;">Payment Request ID</td>
            <td style="padding: 8px 0; font-family: ui-monospace, monospace; font-size: 12px; border-bottom: 1px solid #f1f5f9;">${escapeHtml(payload.subscriptionId)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #64748b;">Screenshot</td>
            <td style="padding: 8px 0; font-weight: 600;">${
              payload.screenshot
                ? `Attached (${escapeHtml(payload.screenshot.filename)})`
                : 'Not attached'
            }</td>
          </tr>
        </table>
        <a href="${escapeHtml(reviewUrl)}" style="display: inline-block; background: #d97706; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 14px; padding: 12px 20px; border-radius: 8px;">
          Review Payment Request in Admin Dashboard
        </a>
        <p style="margin: 16px 0 0; font-size: 12px; color: #64748b;">
          Direct link: <a href="${escapeHtml(reviewUrl)}" style="color: #1d4ed8;">${escapeHtml(reviewUrl)}</a>
        </p>
      </div>
    </div>
  `;

  return sendViaGmail({
    to: cfg.notificationEmail,
    replyTo: payload.studentEmail,
    subject,
    html,
    text: textLines.join('\n'),
    attachment: payload.screenshot,
  });
}

// 1x1 transparent valid PNG sample receipt attachment for verifying email attachment delivery
const SAMPLE_TEST_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

export async function sendTestNotificationEmail(
  recipientEmail: string,
  adminDashboardUrl: string,
  triggeredByEmail: string
): Promise<EmailSendResult> {
  const sampleBuffer = Buffer.from(SAMPLE_TEST_PNG_BASE64, 'base64');
  const nowIso = new Date().toISOString();
  const subject = 'English Paradise – New Lifetime Membership Payment Request (Test Email)';

  return sendViaGmail({
    to: recipientEmail,
    subject,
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
      buffer: sampleBuffer,
      mimeType: 'image/png',
    },
  });
}
