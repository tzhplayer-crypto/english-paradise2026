import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_LANGUAGE,
  isValidLanguage,
  LANGUAGE_STORAGE_KEY,
  translate,
  translateCmsText,
} from '../src/i18n/index.ts';
import {
  BURMESE_CMS_DOC_ID,
  containsMyanmarScript,
  createEmptyBurmeseStore,
  getBurmeseContactField,
  getBurmeseElementText,
  getBurmeseFooterSummary,
  getBurmeseItemText,
  getBurmeseModuleText,
  getBurmeseNavLabel,
  getBurmesePlanFeatures,
  getBurmesePlanText,
  isBurmeseCmsDoc,
  parseBurmeseCmsDoc,
  serializeBurmeseStoreToSitePage,
} from '../src/i18n/burmeseCms.ts';
import { EN_MESSAGES } from '../src/i18n/en.ts';
import { CMS_EXACT_MY_MAP, MY_MESSAGES } from '../src/i18n/my.ts';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('i18n dictionaries have 100% key parity and safe English fallback', () => {
  assert.equal(DEFAULT_LANGUAGE, 'en');
  assert.equal(LANGUAGE_STORAGE_KEY, 'ep_language_preference');
  assert.equal(isValidLanguage('en'), true);
  assert.equal(isValidLanguage('my'), true);
  assert.equal(isValidLanguage('fr'), false);

  const enKeys = Object.keys(EN_MESSAGES).sort();
  const myKeys = Object.keys(MY_MESSAGES).sort();
  assert.deepEqual(myKeys, enKeys, 'EN_MESSAGES and MY_MESSAGES must have identical keys');

  for (const key of enKeys) {
    assert.ok(String(MY_MESSAGES[key]).trim().length > 0, `Empty Burmese translation for ${key}`);
  }

  assert.equal(translate('en', 'nav.home'), 'Home');
  assert.equal(translate('my', 'nav.home'), MY_MESSAGES['nav.home']);
  assert.equal(
    translate('my', 'portal.welcome', { name: 'Aung' }),
    MY_MESSAGES['portal.welcome'].replace('{name}', 'Aung')
  );
});

test('translateCmsText translates exact default strings in Burmese and preserves custom or lesson content', () => {
  assert.equal(translateCmsText('en', 'Why Learners Choose English Paradise'), 'Why Learners Choose English Paradise');
  assert.equal(
    translateCmsText('my', 'Start Learning'),
    CMS_EXACT_MY_MAP['Start Learning']
  );
  const customAdminText = 'Custom Teacher Note: Read Chapter 4 before Friday.';
  assert.equal(translateCmsText('my', customAdminText), customAdminText);

  const englishLessonSentence = 'The present perfect tense connects past actions with the present moment.';
  assert.equal(translateCmsText('my', englishLessonSentence), englishLessonSentence);
});

test('LanguageSwitcher uses real Myanmar flag SVG (never emoji MM fallback) and ONLY Eng in Burmese mode', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'public/flags/mm.svg')), 'public/flags/mm.svg must exist');
  const svgAsset = read('public/flags/mm.svg');
  assert.ok(svgAsset.includes('#FECB00') && svgAsset.includes('#34B233') && svgAsset.includes('#EA2839'));

  const src = read('src/components/LanguageSwitcher.tsx');
  assert.ok(src.includes('data-testid="myanmar-flag-svg"'), 'Must render inline Myanmar flag SVG');
  const jsx = src.slice(src.indexOf('export function LanguageSwitcher'));
  const returnBody = jsx.slice(jsx.indexOf('return ('));
  assert.ok(!returnBody.includes('🇲🇲'), 'Rendered switcher must not rely on regional indicator emoji that renders as MM');
  assert.match(returnBody, /data-testid="header-language-switcher"/);
  assert.match(returnBody, /<MyanmarFlagSvg/);
  assert.match(returnBody, />\s*Eng\s*</);
  assert.ok(!returnBody.includes('🇬🇧'), 'UK flag must never appear');
  assert.ok(!returnBody.includes('မြန်မာ'), 'Word မြန်မာ must never appear in the switcher');
});

