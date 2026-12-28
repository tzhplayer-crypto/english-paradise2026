import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import worker from '../worker/index.ts';
import { base64UrlEncode } from '../worker/webPush.ts';
import {
  TELEGRAM_MAX_MESSAGE_LENGTH,
  TELEGRAM_MAX_PHOTO_BYTES,
  buildWritingTelegramMessages,
  extractPrivateImageKitWritingPath,
  getPublicWritingTelegramStatus,
  resolveWritingTelegramConfig,
  sanitizeWritingTelegramError,
  selectTelegramAttachmentMethod,
  sendWritingTextMessagesToTelegram,
} from '../server/writingTelegram.ts';

const TEST_PROJECT_ID = 'gen-lang-client-0307998828';
const TEST_DB_ID = 'ai-studio-47e56bec-009f-4b38-90d4-91910b935708';
const TEST_ADMIN_EMAIL = 'tzhplayer6@gmail.com';
const API_ORIGIN = 'https://english-paradise-api.tzhplayer6.workers.dev';
const FAKE_BOT_TOKEN = '999888777:AAFakeBotTokenSecretNeverLeak123456';
const FAKE_PAYMENT_GROUP_ID = '-1001111111111';
const FAKE_WRITING_GROUP_ID = '-1002222222222';
const FAKE_IK_PRIVATE_KEY = 'private_writing_tg_secret_never_leak';

const VALID_PDF_BYTES = new TextEncoder().encode(
  '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n'
);
const VALID_DOCX_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);
const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

function arrayBufferToPem(buf, label) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g) || [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

let cachedHarnessPromise = null;
function getHarness() {
  if (!cachedHarnessPromise) {
    cachedHarnessPromise = (async () => {
      const kid = 'writing-tg-test-kid-1';
      const [firebaseRsa, saRsa] = await Promise.all([
        crypto.subtle.generateKey(
          {
            name: 'RSASSA-PKCS1-v1_5',
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: 'SHA-256',
          },
          true,
          ['sign', 'verify']
        ),
        crypto.subtle.generateKey(
          {
            name: 'RSASSA-PKCS1-v1_5',
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: 'SHA-256',
          },
          true,
          ['sign', 'verify']
        ),
      ]);
      const pubJwk = await crypto.subtle.exportKey('jwk', firebaseRsa.publicKey);
      const jwksPayload = { keys: [{ ...pubJwk, kid, alg: 'RS256', use: 'sig' }] };
      const saPkcs8 = await crypto.subtle.exportKey('pkcs8', saRsa.privateKey);
      const saPrivateKeyPem = arrayBufferToPem(saPkcs8, 'PRIVATE KEY');

      async function signIdToken({ uid, email, emailVerified = true, signInProvider = 'google.com' }) {
        const enc = new TextEncoder();
        const now = Math.floor(Date.now() / 1000);
        const header = base64UrlEncode(
          enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }))
        );
        const claims = {
          iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
          aud: TEST_PROJECT_ID,
          sub: uid,
          user_id: uid,
          email,
          email_verified: emailVerified,
          iat: now - 10,
          exp: now + 3600,
          auth_time: now - 10,
          firebase: { sign_in_provider: signInProvider },
        };
        const payload = base64UrlEncode(enc.encode(JSON.stringify(claims)));
        const sig = new Uint8Array(
          await crypto.subtle.sign(
            'RSASSA-PKCS1-v1_5',
            firebaseRsa.privateKey,
            enc.encode(`${header}.${payload}`)
          )
        );
        return `${header}.${payload}.${base64UrlEncode(sig)}`;
      }

      return { jwksPayload, saPrivateKeyPem, signIdToken };
    })();
  }
  return cachedHarnessPromise;
}

