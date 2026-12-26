import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildCustomPageHref,
  findInlineLinkAtSelection,
  getPageDestinations,
  insertOrUpdateInlineLink,
  normalizeCustomPageSlug,
  parseInlineLinks,
  removeInlineLinkKeepText,
  resolveHrefToRoute,
  sanitizeLinkUrl,
  stripInlineLinksToPlainText,
  validateCustomPageSlug,
} from '../src/utils/pageRegistry.ts';
import { BURMESE_CMS_DOC_ID, BURMESE_CMS_SLUG } from '../src/i18n/burmeseCms.ts';

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

function makeSystemPages() {
  return [
    {
      id: 'home',
      slug: '',
      title: 'Home',
      isPublished: true,
      isSystemPage: true,
      sections: [],
    },
    {
      id: 'about',
      slug: 'about',
      title: 'About Us',
      isPublished: true,
      isSystemPage: true,
      sections: [],
    },
    {
      id: BURMESE_CMS_DOC_ID,
      slug: BURMESE_CMS_SLUG,
      title: 'Burmese CMS',
      isPublished: true,
      isSystemPage: true,
      sections: [],
    },
  ];
}

test('1-3. Creating a custom Download page exposes it in the unified destination registry (buttons & inline links)', () => {
  const pages = makeSystemPages();
  const slugCheck = validateCustomPageSlug('', pages, { fallbackTitle: 'Download' });
  assert.equal(slugCheck.ok, true);
  assert.equal(slugCheck.slug, 'download');

  const downloadPage = {
    id: `page_${slugCheck.slug}`,
    slug: slugCheck.slug,
    title: 'Download',
    isPublished: true,
    isSystemPage: false,
    sections: [],
  };
  pages.push(downloadPage);

  const destinations = getPageDestinations(pages);
  const found = destinations.find((d) => d.slug === 'download');
  assert.ok(found, 'Download page must appear in unified destination registry');
  assert.equal(found.title, 'Download');
  assert.equal(found.href, '/page/download');
  assert.equal(found.kind, 'custom');
  assert.equal(found.label, 'Download (/page/download)');

  // Burmese CMS internal doc must never appear as a public destination
  assert.equal(
    destinations.some((d) => d.id === BURMESE_CMS_DOC_ID || d.slug === BURMESE_CMS_SLUG),
    false,
    'Burmese CMS internal document must be excluded from destination selectors'
  );
});

test('4-6. Button destinations and inline hyperlinks to Download resolve accurately to custom-page route', () => {
  const href = buildCustomPageHref('Download');
  assert.equal(href, '/page/download');

  // Button destination resolution (fixes prior /page/download -> slug: "page/download" bug!)
  for (const variant of ['/page/download', 'page/download', '/page/download/', '/download']) {
    const resolved = resolveHrefToRoute(variant);
    assert.equal(resolved.type, 'internal');
    assert.deepEqual(resolved.route, { name: 'custom-page', slug: 'download' });
  }

  // Inline hyperlink insertion & parsing
  const source = 'Get the latest English Paradise app on our Download page today.';
  const start = source.indexOf('Download page');
  const end = start + 'Download page'.length;

  const inserted = insertOrUpdateInlineLink(source, start, end, 'Download page', href);
  assert.equal(inserted.ok, true);
  assert.equal(
    inserted.text,
    'Get the latest English Paradise app on our [Download page](/page/download) today.'
  );

  const segments = parseInlineLinks(inserted.text);
  assert.equal(segments.length, 3);
  assert.equal(segments[0].type, 'text');
  assert.equal(segments[1].type, 'link');
  assert.equal(segments[1].text, 'Download page');
  assert.equal(segments[1].href, '/page/download');
  assert.equal(segments[1].kind, 'internal');
  assert.equal(segments[2].type, 'text');

  // Plain text stripping for button-wrapped cards avoids nested interactive elements
  assert.equal(stripInlineLinksToPlainText(inserted.text), source);
});