test('Navbar keeps LanguageSwitcher visible on mobile, tablet, and desktop beside theme control', () => {
  const nav = read('src/components/Navbar.tsx');
  const themeIdx = nav.indexOf('header-theme-menu-button');
  const langIdx = nav.indexOf('<LanguageSwitcher');
  assert.ok(themeIdx > 0, 'Navbar must contain header-theme-menu-button');
  assert.ok(langIdx > themeIdx, 'LanguageSwitcher must sit immediately beside theme control');

  const between = nav.slice(themeIdx, langIdx);
  assert.ok(!between.includes('hidden sm:flex'), 'LanguageSwitcher must not be hidden on mobile');
});

test('English fonts remain primary in fallback stacks while Myanmar line-height is scoped to Myanmar script', () => {
  const html = read('index.html');
  assert.ok(html.includes('Noto+Sans+Myanmar'), 'index.html must load Noto Sans Myanmar');
  assert.ok(html.includes('ep_language_preference'), 'index.html must restore saved language before first paint');

  const css = read('src/index.css');
  assert.ok(
    css.includes("'Plus Jakarta Sans', 'Noto Sans Myanmar'"),
    'Body font stack must keep Plus Jakarta Sans first'
  );
  assert.ok(
    css.includes("'Fraunces', 'Noto Sans Myanmar'"),
    'Heading font stack must keep Fraunces first'
  );
  assert.ok(
    css.includes("'JetBrains Mono', 'Noto Sans Myanmar'"),
    'Monospace font stack must keep JetBrains Mono first'
  );
  assert.ok(!css.includes('html[lang="my"]'), 'Must not apply global html[lang="my"] font/line-height overrides');
  assert.ok(!css.includes('html.lang-my'), 'Must not apply global html.lang-my font/line-height overrides');
  assert.ok(css.includes('.myanmar-script'), 'Must scope Myanmar line-height/letter-spacing via .myanmar-script');

  const renderer = read('src/components/VisualPageRenderer.tsx');
  assert.ok(renderer.includes('containsMyanmarScript'), 'VisualPageRenderer must detect Myanmar script per element');
  assert.ok(
    !renderer.includes("? \"'Noto Sans Myanmar', 'Myanmar Text'"),
    'VisualPageRenderer must never force Noto Sans Myanmar ahead of English fonts'
  );

  const mySrc = read('src/i18n/my.ts');
  assert.ok(!/Zawgyi/i.test(mySrc), 'my.ts must not reference Zawgyi');
  assert.ok(!/\u1031\u103B|\u103B\u103C/.test(mySrc), 'my.ts must contain standard Myanmar Unicode only');
});

test('Membership cards keep 3-column horizontal grid with proportional scaling and bottom-aligned CTAs', () => {
  const page = read('src/pages/MembershipPage.tsx');
  assert.ok(page.includes('data-testid="membership-plans-grid"'));
  assert.ok(page.includes('grid grid-cols-3 gap-1.5 sm:gap-3 lg:gap-6'));
  assert.ok(!page.includes('grid-cols-1 md:grid-cols-2 lg:grid-cols-3'));
  assert.ok(page.includes('aspect-[16/10] lg:aspect-auto'));
  assert.ok(page.includes('line-clamp-2 lg:line-clamp-none'));
  assert.ok(page.includes('mt-auto'));

  const renderer = read('src/components/VisualPageRenderer.tsx');
  assert.ok(renderer.includes('data-testid="home-membership-plans-grid"'));
  assert.ok(renderer.includes('grid grid-cols-3 gap-1.5 sm:gap-3 lg:gap-6'));
  assert.ok(renderer.includes('aspect-[16/10] lg:aspect-auto'));
  assert.ok(renderer.includes('line-clamp-2 lg:line-clamp-none'));
  assert.ok(renderer.includes('mt-auto'));
});

