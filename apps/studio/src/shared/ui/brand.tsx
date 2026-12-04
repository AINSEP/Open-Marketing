/** Open Marketing's mark (R5-B, approved 2026-12-04): a rising "M" that ends in an arrow, with an AI sparkle.
 * Single source for the sidebar mark and the favicon; the desktop app icon (apps/desktop/build/icon.*) uses the same geometry. */
const shift = 'translate(-15,24.2)';
const line = '262,762 412,452 527,622 714,297';
const leg = '642,422 792,762';
const arrow = 'M782,263 L780,446 L610,325 Z';
const arrowTransform = 'translate(713.7,297.3) rotate(-5.49) translate(-706,-370)';
const sparkle = 'M624,684 Q634.2,724.8 675,735 Q634.2,745.2 624,786 Q613.8,745.2 573,735 Q613.8,724.8 624,684 Z';

/** The mark alone, drawn in currentColor so every theme's accent ink applies. */
export function BrandMark() {
  return (
    <svg viewBox="200 200 640 640" width="18" height="18" aria-hidden="true" focusable="false">
      <g transform={shift}>
        <polyline points={line} fill="none" stroke="currentColor" strokeWidth="98" strokeLinecap="round" strokeLinejoin="round" />
        <polyline points={leg} fill="none" stroke="currentColor" strokeWidth="98" strokeLinecap="round" strokeLinejoin="round" />
        <path transform={arrowTransform} d={arrow} fill="currentColor" stroke="currentColor" strokeWidth="26" strokeLinejoin="round" />
        <path d={sparkle} fill="currentColor" stroke="currentColor" strokeWidth="8" strokeLinejoin="round" />
      </g>
    </svg>
  );
}

/** Browser-tab icon: the app tile with a white mark. */
export const faviconSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="100 100 824 824"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">'
  + '<stop offset="0" stop-color="#3fbf7f"/><stop offset="1" stop-color="#1e8a57"/></linearGradient></defs>'
  + '<rect x="100" y="100" width="824" height="824" rx="185" fill="url(#g)"/>'
  + `<g transform="${shift}">`
  + `<polyline points="${line}" fill="none" stroke="#fff" stroke-width="98" stroke-linecap="round" stroke-linejoin="round"/>`
  + `<polyline points="${leg}" fill="none" stroke="#fff" stroke-width="98" stroke-linecap="round" stroke-linejoin="round"/>`
  + `<path transform="${arrowTransform}" d="${arrow}" fill="#fff" stroke="#fff" stroke-width="26" stroke-linejoin="round"/>`
  + `<path d="${sparkle}" fill="#fff" stroke="#fff" stroke-width="8" stroke-linejoin="round"/></g></svg>`;