test('7-8. External HTTPS and mailto links work; unsafe URLs are blocked everywhere', () => {
  const ext = sanitizeLinkUrl('https://t.me/EnglishParadiseSales_bot?start=membership');
  assert.equal(ext.valid, true);
  assert.equal(ext.kind, 'external');
  const extRoute = resolveHrefToRoute('https://example.com/resource');
  assert.equal(extRoute.type, 'external');
  assert.equal(extRoute.href, 'https://example.com/resource');

  const mail = sanitizeLinkUrl('mailto:support@englishparadise.org');
  assert.equal(mail.valid, true);
  assert.equal(mail.kind, 'mailto');
  const mailRoute = resolveHrefToRoute('mailto:support@englishparadise.org');
  assert.equal(mailRoute.type, 'mailto');

  const unsafeUrls = [
    'javascript:alert(1)',
    'JAVASCRIPT:void(0)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'blob:https://example.com/123',
    '//evil.example.com/phish',
    'https://example.com\\@evil.com',
    '',
  ];
  for (const bad of unsafeUrls) {
    assert.equal(sanitizeLinkUrl(bad).valid, false, `Expected unsafe URL to be blocked: ${bad}`);
    assert.equal(
      resolveHrefToRoute(bad).type,
      'invalid',
      `Expected resolveHrefToRoute to reject unsafe URL: ${bad}`
    );
  }

  // Inline parser must NEVER emit a clickable link for unsafe protocols
  const injected = 'Click [here](javascript:alert(1)) or [bad](data:text/html,xss) now.';
  const segs = parseInlineLinks(injected);
  assert.equal(
    segs.some((s) => s.type === 'link'),
    false,
    'Unsafe inline links must never be rendered as link segments'
  );
  assert.equal(stripInlineLinksToPlainText(injected), 'Click here or bad now.');

  // Editor helper rejects unsafe URLs
  const blockedInsert = insertOrUpdateInlineLink('Click here', 6, 10, 'here', 'javascript:alert(1)');
  assert.equal(blockedInsert.ok, false);
});

test('9. Renaming, unpublishing, deleting, duplicate slugs, and reserved slugs are handled safely', () => {
  const pages = [
    ...makeSystemPages(),
    {
      id: 'page_download',
      slug: 'download',
      title: 'Download',
      isPublished: true,
      isSystemPage: false,
      sections: [],
    },
  ];

  // Reserved system slugs rejected
  assert.equal(validateCustomPageSlug('membership', pages).ok, false);
  assert.equal(validateCustomPageSlug('listening', pages).ok, false);
  assert.equal(validateCustomPageSlug('burmese-cms', pages).ok, false);

  // Duplicate slug rejected
  assert.equal(validateCustomPageSlug('Download', pages).ok, false);
  // Editing the same page with its own slug is allowed
  assert.equal(validateCustomPageSlug('download', pages, { excludePageId: 'page_download' }).ok, true);

  // Renaming updates label while keeping stable route/slug
  const renamed = pages.map((p) =>
    p.id === 'page_download' ? { ...p, title: 'Download Mobile App' } : p
  );
  const renamedOpt = getPageDestinations(renamed).find((d) => d.href === '/page/download');
  assert.equal(renamedOpt?.title, 'Download Mobile App');
  assert.equal(renamedOpt?.label, 'Download Mobile App (/page/download)');

  // Unpublishing hides from public destination registry (and keeps visible only if includeUnpublished)
  const unpublished = renamed.map((p) =>
    p.id === 'page_download' ? { ...p, isPublished: false } : p
  );
  assert.equal(
    getPageDestinations(unpublished).some((d) => d.href === '/page/download'),
    false
  );
  const draftOpt = getPageDestinations(unpublished, { includeUnpublished: true }).find(
    (d) => d.href === '/page/download'
  );
  assert.ok(draftOpt && draftOpt.label.includes('Draft'));

  // Deleting removes destination completely
  const deleted = unpublished.filter((p) => p.id !== 'page_download');
  assert.equal(
    getPageDestinations(deleted, { includeUnpublished: true }).some((d) => d.href === '/page/download'),
    false
  );

  // Deduplication prevents duplicate routes even if corrupted data exists
  const duped = [
    ...pages,
    {
      id: 'page_download_dup',
      slug: 'download',
      title: 'Duplicate Download',
      isPublished: true,
      isSystemPage: false,
      sections: [],
    },
  ];
  const dlMatches = getPageDestinations(duped).filter((d) => d.href === '/page/download');
  assert.equal(dlMatches.length, 1);
});