function makeMockDurableObject() {
  const kv = new Map();
  const locks = new Set();
  return {
    idFromName: (name) => name,
    get: () => ({
      fetch: async (req, init = {}) => {
        const url = new URL(typeof req === 'string' ? req : req.url);
        let body = {};
        if (req instanceof Request && req.method === 'POST') {
          body = await req.json().catch(() => ({}));
        } else if (init && typeof init.body === 'string') {
          body = JSON.parse(init.body || '{}');
        }
        if (url.pathname === '/ratelimit/hit') return Response.json({ allowed: true });
        if (url.pathname === '/device/check') return Response.json({ ok: true, allowed: true, hasAnySession: false, status: 'unenrolled' });
        if (url.pathname === '/lock/acquire') {
          if (locks.has(body.lockKey)) return Response.json({ acquired: false });
          locks.add(body.lockKey);
          return Response.json({ acquired: true });
        }
        if (url.pathname === '/lock/release') {
          locks.delete(body.lockKey);
          return Response.json({ ok: true });
        }
        if (url.pathname === '/kv/get') {
          const hit = kv.has(body.key);
          return Response.json({ found: hit, value: hit ? kv.get(body.key) : null });
        }
        if (url.pathname === '/kv/set') {
          kv.set(body.key, body.value);
          return Response.json({ ok: true });
        }
        return Response.json({ ok: true });
      },
    }),
    _locks: locks,
    _kv: kv,
  };
}

function makeEnv(saPrivateKeyPem, overrides = {}) {
  return {
    FIREBASE_PROJECT_ID: TEST_PROJECT_ID,
    FIRESTORE_DATABASE_ID: TEST_DB_ID,
    ADMIN_EMAIL: TEST_ADMIN_EMAIL,
    APP_URL: 'https://english-paradise.example.com',
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      type: 'service_account',
      project_id: TEST_PROJECT_ID,
      client_email: 'firebase-adminsdk@example.iam.gserviceaccount.com',
      private_key: saPrivateKeyPem,
      token_uri: 'https://oauth2.googleapis.com/token',
    }),
    IMAGEKIT_URL_ENDPOINT: 'https://ik.imagekit.io/englishparadise',
    IMAGEKIT_PUBLIC_KEY: 'public_test_key_123',
    IMAGEKIT_PRIVATE_KEY: FAKE_IK_PRIVATE_KEY,
    TELEGRAM_BOT_TOKEN: FAKE_BOT_TOKEN,
    TELEGRAM_GROUP_ID: FAKE_PAYMENT_GROUP_ID,
    TELEGRAM_CHAT_ID: FAKE_PAYMENT_GROUP_ID,
    TELEGRAM_WRITING_GROUP_ID: FAKE_WRITING_GROUP_ID,
    CFO_STATE: makeMockDurableObject(),
    ...overrides,
  };
}

function makeFirestoreUserDoc({ uid, role = 'student', email }) {
  return {
    name: `projects/${TEST_PROJECT_ID}/databases/${TEST_DB_ID}/documents/users/${uid}`,
    fields: {
      uid: { stringValue: uid },
      email: { stringValue: email || `${uid}@example.com` },
      displayName: { stringValue: uid },
      role: { stringValue: role },
      membershipTier: { stringValue: 'lifetime' },
      membershipStatus: { stringValue: 'approved' },
      lifetimeAccess: { booleanValue: true },
    },
  };
}

function makeFirestoreWritingDoc(sub) {
  const fields = {
    id: { stringValue: sub.id },
    lessonId: { stringValue: sub.lessonId || 'lesson-writing-1' },
    lessonTitle: { stringValue: sub.lessonTitle },
    promptTitle: { stringValue: sub.promptTitle || sub.lessonTitle },
    studentId: { stringValue: sub.studentId },
    studentName: { stringValue: sub.studentName },
    studentEmail: { stringValue: sub.studentEmail },
    content: { stringValue: sub.content },
    wordCount: { integerValue: String(sub.wordCount || 42) },
    status: { stringValue: sub.status },
    createdAt: { timestampValue: sub.createdAt || '2026-12-26T10:00:00.000Z' },
    updatedAt: { timestampValue: sub.updatedAt || '2026-12-26T10:05:00.000Z' },
  };
  if (sub.attachmentUrl) fields.attachmentUrl = { stringValue: sub.attachmentUrl };
  if (sub.attachmentFilename) fields.attachmentFilename = { stringValue: sub.attachmentFilename };
  if (sub.attachmentMimeType) fields.attachmentMimeType = { stringValue: sub.attachmentMimeType };
  if (typeof sub.attachmentSizeBytes === 'number') {
    fields.attachmentSizeBytes = { integerValue: String(sub.attachmentSizeBytes) };
  }
  return {
    name: `projects/${TEST_PROJECT_ID}/databases/${TEST_DB_ID}/documents/writingSubmissions/${sub.id}`,
    fields,
  };
}

