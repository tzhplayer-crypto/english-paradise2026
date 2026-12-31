import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import worker from '../worker/index.ts';
import {
  MAX_WRITING_ATTACHMENT_BYTES,
  validateWritingAttachmentBytes,
} from '../worker/paymentValidation.ts';
import { base64UrlEncode } from '../worker/webPush.ts';

const TEST_PROJECT_ID = 'gen-lang-client-0307998828';
const TEST_DB_ID = 'ai-studio-47e56bec-009f-4b38-90d4-91910b935708';
const TEST_ADMIN_EMAIL = 'tzhplayer6@gmail.com';
const API_ORIGIN = 'https://english-paradise-api.tzhplayer6.workers.dev';
const FAKE_IK_PRIVATE_KEY = 'private_writing_test_secret_never_leak';

const VALID_PDF_BYTES = new TextEncoder().encode(
  '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n'
);
const VALID_DOCX_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);
const VALID_DOC_BYTES = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const VALID_TXT_BYTES = new TextEncoder().encode('My essay draft on climate policy.');
const VALID_JPG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);
const VALID_GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);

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
      const kid = 'writing-ik-test-kid-1';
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
        if (url.pathname === '/kv/get') {
          const hit = kv.has(body.key);
          return Response.json({ found: hit, value: hit ? kv.get(body.key) : null });
        }
        if (url.pathname === '/kv/set') {
          kv.set(body.key, body.value);
          return Response.json({ ok: true });
        }
        if (url.pathname === '/device/check') {
          return Response.json({ ok: true, allowed: true, hasAnySession: false, status: 'unenrolled' });
        }
        return Response.json({ ok: true });
      },
    }),
  };
}

function makeEnv(saPrivateKeyPem) {
  return {
    FIREBASE_PROJECT_ID: TEST_PROJECT_ID,
    FIRESTORE_DATABASE_ID: TEST_DB_ID,
    ADMIN_EMAIL: TEST_ADMIN_EMAIL,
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
    CFO_STATE: makeMockDurableObject(),
  };
}

