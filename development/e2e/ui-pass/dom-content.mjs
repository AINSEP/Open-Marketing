// Page-side content rules of measureDom: contrast, names, wording, dark mode and page shape. See dom-base.mjs.
import { add, cs, desc, group, norm, ownText, visible } from './dom-base.mjs';

/** @typedef {import('./dom-base.mjs').Measure} Measure */

// 6. contrast + names
export function rgba({ m, c }) {
  m.paint.clearRect(0, 0, 1, 1);
  m.paint.fillStyle = '#000';
  m.paint.fillStyle = c;
  m.paint.fillRect(0, 0, 1, 1);
  const d = m.paint.getImageData(0, 0, 1, 1).data;
  return [d[0], d[1], d[2], d[3] / 255];
}

export function over({ f, b }) {
  return [0, 1, 2].map(i => f[i] * f[3] + b[i] * (1 - f[3])).concat(1);
}

/** null when a background image makes the colour behind the text unknowable. */
export function bgOf({ m, e }) {
  const stack = [];
  for (let node = e; node; node = node.parentElement) {
    const s = cs({ m, e: node });
    if (s.backgroundImage !== 'none') return null;
    const c = rgba({ m, c: s.backgroundColor });
    if (c[3] > 0) stack.push(c);
    if (c[3] === 1) break;
  }
  let below = [255, 255, 255, 1];
  for (const c of stack.reverse()) below = over({ f: c, b: below });
  return below;
}

export function linear({ value }) {
  const v = value / 255;
  return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
}

export function lum({ c }) {
  return .2126 * linear({ value: c[0] }) + .7152 * linear({ value: c[1] }) + .0722 * linear({ value: c[2] });
}

export function largeText({ s }) {
  return parseFloat(s.fontSize) >= 24 || parseFloat(s.fontSize) >= 18.66 && +s.fontWeight >= 700;
}

export function contrastCheck({ m, e }) {
  const bg = bgOf({ m, e });
  if (!bg) {
    m.out.contrastSkipped = (m.out.contrastSkipped || 0) + 1;
    return;
  }
  const s = cs({ m, e }), a = lum({ c: over({ f: rgba({ m, c: s.color }), b: bg }) }), b = lum({ c: bg });
  const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  if (ratio < (largeText({ s }) ? 3 : 4.5))
    add({ m, key: 'contrast', value: desc({ e }) + ' ' + ratio.toFixed(2) + ' ' + s.color + ' on rgb(' +
      bg.slice(0, 3).map(Math.round) + ') ' + s.fontSize });
}

/** @param {{ m: Measure }} required */
export function contrastRule({ m }) {
  for (const e of m.all) if (ownText({ e }) && !e.closest(':disabled,[aria-disabled=true]')) contrastCheck({ m, e });
}

export function submitValue({ c }) {
  return c.tagName === 'INPUT' && /submit|button/.test(c.type) && c.value;
}

export function named({ c }) {
  return c.getAttribute('aria-label') || c.getAttribute('aria-labelledby') || c.title || c.innerText?.trim() || c.labels?.length ||
    c.querySelector('img[alt]:not([alt=""]),svg title,[aria-label]') || submitValue({ c });
}

/** @param {{ m: Measure }} required */
export function nameRule({ m }) {
  for (const c of m.controls) if (!named({ c }))
    add({ m, key: 'noName', value: desc({ e: c }) + (c.placeholder ? ' placeholder-only' : '') + ' ' + c.outerHTML.slice(0, 90) });
}

// 7. icon-only controls squeezed out of square or too small to hit
export function iconOnly({ c }) {
  return c.matches('button,a[href],summary') && !c.innerText?.trim() && c.querySelector('svg,i,img');
}

/** @param {{ m: Measure }} required */
export function iconRule({ m }) {
  for (const c of m.controls) if (iconOnly({ c })) {
    const r = c.getBoundingClientRect();
    if (r.width < 28 || r.height < 28 || r.height - r.width > 4)
      add({ m, key: 'squeezedIcon', value: desc({ e: c }) + ` ${Math.round(r.width)}x${Math.round(r.height)}` });
  }
}

