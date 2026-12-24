# Official English Paradise Branding Assets

Replace only the files below when updating the official logo:

## Source Logo Files (Original Attached PNGs)
- `public/assets/branding/english-paradise-light.png` — Official Light logo (`512×477` PNG, white background, used in **Dark website theme** for high contrast and as the default PWA/app icon)
- `public/assets/branding/english-paradise-dark.png` — Official Dark logo (`512×482` PNG, dark navy `#0F2B52` background, used in **Light website theme** for high contrast and for dark browser-tab favicons)

*(The originally attached copies are also preserved untouched in `public/assets/aistudio/`.)*

## Website Logo Theme Mapping (`src/components/BrandLogo.tsx`)
- Light website theme (`resolvedTheme === 'light'`) → `english-paradise-dark.png?v=ep20261224`
- Dark website theme (`resolvedTheme === 'dark'`) → `english-paradise-light.png?v=ep20261224`

## Root Browser & iOS Icon Files (Prevents SPA HTML Fallback)
- `public/favicon.ico` — Multi-resolution ICO (`16×16`, `32×32`, `48×48`, Light default on `#FFFFFF`)
- `public/favicon.png` — `32×32` PNG (Light default)
- `public/apple-touch-icon.png` — `180×180` PNG (Light default on `#FFFFFF` for Safari/iOS/iPadOS automatic root lookup)

## Generated PWA & Favicon Icons (`public/icons/`)
- `favicon-16x16.png` — `16×16` PNG (Light default)
- `favicon-32x32.png` — `32×32` PNG (Light default — manifest)
- `favicon-48x48.png` — `48×48` PNG (Light default — manifest)
- `apple-touch-icon.png` — `180×180` PNG (Light default on `#FFFFFF`)
- `icon-192x192.png` — `192×192` PNG (Light default — manifest + light/default favicon + push notification icon)
- `icon-512x512.png` — `512×512` PNG (Light default — manifest)
- `icon-maskable-512x512.png` — `512×512` PNG (Light default padded into safe zone on `#FFFFFF` for Android adaptive masks; emblem bbox `316×232`, max radius `196.6 px ≤ 204.8 px`)
- `favicon-dark-16x16.png` — `16×16` PNG (Dark browser-tab favicon via `prefers-color-scheme: dark`)
- `favicon-dark-32x32.png` — `32×32` PNG (Dark browser-tab favicon via `prefers-color-scheme: dark`)
- `favicon-dark-48x48.png` — `48×48` PNG (Dark browser-tab favicon via `prefers-color-scheme: dark`)
- `icon-dark-192x192.png` — `192×192` PNG (Dark browser-tab favicon via `prefers-color-scheme: dark`)
- `icon-dark-512x512.png` — `512×512` PNG (Reserved Dark asset; not declared in `manifest.webmanifest` so installed PWAs always use Light default on platforms without dynamic icon switching)

## Cache Control & Versioning
- `public/_headers` sets `Cache-Control` headers for Cloudflare Static Assets (`no-cache, no-store, must-revalidate` on `/`, `/index.html`, `/service-worker.js`; `max-age=0, must-revalidate` on `/manifest.webmanifest`; `max-age=3600, must-revalidate` on favicons, `/icons/*`, and `/assets/branding/*`).
- All branding/icon/manifest references use `?v=ep20261224` (`BRAND_ASSET_VERSION` in `src/constants/branding.ts`). Bump this string whenever replacing the official logo artwork.
- `.github/workflows/deploy-frontend-worker.yml` watches `public/**` so icon, logo, header, manifest, and service worker updates automatically deploy `english-paradise`.
