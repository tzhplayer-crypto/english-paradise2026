import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  ExternalLink,
  ImagePlus,
  Loader2,
  Monitor,
  ShieldCheck,
  Smartphone,
  Upload,
  X,
} from 'lucide-react';
import {
  AD_PAYMENT_METHOD_OPTIONS,
  AD_PAYMENT_STATUS_OPTIONS,
  AD_PLACEMENT_OPTIONS,
  AD_TYPE_OPTIONS,
  formatAdPaymentStatusLabel,
  formatAdPlacementLabel,
  formatAdStatusLabel,
  formatMmk,
  formatYangonDateTime,
  getAdNextTransitionHint,
  isSafeAdDestinationUrl,
  isoToYangonDatetimeInput,
  uploadAdBannerImageKit,
  yangonDatetimeInputToIso,
  type SaveAdvertisementPayload,
  type SaveAdvertiserPayload,
} from '../../utils/adsClient';
import type {
  AdPaymentMethod,
  AdPaymentStatus,
  AdPlacement,
  AdType,
  Advertisement,
  Advertiser,
} from '../../types';

function defaultStartLocal(): string {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return isoToYangonDatetimeInput(d.toISOString());
}

function defaultEndLocal(): string {
  const d = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return isoToYangonDatetimeInput(d.toISOString());
}

// ── Campaign Create / Edit Modal ─────────────────────────────────────────────

