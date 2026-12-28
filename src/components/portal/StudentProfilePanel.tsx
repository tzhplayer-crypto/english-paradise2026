import React, { useEffect, useState } from 'react';
import { Camera, Check, Loader2, Trash2, User } from 'lucide-react';
import { timestampToMillis, useApp } from '../../context/AppContext';
import { sanitizeDisplayUrl, uploadScopedFile, validateImageFile } from '../../utils/mediaUpload';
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
  } = useApp();

  const [displayName, setDisplayName] = useState(userProfile?.displayName || '');
  const [photoURL, setPhotoURL] = useState(userProfile?.photoURL || '');
  const [currentLevel, setCurrentLevel] = useState(userProfile?.currentLevel || 'Beginner');
  const [preferredModule, setPreferredModule] = useState<SkillModule | ''>(
    userProfile?.preferredModule || ''
  );
  const [learningGoal, setLearningGoal] = useState(userProfile?.learningGoal || '');
  const [bio, setBio] = useState(userProfile?.bio || '');

  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!userProfile) return;
    setDisplayName(userProfile.displayName || '');
    setPhotoURL(userProfile.photoURL || '');
    setCurrentLevel(userProfile.currentLevel || 'Beginner');
    setPreferredModule(userProfile.preferredModule || '');
    setLearningGoal(userProfile.learningGoal || '');
    setBio(userProfile.bio || '');
  }, [userProfile]);

  if (!firebaseUser || !userProfile) return null;

  const isActive = hasLessonAccess && !isMembershipExpired;
  const isPermanentLifetime = Boolean(
    isActive && (userProfile.lifetimeAccess || !userProfile.membershipExpiresAt)
  );
  const safeAvatarUrl = sanitizeDisplayUrl(photoURL);
  const initials = (displayName || userProfile.email || 'S')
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
        displayName: displayName.trim() || userProfile.displayName,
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
        displayName: displayName.trim() || userProfile.displayName,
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

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    if (!displayName.trim()) {
      setErrorMsg('Please enter your student name.');
      return;
    }
    setSaving(true);
    try {
      await updateStudentProfile({
        displayName,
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
                alt={displayName || 'Student profile avatar'}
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

        <form onSubmit={handleSaveProfile} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="profile-name" className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                Student Name
              </label>
              <input
                id="profile-name"
                type="text"
                maxLength={120}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
                className="w-full min-h-[44px] px-3.5 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
              />
            </div>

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
    </div>
  );
}