// 8. a heading or sentence said again by the area right below it
export function apart({ a, b }) {
  if (a.contains(b) || b.contains(a)) return false;
  if (a.closest('li,tr,[role=row]') || b.closest('li,tr,[role=row]')) return false;
  const gap = b.getBoundingClientRect().top - a.getBoundingClientRect().bottom;
  return !(gap < -4 || gap > 320);
}

export function saidAgain({ x, y }) {
  return x === y || (Math.min(x.length, y.length) >= 24 && (x.includes(y) || y.includes(x)));
}

export function repeatPair({ m, a, b }) {
  if (apart({ a, b }) && saidAgain({ x: norm({ e: a }), y: norm({ e: b }) }))
    add({ m, key: 'repeated', value: desc({ e: a }) + ' / ' + desc({ e: b }) });
}

/** @param {{ m: Measure }} required */
export function repeatRule({ m }) {
  const said = m.all.filter(e => e.matches('h1,h2,h3,h4,p,legend,[role=heading]') && norm({ e }).length >= 3);
  for (let i = 0; i < said.length; i++)
    for (let j = i + 1; j < said.length; j++) repeatPair({ m, a: said[i], b: said[j] });
}

// 9. plain browser-looking fields or buttons beside styled ones in the same block
export function plain({ m, c }) {
  const s = cs({ m, e: c });
  if (/inset|outset/.test(s.borderStyle) || (s.borderRadius === '0px' && s.borderTopWidth !== '0px')) return true;
  return c.tagName === 'SELECT' && s.appearance !== 'none' && s.paddingLeft === '0px';
}

/** @param {{ m: Measure, block: HTMLElement, items: HTMLElement[] }} required */
export function mixedBlock({ m, block, items }) {
  const bare = items.filter(c => plain({ m, c }));
  if (bare.length && bare.length < items.length)
    add({ m, key: 'mixedNative', value: desc({ e: block }).slice(0, 50) + ' :: ' + bare.slice(0, 3).map(e => desc({ e })).join(' | ') });
}

/** @param {{ m: Measure }} required */
export function mixedRule({ m }) {
  const blocks = new Map();
  for (const c of m.controls)
    if (c.matches('button,select,textarea,input:not([type=checkbox]):not([type=radio]):not([type=range])'))
      group({ map: blocks, key: c.closest('form,fieldset,[role=toolbar],dialog,section,article') || m.root, item: c });
  for (const [block, items] of blocks) mixedBlock({ m, block, items });
}

// 10. error text on screen (wrong unless the state being photographed is an error state)
/** @param {{ m: Measure }} required */
export function errorRule({ m }) {
  for (const e of m.all) if (e.matches('[role=alert],.error-notice') && e.innerText?.trim())
    add({ m, key: 'errorShown', value: desc({ e }) });
}

// 11. tabs that only link elsewhere (tabs or buttons that do nothing need the driver: click, then compare the DOM)
/** @param {{ m: Measure }} required */
export function linkTabRule({ m }) {
  for (const e of m.all) if (e.matches('a[href][role=tab],[role=tablist] a[href]') && !e.getAttribute('aria-selected'))
    add({ m, key: 'linkTab', value: desc({ e }) + ' -> ' + e.getAttribute('href') });
}

// 12. the same title in header, tab and body
/** @param {{ m: Measure, title: string, els: HTMLElement[] }} required */
export function titleCheck({ m, title, els }) {
  if (els.filter(e => !els.some(o => o !== e && o.contains(e))).length > 1)
    add({ m, key: 'sameTitle', value: title + ' x' + els.length + ' :: ' + els.map(e => e.tagName.toLowerCase()).join(',') });
}

/** @param {{ m: Measure }} required */
export function sameTitleRule({ m }) {
  const titles = new Map();
  for (const e of m.all)
    if (e.matches('h1,h2,h3,[role=heading],[role=tab][aria-selected=true],[aria-current=page]:not(nav *)') && norm({ e }))
      group({ map: titles, key: norm({ e }), item: e });
  for (const [title, els] of titles) titleCheck({ m, title, els });
}

// 13. fields asking for an ID, a tool name or raw JSON
/** @param {{ c: HTMLInputElement }} required */
export function asked({ c }) {
  return [c.getAttribute('aria-label'), c.placeholder, c.name, ...[...(c.labels || [])].map(l => l.innerText)].filter(Boolean).join(' ');
}

