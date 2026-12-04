/** Open Marketing's mark: a rising "M" that ends in an arrow. Single source for the sidebar mark and the favicon;
 * the desktop app icon (apps/desktop/build/icon.*) is rendered from the same geometry. */
const line = '262,762 412,452 527,622 706,370 707,369';
const arrow = 'M782,263 L780,446 L610,325 Z';

/** The mark alone, drawn in currentColor so every theme's accent ink applies. */
export function BrandMark() {
  return (
    <svg viewBox="200 200 640 640" width="18" height="18" aria-hidden="true" focusable="false">
      <polyline points={line} fill="none" stroke="currentColor" strokeWidth="98" strokeLinecap="round" strokeLinejoin="round" />
      <path d={arrow} fill="currentColor" stroke="currentColor" strokeWidth="26" strokeLinejoin="round" />
    </svg>
  );
}

/** Browser-tab icon: the app tile with a white mark. */
export const faviconSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="100 100 824 824"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">'
  + '<stop offset="0" stop-color="#3fbf7f"/><stop offset="1" stop-color="#1e8a57"/></linearGradient></defs>'
  + '<rect x="100" y="100" width="824" height="824" rx="185" fill="url(#g)"/>'
  + `<polyline points="${line}" fill="none" stroke="#fff" stroke-width="98" stroke-linecap="round" stroke-linejoin="round"/>`
  + `<path d="${arrow}" fill="#fff" stroke="#fff" stroke-width="26" stroke-linejoin="round"/></svg>`;
