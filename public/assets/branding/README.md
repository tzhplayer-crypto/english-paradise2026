# Official English Paradise Branding Assets

## Active Official Source Files (`public/assets/aistudio/`)
- **Single PWA App Icon**: `public/assets/aistudio/english-paradise-app-icon_462b6fca.png` (`1024×1024` RGBA PNG — used unchanged across Android, iOS Home Screen, Windows, desktop, favicons, and push notifications in both Light and Dark OS modes).
- **Light Mode Website Logo**: `public/assets/aistudio/Weblightmode_8fcde112.png` (`512×512` transparent RGBA PNG — navy EP + gold swoosh).
- **Dark Mode Website Logo**: `public/assets/aistudio/WebDarkMode_96559ece.png` (`512×512` transparent RGBA PNG — white EP with navy outline + gold swoosh).

## Website Logo Mapping (`src/components/BrandLogo.tsx`)
- Light website theme (`resolvedTheme === 'light'`) → `/assets/aistudio/Weblightmode_8fcde112.png?v=ep20261225`
- Dark website theme (`resolvedTheme === 'dark'`) → `/assets/aistudio/WebDarkMode_96559ece.png?v=ep20261225`
- Fixed dark navy surfaces (`surface="dark"`, e.g. Footer & Admin top banner) → `/assets/aistudio/WebDarkMode_96559ece.png?v=ep20261225` so transparent areas reveal the underlying navy surface with full contrast and no opaque box.

## Root Browser & iOS Icon Files (Single App Icon)
- `public/favicon.ico` — Multi-resolution ICO (`16×16`, `32×32`, `48×48`)
- `public/favicon.png` — `32×32` PNG
- `public/apple-touch-icon.png` — `180×180` PNG (Safari/iOS/iPadOS automatic root lookup)

## Generated PWA & Favicon Icons (`public/icons/`)
All sizes are generated proportionally with Lanczos resampling from `english-paradise-app-icon_462b6fca.png` with no cropping, tinting, recoloring, or added backgrounds:
- `favicon-16x16.png` — `16×16` PNG
- `favicon-32x32.png` — `32×32` PNG (manifest)
- `favicon-48x48.png` — `48×48` PNG (manifest)
- `apple-touch-icon.png` — `180×180` PNG
- `icon-192x192.png` — `192×192` PNG (manifest + favicon + Web Push notification icon)
- `icon-512x512.png` — `512×512` PNG (manifest)
- `icon-maskable-512x512.png` — `512×512` PNG (manifest maskable entry)

Legacy `favicon-dark-*.png` and `icon-dark-*.png` files are no longer referenced in `index.html` and have been overwritten with the single app icon so stale browser caches cannot render an older icon.

## Cache Control & Versioning
- `public/_headers` sets `Cache-Control` headers for Cloudflare Static Assets (`no-cache, no-store, must-revalidate` on `/`, `/index.html`, `/service-worker.js`, `/__/auth/*`, `/__/firebase/init.json`; `max-age=0, must-revalidate` on `/manifest.webmanifest`; `max-age=3600, must-revalidate` on favicons, `/icons/*`, `/assets/branding/*`, and `/assets/aistudio/*`).
- All branding/icon/manifest/push references use `?v=ep20261225` (`BRAND_ASSET_VERSION` in `src/constants/branding.ts`). Bump this string whenever replacing official brand artwork.
