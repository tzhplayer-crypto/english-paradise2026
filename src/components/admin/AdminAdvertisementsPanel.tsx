import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BarChart3,
  Building2,
  CalendarClock,
  CheckCircle2,
  CreditCard,
  Edit3,
  Eye,
  Loader2,
  Megaphone,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  AD_PLACEMENT_OPTIONS,
  AD_STATUS_OPTIONS,
  createAdminAd,
  createAdminAdvertiser,
  deleteAdminAd,
  fetchAdminAdDetail,
  fetchAdminAds,
  fetchAdminAdsAnalytics,
  fetchAdminAdsOverview,
  fetchAdminAdvertiserDetail,
  fetchAdminAdvertisers,
  formatAdPaymentStatusLabel,
  formatAdPlacementLabel,
  formatAdStatusLabel,
  formatMmk,
  formatYangonDateTime,
  getAdNextTransitionHint,
  transitionAdminAd,
  updateAdminAd,
  updateAdminAdPayment,
  updateAdminAdvertiser,
  type SaveAdvertisementPayload,
  type SaveAdvertiserPayload,
} from '../../utils/adsClient';
import {
  AdvertiserFormModal,
  CampaignFormModal,
  CampaignPreviewModal,
  PaymentVerificationModal,
} from './AdminAdModals';
import type {
  AdAnalyticsReport,
  AdOverviewMetrics,
  AdPaymentStatus,
  AdPlacement,
  AdStatus,
  AdTransitionAction,
  Advertisement,
  Advertiser,
} from '../../types';

interface AdminAdvertisementsPanelProps {
  onToast: (message: string, tone?: 'success' | 'error') => void;
}

type SubView = 'campaigns' | 'advertisers' | 'analytics';

const STATUS_BADGE_CLASSES: Record<AdStatus, string> = {
  draft: 'text-slate-700 bg-slate-100 border-slate-200 dark:text-slate-200 dark:bg-slate-800 dark:border-slate-700',
  pending_review: 'text-amber-800 bg-amber-50 border-amber-200 dark:text-amber-200 dark:bg-amber-950/50 dark:border-amber-800',
  approved: 'text-sky-800 bg-sky-50 border-sky-200 dark:text-sky-200 dark:bg-sky-950/50 dark:border-sky-800',
  scheduled: 'text-indigo-800 bg-indigo-50 border-indigo-200 dark:text-indigo-200 dark:bg-indigo-950/50 dark:border-indigo-800',
  active: 'text-emerald-800 bg-emerald-50 border-emerald-200 dark:text-emerald-200 dark:bg-emerald-950/50 dark:border-emerald-800',
  paused: 'text-orange-800 bg-orange-50 border-orange-200 dark:text-orange-200 dark:bg-orange-950/50 dark:border-orange-800',
  expired: 'text-slate-600 bg-slate-100 border-slate-200 dark:text-slate-400 dark:bg-slate-900 dark:border-slate-700',
  rejected: 'text-rose-800 bg-rose-50 border-rose-200 dark:text-rose-200 dark:bg-rose-950/50 dark:border-rose-800',
  archived: 'text-slate-500 bg-slate-50 border-slate-200 dark:text-slate-400 dark:bg-slate-900 dark:border-slate-800',
};

const PAYMENT_TEXT_CLASSES: Record<AdPaymentStatus, string> = {
  unpaid: 'text-rose-700 dark:text-rose-400',
  partially_paid: 'text-amber-700 dark:text-amber-400',
  paid: 'text-emerald-700 dark:text-emerald-400',
  refunded: 'text-slate-500 dark:text-slate-400',
};

