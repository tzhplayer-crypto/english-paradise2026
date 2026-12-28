import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import worker from '../worker/index.ts';
import { MAX_PDF_BYTES, validatePdfBytes } from '../worker/paymentValidation.ts';
import { base64UrlEncode } from '../worker/webPush.ts';
import {
  findInlineLinkAtSelection,
  insertOrUpdateInlineLink,
  parseInlineLinks,
  removeInlineLinkKeepText,
} from '../src/utils/pageRegistry.ts';

const TEST_PROJECT_ID = 'gen-lang-client-0307998828';
const TEST_DB_ID = 'ai-studio-47e56bec-009f-4b38-90d4-91910b935708';
const TEST_ADMIN_EMAIL = 'tzhplayer6@gmail.com';
const API_ORIGIN = 'https://english-paradise-api.tzhplayer6.workers.dev';
const FAKE_IK_PRIVATE_KEY = 'private_test_secret_do_not_leak_987654';

const VALID_PDF_BYTES = new TextEncoder().encode(
  '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n'
);
const FAKE_PNG_BYTES = new Uint8Array([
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
      const kid = 'pdf-upload-test-kid-1';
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

      async function signIdToken({ uid, email, emailVerified = true, signInProvider = 'password' }) {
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
        if (url.pathname === '/ratelimit/hit') {
          return Response.json({ allowed: true });
        }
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

async function withMockedFetch(handler, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('validatePdfBytes accepts real PDF bytes and rejects invalid/fake/oversized files', () => {
  assert.deepEqual(validatePdfBytes(VALID_PDF_BYTES, 'iOS_Guide.pdf', 'application/pdf'), {
    valid: true,
    normalizedMime: 'application/pdf',
  });
  // Some mobile/Windows browsers report empty or generic octet-stream MIME for .pdf
  assert.deepEqual(validatePdfBytes(VALID_PDF_BYTES, 'Android-Guide.PDF', ''), {
    valid: true,
    normalizedMime: 'application/pdf',
  });
  assert.deepEqual(validatePdfBytes(VALID_PDF_BYTES, 'Manual.pdf', 'application/octet-stream'), {
    valid: true,
    normalizedMime: 'application/pdf',
  });

  // Empty
  assert.equal(validatePdfBytes(new Uint8Array(0), 'empty.pdf', 'application/pdf').valid, false);
  // Wrong extension
  assert.equal(validatePdfBytes(VALID_PDF_BYTES, 'guide.exe', 'application/pdf').valid, false);
  assert.equal(validatePdfBytes(VALID_PDF_BYTES, 'guide.png', 'application/pdf').valid, false);
  // Wrong MIME
  assert.equal(validatePdfBytes(VALID_PDF_BYTES, 'guide.pdf', 'image/png').valid, false);
  // Fake PDF (PNG bytes renamed to .pdf)
  assert.equal(validatePdfBytes(FAKE_PNG_BYTES, 'fake.pdf', 'application/pdf').valid, false);
  // Oversized PDF (> 20 MB)
  const oversized = new Uint8Array(MAX_PDF_BYTES + 1);
  oversized.set([0x25, 0x50, 0x44, 0x46, 0x2d], 0);
  assert.equal(validatePdfBytes(oversized, 'huge.pdf', 'application/pdf').valid, false);
});

test('Worker POST /api/upload enforces auth/admin, validates PDFs, and uploads valid PDFs to ImageKit /eclub4u/documents', async () => {
  const { jwksPayload, saPrivateKeyPem, signIdToken } = await getHarness();
  const env = makeEnv(saPrivateKeyPem);
  const adminToken = await signIdToken({
    uid: 'admin_pdf_1',
    email: TEST_ADMIN_EMAIL,
    signInProvider: 'google.com',
  });
  const studentToken = await signIdToken({ uid: 'student_pdf_1', email: 'learner@example.com' });

  const capturedUploads = [];

  await withMockedFetch(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('securetoken@system.gserviceaccount.com')) {
      return Response.json(jwksPayload);
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock-firestore-token', expires_in: 3600 });
    }
    if (url.includes('firestore.googleapis.com')) {
      return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 });
    }
    if (url === 'https://upload.imagekit.io/api/v1/files/upload') {
      const form = init.body;
      const folder = String(form.get('folder') || '');
      const isPrivateFile = String(form.get('isPrivateFile') || '');
      const tags = String(form.get('tags') || '');
      const fileName = String(form.get('fileName') || '');
      const authHeader = new Headers(init.headers).get('Authorization') || '';
      capturedUploads.push({ folder, isPrivateFile, tags, fileName, hasBasicAuth: authHeader.startsWith('Basic ') });
      return Response.json({
        fileId: 'ik_pdf_file_001',
        name: fileName,
        filePath: `${folder}/${fileName}`,
        url: `https://ik.imagekit.io/englishparadise${folder}/${fileName}`,
      });
    }
    throw new Error(`Unexpected fetch URL in test: ${url}`);
  }, async () => {
    // 1. Unauthenticated -> 401
    {
      const fd = new FormData();
      fd.append('scope', 'public');
      fd.append('file', new File([VALID_PDF_BYTES], 'guide.pdf', { type: 'application/pdf' }));
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/upload`, { method: 'POST', body: fd }),
        env,
        { waitUntil: () => {} }
      );
      assert.equal(res.status, 401);
    }

    // 2. Non-admin student -> 403
    {
      const fd = new FormData();
      fd.append('scope', 'public');
      fd.append('file', new File([VALID_PDF_BYTES], 'guide.pdf', { type: 'application/pdf' }));
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/upload`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${studentToken}` },
          body: fd,
        }),
        env,
        { waitUntil: () => {} }
      );
      assert.equal(res.status, 403);
    }

    // 3. Admin uploading fake PDF (PNG bytes renamed .pdf) -> 400
    {
      const fd = new FormData();
      fd.append('scope', 'public');
      fd.append('file', new File([FAKE_PNG_BYTES], 'fake.pdf', { type: 'application/pdf' }));
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/upload`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` },
          body: fd,
        }),
        env,
        { waitUntil: () => {} }
      );
      assert.equal(res.status, 400);
      const data = await res.json();
      assert.match(data.error, /not a valid PDF/i);
    }

    // 4. Admin uploading wrong MIME with .pdf extension -> 400
    {
      const fd = new FormData();
      fd.append('scope', 'public');
      fd.append('file', new File([VALID_PDF_BYTES], 'guide.pdf', { type: 'image/png' }));
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/upload`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` },
          body: fd,
        }),
        env,
        { waitUntil: () => {} }
      );
      assert.equal(res.status, 400);
    }

    // 5. Admin uploading valid PDF -> 200 ImageKit public URL
    {
      const fd = new FormData();
      fd.append('scope', 'public');
      fd.append(
        'file',
        new File([VALID_PDF_BYTES], 'iOS_Installation_Guide.pdf', { type: '' })
      );
      const res = await worker.fetch(
        new Request(`${API_ORIGIN}/api/upload`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` },
          body: fd,
        }),
        env,
        { waitUntil: () => {} }
      );
      assert.equal(res.status, 200);
      const rawText = await res.text();
      assert.equal(rawText.includes(FAKE_IK_PRIVATE_KEY), false, 'Response must never leak ImageKit private key');
      const data = JSON.parse(rawText);
      assert.equal(data.storageProvider, 'imagekit');
      assert.equal(data.mimeType, 'application/pdf');
      assert.equal(data.category, 'document');
      assert.equal(data.filename, 'iOS_Installation_Guide.pdf');
      assert.match(data.url, /^https:\/\/ik\.imagekit\.io\/englishparadise\/eclub4u\/documents\/.+\.pdf$/);
    }
  });

  assert.equal(capturedUploads.length, 1);
  assert.equal(capturedUploads[0].folder, '/eclub4u/documents');
  assert.equal(capturedUploads[0].isPrivateFile, 'false');
  assert.equal(capturedUploads[0].hasBasicAuth, true);
  assert.match(capturedUploads[0].tags, /pdf/);
});

