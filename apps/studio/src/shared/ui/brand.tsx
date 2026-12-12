/** Open Marketing's mark (owner, 2026-12-11): a rising "M" whose middle stroke climbs into an arrow, with a short separate last leg.
 * Single source for the sidebar mark and the favicon; the desktop app icon (apps/desktop/build/icon.*) uses the same geometry. */
const line = '250,677 378,510 492,664 704,433';
const leg = '664,607 725,681';
const arrow = 'M783,343 L750,474 L657,392 Z';

/** The mark alone, drawn in currentColor so every theme's accent ink applies. */
export function BrandMark() {
  return (
    <svg viewBox="200 200 624 624" width="18" height="18" aria-hidden="true" focusable="false">
      <polyline points={line} fill="none" stroke="currentColor" strokeWidth="64" strokeLinecap="round" strokeLinejoin="round" />
      <polyline points={leg} fill="none" stroke="currentColor" strokeWidth="64" strokeLinecap="round" strokeLinejoin="round" />
      <path d={arrow} fill="currentColor" stroke="currentColor" strokeWidth="26" strokeLinejoin="round" />
    </svg>
  );
}

/** Browser-tab icon: the app tile with a white mark. */
export const faviconSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="100 100 824 824"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">'
  + '<stop offset="0" stop-color="#3fbf7f"/><stop offset="1" stop-color="#1e8a57"/></linearGradient></defs>'
  + '<rect x="100" y="100" width="824" height="824" rx="185" fill="url(#g)"/>'
  + `<polyline points="${line}" fill="none" stroke="#fff" stroke-width="64" stroke-linecap="round" stroke-linejoin="round"/>`
  + `<polyline points="${leg}" fill="none" stroke="#fff" stroke-width="64" stroke-linecap="round" stroke-linejoin="round"/>`
  + `<path d="${arrow}" fill="#fff" stroke="#fff" stroke-width="26" stroke-linejoin="round"/></svg>`;