async function withMockedFetch(handler, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('resolveWritingTelegramConfig isolates group ID and never falls back to payment group ID', () => {
  const missingGroup = resolveWritingTelegramConfig(FAKE_BOT_TOKEN, '');
  assert.equal(missingGroup.configured, false);
  assert.equal(missingGroup.botTokenConfigured, true);
  assert.equal(missingGroup.writingGroupIdConfigured, false);
  assert.match(missingGroup.configError || '', /TELEGRAM_WRITING_GROUP_ID/);

  const missingToken = resolveWritingTelegramConfig('', FAKE_WRITING_GROUP_ID);
  assert.equal(missingToken.configured, false);
  assert.equal(missingToken.writingGroupIdConfigured, true);

  const normalized = resolveWritingTelegramConfig(FAKE_BOT_TOKEN, '1002222222222');
  assert.equal(normalized.configured, true);
  assert.equal(normalized.chatId, '-1002222222222');

  const invalid = resolveWritingTelegramConfig(FAKE_BOT_TOKEN, 'not-a-group-id');
  assert.equal(invalid.configured, false);

  const status = getPublicWritingTelegramStatus(FAKE_BOT_TOKEN, FAKE_WRITING_GROUP_ID);
  assert.equal(status.configured, true);
  assert.equal(status.groupEnvName, 'TELEGRAM_WRITING_GROUP_ID');
  assert.equal(status.usesSeparateGroup, true);
  const serialized = JSON.stringify(status);
  assert.equal(serialized.includes(FAKE_BOT_TOKEN), false);
  assert.equal(serialized.includes(FAKE_WRITING_GROUP_ID), false);

  const redacted = sanitizeWritingTelegramError(
    `POST https://api.telegram.org/bot${FAKE_BOT_TOKEN}/sendMessage chat=${FAKE_WRITING_GROUP_ID} failed`,
    FAKE_BOT_TOKEN,
    FAKE_WRITING_GROUP_ID
  );
  assert.equal(redacted.includes(FAKE_BOT_TOKEN), false);
  assert.equal(redacted.includes(FAKE_WRITING_GROUP_ID), false);
});

test('buildWritingTelegramMessages includes all required fields and splits long essays cleanly', () => {
  const shortMsgs = buildWritingTelegramMessages({
    id: 'sub_short_1',
    lessonTitle: 'Task 2 Opinion Essay',
    promptTitle: 'Technology in Education',
    studentId: 'stu_1',
    studentName: 'Aye Chan',
    studentEmail: 'ayechan@example.com',
    content: 'Education benefits greatly from balanced technology use.',
    wordCount: 7,
    attachmentUrl: '/api/private/writing-attachments/ik-eclub4u%2Fwriting-attachments%2Fstu_1-123-essay.pdf',
    attachmentFilename: 'essay.pdf',
    attachmentSizeBytes: 2048,
    status: 'submitted',
    updatedAt: '2026-12-26T10:00:00.000Z',
  });
  assert.equal(shortMsgs.length, 1);
  assert.match(shortMsgs[0], /Student Name: Aye Chan/);
  assert.match(shortMsgs[0], /Student Email: ayechan@example\.com/);
  assert.match(shortMsgs[0], /Assignment Title: Task 2 Opinion Essay — Technology in Education/);
  assert.match(shortMsgs[0], /Submission Date & Time: .*MMT \(.*UTC\)/);
  assert.match(shortMsgs[0], /Submission ID: sub_short_1/);
  assert.match(shortMsgs[0], /Attachment: essay\.pdf \(2\.0 KB\)/);
  assert.match(shortMsgs[0], /Education benefits greatly from balanced technology use\./);

  const paragraphs = Array.from(
    { length: 40 },
    (_, i) => `Paragraph ${i + 1}: Consistent writing practice builds clarity, vocabulary range, and grammatical accuracy over time.`
  ).join('\n\n');
  const longMsgs = buildWritingTelegramMessages({
    id: 'sub_long_1',
    lessonTitle: 'Long Research Essay',
    studentId: 'stu_1',
    studentName: 'Su Myat',
    studentEmail: 'sumyat@example.com',
    content: paragraphs,
    status: 'submitted',
    updatedAt: '2026-12-26T10:00:00.000Z',
  });
  assert.ok(longMsgs.length >= 2);
  assert.match(longMsgs[0], /^\[Part 1\//);
  assert.match(longMsgs[longMsgs.length - 1], new RegExp(`^\\[Part ${longMsgs.length}/${longMsgs.length}`));
  for (const m of longMsgs) {
    assert.ok(m.length <= TELEGRAM_MAX_MESSAGE_LENGTH, `Chunk exceeded 4096 chars: ${m.length}`);
  }
  const combined = longMsgs.join('\n');
  assert.match(combined, /Paragraph 1:/);
  assert.match(combined, /Paragraph 40:/);
});

test('extractPrivateImageKitWritingPath and selectTelegramAttachmentMethod enforce confinement and method rules', () => {
  const uid = 'studentAlpha12345';
  const ownPath = encodeURIComponent(`eclub4u/writing-attachments/${uid.slice(0, 12)}-1700000-draft.pdf`);
  const valid = extractPrivateImageKitWritingPath(
    `/api/private/writing-attachments/ik-${ownPath}`,
    uid
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.normalizedPath, `/eclub4u/writing-attachments/${uid.slice(0, 12)}-1700000-draft.pdf`);

  // Reject path traversal
  const traversal = extractPrivateImageKitWritingPath(
    `/api/private/writing-attachments/ik-${encodeURIComponent('eclub4u/writing-attachments/../payment-proofs/secret.pdf')}`,
    uid
  );
  assert.equal(traversal.ok, false);

  // Reject wrong folder
  const wrongFolder = extractPrivateImageKitWritingPath(
    `/api/private/writing-attachments/ik-${encodeURIComponent(`eclub4u/payment-proofs/${uid.slice(0, 12)}-receipt.png`)}`,
    uid
  );
  assert.equal(wrongFolder.ok, false);

  // Reject other student's file
  const otherOwner = extractPrivateImageKitWritingPath(
    `/api/private/writing-attachments/ik-${encodeURIComponent('otherStudent-1700000-draft.pdf')}`,
    uid
  );
  assert.equal(otherOwner.ok, false);

  // Method selection
  assert.equal(selectTelegramAttachmentMethod('image/png', 'photo.png', 1024).method, 'sendPhoto');
  assert.equal(
    selectTelegramAttachmentMethod('image/png', 'large.png', TELEGRAM_MAX_PHOTO_BYTES + 1).method,
    'sendDocument'
  );
  assert.equal(selectTelegramAttachmentMethod('application/pdf', 'essay.pdf', 1024).method, 'sendDocument');
  assert.equal(
    selectTelegramAttachmentMethod(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'essay.docx',
      2048
    ).method,
    'sendDocument'
  );
  assert.equal(selectTelegramAttachmentMethod('application/octet-stream', 'bad.exe', 100).ok, false);
});

test('sendWritingTextMessagesToTelegram retries automatically on transient 429 and 500 errors', async () => {
  let attempts = 0;
  const result = await sendWritingTextMessagesToTelegram({
    botToken: FAKE_BOT_TOKEN,
    chatId: FAKE_WRITING_GROUP_ID,
    messages: ['Retry test message'],
    sleepFn: async () => {},
    fetchFn: async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response(
          JSON.stringify({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 1 } }),
          { status: 429 }
        );
      }
      if (attempts === 2) {
        return new Response(
          JSON.stringify({ ok: false, error_code: 500, description: 'Internal error' }),
          { status: 500 }
        );
      }
      return Response.json({ ok: true, result: { message_id: 7001 } });
    },
  });
  assert.equal(result.ok, true);
  assert.equal(attempts, 3);
  assert.deepEqual(result.messageIds, ['7001']);
});

