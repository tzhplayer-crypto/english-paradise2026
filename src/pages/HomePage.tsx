import { useApp } from '../context/AppContext';
import { VisualPageRenderer } from '../components/VisualPageRenderer';
import { SponsoredAdSlot } from '../components/ads/SponsoredAdSlot';

export function HomePage() {
  const { sitePages } = useApp();
  const homePage = sitePages.find((p) => p.slug === 'home' || p.id === 'home') || sitePages[0];

  if (!homePage) {
    return null;
  }

  return (
    <main>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-4 empty:hidden">
        <SponsoredAdSlot placement="homepage_hero" maxAds={1} />
      </div>
      <VisualPageRenderer page={homePage} />
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pb-8 space-y-6 empty:hidden">
        <SponsoredAdSlot placement="homepage_promo_card" maxAds={2} />
        <SponsoredAdSlot placement="sidebar_ad" maxAds={1} className="max-w-sm" />
      </div>
    </main>
  );
}