export function AdminAdvertisementsPanel({ onToast }: AdminAdvertisementsPanelProps) {
  const [subView, setSubView] = useState<SubView>('campaigns');
  const [overview, setOverview] = useState<AdOverviewMetrics | null>(null);
  const [imageKitConfigured, setImageKitConfigured] = useState(true);
  const [loadingOverview, setLoadingOverview] = useState(false);

  // Campaigns state
  const [campaigns, setCampaigns] = useState<Advertisement[]>([]);
  const [loadingCampaigns, setLoadingCampaigns] = useState(false);
  const [statusFilter, setStatusFilter] = useState<AdStatus | 'all'>('all');
  const [placementFilter, setPlacementFilter] = useState<AdPlacement | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCampaigns, setTotalCampaigns] = useState(0);
  const [loadError, setLoadError] = useState('');

  // Advertisers state
  const [advertisers, setAdvertisers] = useState<Advertiser[]>([]);
  const [loadingAdvertisers, setLoadingAdvertisers] = useState(false);
  const [advertiserDetail, setAdvertiserDetail] = useState<{
    advertiser: Advertiser;
    campaigns: Advertisement[];
  } | null>(null);

  // Analytics state
  const [analytics, setAnalytics] = useState<AdAnalyticsReport | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [analyticsFrom, setAnalyticsFrom] = useState('');
  const [analyticsTo, setAnalyticsTo] = useState('');
  const [analyticsPlacement, setAnalyticsPlacement] = useState('all');
  const [analyticsAdId, setAnalyticsAdId] = useState('');

  // Modals
  const [campaignModalOpen, setCampaignModalOpen] = useState(false);
  const [editingCampaign, setEditingCampaign] = useState<Advertisement | null>(null);
  const [paymentModalAd, setPaymentModalAd] = useState<Advertisement | null>(null);
  const [previewData, setPreviewData] = useState<{
    ad: Advertisement;
    advertiser: Advertiser | null;
    stats: {
      impressions: number;
      clicks: number;
      ctr: number;
      byPlacement: { placement: AdPlacement; impressions: number; clicks: number; ctr: number }[];
    } | null;
  } | null>(null);
  const [advertiserModalOpen, setAdvertiserModalOpen] = useState(false);
  const [editingAdvertiser, setEditingAdvertiser] = useState<Advertiser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Advertisement | null>(null);
  const [rejectTarget, setRejectTarget] = useState<Advertisement | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadOverviewAndAdvertisers = useCallback(async () => {
    setLoadingOverview(true);
    setLoadingAdvertisers(true);
    try {
      const [ovRes, advRes] = await Promise.all([
        fetchAdminAdsOverview(),
        fetchAdminAdvertisers(),
      ]);
      setOverview(ovRes.overview || null);
      setImageKitConfigured(Boolean(ovRes.imageKitConfigured));
      setAdvertisers(Array.isArray(advRes) ? advRes : []);
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load advertisement overview.');
    } finally {
      setLoadingOverview(false);
      setLoadingAdvertisers(false);
    }
  }, []);

  const loadCampaigns = useCallback(async () => {
    setLoadingCampaigns(true);
    try {
      const res = await fetchAdminAds({
        status: statusFilter,
        placement: placementFilter,
        q: searchQuery,
        page,
        pageSize: 10,
      });
      setCampaigns(Array.isArray(res.items) ? res.items : []);
      setTotalPages(Math.max(1, Number(res.totalPages || 1)));
      setTotalCampaigns(Number(res.total || 0));
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load campaigns.');
    } finally {
      setLoadingCampaigns(false);
    }
  }, [statusFilter, placementFilter, searchQuery, page]);

  const loadAnalytics = useCallback(async () => {
    setLoadingAnalytics(true);
    try {
      const report = await fetchAdminAdsAnalytics({
        from: analyticsFrom || undefined,
        to: analyticsTo || undefined,
        placement: analyticsPlacement,
        adId: analyticsAdId || undefined,
      });
      setAnalytics(report);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load analytics.', 'error');
    } finally {
      setLoadingAnalytics(false);
    }
  }, [analyticsFrom, analyticsTo, analyticsPlacement, analyticsAdId, onToast]);

  useEffect(() => {
    void loadOverviewAndAdvertisers();
  }, [loadOverviewAndAdvertisers]);

  useEffect(() => {
    void loadCampaigns();
  }, [loadCampaigns]);

  useEffect(() => {
    if (subView === 'analytics') {
      void loadAnalytics();
    }
  }, [subView, loadAnalytics]);

  const refreshAll = async () => {
    await Promise.all([loadOverviewAndAdvertisers(), loadCampaigns()]);
    if (subView === 'analytics') await loadAnalytics();
  };

  const handleSaveCampaign = async (
    payload: SaveAdvertisementPayload,
    editingId: string | null
  ) => {
    if (editingId) {
      const res = await updateAdminAd(editingId, payload);
      if (res.approvalReset) {
        onToast('Campaign updated and moved back to Pending Review for re-approval.');
      } else {
        onToast('Campaign updated.');
      }
      const conflicts = Array.isArray(res.conflicts) ? res.conflicts : [];
      if (conflicts.length > 0) {
        onToast(
          `Schedule overlaps with ${conflicts.length} other campaign(s) on shared placements.`
        );
      }
    } else {
      const res = await createAdminAd(payload);
      onToast('Advertisement campaign created (draft/pending review).');
      const conflicts = Array.isArray(res.conflicts) ? res.conflicts : [];
      if (conflicts.length > 0) {
        onToast(
          `Note: Schedule overlaps with ${conflicts.length} existing campaign(s).`
        );
      }
    }
    await refreshAll();
  };

  const handleTransition = async (
    ad: Advertisement,
    action: AdTransitionAction,
    reason?: string
  ) => {
    setBusyId(ad.id);
    try {
      const res = await transitionAdminAd(ad.id, action, reason);
      onToast(`Campaign "${ad.title}" updated to ${formatAdStatusLabel(res.advertisement.status)}.`);
      const conflicts = Array.isArray(res.conflicts) ? res.conflicts : [];
      if (conflicts.length > 0) {
        onToast(`Warning: overlaps with ${conflicts.length} other campaign(s).`);
      }
      await refreshAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to update campaign status.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handlePaymentSubmit = async (
    adId: string,
    payload: {
      agreedPriceMmk: number;
      amountPaidMmk: number;
      paymentMethod: SaveAdvertisementPayload['paymentMethod'];
      paymentDate: string;
      paymentReference: string;
      paymentStatus: AdPaymentStatus;
      verifyPayment: boolean;
    }
  ) => {
    const res = await updateAdminAdPayment(adId, {
      agreedPriceMmk: payload.agreedPriceMmk,
      amountPaidMmk: payload.amountPaidMmk,
      paymentMethod: payload.paymentMethod || '',
      paymentDate: payload.paymentDate,
      paymentReference: payload.paymentReference,
      paymentStatus: payload.paymentStatus,
      verifyPayment: payload.verifyPayment,
    });
    if (res.autoPaused) {
      onToast('Payment updated. Campaign was automatically paused pending verification.');
    } else if (res.autoTransitionedTo === 'active') {
      onToast('Payment verified. Campaign is approved and within its schedule, so it is now Active.');
    } else if (res.autoTransitionedTo === 'scheduled') {
      onToast('Payment verified. Campaign is now Scheduled to auto-start at its Asia/Yangon start time.');
    } else {
      onToast('Payment record saved.');
    }
    await refreshAll();
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    try {
      await deleteAdminAd(deleteTarget.id);
      onToast('Advertisement campaign deleted.');
      setDeleteTarget(null);
      await refreshAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to delete campaign.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveAdvertiser = async (
    payload: SaveAdvertiserPayload,
    editingId: string | null
  ) => {
    if (editingId) {
      await updateAdminAdvertiser(editingId, payload);
      onToast('Advertiser updated.');
    } else {
      await createAdminAdvertiser(payload);
      onToast('Advertiser added.');
    }
    await refreshAll();
  };

  const openCampaignDetails = async (ad: Advertisement) => {
    setPreviewData({ ad, advertiser: null, stats: null });
    try {
      const detail = await fetchAdminAdDetail(ad.id);
      setPreviewData({
        ad: detail.advertisement,
        advertiser: detail.advertiser,
        stats: detail.stats,
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load campaign stats.', 'error');
    }
  };

  const openAdvertiserDetails = async (adv: Advertiser) => {
    setAdvertiserDetail({ advertiser: adv, campaigns: [] });
    try {
      const detail = await fetchAdminAdvertiserDetail(adv.id);
      setAdvertiserDetail(detail);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load advertiser history.', 'error');
    }
  };

  const kpis = [
    { label: 'Total Campaigns', value: overview?.totalCampaigns ?? 0, format: 'int' },
    { label: 'Active Advertisements', value: overview?.activeAds ?? 0, format: 'int', accent: 'text-emerald-700 dark:text-emerald-400' },
    { label: 'Pending Review', value: overview?.pendingReview ?? 0, format: 'int', accent: 'text-amber-700 dark:text-amber-400' },
    { label: 'Expired Campaigns', value: overview?.expiredCampaigns ?? 0, format: 'int' },
    { label: 'Total Ad Revenue', value: overview?.totalRevenueMmk ?? 0, format: 'mmk', accent: 'text-emerald-700 dark:text-emerald-400' },
    { label: 'Outstanding Payments', value: overview?.outstandingMmk ?? 0, format: 'mmk', accent: 'text-rose-700 dark:text-rose-400' },
  ];

  return (
    <div className="space-y-6">
      {/* Header & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-5 sm:p-6">
        <div>
          <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
            Advertisement Management
          </h2>
          <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
            Manage sponsors, ImageKit banners, schedules, manual payment verification, and placement performance.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void refreshAll()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--theme-border)] px-3.5 py-2 text-xs font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingOverview || loadingCampaigns ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingAdvertiser(null);
              setAdvertiserModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--theme-border)] px-3.5 py-2 text-xs font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
          >
            <Building2 className="h-3.5 w-3.5" />
            Add Advertiser
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingCampaign(null);
              setCampaignModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--theme-button-bg)] px-4 py-2 text-xs font-semibold text-[var(--theme-button-text)] hover:opacity-90"
          >
            <Plus className="h-3.5 w-3.5" />
            New Advertisement
          </button>
        </div>
      </div>

      {loadError && (
        <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-800 dark:text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{loadError}</span>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        {kpis.map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-4"
          >
            <p className="text-[11px] font-medium text-[var(--theme-text-secondary)] truncate">
              {kpi.label}
            </p>
            <p className={`mt-1.5 text-lg font-semibold font-mono-tabular ${kpi.accent || 'text-[var(--theme-text-primary)]'}`}>
              {kpi.format === 'mmk' ? formatMmk(kpi.value) : kpi.value.toLocaleString()}
            </p>
          </div>
        ))}
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1.5 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] p-1.5">
        {[
          { id: 'campaigns' as SubView, label: 'Campaigns', icon: Megaphone },
          { id: 'advertisers' as SubView, label: `Advertisers (${advertisers.length})`, icon: Building2 },
          { id: 'analytics' as SubView, label: 'Analytics', icon: BarChart3 },
        ].map((item) => {
          const Icon = item.icon;
          const active = subView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSubView(item.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                active
                  ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                  : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* ── CAMPAIGNS VIEW ───────────────────────────────────────────────── */}
      {subView === 'campaigns' && (
        <div className="space-y-4 rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-4 sm:p-5">
          {/* Filters */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {AD_STATUS_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setStatusFilter(opt.value);
                    setPage(1);
                  }}
                  className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    statusFilter === opt.value
                      ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
                      : 'border-[var(--theme-border)] text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={placementFilter}
                onChange={(e) => {
                  setPlacementFilter(e.target.value as AdPlacement | 'all');
                  setPage(1);
                }}
                className="rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-1.5 text-xs text-[var(--theme-text-primary)]"
              >
                <option value="all">All Placements</option>
                {AD_PLACEMENT_OPTIONS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--theme-text-secondary)]" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search title or advertiser…"
                  className="rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] pl-8 pr-3 py-1.5 text-xs text-[var(--theme-text-primary)] w-52"
                />
              </div>
            </div>
          </div>

          {/* Table */}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--theme-border)] text-[var(--theme-text-secondary)]">
                  <th className="py-2.5 pr-3 font-semibold">Banner</th>
                  <th className="py-2.5 pr-3 font-semibold">Advertisement Title</th>
                  <th className="py-2.5 pr-3 font-semibold">Advertiser</th>
                  <th className="py-2.5 pr-3 font-semibold">Placement</th>
                  <th className="py-2.5 pr-3 font-semibold">Campaign Period (Asia/Yangon)</th>
                  <th className="py-2.5 pr-3 font-semibold">Payment Status</th>
                  <th className="py-2.5 pr-3 font-semibold">Campaign Status & Next Step</th>
                  <th className="py-2.5 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {loadingCampaigns ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-[var(--theme-text-secondary)]">
                      <Loader2 className="h-5 w-5 animate-spin inline mr-2" />
                      Loading campaigns…
                    </td>
                  </tr>
                ) : campaigns.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-[var(--theme-text-secondary)]">
                      No advertisement campaigns found matching your filter.
                    </td>
                  </tr>
                ) : (
                  campaigns.map((ad) => {
                    const isBusy = busyId === ad.id;
                    return (
                      <tr key={ad.id} className="border-b border-[var(--theme-border)]/70 hover:bg-[var(--theme-hover-bg)]/40 align-middle">
                        <td className="py-3 pr-3">
                          <div className="h-12 w-24 overflow-hidden rounded-lg border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]">
                            {ad.desktopBannerUrl && (
                              <img src={ad.desktopBannerUrl} alt={ad.title} className="h-full w-full object-cover" />
                            )}
                          </div>
                        </td>
                        <td className="py-3 pr-3 max-w-[200px]">
                          <p className="font-semibold text-[var(--theme-text-primary)] truncate">{ad.title}</p>
                          <p className="text-[11px] font-mono-tabular text-[var(--theme-text-secondary)] mt-0.5">
                            {ad.impressionsCount.toLocaleString()} imp · {ad.clicksCount.toLocaleString()} clk
                          </p>
                        </td>
                        <td className="py-3 pr-3 text-[var(--theme-text-primary)]">
                          {ad.advertiserName || '—'}
                        </td>
                        <td className="py-3 pr-3 text-[var(--theme-text-secondary)] max-w-[160px]">
                          {ad.placements.map(formatAdPlacementLabel).join(', ')}
                        </td>
                        <td className="py-3 pr-3 text-[11px] text-[var(--theme-text-secondary)] whitespace-nowrap">
                          <div>{formatYangonDateTime(ad.startAt)}</div>
                          <div>→ {formatYangonDateTime(ad.endAt)}</div>
                        </td>
                        <td className="py-3 pr-3 whitespace-nowrap">
                          <div className={`font-semibold ${PAYMENT_TEXT_CLASSES[ad.paymentStatus]}`}>
                            {formatAdPaymentStatusLabel(ad.paymentStatus)}
                            {ad.paymentVerified ? ' ✓' : ''}
                          </div>
                          <div className="text-[11px] font-mono-tabular text-[var(--theme-text-secondary)]">
                            {formatMmk(ad.amountPaidMmk)} / {formatMmk(ad.agreedPriceMmk)}
                          </div>
                        </td>
                        <td className="py-3 pr-3">
                          <span className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${STATUS_BADGE_CLASSES[ad.status]}`}>
                            {formatAdStatusLabel(ad.status)}
                          </span>
                          <div className="mt-1 text-[10px] leading-snug text-[var(--theme-text-secondary)] max-w-[180px]">
                            {getAdNextTransitionHint(ad)}
                          </div>
                        </td>
                        <td className="py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              title="Preview & details"
                              onClick={() => void openCampaignDetails(ad)}
                              className="rounded-lg p-1.5 text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)] hover:text-[var(--theme-text-primary)]"
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              title="Edit campaign"
                              onClick={() => {
                                setEditingCampaign(ad);
                                setCampaignModalOpen(true);
                              }}
                              className="rounded-lg p-1.5 text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)] hover:text-[var(--theme-text-primary)]"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              title="Record & verify payment"
                              onClick={() => setPaymentModalAd(ad)}
                              className="rounded-lg p-1.5 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                            >
                              <CreditCard className="h-3.5 w-3.5" />
                            </button>
                            {(ad.status === 'draft' || ad.status === 'rejected') && (
                              <button
                                type="button"
                                disabled={isBusy}
                                title="Submit for review"
                                onClick={() => void handleTransition(ad, 'submit_review')}
                                className="rounded-lg p-1.5 text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                              >
                                <Send className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {ad.status === 'pending_review' && (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  title="Approve campaign (auto-schedules/activates if payment is already verified)"
                                  onClick={() => void handleTransition(ad, 'approve')}
                                  className="rounded-lg p-1.5 text-sky-700 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40"
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  title="Reject campaign"
                                  onClick={() => {
                                    setRejectTarget(ad);
                                    setRejectReason('');
                                  }}
                                  className="rounded-lg p-1.5 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                                >
                                  <XCircle className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                            {(ad.status === 'approved' || ad.status === 'paused') && (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  title={ad.status === 'paused' ? 'Resume to schedule' : 'Schedule campaign'}
                                  onClick={() => void handleTransition(ad, 'schedule')}
                                  className="rounded-lg p-1.5 text-indigo-700 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                                >
                                  <CalendarClock className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  title={ad.status === 'paused' ? 'Resume / activate campaign' : 'Publish / activate campaign'}
                                  onClick={() => void handleTransition(ad, 'publish')}
                                  className="rounded-lg p-1.5 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                                >
                                  <Play className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                            {(ad.status === 'active' || ad.status === 'scheduled') && (
                              <button
                                type="button"
                                disabled={isBusy}
                                title="Pause campaign"
                                onClick={() => void handleTransition(ad, 'pause')}
                                className="rounded-lg p-1.5 text-orange-700 dark:text-orange-400 hover:bg-orange-50 dark:hover:bg-orange-950/40"
                              >
                                <Pause className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {ad.status !== 'archived' ? (
                              <button
                                type="button"
                                disabled={isBusy}
                                title="Archive campaign"
                                onClick={() => void handleTransition(ad, 'archive')}
                                className="rounded-lg p-1.5 text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]"
                              >
                                <Archive className="h-3.5 w-3.5" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                title="Restore archived campaign"
                                onClick={() => void handleTransition(ad, 'restore')}
                                className="rounded-lg p-1.5 text-sky-700 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy}
                              title="Delete campaign"
                              onClick={() => setDeleteTarget(ad)}
                              className="rounded-lg p-1.5 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="flex items-center justify-between pt-2 text-xs text-[var(--theme-text-secondary)]">
            <span className="font-mono-tabular">
              Showing {campaigns.length} of {totalCampaigns} campaigns (Page {page} of {totalPages})
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded-lg border border-[var(--theme-border)] px-3 py-1.5 font-semibold disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="rounded-lg border border-[var(--theme-border)] px-3 py-1.5 font-semibold disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── ADVERTISERS VIEW ─────────────────────────────────────────────── */}
      {subView === 'advertisers' && (
        <div className="rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-4 sm:p-5">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--theme-border)] text-[var(--theme-text-secondary)]">
                  <th className="py-2.5 pr-3 font-semibold">Company</th>
                  <th className="py-2.5 pr-3 font-semibold">Contact</th>
                  <th className="py-2.5 pr-3 font-semibold text-right">Campaigns</th>
                  <th className="py-2.5 pr-3 font-semibold text-right">Total Agreed</th>
                  <th className="py-2.5 pr-3 font-semibold text-right">Total Paid</th>
                  <th className="py-2.5 pr-3 font-semibold text-right">Outstanding</th>
                  <th className="py-2.5 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {loadingAdvertisers ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-[var(--theme-text-secondary)]">
                      <Loader2 className="h-5 w-5 animate-spin inline mr-2" />
                      Loading advertisers…
                    </td>
                  </tr>
                ) : advertisers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-[var(--theme-text-secondary)]">
                      No advertisers added yet. Click "Add Advertiser" to get started.
                    </td>
                  </tr>
                ) : (
                  advertisers.map((adv) => (
                    <tr key={adv.id} className="border-b border-[var(--theme-border)]/70 hover:bg-[var(--theme-hover-bg)]/40">
                      <td className="py-3 pr-3 font-semibold text-[var(--theme-text-primary)]">
                        {adv.companyName}
                      </td>
                      <td className="py-3 pr-3 text-[var(--theme-text-secondary)]">
                        <div>{adv.contactPerson || '—'}</div>
                        <div className="text-[11px]">{adv.phone || adv.email || ''}</div>
                      </td>
                      <td className="py-3 pr-3 text-right font-mono-tabular">
                        {adv.campaignCount ?? 0} ({adv.activeCount ?? 0} active)
                      </td>
                      <td className="py-3 pr-3 text-right font-mono-tabular">
                        {formatMmk(adv.totalAgreedMmk ?? 0)}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono-tabular text-emerald-700 dark:text-emerald-400">
                        {formatMmk(adv.totalPaidMmk ?? 0)}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono-tabular text-rose-700 dark:text-rose-400">
                        {formatMmk(adv.outstandingMmk ?? 0)}
                      </td>
                      <td className="py-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => void openAdvertiserDetails(adv)}
                          className="rounded-lg p-1.5 text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]"
                          title="View profile & campaign history"
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingAdvertiser(adv);
                            setAdvertiserModalOpen(true);
                          }}
                          className="rounded-lg p-1.5 text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]"
                          title="Edit advertiser"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── ANALYTICS VIEW ───────────────────────────────────────────────── */}
      {subView === 'analytics' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-4">
            <div>
              <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                From Date
              </label>
              <input
                type="date"
                value={analyticsFrom}
                onChange={(e) => setAnalyticsFrom(e.target.value)}
                className="rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-1.5 text-xs text-[var(--theme-text-primary)]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                To Date
              </label>
              <input
                type="date"
                value={analyticsTo}
                onChange={(e) => setAnalyticsTo(e.target.value)}
                className="rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-1.5 text-xs text-[var(--theme-text-primary)]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                Placement
              </label>
              <select
                value={analyticsPlacement}
                onChange={(e) => setAnalyticsPlacement(e.target.value)}
                className="rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-1.5 text-xs text-[var(--theme-text-primary)]"
              >
                <option value="all">All Placements</option>
                {AD_PLACEMENT_OPTIONS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                Campaign
              </label>
              <select
                value={analyticsAdId}
                onChange={(e) => setAnalyticsAdId(e.target.value)}
                className="rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-1.5 text-xs text-[var(--theme-text-primary)] max-w-[240px]"
              >
                <option value="">All Campaigns</option>
                {campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {loadingAnalytics || !analytics ? (
            <div className="rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] py-12 text-center text-xs text-[var(--theme-text-secondary)]">
              <Loader2 className="h-5 w-5 animate-spin inline mr-2" />
              Loading analytics…
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-4">
                  <p className="text-[11px] font-medium text-[var(--theme-text-secondary)]">Total Impressions</p>
                  <p className="mt-1 text-2xl font-semibold font-mono-tabular text-[var(--theme-text-primary)]">
                    {analytics.totalImpressions.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-4">
                  <p className="text-[11px] font-medium text-[var(--theme-text-secondary)]">Total Clicks</p>
                  <p className="mt-1 text-2xl font-semibold font-mono-tabular text-[var(--theme-text-primary)]">
                    {analytics.totalClicks.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-4">
                  <p className="text-[11px] font-medium text-[var(--theme-text-secondary)]">Click-Through Rate (CTR)</p>
                  <p className="mt-1 text-2xl font-semibold font-mono-tabular text-amber-700 dark:text-amber-400">
                    {analytics.ctr}%
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-4">
                  <h3 className="text-sm font-semibold text-[var(--theme-text-primary)] mb-3">
                    Performance by Placement
                  </h3>
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--theme-border)] text-[var(--theme-text-secondary)]">
                        <th className="py-2 pr-3">Placement</th>
                        <th className="py-2 pr-3 text-right">Impressions</th>
                        <th className="py-2 pr-3 text-right">Clicks</th>
                        <th className="py-2 text-right">CTR</th>
                      </tr>
                    </thead>
                    <tbody>
                      {analytics.byPlacement.map((row) => (
                        <tr key={row.placement} className="border-b border-[var(--theme-border)]/60">
                          <td className="py-2 pr-3 font-medium">{formatAdPlacementLabel(row.placement)}</td>
                          <td className="py-2 pr-3 text-right font-mono-tabular">{row.impressions.toLocaleString()}</td>
                          <td className="py-2 pr-3 text-right font-mono-tabular">{row.clicks.toLocaleString()}</td>
                          <td className="py-2 text-right font-mono-tabular">{row.ctr}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-4">
                  <h3 className="text-sm font-semibold text-[var(--theme-text-primary)] mb-3">
                    Performance by Campaign
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-[var(--theme-border)] text-[var(--theme-text-secondary)]">
                          <th className="py-2 pr-3">Campaign</th>
                          <th className="py-2 pr-3 text-right">Imp</th>
                          <th className="py-2 pr-3 text-right">Clicks</th>
                          <th className="py-2 text-right">CTR</th>
                        </tr>
                      </thead>
                      <tbody>
                        {analytics.byCampaign.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-6 text-center text-[var(--theme-text-secondary)]">
                              No analytics recorded for this date range yet.
                            </td>
                          </tr>
                        ) : (
                          analytics.byCampaign.map((row) => (
                            <tr key={row.adId} className="border-b border-[var(--theme-border)]/60">
                              <td className="py-2 pr-3">
                                <div className="font-medium truncate max-w-[180px]">{row.title}</div>
                                <div className="text-[11px] text-[var(--theme-text-secondary)]">{row.advertiserName}</div>
                              </td>
                              <td className="py-2 pr-3 text-right font-mono-tabular">{row.impressions.toLocaleString()}</td>
                              <td className="py-2 pr-3 text-right font-mono-tabular">{row.clicks.toLocaleString()}</td>
                              <td className="py-2 text-right font-mono-tabular">{row.ctr}%</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Modals */}
      {campaignModalOpen && (
        <CampaignFormModal
          editing={editingCampaign}
          advertisers={advertisers}
          imageKitConfigured={imageKitConfigured}
          onClose={() => {
            setCampaignModalOpen(false);
            setEditingCampaign(null);
          }}
          onSave={handleSaveCampaign}
          onQuickCreateAdvertiser={() => {
            setEditingAdvertiser(null);
            setAdvertiserModalOpen(true);
          }}
        />
      )}

      {paymentModalAd && (
        <PaymentVerificationModal
          ad={paymentModalAd}
          onClose={() => setPaymentModalAd(null)}
          onSubmit={(payload) => handlePaymentSubmit(paymentModalAd.id, payload)}
        />
      )}

      {previewData && (
        <CampaignPreviewModal
          ad={previewData.ad}
          advertiser={previewData.advertiser}
          stats={previewData.stats}
          onClose={() => setPreviewData(null)}
        />
      )}

      {advertiserModalOpen && (
        <AdvertiserFormModal
          editing={editingAdvertiser}
          onClose={() => {
            setAdvertiserModalOpen(false);
            setEditingAdvertiser(null);
          }}
          onSave={handleSaveAdvertiser}
        />
      )}

      {advertiserDetail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--theme-border)] px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">
                  {advertiserDetail.advertiser.companyName}
                </h3>
                <p className="text-xs text-[var(--theme-text-secondary)]">
                  {advertiserDetail.advertiser.contactPerson || 'Advertiser Profile'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAdvertiserDetail(null)}
                aria-label="Close advertiser profile"
                className="rounded-lg p-1.5 text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-4 p-5 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-xl border border-[var(--theme-border)] p-3">
                  <p className="text-[var(--theme-text-secondary)]">Total Agreed</p>
                  <p className="mt-1 font-semibold font-mono-tabular">{formatMmk(advertiserDetail.advertiser.totalAgreedMmk ?? 0)}</p>
                </div>
                <div className="rounded-xl border border-[var(--theme-border)] p-3">
                  <p className="text-[var(--theme-text-secondary)]">Total Paid</p>
                  <p className="mt-1 font-semibold font-mono-tabular text-emerald-700 dark:text-emerald-400">{formatMmk(advertiserDetail.advertiser.totalPaidMmk ?? 0)}</p>
                </div>
                <div className="rounded-xl border border-[var(--theme-border)] p-3">
                  <p className="text-[var(--theme-text-secondary)]">Outstanding</p>
                  <p className="mt-1 font-semibold font-mono-tabular text-rose-700 dark:text-rose-400">{formatMmk(advertiserDetail.advertiser.outstandingMmk ?? 0)}</p>
                </div>
              </div>
              <div className="rounded-xl border border-[var(--theme-border)] p-3.5 space-y-1 text-[var(--theme-text-secondary)]">
                <p>Phone: {advertiserDetail.advertiser.phone || '—'}</p>
                <p>Email: {advertiserDetail.advertiser.email || '—'}</p>
                <p>Facebook / Messenger: {advertiserDetail.advertiser.facebookUrl || '—'}</p>
                <p>Telegram: {advertiserDetail.advertiser.telegram || '—'}</p>
                <p>Viber: {advertiserDetail.advertiser.viber || '—'}</p>
                {advertiserDetail.advertiser.internalNotes && (
                  <p className="pt-1 border-t border-[var(--theme-border)]">
                    Notes: {advertiserDetail.advertiser.internalNotes}
                  </p>
                )}
              </div>
              <div>
                <h4 className="font-semibold text-[var(--theme-text-primary)] mb-2">
                  Campaign History ({advertiserDetail.campaigns.length})
                </h4>
                {advertiserDetail.campaigns.length === 0 ? (
                  <p className="text-[var(--theme-text-secondary)]">No campaigns linked to this advertiser yet.</p>
                ) : (
                  <div className="space-y-2">
                    {advertiserDetail.campaigns.map((c) => (
                      <div key={c.id} className="flex items-center justify-between gap-2 rounded-lg border border-[var(--theme-border)] p-2.5">
                        <div className="min-w-0">
                          <p className="font-semibold text-[var(--theme-text-primary)] truncate">{c.title}</p>
                          <p className="text-[11px] text-[var(--theme-text-secondary)]">
                            {formatYangonDateTime(c.startAt)} → {formatYangonDateTime(c.endAt)}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <span className={`inline-block rounded border px-2 py-0.5 text-[10px] font-semibold ${STATUS_BADGE_CLASSES[c.status]}`}>
                            {formatAdStatusLabel(c.status)}
                          </span>
                          <p className="text-[11px] font-mono-tabular text-[var(--theme-text-secondary)] mt-0.5">
                            {formatMmk(c.amountPaidMmk)} / {formatMmk(c.agreedPriceMmk)}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {rejectTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-5 space-y-4 shadow-2xl">
            <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">
              Reject Campaign
            </h3>
            <p className="text-xs text-[var(--theme-text-secondary)]">
              Reject <strong>{rejectTarget.title}</strong>. Add an optional internal reason.
            </p>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Reason for rejection (admin-only)"
              className="w-full rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] px-3 py-2 text-xs text-[var(--theme-text-primary)]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="rounded-lg border border-[var(--theme-border)] px-3.5 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = rejectTarget;
                  setRejectTarget(null);
                  void handleTransition(target, 'reject', rejectReason);
                }}
                className="rounded-lg bg-rose-700 hover:bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white"
              >
                Confirm Reject
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] p-5 space-y-4 shadow-2xl">
            <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">
              Delete Advertisement Campaign?
            </h3>
            <p className="text-xs text-[var(--theme-text-secondary)]">
              This will permanently delete <strong>{deleteTarget.title}</strong> and remove unused banner images from ImageKit. This action cannot be undone.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-[var(--theme-border)] px-3.5 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId === deleteTarget.id}
                onClick={() => void handleDeleteConfirm()}
                className="rounded-lg bg-rose-700 hover:bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white disabled:opacity-60"
              >
                {busyId === deleteTarget.id ? 'Deleting…' : 'Delete Campaign'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
