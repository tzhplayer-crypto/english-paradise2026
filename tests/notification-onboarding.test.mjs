import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const modalSource = fs.readFileSync(
  new URL('../src/components/PushPromptModal.tsx', import.meta.url),
  'utf8'
);
const settingsSource = fs.readFileSync(
  new URL('../src/components/PushNotificationSettings.tsx', import.meta.url),
  'utf8'
);
const clientSource = fs.readFileSync(
  new URL('../src/utils/webPushClient.ts', import.meta.url),
  'utf8'
);
const enSource = fs.readFileSync(
  new URL('../src/i18n/en.ts', import.meta.url),
  'utf8'
);
const mySource = fs.readFileSync(
  new URL('../src/i18n/my.ts', import.meta.url),
  'utf8'
);

test('Notification onboarding: uses persistent localStorage per UID for Maybe Later dismissal', () => {
  assert.ok(modalSource.includes('window.localStorage.getItem'));
  assert.ok(modalSource.includes('window.localStorage.setItem'));
  assert.ok(modalSource.includes('ep_push_prompt_dismissed_v1:'));
  assert.ok(!modalSource.includes('window.sessionStorage'));
});

test('Notification onboarding: contains required EN and MY copy', () => {
  assert.ok(enSource.includes("'pushPrompt.title': 'Stay Updated!'"));
  assert.ok(
    enSource.includes(
      "'pushPrompt.description': 'Enable notifications to receive important updates about your lessons, assignments, teacher feedback, and membership.'"
    )
  );
  assert.ok(enSource.includes("'pushPrompt.allowBtn': 'Allow Notifications'"));
  assert.ok(enSource.includes("'pushPrompt.maybeLaterBtn': 'Maybe Later'"));
  assert.ok(enSource.includes("'pushPrompt.openSettingsBtn': 'Notification Settings'"));
  assert.ok(mySource.includes("'pushPrompt.openSettingsBtn':"));
});

test('Notification onboarding: never triggers native requestPermission automatically on mount', () => {
  // Only handleAllowNotifications (click handler) invokes subscribeCurrentDevice
  const useEffectBlock = modalSource.slice(
    modalSource.indexOf('useEffect(() => {'),
    modalSource.indexOf('const handleDismiss =')
  );
  assert.ok(!useEffectBlock.includes('requestPermission'));
  assert.ok(!useEffectBlock.includes('subscribeCurrentDevice'));
});

test('Notification onboarding: prevents cross-account silent subscription takeover', () => {
  assert.ok(clientSource.includes('export function canSilentlySyncPushForUser'));
  assert.ok(clientSource.includes('ep_push_last_owner_uid'));
  assert.ok(modalSource.includes('canSilentlySyncPushForUser(uid)'));
  assert.ok(settingsSource.includes('canSilentlySyncPushForUser(firebaseUser.uid)'));
});

test('Notification onboarding: links denied state to Notification Settings and handles iOS PWA', () => {
  assert.ok(modalSource.includes("navigate({ name: 'portal', tab: 'notifications' })"));
  assert.ok(modalSource.includes("env.requiresHomeScreenInstall"));
  assert.ok(modalSource.includes("env.permission === 'denied'"));
  assert.ok(modalSource.includes('deviceLimitState?.exceeded'));
});

test('Notification onboarding: checks live auth.currentUser after async subscribe and reuses existing PushSubscription', () => {
  assert.ok(modalSource.includes('auth.currentUser?.uid !== targetUid'));
  assert.ok(clientSource.includes('let sub = await reg.pushManager.getSubscription();'));
  assert.ok(clientSource.includes('if (!sub) {'));
});