function makeFirestoreUserDoc({ uid, status = 'approved', tier = 'lifetime', lifetime = true }) {
  return {
    name: `projects/${TEST_PROJECT_ID}/databases/${TEST_DB_ID}/documents/users/${uid}`,
    fields: {
      uid: { stringValue: uid },
      email: { stringValue: `${uid}@example.com` },
      displayName: { stringValue: uid },
      role: { stringValue: 'student' },
      membershipTier: { stringValue: tier },
      membershipStatus: { stringValue: status },
      lifetimeAccess: { booleanValue: lifetime },
    },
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

test('validateWritingAttachmentBytes accepts permitted formats and rejects invalid/oversized/spoofed files', () => {
  assert.equal(validateWritingAttachmentBytes(VALID_PDF_BYTES, 'essay.pdf', 'application/pdf').valid, true);
  assert.equal(
    validateWritingAttachmentBytes(
      VALID_DOCX_BYTES,
      'essay.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ).valid,
    true
  );
  assert.equal(validateWritingAttachmentBytes(VALID_DOC_BYTES, 'essay.doc', 'application/msword').valid, true);
  assert.equal(validateWritingAttachmentBytes(VALID_TXT_BYTES, 'notes.txt', 'text/plain').valid, true);
  assert.equal(validateWritingAttachmentBytes(VALID_JPG_BYTES, 'scan.jpg', 'image/jpeg').valid, true);
  assert.equal(validateWritingAttachmentBytes(VALID_PNG_BYTES, 'scan.png', 'image/png').valid, true);
  assert.equal(validateWritingAttachmentBytes(VALID_WEBP_BYTES, 'scan.webp', 'image/webp').valid, true);
  assert.equal(validateWritingAttachmentBytes(VALID_GIF_BYTES, 'scan.gif', 'image/gif').valid, true);

  // Reject empty
  assert.equal(validateWritingAttachmentBytes(new Uint8Array([]), 'essay.pdf', 'application/pdf').valid, false);
  // Reject oversized (>20 MB)
  const oversized = new Uint8Array(MAX_WRITING_ATTACHMENT_BYTES + 1);
  oversized.set(VALID_PDF_BYTES.slice(0, 5), 0);
  assert.equal(validateWritingAttachmentBytes(oversized, 'huge.pdf', 'application/pdf').valid, false);
  // Reject disallowed extension
  assert.equal(validateWritingAttachmentBytes(VALID_TXT_BYTES, 'malware.exe', 'application/octet-stream').valid, false);
  // Reject spoofed PDF/DOCX/DOC
  assert.equal(validateWritingAttachmentBytes(VALID_TXT_BYTES, 'fake.pdf', 'application/pdf').valid, false);
  assert.equal(
    validateWritingAttachmentBytes(
      VALID_TXT_BYTES,
      'fake.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ).valid,
    false
  );
  assert.equal(validateWritingAttachmentBytes(VALID_TXT_BYTES, 'fake.doc', 'application/msword').valid, false);
  // Reject binary NUL bytes inside .txt
  assert.equal(
    validateWritingAttachmentBytes(new Uint8Array([0x41, 0x00, 0x42]), 'binary.txt', 'text/plain').valid,
    false
  );
});

test('Worker POST /api/upload writing-attachment enforces auth, validates bytes, and uploads privately to ImageKit', async () => {
  const { jwksPayload, saPrivateKeyPem, signIdToken } = await getHarness();
  const env = makeEnv(saPrivateKeyPem);

  const studentApprovedToken = await signIdToken({
    uid: 'studentA123456',
    email: 'studenta@example.com',
  });
  const studentFreeToken = await signIdToken({
    uid: 'studentFree999',
    email: 'studentfree@example.com',
  });

  const ikCalls = [];
  let ikFail = false;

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
    if (urlStr.includes('/documents/users/studentA123456')) {
      return Response.json(makeFirestoreUserDoc({ uid: 'studentA123456' }));
    }
    if (urlStr.includes('/documents/users/studentFree999')) {
      return Response.json(
        makeFirestoreUserDoc({ uid: 'studentFree999', status: 'inactive', tier: 'free', lifetime: false })
      );
    }
    if (urlStr.includes('/documents/teachers/')) {
      return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 });
    }
    if (urlStr === 'https://upload.imagekit.io/api/v1/files/upload') {
      const formData = init?.body;
      const folder = formData?.get?.('folder');
      const isPrivateFile = formData?.get?.('isPrivateFile');
      const tags = formData?.get?.('tags');
      const fileName = formData?.get?.('fileName');
      ikCalls.push({ folder, isPrivateFile, tags, fileName });
      if (ikFail) {
        return Response.json(
          { message: `Upstream error containing ${FAKE_IK_PRIVATE_KEY}` },
          { status: 500 }
        );
      }
      return Response.json({
        fileId: 'ik_file_writing_1',
        name: String(fileName || 'essay.pdf'),
        filePath: `/eclub4u/writing-attachments/${String(fileName || 'essay.pdf')}`,
        url: `https://ik.imagekit.io/englishparadise/eclub4u/writing-attachments/${String(fileName || 'essay.pdf')}`,
        size: 100,
      });
    }
    throw new Error(`Unexpected fetch URL in test: ${urlStr}`);
  }, async () => {
    // 1. Unauthenticated -> 401
    {
      const fd = new FormData();
      fd.append('scope', 'writing-attachment');
      fd.append('file', new File([VALID_PDF_BYTES], 'essay.pdf', { type: 'application/pdf' }));
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/upload`, { method: 'POST', body: fd }),
        env
      );
      assert.equal(res.status, 401);
    }

    // 2. Unapproved student -> 403
    {
      const fd = new FormData();
      fd.append('scope', 'writing-attachment');
      fd.append('file', new File([VALID_PDF_BYTES], 'essay.pdf', { type: 'application/pdf' }));
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/upload`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${studentFreeToken}` },
          body: fd,
        }),
        env
      );
      assert.equal(res.status, 403);
    }

    // 3. Invalid spoofed PDF -> 400
    {
      const fd = new FormData();
      fd.append('scope', 'writing-attachment');
      fd.append('file', new File([VALID_TXT_BYTES], 'spoof.pdf', { type: 'application/pdf' }));
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/upload`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${studentApprovedToken}` },
          body: fd,
        }),
        env
      );
      assert.equal(res.status, 400);
    }

    // 4. Valid PDF -> 200 ImageKit private upload
    {
      const fd = new FormData();
      fd.append('scope', 'writing-attachment');
      fd.append('file', new File([VALID_PDF_BYTES], 'essay.pdf', { type: 'application/pdf' }));
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/upload`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${studentApprovedToken}` },
          body: fd,
        }),
        env
      );
      assert.equal(res.status, 200);
      const raw = await res.text();
      assert.equal(raw.includes(FAKE_IK_PRIVATE_KEY), false);
      const json = JSON.parse(raw);
      assert.equal(json.storageProvider, 'imagekit');
      assert.equal(json.category, 'document');
      assert.equal(json.mimeType, 'application/pdf');
      assert.ok(
        json.url.startsWith('/api/private/writing-attachments/ik-') ||
          (json.url.startsWith('https://') && json.url.includes('/api/private/writing-attachments/ik-'))
      );
      assert.equal(ikCalls[0].folder, '/eclub4u/writing-attachments');
      assert.equal(ikCalls[0].isPrivateFile, 'true');
    }

    // 5. Valid DOCX -> 200 ImageKit private upload
    {
      const fd = new FormData();
      fd.append('scope', 'writing-attachment');
      fd.append(
        'file',
        new File([VALID_DOCX_BYTES], 'draft.docx', {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        })
      );
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/upload`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${studentApprovedToken}` },
          body: fd,
        }),
        env
      );
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.storageProvider, 'imagekit');
      assert.equal(
        json.mimeType,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
    }

    // 6. ImageKit error -> 502 without leaking secret key
    {
      ikFail = true;
      const fd = new FormData();
      fd.append('scope', 'writing-attachment');
      fd.append('file', new File([VALID_PDF_BYTES], 'retry.pdf', { type: 'application/pdf' }));
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/upload`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${studentApprovedToken}` },
          body: fd,
        }),
        env
      );
      assert.equal(res.status, 502);
      const raw = await res.text();
      assert.equal(raw.includes(FAKE_IK_PRIVATE_KEY), false);
    }
  });
});

test('Worker GET /api/private/writing-attachments/ik-* enforces ownership, teacher/admin access, and path confinement', async () => {
  const { jwksPayload, saPrivateKeyPem, signIdToken } = await getHarness();
  const env = makeEnv(saPrivateKeyPem);

  const ownerToken = await signIdToken({ uid: 'ownerUid123456', email: 'owner@example.com' });
  const otherToken = await signIdToken({ uid: 'otherUid999999', email: 'other@example.com' });
  const adminToken = await signIdToken({ uid: 'adminUid000001', email: TEST_ADMIN_EMAIL });

  const ownerFile = 'ownerUid1234-1700000000-essay.pdf';
  const encodedPath = encodeURIComponent(`eclub4u/writing-attachments/${ownerFile}`);
  const wrongFolderPath = encodeURIComponent(`eclub4u/payment-proofs/${ownerFile}`);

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
    if (urlStr.includes('/documents/users/ownerUid123456')) {
      return Response.json(makeFirestoreUserDoc({ uid: 'ownerUid123456' }));
    }
    if (urlStr.includes('/documents/users/otherUid999999')) {
      return Response.json(makeFirestoreUserDoc({ uid: 'otherUid999999' }));
    }
    if (urlStr.includes('/documents/users/adminUid000001')) {
      return Response.json(makeFirestoreUserDoc({ uid: 'adminUid000001' }));
    }
    if (urlStr.includes('/documents/teachers/')) {
      return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 });
    }
    if (urlStr.startsWith('https://ik.imagekit.io/englishparadise/eclub4u/writing-attachments/')) {
      return new Response(VALID_PDF_BYTES, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      });
    }
    throw new Error(`Unexpected fetch URL in test: ${urlStr}`);
  }, async () => {
    // 1. Unauthenticated -> 401
    {
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/private/writing-attachments/ik-${encodedPath}?delivery=stream`),
        env
      );
      assert.equal(res.status, 401);
    }
    // 2. Other student -> 403
    {
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/private/writing-attachments/ik-${encodedPath}?delivery=stream`, {
          headers: { Authorization: `Bearer ${otherToken}` },
        }),
        env
      );
      assert.equal(res.status, 403);
    }
    // 3. Wrong folder (attempt to read payment-proofs via writing endpoint) -> 400
    {
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/private/writing-attachments/ik-${wrongFolderPath}?delivery=stream`, {
          headers: { Authorization: `Bearer ${ownerToken}` },
        }),
        env
      );
      assert.equal(res.status, 400);
    }
    // 4. Owner stream -> 200 with nosniff, private, no-store, attachment
    {
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/private/writing-attachments/ik-${encodedPath}?delivery=stream`, {
          headers: { Authorization: `Bearer ${ownerToken}` },
        }),
        env
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
      assert.ok((res.headers.get('Content-Disposition') || '').startsWith('attachment;'));
      assert.deepEqual(new Uint8Array(await res.arrayBuffer()), VALID_PDF_BYTES);
    }
    // 5. Admin stream -> 200
    {
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/private/writing-attachments/ik-${encodedPath}?delivery=stream`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        env
      );
      assert.equal(res.status, 200);
    }
  });
});

