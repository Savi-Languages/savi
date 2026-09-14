// QA is compiled out of ordinary builds; no runtime switch bypasses auth.
if (import.meta.env.VITE_SAVI_MOBILE_QA === '1') {
  await import('./qa');
} else {
  await import('./app');
}
export {};
