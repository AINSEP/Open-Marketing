// Page-side helpers of measureDom. measure.mjs sends the source of every function exported by the dom-*
// files to the page, so each may use only the other page functions and the browser, never a module value.

/**
 * @typedef {{ out: Record<string, any>, styles: Map<Element, CSSStyleDeclaration>, vw: number, controlSel: string,
 *   paint: CanvasRenderingContext2D, root: HTMLElement, modals: HTMLElement[], all: HTMLElement[], controls: HTMLElement[] }} Measure
 */

export function createMeasure() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const m = { out: {}, styles: new Map(), vw: document.documentElement.clientWidth,
    paint: canvas.getContext('2d', { willReadFrequently: true }),
    controlSel: 'button,a[href],input:not([type=hidden]),select,textarea,[role=button],[role=combobox],[role=switch],[role=tab],summary' };
  // With an open modal or the media lightbox, measure only that surface.
  const modals = [...document.querySelectorAll('dialog[open],[aria-modal="true"],[data-jini-part="media.lightbox"]')]
    .filter(e => e.matches(':modal,[aria-modal="true"],[data-jini-part="media.lightbox"]')).filter(e => visible({ m, e }));
  const root = modals.at(-1) || document.body;
  const all = [...root.querySelectorAll('*')].filter(e => !e.closest('svg') && !e.closest('iframe') && visible({ m, e }));
  const controls = all.filter(e => e.matches(m.controlSel) && !(e.tagName === 'A' && cs({ m, e }).display === 'inline'));
  return Object.assign(m, { modals, root, all, controls });
}

/** Up to 12 hits per rule; n_<rule> holds the full count. */
export function add({ m, key, value }) {
  const list = (m.out[key] ||= []);
  if (list.length < 12) list.push(value);
  m.out['n_' + key] = (m.out['n_' + key] || 0) + 1;
}

export function cs({ m, e }) {
  return m.styles.get(e) || (m.styles.set(e, getComputedStyle(e)), m.styles.get(e));
}

export function hiddenBox({ s }) {
  return s.clip === 'rect(0px, 0px, 0px, 0px)' || s.clipPath === 'inset(50%)' || (s.position === 'absolute' && parseFloat(s.width) <= 1);
}

export function hiddenNode({ s, node, self }) {
  if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return true;
  if (node.getAttribute('aria-hidden') === 'true' && node !== self) return true;
  return node.hasAttribute('inert') || hiddenBox({ s });
}

export function visible({ m, e }) {
  const r = e.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  for (let node = e; node && node !== document.documentElement; node = node.parentElement) {
    if (hiddenNode({ s: cs({ m, e: node }), node, self: e })) return false;
  }
  return !(r.right <= 0 || r.left >= m.vw + 2000);
}

/** @param {{ e: HTMLInputElement }} required */
export function label({ e }) {
  const text = e.getAttribute('aria-label') || e.innerText || e.value || e.placeholder || '';
  return text.replace(/\s+/g, ' ').trim().slice(0, 30);
}

/** @param {{ e: HTMLElement }} required */
export function desc({ e }) {
  const cls = typeof e.className === 'string' ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.') : '';
  const agent = e.dataset.agentElement;
  const t = label({ e });
  return e.tagName.toLowerCase() + (cls ? '.' + cls : '') + (agent ? '#' + agent : '') + (t ? ` "${t}"` : '');
}

/** @param {{ e: Element }} required */
export function ownText({ e }) {
  return [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
}

export function tipped({ e }) {
  return !!e.closest('[title],[data-tooltip]');
}

export function group({ map, key, item }) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(item);
}

export function family({ m, e }) {
  return cs({ m, e }).fontFamily.split(',')[0];
}

export function norm({ e }) {
  return (e.innerText || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
}

/** Distances between two boxes; both negative means they overlap. */
export function gaps({ r, s }) {
  return { dx: Math.max(s.left - r.right, r.left - s.right), dy: Math.max(s.top - r.bottom, r.top - s.bottom) };
}