export function CampaignFormModal({
  editing,
  advertisers,
  imageKitConfigured,
  onClose,
  onSave,
  onQuickCreateAdvertiser,
}: {
  editing: Advertisement | null;
  advertisers: Advertiser[];
  imageKitConfigured: boolean;
  onClose: () => void;
  onSave: (payload: SaveAdvertisementPayload, editingId: string | null) => Promise<void>;
  onQuickCreateAdvertiser: () => void;
}) {
  const [advertiserId, setAdvertiserId] = useState(editing?.advertiserId || advertisers[0]?.id || '');
  const [title, setTitle] = useState(editing?.title || '');
  const [description, setDescription] = useState(editing?.description || '');
  const [adType, setAdType] = useState<AdType>(editing?.adType || 'banner');
  const [destinationUrl, setDestinationUrl] = useState(editing?.destinationUrl || '');
  const [placements, setPlacements] = useState<AdPlacement[]>(
    editing?.placements?.length ? editing.placements : ['homepage_promo_card']
  );
  const [startLocal, setStartLocal] = useState(
    editing?.startAt ? isoToYangonDatetimeInput(editing.startAt) : defaultStartLocal()
  );
  const [endLocal, setEndLocal] = useState(
    editing?.endAt ? isoToYangonDatetimeInput(editing.endAt) : defaultEndLocal()
  );
  const [priority, setPriority] = useState(String(editing?.priority ?? 50));
  const [displayOrder, setDisplayOrder] = useState(String(editing?.displayOrder ?? 0));
  const [initialStatus, setInitialStatus] = useState<'draft' | 'pending_review'>('draft');
  const [agreedPriceMmk, setAgreedPriceMmk] = useState(String(editing?.agreedPriceMmk ?? 0));
  const [amountPaidMmk, setAmountPaidMmk] = useState(String(editing?.amountPaidMmk ?? 0));
  const [paymentMethod, setPaymentMethod] = useState<AdPaymentMethod | ''>(editing?.paymentMethod || 'kpay');
  const [paymentDate, setPaymentDate] = useState(editing?.paymentDate || '');
  const [paymentReference, setPaymentReference] = useState(editing?.paymentReference || '');
  const [internalNotes, setInternalNotes] = useState(editing?.internalNotes || '');

  const [desktopBannerUrl, setDesktopBannerUrl] = useState(editing?.desktopBannerUrl || '');
  const [desktopBannerFileId, setDesktopBannerFileId] = useState(editing?.desktopBannerFileId || '');
  const [desktopBannerFilePath, setDesktopBannerFilePath] = useState(editing?.desktopBannerFilePath || '');
  const [desktopBannerWidth, setDesktopBannerWidth] = useState(editing?.desktopBannerWidth || 0);
  const [desktopBannerHeight, setDesktopBannerHeight] = useState(editing?.desktopBannerHeight || 0);

  const [mobileBannerUrl, setMobileBannerUrl] = useState(editing?.mobileBannerUrl || '');
  const [mobileBannerFileId, setMobileBannerFileId] = useState(editing?.mobileBannerFileId || '');
  const [mobileBannerFilePath, setMobileBannerFilePath] = useState(editing?.mobileBannerFilePath || '');
  const [mobileBannerWidth, setMobileBannerWidth] = useState(editing?.mobileBannerWidth || 0);
  const [mobileBannerHeight, setMobileBannerHeight] = useState(editing?.mobileBannerHeight || 0);

  const [previewMode, setPreviewMode] = useState<'desktop' | 'mobile'>('desktop');
  const [uploadingDesktop, setUploadingDesktop] = useState(false);
  const [uploadingMobile, setUploadingMobile] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const selectedAdvertiser = advertisers.find((a) => a.id === advertiserId);
  const requiresReapprovalNotice =
    editing && ['approved', 'scheduled', 'active'].includes(editing.status);

  const togglePlacement = (p: AdPlacement) => {
    setPlacements((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  };

  const handleUpload = async (file: File | undefined, variant: 'desktop' | 'mobile') => {
    if (!file) return;
    setError('');
    if (variant === 'desktop') setUploadingDesktop(true);
    else setUploadingMobile(true);
    try {
      const res = await uploadAdBannerImageKit(file, variant);
      if (variant === 'desktop') {
        setDesktopBannerUrl(res.url);
        setDesktopBannerFileId(res.fileId);
        setDesktopBannerFilePath(res.filePath);
        setDesktopBannerWidth(res.width);
        setDesktopBannerHeight(res.height);
      } else {
        setMobileBannerUrl(res.url);
        setMobileBannerFileId(res.fileId);
        setMobileBannerFilePath(res.filePath);
        setMobileBannerWidth(res.width);
        setMobileBannerHeight(res.height);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload banner image.');
    } finally {
      if (variant === 'desktop') setUploadingDesktop(false);
      else setUploadingMobile(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!advertiserId) {
      setError('Please select or create an advertiser first.');
      return;
    }
    if (!title.trim()) {
      setError('Advertisement title is required.');
      return;
    }
    if (!desktopBannerUrl) {
      setError('Upload a desktop banner image via ImageKit before saving.');
      return;
    }
    if (!placements.length) {
      setError('Select at least one placement.');
      return;
    }
    if (!isSafeAdDestinationUrl(destinationUrl)) {
      setError('Destination URL must start with https://, http://, or a single "/".');
      return;
    }
    const startIso = yangonDatetimeInputToIso(startLocal);
    const endIso = yangonDatetimeInputToIso(endLocal);
    const startMs = startIso ? Date.parse(startIso) : NaN;
    const endMs = endIso ? Date.parse(endIso) : NaN;
    if (!startIso || !endIso || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      setError('End date and time must be after the start date and time (Asia/Yangon).');
      return;
    }

    setSaving(true);
    try {
      await onSave(
        {
          advertiserId,
          title: title.trim(),
          description: description.trim(),
          adType,
          desktopBannerUrl,
          desktopBannerFileId,
          desktopBannerFilePath,
          desktopBannerWidth,
          desktopBannerHeight,
          mobileBannerUrl,
          mobileBannerFileId,
          mobileBannerFilePath,
          mobileBannerWidth,
          mobileBannerHeight,
          destinationUrl: destinationUrl.trim(),
          placements,
          startAt: startIso,
          endAt: endIso,
          priority: Math.max(1, Math.min(100, Number(priority) || 50)),
          displayOrder: Math.max(0, Number(displayOrder) || 0),
          ...(editing ? {} : { initialStatus }),
          ...(editing
            ? {}
            : {
                agreedPriceMmk: Math.max(0, Math.round(Number(agreedPriceMmk) || 0)),
                amountPaidMmk: Math.max(0, Math.round(Number(amountPaidMmk) || 0)),
                paymentMethod,
                paymentDate,
                paymentReference: paymentReference.trim(),
                paymentStatus: 'unpaid',
              }),
          internalNotes: internalNotes.trim(),
        },
        editing?.id || null
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save advertisement.');
    } finally {
      setSaving(false);
    }
  };

  const previewSrc = previewMode === 'mobile' ? mobileBannerUrl || desktopBannerUrl : desktopBannerUrl;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-3 sm:p-6 overflow-y-auto">
      <div className="w-full max-w-4xl max-h-[92vh] overflow-y-auto rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] shadow-2xl">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-[var(--theme-border)] bg-[var(--theme-card-bg)] px-5 py-4 sm:px-6">
          <div>
            <h3 className="text-lg font-semibold text-[var(--theme-text-primary)]">
              {editing ? 'Edit Advertisement Campaign' : 'Create Advertisement Campaign'}
            </h3>
            <p className="text-xs text-[var(--theme-text-secondary)]">
              Approved & payment-verified campaigns automatically schedule and activate at their Asia/Yangon start time, then expire at their end time.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-2 text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6 p-5 sm:p-6">
          {error && (
            <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-800 dark:text-rose-200">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {requiresReapprovalNotice && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                Editing title, description, banners, destination URL, placements, or schedule on an approved/active campaign will move it back to <strong>Pending Review</strong> for re-approval.
              </span>
            </div>
          )}

          {!imageKitConfigured && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                ImageKit is not configured on the API Worker yet. Banner uploads require <code>IMAGEKIT_URL_ENDPOINT</code>, <code>IMAGEKIT_PUBLIC_KEY</code>, and <code>IMAGEKIT_PRIVATE_KEY</code>.
              </span>
            </div>
          )}

          {/* Advertiser Selection */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label className="text-xs font-semibold text-[var(--theme-text-primary)]">
                  Advertiser / Business *
                </label>
                <button
                  type="button"
                  onClick={onQuickCreateAdvertiser}
                  className="text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline"
                >
                  + New Advertiser
                </button>
              </div>
              <select
                value={advertiserId}
                onChange={(e) => setAdvertiserId(e.target.value)}
                required
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2.5 text-sm text-[var(--theme-text-primary)]"
              >
                <option value="">Select an advertiser…</option>
                {advertisers.map((adv) => (
                  <option key={adv.id} value={adv.id}>
                    {adv.companyName}
                    {adv.contactPerson ? ` — ${adv.contactPerson}` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                Advertisement Title *
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={160}
                required
                placeholder="e.g. Yangon IELTS Intensive Cohort"
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2.5 text-sm text-[var(--theme-text-primary)]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                Advertisement Type
              </label>
              <select
                value={adType}
                onChange={(e) => setAdType(e.target.value as AdType)}
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2.5 text-sm text-[var(--theme-text-primary)]"
              >
                {AD_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                Short Description
              </label>
              <textarea
                rows={2}
                maxLength={500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Concise promotional copy shown on card placements."
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-sm text-[var(--theme-text-primary)]"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                Destination URL (optional)
              </label>
              <input
                type="text"
                value={destinationUrl}
                onChange={(e) => setDestinationUrl(e.target.value)}
                placeholder="https://example.com/offer or /about"
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2.5 text-sm text-[var(--theme-text-primary)]"
              />
              <p className="mt-1 text-[11px] text-[var(--theme-text-secondary)]">
                Only https://, http://, or safe relative paths starting with "/" are permitted.
              </p>
            </div>
          </div>

          {/* ImageKit Banner Uploads */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/50 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-[var(--theme-text-primary)]">
                    Desktop Banner Image (ImageKit) *
                  </p>
                  <p className="text-[11px] text-[var(--theme-text-secondary)]">
                    JPG, PNG, or WebP · Max 5 MB
                  </p>
                </div>
                <label className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg bg-[var(--theme-button-bg)] px-3 py-2 text-xs font-semibold text-[var(--theme-button-text)] hover:opacity-90">
                  {uploadingDesktop ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  <span>{uploadingDesktop ? 'Uploading…' : 'Upload'}</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    disabled={uploadingDesktop}
                    onChange={(e) => {
                      void handleUpload(e.target.files?.[0], 'desktop');
                      e.currentTarget.value = '';
                    }}
                  />
                </label>
              </div>
              {desktopBannerUrl ? (
                <div className="space-y-1.5">
                  <div className="overflow-hidden rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] aspect-[16/7]">
                    <img
                      src={desktopBannerUrl}
                      alt="Desktop banner preview"
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <p className="text-[11px] font-mono-tabular text-[var(--theme-text-secondary)]">
                    {desktopBannerWidth && desktopBannerHeight
                      ? `${desktopBannerWidth} × ${desktopBannerHeight} px · `
                      : ''}
                    Stored in /eclub4u/advertisements
                  </p>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[var(--theme-border)] py-8 text-[var(--theme-text-secondary)]">
                  <ImagePlus className="h-6 w-6 mb-1.5 opacity-60" />
                  <span className="text-xs">No desktop banner uploaded yet</span>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/50 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-[var(--theme-text-primary)]">
                    Mobile Banner Image (optional)
                  </p>
                  <p className="text-[11px] text-[var(--theme-text-secondary)]">
                    Falls back to desktop banner on small screens
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  {mobileBannerUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileBannerUrl('');
                        setMobileBannerFileId('');
                        setMobileBannerFilePath('');
                        setMobileBannerWidth(0);
                        setMobileBannerHeight(0);
                      }}
                      className="rounded-lg border border-[var(--theme-border)] px-2.5 py-2 text-xs text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]"
                    >
                      Clear
                    </button>
                  )}
                  <label className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] px-3 py-2 text-xs font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]">
                    {uploadingMobile ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Upload className="h-3.5 w-3.5" />
                    )}
                    <span>{uploadingMobile ? 'Uploading…' : 'Upload'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      disabled={uploadingMobile}
                      onChange={(e) => {
                        void handleUpload(e.target.files?.[0], 'mobile');
                        e.currentTarget.value = '';
                      }}
                    />
                  </label>
                </div>
              </div>
              {mobileBannerUrl ? (
                <div className="space-y-1.5">
                  <div className="overflow-hidden rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] aspect-[16/7]">
                    <img
                      src={mobileBannerUrl}
                      alt="Mobile banner preview"
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <p className="text-[11px] font-mono-tabular text-[var(--theme-text-secondary)]">
                    {mobileBannerWidth && mobileBannerHeight
                      ? `${mobileBannerWidth} × ${mobileBannerHeight} px · `
                      : ''}
                    Stored in /eclub4u/advertisements
                  </p>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[var(--theme-border)] py-8 text-[var(--theme-text-secondary)]">
                  <Smartphone className="h-6 w-6 mb-1.5 opacity-60" />
                  <span className="text-xs">Optional mobile-optimized crop</span>
                </div>
              )}
            </div>
          </div>

          {/* Placements */}
          <div>
            <p className="text-xs font-semibold text-[var(--theme-text-primary)] mb-2">
              Placements *
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {AD_PLACEMENT_OPTIONS.map((opt) => {
                const checked = placements.includes(opt.value);
                return (
                  <label
                    key={opt.value}
                    className={`flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer transition-colors ${
                      checked
                        ? 'border-amber-500 bg-amber-50/70 dark:bg-amber-950/30'
                        : 'border-[var(--theme-border)] bg-[var(--theme-card-bg)] hover:bg-[var(--theme-hover-bg)]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => togglePlacement(opt.value)}
                      className="mt-0.5 rounded border-[var(--theme-border)]"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--theme-text-primary)]">{opt.label}</p>
                      <p className="text-[11px] text-[var(--theme-text-secondary)]">
                        {opt.recommendedSize}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Schedule & Priority */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                Start Date & Time (Asia/Yangon) *
              </label>
              <input
                type="datetime-local"
                value={startLocal}
                onChange={(e) => setStartLocal(e.target.value)}
                required
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                End Date & Time (Asia/Yangon) *
              </label>
              <input
                type="datetime-local"
                value={endLocal}
                onChange={(e) => setEndLocal(e.target.value)}
                required
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                Priority (1–100)
              </label>
              <input
                type="number"
                min={1}
                max={100}
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-sm font-mono-tabular text-[var(--theme-text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
                Display Order
              </label>
              <input
                type="number"
                min={0}
                max={10000}
                value={displayOrder}
                onChange={(e) => setDisplayOrder(e.target.value)}
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-sm font-mono-tabular text-[var(--theme-text-primary)]"
              />
            </div>
          </div>

          {/* Initial Agreement & Status (create only; updates use dedicated Payment modal) */}
          {!editing && (
            <div className="rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/40 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-[var(--theme-text-primary)]">
                  Initial Campaign Status & Agreed Payment (Manual Verification Required)
                </h4>
                <select
                  value={initialStatus}
                  onChange={(e) => setInitialStatus(e.target.value as 'draft' | 'pending_review')}
                  className="rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--theme-text-primary)]"
                >
                  <option value="draft">Save as Draft</option>
                  <option value="pending_review">Submit as Pending Review</option>
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-[var(--theme-text-secondary)] mb-1">
                    Agreed Price (MMK)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={agreedPriceMmk}
                    onChange={(e) => setAgreedPriceMmk(e.target.value)}
                    className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] px-3 py-2 text-xs font-mono-tabular text-[var(--theme-text-primary)]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--theme-text-secondary)] mb-1">
                    Amount Paid (MMK)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={amountPaidMmk}
                    onChange={(e) => setAmountPaidMmk(e.target.value)}
                    className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] px-3 py-2 text-xs font-mono-tabular text-[var(--theme-text-primary)]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--theme-text-secondary)] mb-1">
                    Payment Method
                  </label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as AdPaymentMethod)}
                    className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
                  >
                    {AD_PAYMENT_METHOD_OPTIONS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--theme-text-secondary)] mb-1">
                    Payment Date
                  </label>
                  <input
                    type="date"
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                    className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
                  />
                </div>
                <div className="sm:col-span-2 lg:col-span-4">
                  <label className="block text-[11px] font-medium text-[var(--theme-text-secondary)] mb-1">
                    Payment Reference (optional)
                  </label>
                  <input
                    type="text"
                    value={paymentReference}
                    onChange={(e) => setPaymentReference(e.target.value)}
                    placeholder="Transfer ID or receipt reference"
                    className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Internal Notes */}
          <div>
            <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1.5">
              Internal Admin Notes (never shown publicly)
            </label>
            <textarea
              rows={2}
              maxLength={2000}
              value={internalNotes}
              onChange={(e) => setInternalNotes(e.target.value)}
              placeholder="Contract details, follow-up dates, or placement instructions."
              className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
            />
          </div>

          {/* Live Preview */}
          {previewSrc && (
            <div className="rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/40 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--theme-text-primary)]">
                  Live Preview
                </span>
                <div className="inline-flex rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-0.5">
                  <button
                    type="button"
                    onClick={() => setPreviewMode('desktop')}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                      previewMode === 'desktop'
                        ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)]'
                        : 'text-[var(--theme-text-secondary)]'
                    }`}
                  >
                    <Monitor className="h-3.5 w-3.5" />
                    Desktop
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewMode('mobile')}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                      previewMode === 'mobile'
                        ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)]'
                        : 'text-[var(--theme-text-secondary)]'
                    }`}
                  >
                    <Smartphone className="h-3.5 w-3.5" />
                    Mobile
                  </button>
                </div>
              </div>
              <div
                className={`mx-auto overflow-hidden rounded-xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] ${
                  previewMode === 'mobile' ? 'max-w-[340px]' : 'w-full'
                }`}
              >
                <div className="flex items-center justify-between border-b border-[var(--theme-border)] px-3 py-1.5 text-[11px] text-[var(--theme-text-secondary)]">
                  <span>
                    {adType === 'sponsored_notice' ? 'Sponsored' : 'Advertisement'}
                    {selectedAdvertiser ? ` · ${selectedAdvertiser.companyName}` : ''}
                  </span>
                  {destinationUrl && <ExternalLink className="h-3.5 w-3.5 opacity-60" />}
                </div>
                <div className="aspect-[16/7] w-full overflow-hidden bg-[var(--theme-hover-bg)]">
                  <img src={previewSrc} alt={title || 'Preview'} className="h-full w-full object-cover" />
                </div>
                {(title || description) && (
                  <div className="px-3.5 py-2.5 space-y-0.5">
                    {title && <p className="text-sm font-semibold text-[var(--theme-text-primary)]">{title}</p>}
                    {description && <p className="text-xs text-[var(--theme-text-secondary)]">{description}</p>}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--theme-border)] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[var(--theme-border)] px-4 py-2 text-xs font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || uploadingDesktop || uploadingMobile}
              className="inline-flex items-center gap-2 rounded-lg bg-[var(--theme-button-bg)] px-5 py-2 text-xs font-semibold text-[var(--theme-button-text)] hover:opacity-90 disabled:opacity-60"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {editing ? 'Save Changes' : 'Create Campaign'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Payment Verification Modal ───────────────────────────────────────────────

export function PaymentVerificationModal({
  ad,
  onClose,
  onSubmit,
}: {
  ad: Advertisement;
  onClose: () => void;
  onSubmit: (payload: {
    agreedPriceMmk: number;
    amountPaidMmk: number;
    paymentMethod: AdPaymentMethod | '';
    paymentDate: string;
    paymentReference: string;
    paymentStatus: AdPaymentStatus;
    verifyPayment: boolean;
  }) => Promise<void>;
}) {
  const [agreedPriceMmk, setAgreedPriceMmk] = useState(String(ad.agreedPriceMmk || 0));
  const [amountPaidMmk, setAmountPaidMmk] = useState(String(ad.amountPaidMmk || 0));
  const [paymentMethod, setPaymentMethod] = useState<AdPaymentMethod | ''>(ad.paymentMethod || 'kpay');
  const [paymentDate, setPaymentDate] = useState(ad.paymentDate || new Date().toISOString().slice(0, 10));
  const [paymentReference, setPaymentReference] = useState(ad.paymentReference || '');
  const [paymentStatus, setPaymentStatus] = useState<AdPaymentStatus>(ad.paymentStatus || 'unpaid');
  const [verifyPayment, setVerifyPayment] = useState(Boolean(ad.paymentVerified));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const agreed = Math.max(0, Math.round(Number(agreedPriceMmk) || 0));
    const paid = Math.max(0, Math.round(Number(amountPaidMmk) || 0));
    if (paymentStatus === 'paid' && paid < agreed) {
      setError('Amount paid must be at least the agreed campaign price.');
      return;
    }
    if (paymentStatus === 'paid' && !verifyPayment) {
      setError('Confirm manual admin payment verification before marking as Paid.');
      return;
    }
    setSaving(true);
    try {
      await onSubmit({
        agreedPriceMmk: agreed,
        amountPaidMmk: paid,
        paymentMethod,
        paymentDate,
        paymentReference: paymentReference.trim(),
        paymentStatus,
        verifyPayment: paymentStatus === 'paid' && verifyPayment,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save payment record.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--theme-border)] px-5 py-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">
              Record & Verify Payment
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close payment modal"
            className="rounded-lg p-1.5 text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-4 p-5">
          <div className="rounded-lg border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/50 px-3.5 py-2.5 text-xs">
            <p className="font-semibold text-[var(--theme-text-primary)]">{ad.title}</p>
            <p className="text-[var(--theme-text-secondary)]">{ad.advertiserName}</p>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-800 dark:text-rose-200">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Agreed Price (MMK)
              </label>
              <input
                type="number"
                min={0}
                value={agreedPriceMmk}
                onChange={(e) => setAgreedPriceMmk(e.target.value)}
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-sm font-mono-tabular text-[var(--theme-text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Amount Paid (MMK)
              </label>
              <input
                type="number"
                min={0}
                value={amountPaidMmk}
                onChange={(e) => setAmountPaidMmk(e.target.value)}
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-sm font-mono-tabular text-[var(--theme-text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Payment Method
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as AdPaymentMethod)}
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
              >
                {AD_PAYMENT_METHOD_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Payment Date
              </label>
              <input
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Payment Reference / Transaction ID
              </label>
              <input
                type="text"
                value={paymentReference}
                onChange={(e) => setPaymentReference(e.target.value)}
                placeholder="e.g. KPay #123456789"
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Payment Status
              </label>
              <select
                value={paymentStatus}
                onChange={(e) => {
                  const next = e.target.value as AdPaymentStatus;
                  setPaymentStatus(next);
                  if (next !== 'paid') setVerifyPayment(false);
                }}
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-xs font-semibold text-[var(--theme-text-primary)]"
              >
                {AD_PAYMENT_STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {paymentStatus === 'paid' && (
            <label className="flex items-start gap-2.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={verifyPayment}
                onChange={(e) => setVerifyPayment(e.target.checked)}
                className="mt-0.5"
              />
              <span className="text-xs text-emerald-950 dark:text-emerald-100">
                I confirm that full payment has been received and manually verified by an administrator.
              </span>
            </label>
          )}

          {paymentStatus !== 'paid' && (ad.status === 'active' || ad.status === 'scheduled') && (
            <p className="text-xs text-amber-800 dark:text-amber-300">
              Setting payment status away from verified Paid will automatically pause this campaign so it stops displaying publicly.
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--theme-border)]">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[var(--theme-border)] px-4 py-2 text-xs font-semibold text-[var(--theme-text-primary)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              Save Payment Record
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Advertiser Create / Edit Modal ───────────────────────────────────────────

export function AdvertiserFormModal({
  editing,
  onClose,
  onSave,
}: {
  editing: Advertiser | null;
  onClose: () => void;
  onSave: (payload: SaveAdvertiserPayload, editingId: string | null) => Promise<void>;
}) {
  const [companyName, setCompanyName] = useState(editing?.companyName || '');
  const [contactPerson, setContactPerson] = useState(editing?.contactPerson || '');
  const [phone, setPhone] = useState(editing?.phone || '');
  const [email, setEmail] = useState(editing?.email || '');
  const [facebookUrl, setFacebookUrl] = useState(editing?.facebookUrl || '');
  const [telegram, setTelegram] = useState(editing?.telegram || '');
  const [viber, setViber] = useState(editing?.viber || '');
  const [internalNotes, setInternalNotes] = useState(editing?.internalNotes || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!companyName.trim()) {
      setError('Business / Company Name is required.');
      return;
    }
    setSaving(true);
    try {
      await onSave(
        {
          companyName: companyName.trim(),
          contactPerson: contactPerson.trim(),
          phone: phone.trim(),
          email: email.trim(),
          facebookUrl: facebookUrl.trim(),
          telegram: telegram.trim(),
          viber: viber.trim(),
          internalNotes: internalNotes.trim(),
        },
        editing?.id || null
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save advertiser.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/65 p-4">
      <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--theme-border)] px-5 py-4">
          <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">
            {editing ? 'Edit Advertiser' : 'Add Advertiser'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close advertiser modal"
            className="rounded-lg p-1.5 text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {error && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-800 dark:text-rose-200">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Business / Company Name *
              </label>
              <input
                type="text"
                required
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-sm text-[var(--theme-text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Contact Person
              </label>
              <input
                type="text"
                value={contactPerson}
                onChange={(e) => setContactPerson(e.target.value)}
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-sm text-[var(--theme-text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Phone Number
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-sm text-[var(--theme-text-primary)]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Email (optional)
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-sm text-[var(--theme-text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Facebook / Messenger Link
              </label>
              <input
                type="text"
                value={facebookUrl}
                onChange={(e) => setFacebookUrl(e.target.value)}
                placeholder="https://m.me/..."
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Telegram Username / Link
              </label>
              <input
                type="text"
                value={telegram}
                onChange={(e) => setTelegram(e.target.value)}
                placeholder="@username"
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Viber Number / Link
              </label>
              <input
                type="text"
                value={viber}
                onChange={(e) => setViber(e.target.value)}
                placeholder="09..."
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Internal Admin Notes
              </label>
              <textarea
                rows={3}
                value={internalNotes}
                onChange={(e) => setInternalNotes(e.target.value)}
                className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--theme-border)]">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[var(--theme-border)] px-4 py-2 text-xs font-semibold text-[var(--theme-text-primary)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--theme-button-bg)] px-4 py-2 text-xs font-semibold text-[var(--theme-button-text)] disabled:opacity-60"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {editing ? 'Save Advertiser' : 'Add Advertiser'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Campaign Preview & Details Modal ─────────────────────────────────────────

export function CampaignPreviewModal({
  ad,
  advertiser,
  stats,
  onClose,
}: {
  ad: Advertisement;
  advertiser: Advertiser | null;
  stats: {
    impressions: number;
    clicks: number;
    ctr: number;
    byPlacement: { placement: AdPlacement; impressions: number; clicks: number; ctr: number }[];
  } | null;
  onClose: () => void;
}) {
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const src = viewport === 'mobile' ? ad.mobileBannerUrl || ad.desktopBannerUrl : ad.desktopBannerUrl;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4">
      <div className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--theme-border)] px-5 py-4">
          <div>
            <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">{ad.title}</h3>
            <p className="text-xs text-[var(--theme-text-secondary)]">
              {ad.advertiserName} · {formatAdStatusLabel(ad.status)} · {formatAdPaymentStatusLabel(ad.paymentStatus)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close details"
            className="rounded-lg p-1.5 text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--theme-text-primary)]">
              Banner Preview
            </span>
            <div className="inline-flex rounded-lg border border-[var(--theme-border)] p-0.5">
              <button
                type="button"
                onClick={() => setViewport('desktop')}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium ${
                  viewport === 'desktop'
                    ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)]'
                    : 'text-[var(--theme-text-secondary)]'
                }`}
              >
                <Monitor className="h-3.5 w-3.5" /> Desktop
              </button>
              <button
                type="button"
                onClick={() => setViewport('mobile')}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium ${
                  viewport === 'mobile'
                    ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)]'
                    : 'text-[var(--theme-text-secondary)]'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" /> Mobile
              </button>
            </div>
          </div>

          <div
            className={`mx-auto overflow-hidden rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/30 ${
              viewport === 'mobile' ? 'max-w-[340px]' : 'w-full'
            }`}
          >
            <div className="border-b border-[var(--theme-border)] px-3 py-1.5 text-[11px] text-[var(--theme-text-secondary)]">
              {ad.adType === 'sponsored_notice' ? 'Sponsored' : 'Advertisement'} · {ad.advertiserName}
            </div>
            <div className="aspect-[16/7] w-full overflow-hidden">
              <img src={src} alt={ad.title} className="h-full w-full object-cover" />
            </div>
            {(ad.title || ad.description) && (
              <div className="border-t border-[var(--theme-border)] px-4 py-3 space-y-1 bg-[var(--theme-card-bg)]">
                {ad.title && (
                  <p className="text-sm font-semibold text-[var(--theme-text-primary)]">{ad.title}</p>
                )}
                {ad.description && (
                  <p className="text-xs leading-relaxed text-[var(--theme-text-secondary)]">{ad.description}</p>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div className="rounded-xl border border-[var(--theme-border)] p-3.5 space-y-1.5">
              <p className="font-semibold text-[var(--theme-text-primary)]">Schedule & Placement (Asia/Yangon)</p>
              <p className="text-[var(--theme-text-secondary)]">
                Next step: <span className="font-medium text-[var(--theme-text-primary)]">{getAdNextTransitionHint(ad)}</span>
              </p>
              <p className="text-[var(--theme-text-secondary)]">
                Placements: {ad.placements.map(formatAdPlacementLabel).join(', ')}
              </p>
              <p className="text-[var(--theme-text-secondary)]">Start: {formatYangonDateTime(ad.startAt)}</p>
              <p className="text-[var(--theme-text-secondary)]">End: {formatYangonDateTime(ad.endAt)}</p>
              <p className="text-[var(--theme-text-secondary)] font-mono-tabular">
                Priority: {ad.priority} · Order: {ad.displayOrder}
              </p>
              {ad.destinationUrl && (
                <p className="text-[var(--theme-text-secondary)] break-all">
                  URL: {ad.destinationUrl}
                </p>
              )}
            </div>

            <div className="rounded-xl border border-[var(--theme-border)] p-3.5 space-y-1.5">
              <p className="font-semibold text-[var(--theme-text-primary)]">Payment & Verification</p>
              <p className="text-[var(--theme-text-secondary)] font-mono-tabular">
                Agreed: {formatMmk(ad.agreedPriceMmk)}
              </p>
              <p className="text-[var(--theme-text-secondary)] font-mono-tabular">
                Paid: {formatMmk(ad.amountPaidMmk)}
              </p>
              <p className="text-[var(--theme-text-secondary)]">
                Status: {formatAdPaymentStatusLabel(ad.paymentStatus)}
                {ad.paymentVerified ? ' (Admin Verified)' : ' (Unverified)'}
              </p>
              {ad.paymentReference && (
                <p className="text-[var(--theme-text-secondary)]">Ref: {ad.paymentReference}</p>
              )}
              {ad.approvedByEmail && (
                <p className="text-[var(--theme-text-secondary)]">Approved by: {ad.approvedByEmail}</p>
              )}
            </div>

            {advertiser && (
              <div className="sm:col-span-2 rounded-xl border border-[var(--theme-border)] p-3.5 space-y-1">
                <p className="font-semibold text-[var(--theme-text-primary)]">Advertiser Contact (Admin Only)</p>
                <p className="text-[var(--theme-text-secondary)]">
                  {advertiser.companyName}
                  {advertiser.contactPerson ? ` · ${advertiser.contactPerson}` : ''}
                </p>
                <p className="text-[var(--theme-text-secondary)]">
                  {[advertiser.phone, advertiser.email, advertiser.telegram, advertiser.viber]
                    .filter(Boolean)
                    .join(' · ') || 'No contact details recorded'}
                </p>
              </div>
            )}

            {stats && (
              <div className="sm:col-span-2 rounded-xl border border-[var(--theme-border)] p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-[var(--theme-text-primary)]">Campaign Analytics</p>
                  <p className="font-mono-tabular text-[var(--theme-text-secondary)]">
                    {stats.impressions.toLocaleString()} impressions · {stats.clicks.toLocaleString()} clicks · {stats.ctr}% CTR
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--theme-border)] text-[var(--theme-text-secondary)]">
                        <th className="py-1.5 pr-3">Placement</th>
                        <th className="py-1.5 pr-3 text-right">Impressions</th>
                        <th className="py-1.5 pr-3 text-right">Clicks</th>
                        <th className="py-1.5 text-right">CTR</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stats.byPlacement.map((row) => (
                        <tr key={row.placement} className="border-b border-[var(--theme-border)]/50">
                          <td className="py-1.5 pr-3">{formatAdPlacementLabel(row.placement)}</td>
                          <td className="py-1.5 pr-3 text-right font-mono-tabular">{row.impressions.toLocaleString()}</td>
                          <td className="py-1.5 pr-3 text-right font-mono-tabular">{row.clicks.toLocaleString()}</td>
                          <td className="py-1.5 text-right font-mono-tabular">{row.ctr}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
