import { useApp } from '../context/AppContext';
import { BRAND_LOGO_DARK, BRAND_LOGO_LIGHT, BRAND_NAME } from '../constants/branding';

export type BrandLogoSurface = 'theme' | 'light' | 'dark';

interface BrandLogoProps {
  className?: string;
  alt?: string;
  width?: number;
  height?: number;
  surface?: BrandLogoSurface;
}

export function resolveBrandLogoSrc(
  resolvedTheme: 'light' | 'dark',
  surface: BrandLogoSurface = 'theme'
): string {
  const effectiveSurface = surface === 'theme' ? resolvedTheme : surface;
  return effectiveSurface === 'dark' ? BRAND_LOGO_DARK : BRAND_LOGO_LIGHT;
}

/**
 * Renders the official transparent English Paradise logo:
 * - Light website theme (or surface="light") -> Weblightmode_8fcde112.png (navy EP + gold swoosh)
 * - Dark website theme  (or surface="dark")  -> WebDarkMode_96559ece.png (white EP + gold swoosh)
 *
 * Transparency reveals the actual underlying background with no opaque box.
 */
export function BrandLogo({
  className = 'w-10 h-10 object-contain bg-transparent shrink-0',
  alt = '',
  width = 40,
  height = 40,
  surface = 'theme',
}: BrandLogoProps) {
  const { resolvedTheme, siteSettings } = useApp();
  const logoSrc = resolveBrandLogoSrc(resolvedTheme, surface);
  const resolvedAlt = alt || (alt === '' ? '' : siteSettings.brandName || BRAND_NAME);

  return (
    <img
      src={logoSrc}
      alt={resolvedAlt}
      width={width}
      height={height}
      className={className}
    />
  );
}