test('Worker Writing Telegram routes: text-only, PDF, DOCX, image, failure/partial retry, duplicate prevention, and auth/role enforcement', async () => {
  const { jwksPayload, saPrivateKeyPem, signIdToken } = await getHarness();
  const env = makeEnv(saPrivateKeyPem);

  const ownerUid = 'studentOwner123456';
  const otherUid = 'studentOther999999';
  const adminUid = 'adminUid000000001';

  const ownerToken = await signIdToken({ uid: ownerUid, email: 'owner@example.com' });
  const otherToken = await signIdToken({ uid: otherUid, email: 'other@example.com' });
  const adminToken = await signIdToken({ uid: adminUid, email: TEST_ADMIN_EMAIL });

  const pdfKey = `${ownerUid.slice(0, 12)}-1700001-essay.pdf`;
  const docxKey = `${ownerUid.slice(0, 12)}-1700002-draft.docx`;
  const pngKey = `${ownerUid.slice(0, 12)}-1700003-notes.png`;

  const submissions = new Map([
    [
      'sub_text_only',
      {
        id: 'sub_text_only',
        lessonTitle: 'Opinion Essay',
        studentId: ownerUid,
        studentName: 'Owner Student',
        studentEmail: 'owner@example.com',
        content: 'Text only submission body.',
        wordCount: 4,
        status: 'submitted',
      },
    ],
    [
      'sub_draft',
      {
        id: 'sub_draft',
        lessonTitle: 'Draft Essay',
        studentId: ownerUid,
        studentName: 'Owner Student',
        studentEmail: 'owner@example.com',
        content: 'Not ready yet.',
        status: 'draft',
      },
    ],
    [
      'sub_pdf',
      {
        id: 'sub_pdf',
        lessonTitle: 'PDF Essay',
        studentId: ownerUid,
        studentName: 'Owner Student',
        studentEmail: 'owner@example.com',
        content: 'See attached PDF.',
        attachmentUrl: `/api/private/writing-attachments/ik-${encodeURIComponent(`eclub4u/writing-attachments/${pdfKey}`)}`,
        attachmentFilename: 'essay.pdf',
        attachmentMimeType: 'application/pdf',
        attachmentSizeBytes: VALID_PDF_BYTES.length,
        status: 'submitted',
      },
    ],
    [
      'sub_docx',
      {
        id: 'sub_docx',
        lessonTitle: 'DOCX Essay',
        studentId: ownerUid,
        studentName: 'Owner Student',
        studentEmail: 'owner@example.com',
        content: 'See attached DOCX.',
        attachmentUrl: `/api/private/writing-attachments/ik-${encodeURIComponent(`eclub4u/writing-attachments/${docxKey}`)}`,
        attachmentFilename: 'draft.docx',
        attachmentMimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        attachmentSizeBytes: VALID_DOCX_BYTES.length,
        status: 'submitted',
      },
    ],
    [
      'sub_image',
      {
        id: 'sub_image',
        lessonTitle: 'Handwritten Scan',
        studentId: ownerUid,
        studentName: 'Owner Student',
        studentEmail: 'owner@example.com',
        content: 'See attached image.',
        attachmentUrl: `/api/private/writing-attachments/ik-${encodeURIComponent(`eclub4u/writing-attachments/${pngKey}`)}`,
        attachmentFilename: 'notes.png',
        attachmentMimeType: 'image/png',
        attachmentSizeBytes: VALID_PNG_BYTES.length,
        status: 'submitted',
      },
    ],
  ]);

  const tgCalls = [];
  const writtenFsLogs = [];
  let failPdfDownload = false;
  let nextMsgId = 100;

  await withMockedFetch(async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input.url;

    if (
      urlStr.includes('securetoken@system.gserviceaccount.com') ||
      urlStr.includes('googleapis.com/service_accounts/v1/jwk/')
    ) {
      return Response.json(jwksPayload);
    }
    if (urlStr === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock-sa-token', expires_in: 3600 });
    }
    if (urlStr.includes(`/documents/users/${ownerUid}`)) {
      return Response.json(makeFirestoreUserDoc({ uid: ownerUid, email: 'owner@example.com' }));
    }
    if (urlStr.includes(`/documents/users/${otherUid}`)) {
      return Response.json(makeFirestoreUserDoc({ uid: otherUid, email: 'other@example.com' }));
    }
    if (urlStr.includes(`/documents/users/${adminUid}`)) {
      return Response.json(makeFirestoreUserDoc({ uid: adminUid, role: 'admin', email: TEST_ADMIN_EMAIL }));
    }
    if (urlStr.includes('/documents/teachers/')) {
      return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 });
    }
    if (urlStr.includes('/documents/writingSubmissions/')) {
      const id = decodeURIComponent(urlStr.split('/documents/writingSubmissions/')[1].split('?')[0]);
      const doc = submissions.get(id);
      if (!doc) return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 });
      return Response.json(makeFirestoreWritingDoc(doc));
    }
    if (urlStr.includes('/documents/writingTelegramLogs/')) {
      return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 });
    }
    if (urlStr.includes('/documents/writingTelegramLogs')) {
      return Response.json({ documents: [] });
    }
    if (urlStr.includes(':commit')) {
      const parsed = JSON.parse(String(init?.body || '{}'));
      writtenFsLogs.push(parsed);
      return Response.json({ writeResults: [{ updateTime: '2026-12-26T10:06:00.000Z' }] });
    }
    if (urlStr.startsWith('https://ik.imagekit.io/englishparadise/eclub4u/writing-attachments/')) {
      if (urlStr.includes(pdfKey)) {
        if (failPdfDownload) return new Response('ImageKit unavailable', { status: 502 });
        return new Response(VALID_PDF_BYTES, { status: 200, headers: { 'Content-Type': 'application/pdf' } });
      }
      if (urlStr.includes(docxKey)) {
        return new Response(VALID_DOCX_BYTES, {
          status: 200,
          headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
        });
      }
      if (urlStr.includes(pngKey)) {
        return new Response(VALID_PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
    }
    if (urlStr.startsWith(`https://api.telegram.org/bot${FAKE_BOT_TOKEN}/`)) {
      const method = urlStr.split('/').pop();
      let chatId = '';
      let text = '';
      let fileField = '';
      if (init?.body instanceof FormData) {
        chatId = String(init.body.get('chat_id') || '');
        fileField = init.body.has('document') ? 'document' : init.body.has('photo') ? 'photo' : '';
      } else {
        const payload = JSON.parse(String(init?.body || '{}'));
        chatId = String(payload.chat_id || '');
        text = String(payload.text || '');
      }
      tgCalls.push({ method, chatId, text, fileField });
      nextMsgId += 1;
      return Response.json({ ok: true, result: { message_id: nextMsgId } });
    }
    throw new Error(`Unexpected fetch URL in test: ${urlStr}`);
  }, async () => {
    // 1. Auth & ownership checks
    const unauth = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: 'sub_text_only' }),
      }),
      env
    );
    assert.equal(unauth.status, 401);

    const nonOwner = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-telegram`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: 'sub_text_only' }),
      }),
      env
    );
    assert.equal(nonOwner.status, 403);

    const studentAdminStatus = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/writing/telegram-status`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      }),
      env
    );
    assert.equal(studentAdminStatus.status, 403);

    // 2. Draft is skipped (zero Telegram calls)
    const draftRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-telegram`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: 'sub_draft' }),
      }),
      env
    );
    assert.equal(draftRes.status, 200);
    const draftJson = await draftRes.json();
    assert.equal(draftJson.skipped, true);
    assert.equal(tgCalls.length, 0);

    // 3. Text-only submission -> sendMessage ONLY to writing group (never payment group)
    const textRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-telegram`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: 'sub_text_only' }),
      }),
      env
    );
    assert.equal(textRes.status, 200);
    const textJson = await textRes.json();
    assert.equal(textJson.ok, true);
    assert.equal(textJson.status, 'sent');
    assert.equal(tgCalls.length, 1);
    assert.equal(tgCalls[0].method, 'sendMessage');
    assert.equal(tgCalls[0].chatId, FAKE_WRITING_GROUP_ID);
    assert.notEqual(tgCalls[0].chatId, FAKE_PAYMENT_GROUP_ID);
    assert.match(tgCalls[0].text, /Text only submission body\./);

    // 4. Duplicate prevention on already-sent submission
    const dupRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-telegram`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: 'sub_text_only' }),
      }),
      env
    );
    assert.equal(dupRes.status, 200);
    const dupJson = await dupRes.json();
    assert.equal(dupJson.duplicatePrevented, true);
    assert.equal(dupJson.status, 'already_sent');
    assert.equal(tgCalls.length, 1); // no extra call

    // 5. PDF attachment failure -> text sent + fallback notice posted + status = partial
    tgCalls.length = 0;
    failPdfDownload = true;
    const pdfFailRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-telegram`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: 'sub_pdf' }),
      }),
      env
    );
    assert.equal(pdfFailRes.status, 200);
    const pdfFailJson = await pdfFailRes.json();
    assert.equal(pdfFailJson.ok, false);
    assert.equal(pdfFailJson.status, 'partial');
    assert.equal(pdfFailJson.textStatus, 'sent');
    assert.equal(pdfFailJson.attachmentStatus, 'failed');
    assert.equal(tgCalls.length, 2); // essay + fallback notice
    assert.equal(tgCalls[0].method, 'sendMessage');
    assert.equal(tgCalls[1].method, 'sendMessage');
    assert.match(tgCalls[1].text, /Attachment Delivery Notice/);
    assert.match(tgCalls[1].text, /Admin Dashboard/);
    assert.equal(JSON.stringify(pdfFailJson).includes(FAKE_BOT_TOKEN), false);
    assert.equal(JSON.stringify(pdfFailJson).includes(FAKE_WRITING_GROUP_ID), false);

    // 6. Admin retries partial PDF submission -> skips text, sends ONLY sendDocument
    tgCalls.length = 0;
    failPdfDownload = false;
    const pdfRetryRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/writing/telegram-retry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: 'sub_pdf' }),
      }),
      env
    );
    assert.equal(pdfRetryRes.status, 200);
    const pdfRetryJson = await pdfRetryRes.json();
    assert.equal(pdfRetryJson.ok, true);
    assert.equal(pdfRetryJson.status, 'sent');
    assert.equal(tgCalls.length, 1);
    assert.equal(tgCalls[0].method, 'sendDocument');
    assert.equal(tgCalls[0].fileField, 'document');
    assert.equal(tgCalls[0].chatId, FAKE_WRITING_GROUP_ID);

    // 7. DOCX submission -> sendMessage + sendDocument
    tgCalls.length = 0;
    const docxRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-telegram`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: 'sub_docx' }),
      }),
      env
    );
    assert.equal(docxRes.status, 200);
    const docxJson = await docxRes.json();
    assert.equal(docxJson.status, 'sent');
    assert.equal(tgCalls.length, 2);
    assert.equal(tgCalls[0].method, 'sendMessage');
    assert.equal(tgCalls[1].method, 'sendDocument');

    // 8. Image submission -> sendMessage + sendPhoto
    tgCalls.length = 0;
    const imgRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-telegram`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: 'sub_image' }),
      }),
      env
    );
    assert.equal(imgRes.status, 200);
    const imgJson = await imgRes.json();
    assert.equal(imgJson.status, 'sent');
    assert.equal(tgCalls.length, 2);
    assert.equal(tgCalls[0].method, 'sendMessage');
    assert.equal(tgCalls[1].method, 'sendPhoto');

    // 9. Admin status & logs endpoints return clean data with no secrets
    const statusRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/writing/telegram-status`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env
    );
    assert.equal(statusRes.status, 200);
    const statusRaw = await statusRes.text();
    assert.equal(statusRaw.includes(FAKE_BOT_TOKEN), false);
    assert.equal(statusRaw.includes(FAKE_WRITING_GROUP_ID), false);
    assert.equal(JSON.parse(statusRaw).configured, true);

    const logsRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/writing/telegram-logs`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env
    );
    assert.equal(logsRes.status, 200);
    const logsJson = await logsRes.json();
    assert.ok(logsJson.logs.length >= 4);
    assert.ok(writtenFsLogs.length >= 4);
  });
});

