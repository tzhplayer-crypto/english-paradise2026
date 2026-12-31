import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Camera, Check, Loader2, Pencil, RefreshCw, Trash2, User, X } from 'lucide-react';
import { timestampToMillis, useApp } from '../../context/AppContext';
import { sanitizeDisplayUrl, uploadScopedFile, validateImageFile } from '../../utils/mediaUpload';
import {
  MAX_DISPLAY_NAME_LENGTH,
  validateCustomerDisplayName,
} from '../../utils/profileName';
import { ManageDevicesSection } from './ManageDevicesSection';
import type { SkillModule } from '../../types';

function formatReadableDate(raw: unknown): string {
  if (!raw) return '—';
  const ms = timestampToMillis(raw);
  if (ms > 0) {
    return new Date(ms).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  }
  return '—';
}

export function StudentProfilePanel() {
  const {
    firebaseUser,
    userProfile,
    membershipStatus,
    hasLessonAccess,
    isMembershipExpired,
    allowedModules,
    levels,
    updateStudentProfile,
    changeCustomerDisplayName,
    retryCustomerNameSheetsSync,
    getCustomerNameSyncStatus,
  } = useApp();

  const [photoURL, setPhotoURL] = useState(userProfile?.photoURL || '');
  const [currentLevel, setCurrentLevel] = useState(userProfile?.currentLevel || 'Beginner');
  const [preferredModule, setPreferredModule] = useState<SkillModule | ''>(
    userProfile?.preferredModule || ''
  );
  const [learningGoal, setLearningGoal] = useState(userProfile?.learningGoal || '');
  const [bio, setBio] = useState(userProfile?.bio || '');

  // Dedicated Edit Name workflow state
  const [isEditingName, setIsEditingName] = useState(false);
  const [draftName, setDraftName] = useState(userProfile?.displayName || '');
  const [pendingConfirmName, setPendingConfirmName] = useState<string | null>(null);
  const [nameSaving, setNameSaving] = useState(false);
  const [nameErrorMsg, setNameErrorMsg] = useState('');
  const [nameStatusMsg, setNameStatusMsg] = useState('');
  const [sheetsSyncState, setSheetsSyncState] = useState<{
    status: 'synced' | 'pending' | 'skipped';
    displayName: string;
    message?: string;
  } | null>(null);
  const [retryingSync, setRetryingSync] = useState(false);
  const nameSubmitInFlightRef = useRef(false);

  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!userProfile) return;
    setPhotoURL(userProfile.photoURL || '');
    setCurrentLevel(userProfile.currentLevel || 'Beginner');
    setPreferredModule(userProfile.preferredModule || '');
    setLearningGoal(userProfile.learningGoal || '');
    setBio(userProfile.bio || '');
    if (!isEditingName) {
      setDraftName(userProfile.displayName || '');
    }
  }, [userProfile, isEditingName]);

  useEffect(() => {
    if (!firebaseUser?.uid) return;
    let active = true;
    void getCustomerNameSyncStatus().then((status) => {
      if (!active || !status) return;
      if (status.status === 'pending') {
        setSheetsSyncState({
          status: status.status,
          displayName: status.displayName,
          message: status.message,
        });
      }
    });
    return () => {
      active = false;
    };
  }, [firebaseUser?.uid, getCustomerNameSyncStatus]);

  useEffect(() => {
    if (!pendingConfirmName) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !nameSubmitInFlightRef.current) {
        setPendingConfirmName(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingConfirmName]);

  if (!firebaseUser || !userProfile) return null;

  const isActive = hasLessonAccess && !isMembershipExpired;
  const isPermanentLifetime = Boolean(
    isActive && (userProfile.lifetimeAccess || !userProfile.membershipExpiresAt)
  );
  const safeAvatarUrl = sanitizeDisplayUrl(photoURL);
  const savedDisplayName = userProfile.displayName || '';
  const initials = (savedDisplayName || userProfile.email || 'S')
    .trim()
    .slice(0, 2)
    .toUpperCase();

  const activePlanLabel =
    userProfile.activePlanName ||
    (isPermanentLifetime
      ? 'Lifetime Membership'
      : isActive
        ? 'Active Membership'
        : 'Free Account');

  const membershipLabel = isActive
    ? `Approved · ${activePlanLabel}`
    : isMembershipExpired
      ? 'Expired (Renewal Required)'
      : membershipStatus === 'pending'
        ? 'Pending Verification'
        : membershipStatus === 'rejected'
          ? 'Verification Declined'
          : 'Inactive (Free Account)';

  const expiryLabel = userProfile.membershipExpiresAt
    ? `${formatReadableDate(userProfile.membershipExpiresAt)}${isMembershipExpired ? ' (Expired)' : ''}`
    : isPermanentLifetime
      ? 'No Expiration (Lifetime)'
      : 'Not Active';

  const modulesLabel =
    isActive && allowedModules.length > 0
      ? allowedModules.map((m) => m.charAt(0).toUpperCase() + m.slice(1)).join(', ')
      : isActive
        ? 'All Five Modules'
        : 'Free Preview Only';

  const registrationDate = formatReadableDate(
    userProfile.createdAt || firebaseUser.metadata?.creationTime
  );

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg('');
    setStatusMsg('');
    try {
      validateImageFile(file);
      if (file.size > 5 * 1024 * 1024) {
        throw new Error('Profile picture must be 5 MB or smaller.');
      }
      setUploadingPhoto(true);
      const uploaded = await uploadScopedFile(file, 'avatar');
      setPhotoURL(uploaded.url);
      await updateStudentProfile({
        photoURL: uploaded.url,
        bio,
        learningGoal,
        preferredModule,
        currentLevel,
      });
      setStatusMsg('Profile picture uploaded and saved.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to upload profile picture.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleRemovePhoto = async () => {
    setErrorMsg('');
    setStatusMsg('');
    setSaving(true);
    try {
      setPhotoURL('');
      await updateStudentProfile({
        photoURL: '',
        bio,
        learningGoal,
        preferredModule,
        currentLevel,
      });
      setStatusMsg('Profile picture removed.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to remove profile picture.');
    } finally {
      setSaving(false);
    }
  };

  const handleStartEditName = () => {
    setNameErrorMsg('');
    setNameStatusMsg('');
    setDraftName(savedDisplayName);
    setIsEditingName(true);
  };

  const handleCancelEditName = () => {
    if (nameSubmitInFlightRef.current) return;
    setNameErrorMsg('');
    setDraftName(savedDisplayName);
    setPendingConfirmName(null);
    setIsEditingName(false);
  };

  const handleRequestNameConfirmation = () => {
    setNameErrorMsg('');
    setNameStatusMsg('');
    const result = validateCustomerDisplayName(draftName);
    if (!result.ok) {
      setNameErrorMsg(result.error);
      return;
    }
    if (result.value === savedDisplayName.trim()) {
      setNameErrorMsg('Please enter a different name than your current saved name.');
      return;
    }
    setDraftName(result.value);
    setPendingConfirmName(result.value);
  };

  const handleConfirmNameChange = async () => {
    if (!pendingConfirmName || nameSubmitInFlightRef.current) return;
    nameSubmitInFlightRef.current = true;
    setNameSaving(true);
    setNameErrorMsg('');
    setNameStatusMsg('');
    try {
      const outcome = await changeCustomerDisplayName(pendingConfirmName);
      setPendingConfirmName(null);
      setIsEditingName(false);
      setDraftName(outcome.displayName);
      setSheetsSyncState({
        status: outcome.sheetsSync.status,
        displayName: outcome.sheetsSync.displayName,
        message: outcome.sheetsSync.message,
      });
      if (outcome.sheetsSync.status === 'pending') {
        setNameStatusMsg('Your display name was saved to your account.');
      } else {
        setNameStatusMsg(
          outcome.sheetsSync.message || 'Your display name has been updated.'
        );
      }
    } catch (err) {
      setPendingConfirmName(null);
      setNameErrorMsg(
        err instanceof Error ? err.message : 'Unable to update your display name.'
      );
    } finally {
      nameSubmitInFlightRef.current = false;
      setNameSaving(false);
    }
  };

  const handleRetrySheetsSync = async () => {
    if (retryingSync) return;
    setRetryingSync(true);
    setNameErrorMsg('');
    try {
      const outcome = await retryCustomerNameSheetsSync();
      setSheetsSyncState({
        status: outcome.sheetsSync.status,
        displayName: outcome.sheetsSync.displayName,
        message: outcome.sheetsSync.message,
      });
      if (outcome.sheetsSync.status !== 'pending') {
        setNameStatusMsg(
          outcome.sheetsSync.message || 'Spreadsheet sync completed successfully.'
        );
      }
    } catch (err) {
      setNameErrorMsg(
        err instanceof Error ? err.message : 'Unable to retry spreadsheet sync.'
      );
    } finally {
      setRetryingSync(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    setSaving(true);
    try {
      await updateStudentProfile({
        photoURL,
        bio,
        learningGoal,
        preferredModule,
        currentLevel,
      });
      setStatusMsg('Profile changes saved permanently.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save profile changes.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8">
      {/* Left Account Overview & Avatar Card */}
      <section className="lg:col-span-5 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-7 space-y-6">
        <div className="flex flex-col sm:flex-row lg:flex-col items-start sm:items-center lg:items-start gap-5">
          <div className="relative shrink-0">
            {safeAvatarUrl ? (
              <img
                src={safeAvatarUrl}
                alt={savedDisplayName || 'Student profile avatar'}
                referrerPolicy="no-referrer"
                className="w-24 h-24 rounded-2xl object-cover border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]"
              />
            ) : (
              <div className="w-24 h-24 rounded-2xl bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] flex items-center justify-center font-display text-2xl font-bold">
                {initials}
              </div>
            )}
          </div>

          <div className="space-y-2.5 min-w-0 flex-1">
            <div>
              <h2 className="text-lg font-semibold text-[var(--theme-text-primary)] truncate">
                {userProfile.displayName}
              </h2>
              <p className="text-xs text-[var(--theme-text-secondary)] break-all">{userProfile.email}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-opacity">
                {uploadingPhoto ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Camera className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{uploadingPhoto ? 'Uploading...' : safeAvatarUrl ? 'Change Photo' : 'Upload Photo'}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  onChange={handlePhotoUpload}
                  disabled={uploadingPhoto}
                  className="hidden"
                />
              </label>
              {safeAvatarUrl && (
                <button
                  type="button"
                  onClick={handleRemovePhoto}
                  disabled={saving || uploadingPhoto}
                  className="min-h-[40px] px-3 py-2 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] inline-flex items-center gap-1.5 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                  <span>Remove</span>
                </button>
              )}
            </div>
            <p className="text-[11px] text-[var(--theme-text-secondary)]">
              Accepted formats: JPG, PNG, WebP, or GIF up to 5 MB.
            </p>
          </div>
        </div>

        <dl className="divide-y divide-[var(--theme-border)] border-t border-[var(--theme-border)] pt-2 text-sm">
          <div className="py-3 flex flex-wrap items-center justify-between gap-2">
            <dt className="text-xs text-[var(--theme-text-secondary)]">Active Plan</dt>
            <dd className="text-xs font-semibold text-[var(--theme-text-primary)]">{activePlanLabel}</dd>
          </div>
          <div className="py-3 flex flex-wrap items-center justify-between gap-2">
            <dt className="text-xs text-[var(--theme-text-secondary)]">Membership Status</dt>
            <dd className="text-xs font-semibold text-[var(--theme-text-primary)]">{membershipLabel}</dd>
          </div>
          <div className="py-3 flex flex-wrap items-center justify-between gap-2">
            <dt className="text-xs text-[var(--theme-text-secondary)]">Membership Expiry Date</dt>
            <dd className="text-xs font-semibold font-mono-tabular text-[var(--theme-text-primary)]">{expiryLabel}</dd>
          </div>
          <div className="py-3 flex flex-wrap items-center justify-between gap-2">
            <dt className="text-xs text-[var(--theme-text-secondary)]">Included Modules</dt>
            <dd className="text-xs font-medium text-[var(--theme-text-primary)] text-right">{modulesLabel}</dd>
          </div>
          <div className="py-3 flex flex-wrap items-center justify-between gap-2">
            <dt className="text-xs text-[var(--theme-text-secondary)]">Registration Date</dt>
            <dd className="text-xs font-semibold font-mono-tabular text-[var(--theme-text-primary)]">
              {registrationDate}
            </dd>
          </div>
          <div className="py-3 flex flex-wrap items-center justify-between gap-2">
            <dt className="text-xs text-[var(--theme-text-secondary)]">Account Role</dt>
            <dd className="text-xs font-medium text-[var(--theme-text-primary)] capitalize">{userProfile.role}</dd>
          </div>
        </dl>
      </section>

      {/* Right Editable Profile Form */}
      <section className="lg:col-span-7 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-7">
        <div className="flex items-center gap-2 mb-1">
          <User className="w-4 h-4 text-[var(--theme-text-primary)]" />
          <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">Personal Information</h2>
        </div>
        <p className="text-xs text-[var(--theme-text-secondary)] mb-6">
          Update your profile details, preferred study focus, and personal learning goal. Email and membership tier are managed by administrators.
        </p>

        {/* Dedicated Display Name Editor with Confirmation */}
        <div className="mb-6 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/40 p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[var(--theme-text-secondary)]">
                Student Display Name
              </div>
              {!isEditingName && (
                <div className="text-sm font-semibold text-[var(--theme-text-primary)] mt-0.5 break-words">
                  {savedDisplayName || 'Not set'}
                </div>
              )}
            </div>
            {!isEditingName && (
              <button
                type="button"
                onClick={handleStartEditName}
                className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] inline-flex items-center justify-center gap-1.5 transition-colors shrink-0"
              >
                <Pencil className="w-3.5 h-3.5 shrink-0" />
                <span>Edit Name</span>
              </button>
            )}
          </div>

          {isEditingName && (
            <div className="space-y-3 pt-1">
              <div>
                <label htmlFor="profile-name-edit" className="sr-only">
                  New Display Name
                </label>
                <input
                  id="profile-name-edit"
                  type="text"
                  maxLength={MAX_DISPLAY_NAME_LENGTH}
                  value={draftName}
                  onChange={(e) => {
                    setDraftName(e.target.value);
                    if (nameErrorMsg) setNameErrorMsg('');
                  }}
                  disabled={nameSaving}
                  placeholder="Enter your full display name"
                  autoFocus
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
                />
                <p className="text-[11px] text-[var(--theme-text-secondary)] mt-1.5">
                  Future payment receipts will use your new name. Past payment records keep their original transaction-time name.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleRequestNameConfirmation}
                  disabled={nameSaving}
                  className="min-h-[40px] px-4 py-2 rounded-lg bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold disabled:opacity-60 transition-opacity"
                >
                  Save New Name
                </button>
                <button
                  type="button"
                  onClick={handleCancelEditName}
                  disabled={nameSaving}
                  className="min-h-[40px] px-4 py-2 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] disabled:opacity-60 transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {nameErrorMsg && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-800 dark:text-rose-200">
              {nameErrorMsg}
            </div>
          )}
          {nameStatusMsg && (
            <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span>{nameStatusMsg}</span>
            </div>
          )}
          {sheetsSyncState?.status === 'pending' && (
            <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 text-xs text-amber-900 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-start gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                <span>
                  {sheetsSyncState.message ||
                    'Your name was saved to your account, but spreadsheet sync is pending.'}
                </span>
              </div>
              <button
                type="button"
                onClick={handleRetrySheetsSync}
                disabled={retryingSync}
                className="min-h-[34px] px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-amber-900/40 hover:bg-amber-100/70 dark:hover:bg-amber-900/60 text-xs font-semibold text-amber-900 dark:text-amber-100 inline-flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-60"
              >
                {retryingSync ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{retryingSync ? 'Retrying...' : 'Retry Sync'}</span>
              </button>
            </div>
          )}
        </div>

        <form onSubmit={handleSaveProfile} className="space-y-4">
          <div>
            <label htmlFor="profile-email" className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
              Email Address (Read-only)
            </label>
            <input
              id="profile-email"
              type="email"
              value={userProfile.email}
              readOnly
              disabled
              className="w-full min-h-[44px] px-3.5 py-2 text-sm bg-[var(--theme-hover-bg)] text-[var(--theme-text-secondary)] border border-[var(--theme-border)] rounded-lg cursor-not-allowed"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="profile-level" className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                Current English Level
              </label>
              <select
                id="profile-level"
                value={currentLevel}
                onChange={(e) => setCurrentLevel(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
              >
                {levels.filter((l) => l.isPublished).map((lvl) => (
                  <option key={lvl.id} value={lvl.name}>
                    {lvl.name} ({lvl.cefrCode})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="profile-module" className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                Preferred Skill Focus
              </label>
              <select
                id="profile-module"
                value={preferredModule}
                onChange={(e) => setPreferredModule(e.target.value as SkillModule | '')}
                className="w-full min-h-[44px] px-3.5 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
              >
                <option value="">All Five Modules</option>
                <option value="listening">Listening</option>
                <option value="reading">Reading</option>
                <option value="speaking">Speaking</option>
                <option value="writing">Writing</option>
                <option value="grammar">Grammar</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="profile-goal" className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
              Learning Goal
            </label>
            <input
              id="profile-goal"
              type="text"
              maxLength={160}
              placeholder="e.g., Reach B2 fluency for international business meetings"
              value={learningGoal}
              onChange={(e) => setLearningGoal(e.target.value)}
              className="w-full min-h-[44px] px-3.5 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="profile-bio" className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
              About Me / Study Notes
            </label>
            <textarea
              id="profile-bio"
              rows={3}
              maxLength={300}
              placeholder="Share a short note about your background or study routine..."
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              className="w-full p-3.5 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
            />
            <div className="text-[11px] text-[var(--theme-text-secondary)] text-right font-mono-tabular mt-1">
              {bio.length}/300
            </div>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-800 dark:text-rose-200">
              {errorMsg}
            </div>
          )}
          {statusMsg && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
              <Check className="w-4 h-4 shrink-0" />
              <span>{statusMsg}</span>
            </div>
          )}

          <div className="pt-2">
            <button
              type="submit"
              disabled={saving || uploadingPhoto}
              className="min-h-[44px] px-6 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-sm font-semibold rounded-lg disabled:opacity-60 transition-opacity"
            >
              {saving ? 'Saving Changes...' : 'Save Profile Changes'}
            </button>
          </div>
        </form>
      </section>

      <div className="lg:col-span-12">
        <ManageDevicesSection />
      </div>

      {/* Confirmation Modal for Display Name Change */}
      {pendingConfirmName && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-name-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <h3
                id="confirm-name-title"
                className="text-base font-semibold text-[var(--theme-text-primary)]"
              >
                Confirm Display Name Change
              </h3>
              <button
                type="button"
                onClick={() => !nameSaving && setPendingConfirmName(null)}
                disabled={nameSaving}
                aria-label="Close confirmation dialog"
                className="p-1 rounded-lg text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-sm text-[var(--theme-text-secondary)] space-y-2">
              <p>
                Update your account display name from{' '}
                <span className="font-semibold text-[var(--theme-text-primary)]">
                  &ldquo;{savedDisplayName || 'Not set'}&rdquo;
                </span>{' '}
                to{' '}
                <span className="font-semibold text-[var(--theme-text-primary)]">
                  &ldquo;{pendingConfirmName}&rdquo;
                </span>
                ?
              </p>
              <p className="text-xs">
                Your email, UID, and membership status will stay unchanged. Past payment records will keep their original name, while new payments will use your updated name.
              </p>
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingConfirmName(null)}
                disabled={nameSaving}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmNameChange}
                disabled={nameSaving}
                className="min-h-[40px] px-4 py-2 rounded-lg bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {nameSaving && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
                <span>{nameSaving ? 'Saving...' : 'Confirm Change'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