test('Why Learners Choose and FAQ sections apply compact mobile spacing while preserving touch targets', () => {
  const renderer = read('src/components/VisualPageRenderer.tsx');
  assert.ok(renderer.includes('data-testid="why-choose-section"'));
  assert.ok(renderer.includes('space-y-4 sm:space-y-10'));
  assert.ok(renderer.includes('data-testid="faq-section"'));
  assert.ok(renderer.includes('space-y-3.5 sm:space-y-8'));
  assert.ok(renderer.includes('min-h-[44px]'));

  const viewFnStart = renderer.indexOf('function EditableElementView');
  const viewFnEnd = renderer.indexOf('export function VisualPageRenderer');
  const viewFnBody = renderer.slice(viewFnStart, viewFnEnd > viewFnStart ? viewFnEnd : viewFnStart + 9000);
  const hookCalls = viewFnBody.match(/useLanguage\(/g) || [];
  assert.equal(hookCalls.length, 1, 'EditableElementView must call useLanguage() exactly once at the top level');
});

test('Burmese CMS store serializes separately in sitePages/ep_content_my with clean fallback for blanks', () => {
  assert.equal(containsMyanmarScript('Hello English 123'), false);
  assert.equal(containsMyanmarScript('အင်္ဂလိပ်စာ လေ့လာပါ'), true);
  assert.equal(containsMyanmarScript('English + မြန်မာ'), true);

  const store = createEmptyBurmeseStore();
  store.pages = {
    home: {
      sections: {
        hero_main: {
          elements: {
            hero_headline: { content: 'အင်္ဂလိပ်စာကို စနစ်တကျ လေ့လာပါ' },
            hero_blank: { content: '   ' },
          },
          items: {
            why_1: { title: 'စနစ်တကျ သင်ခန်းစာများ', description: 'အခြေခံမှ အဆင့်မြင့်အထိ' },
          },
        },
      },
    },
  };
  store.membershipPlans = {
    plan_lifetime: {
      name: 'တစ်သက်တာ အဖွဲ့ဝင်',
      tagline: 'အကောင်းဆုံး ရွေးချယ်မှု',
      features: ['သင်ခန်းစာအားလုံး ဝင်ရောက်ခွင့်', ''],
      buttonText: 'စတင်ရယူမည်',
    },
  };
  store.modules = {
    listening: { title: 'နားထောင်ခြင်း စတူဒီယို' },
  };
  store.contact = {
    title: 'ဆက်သွယ်ရန်',
  };
  store.settings = {
    footerSummary: 'အွန်လိုင်း အင်္ဂလိပ်စာ သင်တန်းကျောင်း',
    navLabels: { nav_home: 'ပင်မစာမျက်နှာ' },
  };

  const doc = serializeBurmeseStoreToSitePage(store, 'admin_uid_1');
  assert.equal(doc.id, BURMESE_CMS_DOC_ID);
  assert.equal(doc.isSystemPage, true);
  assert.equal(doc.isPublished, true);
  assert.equal(isBurmeseCmsDoc(doc), true);
  assert.equal(isBurmeseCmsDoc({ id: 'home', slug: 'home' }), false);

  const parsed = parseBurmeseCmsDoc(doc);
  assert.equal(
    getBurmeseElementText(parsed, 'home', 'hero_main', 'hero_headline', 'content'),
    'အင်္ဂလိပ်စာကို စနစ်တကျ လေ့လာပါ'
  );
  assert.equal(
    getBurmeseElementText(parsed, 'home', 'hero_main', 'hero_blank', 'content'),
    undefined
  );
  assert.equal(
    getBurmeseItemText(parsed, 'home', 'hero_main', 'why_1', 'title'),
    'စနစ်တကျ သင်ခန်းစာများ'
  );
  assert.equal(getBurmesePlanText(parsed, 'plan_lifetime', 'name'), 'တစ်သက်တာ အဖွဲ့ဝင်');
  assert.deepEqual(getBurmesePlanFeatures(parsed, 'plan_lifetime'), ['သင်ခန်းစာအားလုံး ဝင်ရောက်ခွင့်']);
  assert.equal(getBurmeseModuleText(parsed, 'listening', 'title'), 'နားထောင်ခြင်း စတူဒီယို');
  assert.equal(getBurmeseModuleText(parsed, 'reading', 'title'), undefined);
  assert.equal(getBurmeseContactField(parsed, 'title'), 'ဆက်သွယ်ရန်');
  assert.equal(getBurmeseNavLabel(parsed, 'nav_home'), 'ပင်မစာမျက်နှာ');
  assert.equal(getBurmeseFooterSummary(parsed), 'အွန်လိုင်း အင်္ဂလိပ်စာ သင်တန်းကျောင်း');

  // Ensure Admin dashboard exposes the separate bilingual editor tab strictly for admin
  const adminSrc = read('src/pages/AdminDashboardPage.tsx');
  assert.ok(adminSrc.includes("id: 'bilingual'"));
  assert.ok(adminSrc.includes('English / မြန်မာ Content'));
  assert.ok(adminSrc.includes("tab === 'bilingual' && isAdmin"));
});

test('Membership cards stay 3-column with no transform scale and aligned heights/prices/CTAs', () => {
  for (const rel of ['src/pages/MembershipPage.tsx', 'src/components/VisualPageRenderer.tsx']) {
    const src = read(rel);
    assert.ok(src.includes('grid grid-cols-3 gap-1.5 sm:gap-3 lg:gap-6'), `${rel} must use grid-cols-3 across breakpoints`);
    assert.ok(!/scale\s*\(\s*0?\./i.test(src), `${rel} must not rely on CSS transform scale for mobile cards`);
    assert.ok(src.includes('min-h-[2.4em]'), `${rel} must align title block heights across the 3-column row`);
    assert.ok(src.includes('min-h-[28px] sm:min-h-[36px] lg:min-h-[46px]'), `${rel} must align compact bottom CTAs on mobile/tablet and preserve desktop`);
    assert.ok(src.includes('flex-1'), `${rel} must stretch inner content so bottom CTAs align`);
  }
});

test('Bilingual admin content editor accepts English, Myanmar Unicode, mixed text, spaces, and newlines without altering input mid-typing', () => {
  const editor = read('src/components/admin/BilingualContentEditorPanel.tsx');
  assert.ok(editor.includes('sanitizeBurmeseDraftForSave'), 'Must sanitize whitespace-only entries only on save');
  assert.ok(editor.includes('if (value.length > 0)'), 'Draft mutators must preserve raw typed spaces and mixed input');
  assert.ok(!editor.includes("lang=\"my\""), 'Must not force lang="my" attribute on editor inputs');
  assert.ok(!editor.includes("contentLang === 'my' ? 'myanmar-input' : ''"), 'Both English and Burmese editors must share the unified Latin+Myanmar fallback font stack');
  assert.ok(!editor.includes("lines.filter((l) => l.trim().length > 0)"), 'Features textarea must not strip blank lines mid-typing');
  assert.ok(editor.includes('which stored content version'), 'Editor helper copy must clarify language selector controls stored version only');
});

test('Membership purchase form uses read-only account info, BrandLogo header, large QR, plain Note, and exact EN/MY copy', () => {
  assert.equal(
    EN_MESSAGES['payment.emailNote'],
    'Please enter an email address that you actually use and can access.'
  );
  assert.equal(
    MY_MESSAGES['payment.emailNote'],
    'အမှန်တကယ် အသုံးပြုနေပြီး ဝင်ရောက်အသုံးပြုနိုင်သော Email လိပ်စာကိုသာ အသုံးပြုပေးပါ။'
  );
  assert.equal(
    EN_MESSAGES['payment.thankYouMessage'],
    'Thank you for your purchase! Please wait a moment while we verify your payment.'
  );
  assert.equal(
    MY_MESSAGES['payment.thankYouMessage'],
    'ဝယ်ယူအားပေးမှုအတွက် ကျေးဇူးတင်ပါသည်။ ငွေပေးချေမှုကို စစ်ဆေးနေစဉ် ခေတ္တစောင့်ဆိုင်းပေးပါ။'
  );

  // Exact progress stages in both languages
  assert.equal(EN_MESSAGES['payment.stageUploading'], 'Uploading payment screenshot...');
  assert.equal(EN_MESSAGES['payment.stageSubmitting'], 'Submitting payment request...');
  assert.equal(EN_MESSAGES['payment.stageConfirming'], 'Confirming submission...');
  assert.equal(MY_MESSAGES['payment.stageUploading'], 'ငွေပေးချေမှု Screenshot တင်နေပါသည်...');
  assert.equal(MY_MESSAGES['payment.stageSubmitting'], 'Payment Request ပေးပို့နေပါသည်...');
  assert.equal(MY_MESSAGES['payment.stageConfirming'], 'တင်သွင်းမှုကို အတည်ပြုနေပါသည်...');

  const modal = read('src/components/PaymentSubmissionModal.tsx');
  // 1. Read-only account info — no editable Name or Email inputs
  assert.ok(modal.includes('data-testid="payment-account-info"'), 'Must render read-only account info section');
  assert.ok(modal.includes('data-testid="payment-account-name"'), 'Must display auto-loaded account name');
  assert.ok(modal.includes('data-testid="payment-account-email"'), 'Must display auto-loaded account email');
  assert.ok(!modal.includes('id="pay-fullname"'), 'Editable Name input must be removed');
  assert.ok(!modal.includes('id="pay-email"'), 'Editable Email input must be removed');
  assert.ok(modal.includes('userProfile?.displayName || firebaseUser?.displayName'), 'Must prefer latest saved Firestore profile displayName with Firebase Auth fallback');
  assert.ok(modal.includes('firebaseUser?.email || userProfile?.email'), 'Must prefer Firebase email with Firestore fallback');
  assert.ok(modal.includes('missingAccountMessage'), 'Must surface clear localized message when account info is missing');

  // 2. Official theme-aware BrandLogo header matching Navbar.tsx (not app icon)
  assert.ok(modal.includes('data-testid="payment-modal-brand-header"'), 'Must render website brand header');
  assert.ok(modal.includes('<BrandLogo'), 'Must reuse BrandLogo component for automatic light/dark switching');
  assert.ok(!modal.includes('icon-192x192'), 'Must never use app icon in modal header');
  assert.ok(modal.includes('data-testid="selected-plan-summary"'), 'Must display selected plan summary below brand header');
  assert.ok(!modal.includes('payment.selectPlan'), 'Must not ask user to re-select plan after coming from Membership page');

  // 3. Larger QR display using exact admin config without cropping
  assert.ok(modal.includes('activeMethod.qrImageUrl'), 'Must reuse actual admin-configured QR URL');
  assert.ok(modal.includes('max-w-[360px] sm:max-w-[420px]'), 'QR container must use larger responsive width');
  assert.ok(modal.includes('object-contain'), 'QR image must preserve aspect ratio without cropping');

  // 4. Plain neutral Note (no warning box, no border, no AlertCircle icon)
  const noteStart = modal.indexOf('data-testid="payment-email-note"');
  assert.ok(noteStart > 0, 'Must display Note section below upload field');
  const noteSnippet = modal.slice(Math.max(0, noteStart - 40), noteStart + 320);
  assert.ok(!noteSnippet.includes('bg-amber-'), 'Note must not use amber warning background');
  assert.ok(!noteSnippet.includes('border-amber-'), 'Note must not use amber warning border');
  assert.ok(!noteSnippet.includes('bg-rose-'), 'Note must not use red warning background');
  assert.ok(!noteSnippet.includes('<AlertCircle'), 'Note must not display warning exclamation icon');
  assert.ok(modal.includes("t('payment.emailNote')"), 'Note must render active UI language only');

  // 5. Confirmation & progress stages & pending-safe Telegram delivery
  assert.ok(modal.includes("t('payment.thankYouMessage')"), 'Thank You must render active UI language only');
  assert.ok(modal.includes("t('payment.statusPendingVerification')"), 'Confirmation must clearly state pending verification status');
  assert.ok(modal.includes('data-testid="payment-delivery-processing"'), 'Pending Telegram status must show neutral processing state instead of retry error');
  assert.ok(modal.includes('submittingRef.current'), 'Must guard against duplicate submissions');
  assert.ok(modal.includes('idempotencyKeyRef.current'), 'Must send stable idempotencyKey per attempt');
  assert.ok(modal.includes('preferredLanguage: language'), 'Must pass active UI language to backend payment submission');
});

test('Payment submission backend enforces authoritative identity, idempotency, fast parallel reads, direct-bytes OCR, and non-blocking post-commit tasks', () => {
  const workerIdx = read('worker/index.ts');
  const submitStart = workerIdx.indexOf("app.post('/api/payments/submit'");
  const submitEnd = workerIdx.indexOf('const handleRetryPaymentTelegram', submitStart);
  assert.ok(submitStart > 0 && submitEnd > submitStart);
  const submitBody = workerIdx.slice(submitStart, submitEnd);

  // Server-authoritative identity
  assert.ok(!submitBody.includes("form.get('fullName')"), 'Backend must ignore client-submitted fullName');
  assert.ok(!submitBody.includes("form.get('email')"), 'Backend must ignore client-submitted email');
  assert.ok(submitBody.includes('authoritativeEmail'), 'Backend must derive authoritativeEmail from verified caller + Firestore profile');
  assert.ok(submitBody.includes('authoritativeName'), 'Backend must derive authoritativeName from verified caller + Firestore profile');

  // Idempotency key replay check before pending guard
  const idemCheckIdx = submitBody.indexOf('pay_idem:');
  const pendingCheckIdx = submitBody.indexOf("membership.membershipStatus === 'pending'");
  assert.ok(idemCheckIdx > 0 && idemCheckIdx < pendingCheckIdx, 'Idempotency replay check must run BEFORE pending guard');
  assert.ok(submitBody.includes('idempotentReplay: true'), 'Idempotency replay must return original receipt safely');

  // Performance: parallel lookups, no redundant ImageKit re-download, waitUntil post-commit
  assert.ok(submitBody.includes('Promise.all(['), 'Duplicate check and plan lookup must run in parallel');
  assert.ok(!submitBody.includes('downloadPrivateImageKitFile('), 'OCR must reuse in-memory validatedImage.bytes instead of re-downloading from ImageKit');
  assert.ok(submitBody.includes('executionCtx.waitUntil(postCommitPromise)'), 'OCR/Telegram/CFO must run in background via waitUntil so response returns immediately after Firestore commit');
  assert.ok(submitBody.includes("telegramNotificationStatus: 'pending' as const"), 'Immediate 201 must report Telegram as pending, never failed');

  // Safety preserved: duplicate tx reservation & ImageKit failure manual-review guard
  assert.ok(submitBody.includes('reserveProcessedTxAtomic('), 'Atomic duplicate tx reservation must stay intact');
  assert.ok(submitBody.includes('commitProcessedTxAtomic('), 'Atomic duplicate tx commit must stay intact');
  assert.ok(submitBody.includes('releaseProcessedTxAtomic('), 'Atomic duplicate tx release must stay intact');
  assert.ok(submitBody.includes("if (imagekitUploadStatus === 'failed')"), 'Failed private ImageKit upload must still require manual review');

  // Client submitLifetimePayment: non-blocking refresh, progress stages, timeout recovery, pending status preserved
  const appCtx = read('src/context/AppContext.tsx');
  const submitFnStart = appCtx.indexOf('const submitLifetimePayment = useCallback(');
  const submitFnEnd = appCtx.indexOf('const retryPaymentNotificationEmail = useCallback(', submitFnStart);
  assert.ok(submitFnStart > 0 && submitFnEnd > submitFnStart);
  const submitFnBody = appCtx.slice(submitFnStart, submitFnEnd);

  assert.ok(submitFnBody.includes('void refreshUserAndAdminData().catch(() => {})'), 'Post-submit refresh must be non-blocking');
  assert.ok(!submitFnBody.includes('await refreshUserAndAdminData()'), 'Must not block confirmation behind full refreshUserAndAdminData()');
  assert.ok(submitFnBody.includes("resolveApiUrl('/api/membership/status')"), 'Timeout must verify uncertain backend outcome via /api/membership/status');
  assert.ok(submitFnBody.includes('65_000'), 'Submission timeout must be generous for image uploads');
  assert.ok(submitFnBody.includes("payload.onProgress?.('confirming')"), 'Must emit confirming stage before completing');
  assert.match(
    submitFnBody,
    /data\.telegramNotificationStatus\s*===\s*'sent'[\s\S]*?data\.telegramNotificationStatus\s*===\s*'failed'[\s\S]*?:\s*'pending'/,
    'Must never coerce pending Telegram status into failed'
  );
});

test('Automatic membership renewal notification is idempotent, localized, and sent strictly after approval commit', () => {
  const pushRoutes = read('worker/pushRoutes.ts');
  assert.ok(
    pushRoutes.includes('Your membership has been successfully renewed. Thank you for continuing to learn with English Paradise!'),
    'Must define exact English renewal message'
  );
  assert.ok(
    pushRoutes.includes('သင့် Membership သက်တမ်းတိုးခြင်း အောင်မြင်ပါပြီ။ English Paradise ကို ဆက်လက်အသုံးပြုပေးသည့်အတွက် ကျေးဇူးတင်ပါသည်။'),
    'Must define exact Burmese renewal message'
  );
  assert.ok(pushRoutes.includes('notif_renew_${subscriptionId}'), 'Must use deterministic in-app notification ID for idempotency');
  assert.ok(pushRoutes.includes('push:renewal_done:${subscriptionId}'), 'Must dedupe renewal notification event persistently');
  assert.ok(pushRoutes.includes("category: 'membership_update'"), 'Must use existing membership_update push category');
  assert.ok(pushRoutes.includes('categories.membership_update !== false'), 'Must respect user push category preference');
  assert.ok(pushRoutes.includes("app.post('/api/push/language'"), 'Must expose authenticated language preference sync endpoint');

  const workerIdx = read('worker/index.ts');
  const decisionStart = workerIdx.indexOf("app.post('/api/admin/memberships/:subId/decision'");
  assert.ok(decisionStart > 0);
  const decisionEnd = workerIdx.indexOf('async function commitWorkerAdminMembershipWrites', decisionStart);
  const decisionBody = workerIdx.slice(decisionStart, decisionEnd);
  const commitIdx = decisionBody.indexOf('await commitWorkerAdminMembershipWrites(c.env, caller, plan.writes)');
  const notifyIdx = decisionBody.indexOf('sendMembershipRenewalNotification(');
  assert.ok(commitIdx > 0 && notifyIdx > commitIdx, 'Renewal notification must execute strictly AFTER membership commit succeeds');
  assert.ok(decisionBody.includes('if (plan.alreadyProcessed)'), 'Must skip already-processed approvals');
  assert.ok(decisionBody.includes('if (approve)'), 'Must send renewal notification only on approval, never rejection or pending');
});