test('Automatic PDF hyperlink insertion, edit/replace, removal, and Burmese/English text preservation', () => {
  const enBase = 'Please read the guide before installing.';
  const pdfUrl1 = 'https://ik.imagekit.io/englishparadise/eclub4u/documents/ios-guide.pdf';
  const pdfUrl2 = 'https://ik.imagekit.io/englishparadise/eclub4u/documents/android-guide.pdf';

  // Insert at cursor
  const inserted = insertOrUpdateInlineLink(
    enBase,
    enBase.length,
    enBase.length,
    'Download iOS Installation Guide',
    pdfUrl1
  );
  assert.equal(inserted.ok, true);
  assert.equal(
    inserted.text,
    `${enBase}[Download iOS Installation Guide](${pdfUrl1})`
  );

  // Parse renders as real link segment
  const segments = parseInlineLinks(inserted.text);
  assert.equal(segments.length, 2);
  assert.deepEqual(
    { type: segments[1].type, text: segments[1].text, href: segments[1].href, kind: segments[1].kind },
    { type: 'link', text: 'Download iOS Installation Guide', href: pdfUrl1, kind: 'external' }
  );

  // Edit / replace existing PDF link
  const match = findInlineLinkAtSelection(inserted.text, inserted.text.length - 5, inserted.text.length - 5);
  assert.ok(match);
  assert.equal(match.label, 'Download iOS Installation Guide');
  const replaced = insertOrUpdateInlineLink(
    inserted.text,
    match.start,
    match.end,
    'Download Android Installation Guide',
    pdfUrl2
  );
  assert.equal(replaced.ok, true);
  assert.equal(replaced.text, `${enBase}[Download Android Installation Guide](${pdfUrl2})`);

  // Remove link keeps clickable display text
  const match2 = findInlineLinkAtSelection(replaced.text, replaced.text.length - 4, replaced.text.length - 4);
  assert.ok(match2);
  const removed = removeInlineLinkKeepText(replaced.text, match2);
  assert.equal(removed.text, `${enBase}Download Android Installation Guide`);

  // Burmese Unicode preservation
  const mmBase = 'ထည့်သွင်းနည်းလမ်းညွှန်ကို ဒေါင်းလုဒ်ရယူပါ။ ';
  const mmInserted = insertOrUpdateInlineLink(
    mmBase,
    mmBase.length,
    mmBase.length,
    'iOS ထည့်သွင်းနည်းလမ်းညွှန် ဒေါင်းလုဒ်ရယူရန်',
    pdfUrl1
  );
  assert.equal(mmInserted.ok, true);
  const mmSegments = parseInlineLinks(mmInserted.text);
  assert.equal(mmSegments[0].text, mmBase);
  assert.equal(mmSegments[1].type, 'link');
  assert.equal(mmSegments[1].text, 'iOS ထည့်သွင်းနည်းလမ်းညွှန် ဒေါင်းလုဒ်ရယူရန်');
  assert.equal(mmSegments[1].href, pdfUrl1);
});