test('firestore.rules, blueprint, and AppContext fix writingSubmissions permission error and preserve security', () => {
  const rules = readRepoFile('firestore.rules');
  const blueprint = JSON.parse(readRepoFile('firebase-blueprint.json'));
  const appContext = readRepoFile('src/context/AppContext.tsx');

  // Blueprint includes optional userId and attachment metadata
  const wsProps = blueprint.entities.WritingSubmission.properties;
  assert.ok(wsProps.userId);
  assert.ok(wsProps.attachmentFilename);
  assert.ok(wsProps.attachmentMimeType);
  assert.ok(wsProps.attachmentSizeBytes);
  assert.ok(wsProps.attachmentStorageProvider);
  assert.equal(wsProps.attachmentUrl.maxLength, 1000);

  // Rules enforce ownership on read/create/update and block teacher grading fields on create
  const matchIdx = rules.indexOf('match /writingSubmissions/{submissionId}');
  assert.ok(matchIdx > 0);
  const block = rules.slice(matchIdx, matchIdx + 2200);
  assert.ok(block.includes('allow get: if isValidId(submissionId) && isSignedIn() && (existing().studentId == request.auth.uid || isTeacher());'));
  assert.ok(block.includes('allow list: if isSignedIn() && (existing().studentId == request.auth.uid || isTeacher());'));
  assert.ok(block.includes('&& incoming().studentId == request.auth.uid'));
  assert.ok(block.includes("&& (!('userId' in incoming()) || incoming().userId == request.auth.uid)"));
  assert.ok(block.includes("!('teacherFeedback' in incoming())"));
  assert.ok(block.includes("!('overallScore' in incoming())"));
  assert.ok(block.includes("!('rubricScores' in incoming())"));
  assert.ok(block.includes("!('reviewedBy' in incoming())"));
  assert.ok(block.includes('isTeacher() ||'));
  assert.ok(block.includes('existing().studentId == request.auth.uid'));
  assert.ok(block.includes("'attachmentFilename'"));
  assert.ok(block.includes("'attachmentStorageProvider'"));

  // AppContext verifies deviceSessionId claim, skips getDoc on new submissions, and sends activeUser.uid
  const submitIdx = appContext.indexOf('const submitWritingAssignment = useCallback');
  assert.ok(submitIdx > 0);
  const submitBlock = appContext.slice(submitIdx, submitIdx + 8500);
  assert.ok(submitBlock.includes('if (isExistingDraft) {'));
  assert.ok(submitBlock.includes('studentId: activeUser.uid'));
  assert.ok(submitBlock.includes('userId: activeUser.uid'));
});

