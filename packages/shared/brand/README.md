# Soak artwork

Swell uses the fingerprint as the o in Soak. Use the compact wordmark
for app headers at 100 px and the extension at 91 px. Use the full
signature on the illustrated launch surface. The simplified toolbar
symbol stays legible at 16 px. Use the square version where the launcher
applies a mask and the rounded icon on unmasked surfaces.

The two theme folders contain the approved vector masters. The loop
starts dry, rises through the fingerprint and returns in 2.56 seconds.
Each SVG contains its own reduced-motion fallback. The shared UI also
selects the static mark for the local motion preference. Keep loading
labels accessible and use a real progress indicator for measured work.

Run `node scripts/brand-assets.mjs` from the repository root to rebuild
icons and launch images. Keep generated assets in the same change.
Use `node --test scripts/brand-assets.test.mjs` to check the bundles.
The OS chooses the startup and launcher appearance before the app can
load its preferences. Platforms with a single install icon use the light
tile, which includes its own background.