test('Frontend and server contracts: Upload PDF sits inside InlineHyperlinkEditor, no secret exposure, no separate Download Manager', () => {
  const editorSrc = readRepoFile('src/components/common/InlineHyperlinkEditor.tsx');
  const richTextSrc = readRepoFile('src/components/RichInlineText.tsx');
  const mediaUploadSrc = readRepoFile('src/utils/mediaUpload.ts');
  const serverSrc = readRepoFile('server.ts');

  // Upload PDF option next to Insert / Edit Link in same toolbar/popover
  assert.match(editorSrc, /Insert \/ Edit Link/);
  assert.match(editorSrc, /Upload PDF/);
  assert.match(editorSrc, /accept="application\/pdf,\.pdf"/);
  assert.match(editorSrc, /uploadPublicPdfAsset/);
  assert.match(editorSrc, /Retry Upload/);
  assert.match(editorSrc, /Uploading PDF\.\.\./);
  assert.match(editorSrc, /insertOrUpdateInlineLink/);
  assert.match(editorSrc, /Remove Link/);

  // Never expose ImageKit private key in frontend code
  assert.equal(editorSrc.includes('IMAGEKIT_PRIVATE_KEY'), false);
  assert.equal(mediaUploadSrc.includes('IMAGEKIT_PRIVATE_KEY'), false);
  assert.equal(richTextSrc.includes('IMAGEKIT_PRIVATE_KEY'), false);

  // RichInlineText renders PDFs and /uploads/ links safely in a new tab
  assert.match(richTextSrc, /isPdfOrUploadedAssetHref/);
  assert.match(richTextSrc, /resolveMediaUrl/);
  assert.match(richTextSrc, /target="_blank"/);
  assert.match(richTextSrc, /rel="noopener noreferrer"/);

  // Client utility checks %PDF- magic bytes and 20 MB cap
  assert.match(mediaUploadSrc, /MAX_PDF_UPLOAD_BYTES = 20 \* 1024 \* 1024/);
  assert.match(mediaUploadSrc, /validatePdfMagicBytes/);
  assert.match(mediaUploadSrc, /xhr\.upload\.onprogress/);

  // Express server validates %PDF- magic bytes and uploads public PDFs to ImageKit when configured
  assert.match(serverSrc, /\/eclub4u\/documents/);
  assert.match(serverSrc, /isPdfHeader/);
  assert.match(serverSrc, /isPrivateFile: false/);

  // Confirm no standalone Download Manager page was added
  assert.equal(
    fs.existsSync(path.join(process.cwd(), 'src/components/admin/DownloadManagerPanel.tsx')),
    false
  );
});