test('Worker fails safely without leaking secrets when TELEGRAM_WRITING_GROUP_ID is missing', async () => {
  const { jwksPayload, saPrivateKeyPem, signIdToken } = await getHarness();
  const env = makeEnv(saPrivateKeyPem, { TELEGRAM_WRITING_GROUP_ID: '' });
  const ownerUid = 'studentMissing12345';
  const ownerToken = await signIdToken({ uid: ownerUid, email: 'missing@example.com' });
  let telegramCalled = false;

  await withMockedFetch(async (input) => {
    const urlStr = typeof input === 'string' ? input : input.url;
    if (
      urlStr.includes('securetoken@system.gserviceaccount.com') ||
      urlStr.includes('googleapis.com/service_accounts/v1/jwk/')
    ) {
      return Response.json(jwksPayload);
    }
    if (urlStr === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock-sa-token', expires_in: 3600 });
    }
    if (urlStr.includes(`/documents/users/${ownerUid}`)) {
      return Response.json(makeFirestoreUserDoc({ uid: ownerUid, email: 'missing@example.com' }));
    }
    if (urlStr.includes('/documents/teachers/')) {
      return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 });
    }
    if (urlStr.includes('/documents/writingSubmissions/sub_missing_cfg')) {
      return Response.json(
        makeFirestoreWritingDoc({
          id: 'sub_missing_cfg',
          lessonTitle: 'Test',
          studentId: ownerUid,
          studentName: 'Student',
          studentEmail: 'missing@example.com',
          content: 'Essay body',
          status: 'submitted',
        })
      );
    }
    if (urlStr.includes('/documents/writingTelegramLogs/')) {
      return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 });
    }
    if (urlStr.includes(':commit')) {
      return Response.json({ writeResults: [{ updateTime: '2026-12-26T10:06:00.000Z' }] });
    }
    if (urlStr.includes('api.telegram.org')) {
      telegramCalled = true;
      return Response.json({ ok: true, result: { message_id: 1 } });
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  }, async () => {
    const res = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-telegram`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: 'sub_missing_cfg' }),
      }),
      env
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.ok, false);
    assert.equal(json.status, 'failed');
    assert.match(json.error || '', /TELEGRAM_WRITING_GROUP_ID/);
    assert.equal(telegramCalled, false); // MUST NOT fall back to payment group!
  });
});

test('Firestore rules, blueprint, env example, and frontend wiring satisfy Writing Telegram contracts', () => {
  const rules = readRepoFile('firestore.rules');
  const blueprint = JSON.parse(readRepoFile('firebase-blueprint.json'));
  const envExample = readRepoFile('.env.example');
  const appContext = readRepoFile('src/context/AppContext.tsx');
  const writingTgServer = readRepoFile('server/writingTelegram.ts');

  assert.ok(envExample.includes('TELEGRAM_WRITING_GROUP_ID='));
  assert.ok(blueprint.entities.WritingTelegramLog);
  assert.ok(blueprint.firestore['/writingTelegramLogs/{logId}']);

  const idx = rules.indexOf('match /writingTelegramLogs/{logId}');
  assert.ok(idx > 0);
  const block = rules.slice(idx, idx + 250);
  assert.ok(block.includes('allow get: if isValidId(logId) && isTeacher();'));
  assert.ok(block.includes('allow list: if isTeacher();'));
  assert.ok(block.includes('allow create, update, delete: if false;'));

  // No payment group fallback inside writingTelegram.ts
  assert.equal(writingTgServer.includes('TELEGRAM_GROUP_ID'), false);
  assert.equal(writingTgServer.includes('TELEGRAM_CHAT_ID'), false);

  // AppContext fires notification AFTER Firestore writes, non-fatally, only when submitted
  assert.ok(appContext.includes('/api/writing/notify-telegram'));
  assert.ok(appContext.includes("if (payload.status !== 'submitted') return;"));
  const updatePos = appContext.indexOf('await updateDoc(ref, {');
  const setPos = appContext.indexOf('await setDoc(ref, {');
  assert.ok(updatePos > 0 && setPos > 0);
  const notifyCalls = [...appContext.matchAll(/notifyWritingTelegramNonFatal\(\);/g)];
  assert.equal(notifyCalls.length, 2);
});
