import { useApp } from '../context/AppContext';
import { BRAND_LOGO_DARK, BRAND_LOGO_LIGHT, BRAND_NAME } from '../constants/branding';

interface BrandLogoProps {
  className?: string;
  alt?: string;
  width?: number;
  height?: number;
}

/**
 * Renders the official English Paradise brand mark mapped to the active website theme:
 * - Light website theme -> Official DARK logo (high contrast dark navy badge)
 * - Dark website theme  -> Official LIGHT logo (high contrast white badge)
 */
export function BrandLogo({
  className = 'w-9 h-9 rounded-lg object-contain shrink-0',
  alt = '',
  width = 36,
  height = 36,
}: BrandLogoProps) {
  const { resolvedTheme, siteSettings } = useApp();
  const logoSrc = resolvedTheme === 'dark' ? BRAND_LOGO_LIGHT : BRAND_LOGO_DARK;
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
