import { useApp } from '../context/AppContext';
import { VisualPageRenderer } from '../components/VisualPageRenderer';

export function HomePage() {
  const { sitePages } = useApp();
  const homePage = sitePages.find((p) => p.slug === 'home' || p.id === 'home') || sitePages[0];

  if (!homePage) {
    return null;
  }

  return (
    <main>
      <VisualPageRenderer page={homePage} />
    </main>
  );
}