test('Post-sign-in notification popup satisfies copy, EN/MY i18n, iOS PWA, denied, and deduplication contracts', () => {
  const modal = readRepoFile('src/components/PushPromptModal.tsx');
  const en = readRepoFile('src/i18n/en.ts');
  const my = readRepoFile('src/i18n/my.ts');
  const app = readRepoFile('src/App.tsx');

  // Exact required English copy
  assert.ok(en.includes("'pushPrompt.title': 'Stay Updated!'"));
  assert.ok(
    en.includes(
      "'pushPrompt.description': 'Enable notifications to receive important updates about your lessons, assignments, teacher feedback, and membership.'"
    )
  );
  assert.ok(en.includes("'pushPrompt.allowBtn': 'Allow Notifications'"));
  assert.ok(en.includes("'pushPrompt.maybeLaterBtn': 'Maybe Later'"));

  // Myanmar translations present
  assert.ok(my.includes("'pushPrompt.title':"));
  assert.ok(my.includes("'pushPrompt.description':"));
  assert.ok(my.includes("'pushPrompt.allowBtn':"));
  assert.ok(my.includes("'pushPrompt.maybeLaterBtn':"));
  assert.ok(my.includes("'pushPrompt.deniedBody':"));
  assert.ok(my.includes("'pushPrompt.iosBody':"));

  // Popup logic contracts
  assert.ok(modal.includes('ep_push_prompt_dismissed_v1:'));
  assert.ok(modal.includes("env.permission === 'denied'"));
  assert.ok(modal.includes("env.permission === 'granted'"));
  assert.ok(modal.includes('env.requiresHomeScreenInstall'));
  assert.ok(modal.includes('subscribeCurrentDevice('));
  assert.ok(modal.includes('syncSubscriptionWithBackend('));
  assert.ok(modal.includes('localSub && syncedOnBackend'));

  // Mounted in AppShell
  assert.ok(app.includes('<PushPromptModal />'));
});