export function technicalAsk({ c, ask }) {
  return /\b(id|uuid|json|slug)\b|tool[ _]name/i.test(ask) || /^\s*[{[]\s*["{]/.test(c.value || c.placeholder || '');
}

/** @param {{ m: Measure }} required */
export function technicalFieldRule({ m }) {
  for (const c of m.controls) if (c.matches('input,textarea,select,[role=combobox]')) {
    const ask = asked({ c });
    if (technicalAsk({ c, ask })) add({ m, key: 'technicalField', value: desc({ e: c }) + ' asks "' + ask.slice(0, 60) + '"' });
  }
}

// 14. IDs, error codes and programming leftovers in visible text
/** @param {{ m: Measure }} required */
export function technicalTextRule({ m }) {
  const technical = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{13,}\b|\b[a-z]{2,8}_[0-9a-z]*\d[0-9a-z]{7,}\b|\bERR_\w+|\bE[A-Z]{4,}\b|\b[A-Z]{2,}(?:_[A-Z0-9]+)+\b|\[object \w+\]|\bundefined\b|\bNaN\b|\bsha256:|\b[0-9a-f]{32,}\b|\b(?:error|status|HTTP)\s*:?\s*[45]\d\d\b/;
  for (const e of m.all) if (ownText({ e })) {
    const hit = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').match(technical);
    if (hit) add({ m, key: 'technicalText', value: desc({ e }) + ' :: ' + hit[0].slice(0, 40) });
  }
}

// 15. dark mode: light slabs, unthemed frames; in any mode: literal greys that no theme can change
export function lightColour({ m, colour }) {
  const c = rgba({ m, c: colour });
  return c[3] > .5 && lum({ c }) > .6;
}

export function lightSlab({ m, e }) {
  const colour = cs({ m, e }).backgroundColor, r = e.getBoundingClientRect();
  return lightColour({ m, colour }) && r.width * r.height > 4000 && !e.matches('img,canvas,video');
}

/** @param {{ m: Measure }} required */
export function slabRule({ m }) {
  for (const e of m.all) if (lightSlab({ m, e }))
    add({ m, key: 'lightInDark', value: desc({ e }) + ' ' + cs({ m, e }).backgroundColor });
}

export function frameBody({ frame }) {
  try { return frame.contentDocument?.body; } catch { /* Cross-origin frames are inaccessible to the page inspector. */ return null; }
}

export function frameCheck({ m, frame }) {
  const body = frameBody({ frame });
  // count as "not seen" unless the photo shows it
  if (!body) add({ m, key: 'frameNotRead', value: desc({ e: frame }) + ' ' + (frame.title || '') });
  else if (darkScheme() && lightColour({ m, colour: frame.contentWindow.getComputedStyle(body).backgroundColor }))
    add({ m, key: 'lightInDark', value: 'iframe ' + (frame.title || desc({ e: frame })) });
}

export function darkScheme() {
  return document.documentElement.getAttribute('data-color-scheme') === 'dark';
}

/** @param {{ m: Measure }} required */
export function frameRule({ m }) {
  for (const frame of m.root.querySelectorAll('iframe')) if (visible({ m, e: frame })) frameCheck({ m, frame });
}

export function midGrey({ c }) {
  const rgb = c.slice(0, 3);
  return c[3] > 0 && Math.max(...rgb) - Math.min(...rgb) <= 12 && c[0] > 24 && c[0] < 235;
}

export function literalGrey({ m, v }) {
  if (!v || v.includes('var(') || !/^(#|rgb)/.test(v)) return false;
  return midGrey({ c: rgba({ m, c: v }) });
}

export function greyProperty({ m, style }) {
  return ['color', 'background-color', 'border-color', 'border-top-color', 'border-bottom-color']
    .find(p => literalGrey({ m, v: style.getPropertyValue(p).trim() }));
}

/** @param {{ m: Measure, r: CSSStyleRule }} required */
export function greyRule({ m, r }) {
  if (!r.selectorText || !r.style) return;
  const bad = greyProperty({ m, style: r.style });
  if (!bad) return;
  try {
    if (m.all.some(e => e.matches(r.selectorText)))
      add({ m, key: 'fixedGrey', value: r.selectorText.slice(0, 60) + ' { ' + bad + ': ' + r.style.getPropertyValue(bad) + ' }' });
  } catch { /* A selector rejected by matches() does not prevent inspecting other CSS rules. */ }
}

export function greyRules({ m, rules }) {
  for (const r of rules) {
    if (r.cssRules) greyRules({ m, rules: r.cssRules });
    greyRule({ m, r });
  }
}

export function greySheet({ m, sheet }) {
  try { greyRules({ m, rules: sheet.cssRules }); } catch { /* Cross-origin CSSOM is unreadable. Continue with the other style sheets. */ }
}

/** @param {{ m: Measure }} required */
export function themeRule({ m }) {
  if (darkScheme()) slabRule({ m });
  frameRule({ m });
  for (const sheet of document.styleSheets) greySheet({ m, sheet });
}

// 16. page padding (compared across pages by the merge step) and empty strips at middle widths
export function titlePad({ main, mp }) {
  const mr = main.getBoundingClientRect(), h1 = main.querySelector('h1');
  if (!h1) return { main: mp.padding, titleLeft: null, titleTop: null };
  const r = h1.getBoundingClientRect();
  return { main: mp.padding, titleLeft: Math.round(r.left - mr.left), titleTop: Math.round(r.top - mr.top) };
}

export function middleWidth({ m }) {
  return !m.modals.length && m.vw >= 700 && m.vw <= 1100;
}

/** @param {{ m: Measure, main: HTMLElement }} required */
export function emptyStrip({ m, main }) {
  const mr = main.getBoundingClientRect();
  const leaves = m.all.filter(e => main.contains(e) && (ownText({ e }) || e.matches(m.controlSel + ',img,canvas,table')));
  const used = leaves.reduce((most, e) => Math.max(most, e.getBoundingClientRect().right), mr.left);
  if (middleWidth({ m }) && leaves.length && mr.right - used > mr.width * .25)
    add({ m, key: 'emptyStrip', value: Math.round(mr.right - used) + 'px unused on the right of ' + Math.round(mr.width) });
}

/** @param {{ m: Measure }} required */
export function pageShape({ m }) {
  const main = document.querySelector('main') || m.root;
  const pad = titlePad({ main, mp: cs({ m, e: main }) });
  emptyStrip({ m, main });
  return pad;
}

// 17. a modal keeps its heading and buttons on screen while only the body scrolls
export function modalPart({ m, e, r }) {
  const b = e.getBoundingClientRect();
  if (b.top < Math.max(0, r.top) - 1 || b.bottom > Math.min(window.innerHeight, r.bottom) + 1)
    add({ m, key: 'modalPartHidden', value: desc({ e }) });
}

export function modalParts({ m, r }) {
  const head = m.root.querySelector('h1,h2,h3,[role=heading]');
  const buttons = [...m.root.querySelectorAll('button')].filter(e => visible({ m, e }));
  for (const e of [head, buttons.at(-1)].filter(Boolean)) modalPart({ m, e, r });
}

/** @param {{ m: Measure }} required */
export function modalRule({ m }) {
  if (!m.modals.length) return;
  const root = m.root, vh = window.innerHeight, r = root.getBoundingClientRect();
  if (r.top < -1 || r.bottom > vh + 1)
    add({ m, key: 'modalOffScreen', value: desc({ e: root }) + ` ${Math.round(r.top)}..${Math.round(r.bottom)} of ${vh}` });
  if (/(auto|scroll)/.test(cs({ m, e: root }).overflowY) && root.scrollHeight > root.clientHeight + 2)
    add({ m, key: 'modalScrollsWhole', value: desc({ e: root }) + ' heading or buttons will scroll away' });
  modalParts({ m, r });
}

export function chatShown({ m }) {
  const chat = document.querySelector('#om-chat');
  return !!chat && visible({ m, e: chat });
}

/** @param {{ m: Measure, pad: object }} required */
export function pageMeta({ m, pad }) {
  const html = document.documentElement;
  return { pad, url: location.pathname + location.search + location.hash, vw: m.vw, controls: m.controls.length,
    modal: m.modals.length, h1: [...document.querySelectorAll('h1')].map(h => h.innerText).join('|'),
    theme: html.getAttribute('data-admin-theme'), scheme: html.getAttribute('data-color-scheme'), dock: chatShown({ m }) };
}
