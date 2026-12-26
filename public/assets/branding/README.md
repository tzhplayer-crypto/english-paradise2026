# Official English Paradise Branding Assets

## Active Official Source Files (`public/assets/aistudio/`)
- **Single PWA App Icon**: `public/assets/aistudio/AppIcon__90a41c2d.png` (`1024×1024` sRGB PNG, background `#f2f6f9` — used unchanged across Android, iOS/iPadOS Home Screen, Windows, Chrome, Edge, desktop, favicons, and Web Push notifications in both Light and Dark OS modes).
- **Mobile Loading Screen**: `public/assets/aistudio/for_mobile_devices_80ff9f97.png` (`756×1344` portrait 9:16 PNG, background `#ecf0f7`).
- **Laptop/Desktop Loading Screen**: `public/assets/aistudio/for_windows_macs_e6974d87.png` (`1344×756` landscape 16:9 PNG, background `#f4f8fb`).
- **Light Mode Website Logo**: `public/assets/aistudio/Weblightmode_8fcde112.png` (`512×512` transparent RGBA PNG — navy EP + gold swoosh).
- **Dark Mode Website Logo**: `public/assets/aistudio/WebDarkMode_96559ece.png` (`512×512` transparent RGBA PNG — white EP with navy outline + gold swoosh).

*(The website's Light/Dark logos remain completely separate from the PWA App Icon.)*

## Website Logo Mapping (`src/components/BrandLogo.tsx`)
- Light website theme (`resolvedTheme === 'light'`) → `/assets/aistudio/Weblightmode_8fcde112.png?v=ep20261226`
- Dark website theme (`resolvedTheme === 'dark'`) → `/assets/aistudio/WebDarkMode_96559ece.png?v=ep20261226`
- Fixed dark navy surfaces (`surface="dark"`, e.g. Footer & Admin top banner) → `/assets/aistudio/WebDarkMode_96559ece.png?v=ep20261226`

## Root Browser & iOS Icon Files (Single App Icon)
- `public/favicon.ico` — Multi-resolution ICO (`16×16`, `32×32`, `48×48`)
- `public/favicon.png` — `32×32` PNG
- `public/apple-touch-icon.png` — `180×180` PNG

## Generated PWA & Favicon Icons (`public/icons/`)
- `favicon-16x16.png` — `16×16` PNG
- `favicon-32x32.png` — `32×32` PNG (manifest)
- `favicon-48x48.png` — `48×48` PNG (manifest)
- `apple-touch-icon.png` — `180×180` PNG
- `icon-192x192.png` — `192×192` PNG (manifest + favicon + Web Push notification icon)
- `icon-512x512.png` — `512×512` PNG (manifest)
- `icon-maskable-512x512.png` — `512×512` PNG (original artwork resized proportionally to `380×380` centered on seamless `#f2f6f9` canvas; measured max radius `166.1 px ≤ 204.8 px` safe circle)

Legacy `favicon-dark-*.png` and `icon-dark-*.png` files are no longer referenced anywhere and have been overwritten with the single official app icon so stale browser caches cannot show an older logo.

## Cache Control & Versioning
- `public/_headers` and `worker/frontendProxy.ts` force `no-store, no-cache, must-revalidate` on HTML navigations, `/version.json`, `/service-worker.js`, `/__/auth/*`, and `/__/firebase/init.json`.
- Every Vite production build emits `dist/version.json` and stamps `dist/service-worker.js` with a unique `buildId` so installed PWAs detect updates reliably without mixing old HTML with new bundles.
- All branding/icon/manifest/push/splash references use `?v=ep20261226` (`BRAND_ASSET_VERSION` in `src/constants/branding.ts`).