test('10. English and Myanmar Unicode text + inline link edit & remove preserve exact text', () => {
  const myText = 'ကျွန်ုပ်တို့၏ အက်ပ်ကို ဒေါင်းလုဒ်စာမျက်နှာ တွင် ရယူနိုင်ပါသည်။';
  const myLabel = 'ဒေါင်းလုဒ်စာမျက်နှာ';
  const start = myText.indexOf(myLabel);
  const end = start + myLabel.length;

  const inserted = insertOrUpdateInlineLink(myText, start, end, myLabel, '/page/download');
  assert.equal(inserted.ok, true);

  const segs = parseInlineLinks(inserted.text);
  const linkSeg = segs.find((s) => s.type === 'link');
  assert.ok(linkSeg);
  assert.equal(linkSeg.text, myLabel);
  assert.equal(linkSeg.href, '/page/download');

  // Edit existing link by cursor inside token
  const match = findInlineLinkAtSelection(inserted.text, start + 5, start + 5);
  assert.ok(match);
  assert.equal(match.label, myLabel);
  assert.equal(match.href, '/page/download');

  const edited = insertOrUpdateInlineLink(
    inserted.text,
    match.start,
    match.end,
    myLabel,
    'https://englishparadise.org/download'
  );
  assert.equal(edited.ok, true);
  assert.equal(
    parseInlineLinks(edited.text).find((s) => s.type === 'link')?.href,
    'https://englishparadise.org/download'
  );

  // Remove link while preserving original Burmese text verbatim
  const editMatch = findInlineLinkAtSelection(edited.text, match.start + 2, match.start + 2);
  assert.ok(editMatch);
  const removed = removeInlineLinkKeepText(edited.text, editMatch);
  assert.equal(removed.text, myText);
});

test('11. Backward compatibility & unified architecture wiring across all editors/renderers', () => {
  // Legacy system paths keep resolving accurately
  assert.deepEqual(resolveHrefToRoute('/').route, { name: 'home' });
  assert.deepEqual(resolveHrefToRoute('/listening').route, {
    name: 'module',
    module: 'listening',
    lessonId: undefined,
  });
  assert.deepEqual(resolveHrefToRoute('/membership').route, { name: 'membership' });
  assert.deepEqual(resolveHrefToRoute('/about').route, { name: 'about' });
  assert.deepEqual(resolveHrefToRoute('/contact').route, { name: 'contact' });
  assert.deepEqual(resolveHrefToRoute('/level-test').route, { name: 'level-test' });
  assert.deepEqual(resolveHrefToRoute('/portal/notifications').route, {
    name: 'portal',
    tab: 'notifications',
  });
  assert.equal(normalizeCustomPageSlug('/page/My--Custom_Page/'), 'my-custom-page');

  // Verify every selector uses unified registry and zero hardcoded arrays remain
  const visualEditor = readRepoFile('src/editor/VisualWebsiteEditor.tsx');
  assert.ok(!visualEditor.includes('const INTERNAL_ROUTES ='));
  assert.ok(visualEditor.includes('<DestinationSelector'));
  assert.ok(visualEditor.includes('<InlineHyperlinkEditor'));

  const sectionMgr = readRepoFile('src/components/admin/SectionManagerPanel.tsx');
  assert.ok(sectionMgr.includes('<DestinationSelector'));
  assert.ok(sectionMgr.includes('<InlineHyperlinkEditor'));
  assert.ok(sectionMgr.includes('validateCustomPageSlug'));

  const navMgr = readRepoFile('src/components/admin/NavigationManagerPanel.tsx');
  assert.ok(!navMgr.includes('const COMMON_TARGETS ='));
  assert.ok(navMgr.includes('<DestinationSelector'));
  assert.ok(navMgr.includes('sanitizeLinkUrl'));

  const pushPanel = readRepoFile('src/components/admin/AdminPushNotificationsPanel.tsx');
  assert.ok(!pushPanel.includes('const DESTINATION_PRESETS ='));
  assert.ok(pushPanel.includes('getPageDestinations('));

  const bilingual = readRepoFile('src/components/admin/BilingualContentEditorPanel.tsx');
  assert.ok(bilingual.includes('<InlineHyperlinkEditor'));
  assert.ok(bilingual.includes('<RichInlineText'));

  const renderer = readRepoFile('src/components/VisualPageRenderer.tsx');
  assert.ok(renderer.includes('<RichInlineText'));
  assert.ok(renderer.includes('navigateWithHref'));
  assert.ok(!renderer.includes('dangerouslySetInnerHTML'));

  const richText = readRepoFile('src/components/RichInlineText.tsx');
  assert.ok(!richText.includes('dangerouslySetInnerHTML'));
  assert.ok(richText.includes('noopener,noreferrer'));

  const app = readRepoFile('src/App.tsx');
  assert.ok(app.includes('isBurmeseCmsDoc'));
  assert.ok(app.includes('Page not found'));
});
