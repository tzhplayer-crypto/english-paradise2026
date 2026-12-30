import { useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useLanguage } from '../../context/LanguageContext';
import {
  fetchPublicAds,
  isAdProhibitedRoute,
  isSafeAdDestinationUrl,
  trackPublicAdEvent,
} from '../../utils/adsClient';
import type { AdPlacement, PublicAdvertisement } from '../../types';

interface SponsoredAdSlotProps {
  placement: AdPlacement;
  maxAds?: number;
  className?: string;
}

const sessionSeenImpressions = new Set<string>();

function SponsoredAdCard({
  ad,
  placement,
}: {
  ad: PublicAdvertisement;
  placement: AdPlacement;
}) {
  const { t } = useLanguage();
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const key = `${ad.id}:${placement}`;
    if (sessionSeenImpressions.has(key)) return;
    const node = cardRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry && entry.isIntersecting && entry.intersectionRatio >= 0.5) {
          if (!timer) {
            timer = setTimeout(() => {
              if (!sessionSeenImpressions.has(key)) {
                sessionSeenImpressions.add(key);
                trackPublicAdEvent({ adId: ad.id, placement, eventType: 'impression' });
              }
            }, 1000);
          }
        } else if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      },
      { threshold: [0.5] }
    );
    observer.observe(node);

    return () => {
      if (timer) clearTimeout(timer);
      observer.disconnect();
    };
  }, [ad.id, placement]);

  const safeHref = isSafeAdDestinationUrl(ad.destinationUrl) ? ad.destinationUrl.trim() : '';
  const isExternal = /^https?:\/\//i.test(safeHref);
  const mobileSrc = ad.mobileBannerUrl || ad.desktopBannerUrl;

  const aspectClass =
    placement === 'homepage_hero'
      ? 'aspect-[16/9] sm:aspect-[4/1]'
      : placement === 'learning_dashboard_banner'
        ? 'aspect-[16/7] sm:aspect-[5/1]'
        : placement === 'sidebar_ad'
          ? 'aspect-[4/3] sm:aspect-square'
          : 'aspect-[16/9]';

  const labelText =
    ad.adType === 'sponsored_notice' ? t('ads.sponsoredLabel') : t('ads.advertisementLabel');

  const handleClick = () => {
    trackPublicAdEvent({ adId: ad.id, placement, eventType: 'click' });
  };

  const innerContent = (
    <div className="overflow-hidden rounded-xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] transition-colors hover:border-amber-500/50">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--theme-border)] px-3.5 py-1.5 text-[11px] font-medium text-[var(--theme-text-secondary)]">
        <span className="truncate">
          {labelText}
          {ad.sponsorName ? ` · ${ad.sponsorName}` : ''}
        </span>
        {safeHref && isExternal && (
          <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
        )}
      </div>

      <div className={`relative w-full overflow-hidden bg-[var(--theme-hover-bg)] ${aspectClass}`}>
        <picture>
          {mobileSrc !== ad.desktopBannerUrl && (
            <source media="(max-width: 639px)" srcSet={mobileSrc} />
          )}
          <img
            src={ad.desktopBannerUrl}
            alt={ad.title}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover"
          />
        </picture>
      </div>

      {(ad.title || ad.description) && placement !== 'homepage_hero' && placement !== 'learning_dashboard_banner' && (
        <div className="space-y-1 px-4 py-3">
          {ad.title && (
            <p className="line-clamp-1 text-sm font-semibold text-[var(--theme-text-primary)]">
              {ad.title}
            </p>
          )}
          {ad.description && (
            <p className="line-clamp-2 text-xs leading-relaxed text-[var(--theme-text-secondary)]">
              {ad.description}
            </p>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div ref={cardRef} className="w-full" data-ad-placement={placement} data-ad-id={ad.id}>
      {safeHref ? (
        <a
          href={safeHref}
          target={isExternal ? '_blank' : undefined}
          rel={isExternal ? 'noopener noreferrer sponsored' : 'sponsored'}
          onClick={handleClick}
          aria-label={`${labelText}: ${ad.title}`}
          className="block focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded-xl"
        >
          {innerContent}
        </a>
      ) : (
        innerContent
      )}
    </div>
  );
}

/**
 * Renders eligible public advertisements for a given placement.
 * - Strictly suppressed on prohibited routes (login/register/OTP/payment/exams/lessons/admin/editor).
 * - Renders null when no eligible ad exists (zero empty container).
 */
export function SponsoredAdSlot({
  placement,
  maxAds = 1,
  className = '',
}: SponsoredAdSlotProps) {
  const { route, authModalOpen, paymentModalOpen } = useApp();
  const [ads, setAds] = useState<PublicAdvertisement[]>([]);

  const blocked =
    isAdProhibitedRoute(route?.name) || Boolean(authModalOpen) || Boolean(paymentModalOpen);

  useEffect(() => {
    if (blocked) {
      setAds([]);
      return;
    }
    let cancelled = false;
    void fetchPublicAds(placement).then((items) => {
      if (!cancelled) {
        setAds(items.slice(0, Math.max(1, maxAds)));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [placement, maxAds, blocked]);

  if (blocked || ads.length === 0) {
    return null;
  }

  return (
    <aside
      aria-label="Sponsored content"
      className={
        ads.length > 1
          ? `grid grid-cols-1 gap-4 ${placement === 'homepage_promo_card' ? 'md:grid-cols-2' : ''} ${className}`
          : className
      }
    >
      {ads.map((ad) => (
        <SponsoredAdCard key={ad.id} ad={ad} placement={placement} />
      ))}
    </aside>
  );
}
