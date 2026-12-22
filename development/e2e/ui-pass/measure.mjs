// Runs in the browser: page.evaluate(measureDom). Reports, per rule, up to CAP hits (n_<rule> holds the full count).
// Rules read rendered DOM and computed style only, never screenshot pixels. Hits are leads for a reviewer, not verdicts.
export function measureDom() {
  const CAP = 12, out = {}, add = (k, v) => { (out[k] ||= []).length < CAP && out[k].push(v); out['n_' + k] = (out['n_' + k] || 0) + 1; };
  const vw = document.documentElement.clientWidth;
  const csCache = new Map(), cs = e => csCache.get(e) || (csCache.set(e, getComputedStyle(e)), csCache.get(e));
  const visible = e => {
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    for (let n = e; n && n !== document.documentElement; n = n.parentElement) {
      const s = cs(n);
      if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0 || n.getAttribute('aria-hidden') === 'true' && n !== e || n.hasAttribute('inert')) return false;
      if (s.clip === 'rect(0px, 0px, 0px, 0px)' || s.clipPath === 'inset(50%)' || (s.position === 'absolute' && parseFloat(s.width) <= 1)) return false;
    }
    return !(r.right <= 0 || r.left >= vw + 2000);
  };
  const desc = e => {
    const cls = typeof e.className === 'string' ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.') : '';
    const t = (e.getAttribute('aria-label') || e.innerText || e.value || e.placeholder || '').replace(/\s+/g, ' ').trim().slice(0, 30);
    return e.tagName.toLowerCase() + (cls ? '.' + cls : '') + (e.dataset.agentElement ? '#' + e.dataset.agentElement : '') + (t ? ` "${t}"` : '');
  };
  // With an open modal or the media lightbox, measure only that surface.
  const modals = [...document.querySelectorAll('dialog[open],[aria-modal="true"],[data-jini-part="media.lightbox"]')]
    .filter(e => e.matches(':modal,[aria-modal="true"],[data-jini-part="media.lightbox"]')).filter(visible);
  const root = modals.at(-1) || document.body;
  const all = [...root.querySelectorAll('*')].filter(e => !e.closest('svg') && !e.closest('iframe') && visible(e));
  const ownText = e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());

  // 1. font mismatch among siblings / in a row
  const groups = new Map();
  for (const e of all) if (ownText(e) && !/^(H[1-6]|CODE|PRE|KBD|SMALL|SUP|SUB)$/.test(e.tagName)) {
    const key = e.parentElement;
    (groups.get(key) || (groups.set(key, []), groups.get(key))).push(e);
  }
  const rows = all.filter(e => { const s = cs(e); return (s.display.includes('flex') && s.flexDirection.startsWith('row')) || e.tagName === 'TR'; });
  const sig = e => cs(e).fontFamily.split(',')[0].replace(/"/g, '') + ' ' + cs(e).fontSize;
  for (const [p, els] of groups) {
    const fam = new Set(els.map(e => cs(e).fontFamily));
    const same = els.filter(e => e.tagName === els[0].tagName && e.className === els[0].className);
    if (fam.size > 1 || new Set(same.map(sig)).size > 1) add('font', desc(p) + ' :: ' + els.slice(0, 4).map(e => desc(e) + '=' + sig(e)).join(' | '));
  }
  const controlSel = 'button,a[href],input:not([type=hidden]),select,textarea,[role=button],[role=combobox],[role=switch],[role=tab],summary';
  const controls = all.filter(e => e.matches(controlSel) && !(e.tagName === 'A' && cs(e).display === 'inline'));
  const tipped = e => !!e.closest('[title],[data-tooltip]');
  const rowFam = new Map();
  for (const c of controls) rowFam.set(cs(c).fontFamily.split(',')[0], (rowFam.get(cs(c).fontFamily.split(',')[0]) || 0) + 1);
  if (rowFam.size > 1) {
    const main = [...rowFam].sort((a, b) => b[1] - a[1])[0][0];
    for (const c of controls) if (ownText(c) || c.tagName === 'INPUT' || c.tagName === 'SELECT') if (cs(c).fontFamily.split(',')[0] !== main) add('controlFont', desc(c) + ' = ' + cs(c).fontFamily.slice(0, 40));
  }
  for (const e of all) if (ownText(e) && /^(Times|serif|-webkit-standard)/i.test(cs(e).fontFamily)) add('serif', desc(e));

  // 2. spacing / overlap between controls; also control touching adjacent text
  const rects = controls.map(c => [c, c.getBoundingClientRect()]);
  const segmented = (a, b) => a.parentElement === b.parentElement && /tablist|radiogroup|group|menu|listbox/.test(a.parentElement.getAttribute('role') || '') ;
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const [a, r] = rects[i], [b, s] = rects[j];
    if (a.contains(b) || b.contains(a) || segmented(a, b)) continue;
    if (a.closest('nav,[role=menu],[role=listbox]') && b.closest('nav,[role=menu],[role=listbox]')) continue;
    const dx = Math.max(s.left - r.right, r.left - s.right), dy = Math.max(s.top - r.bottom, r.top - s.bottom);
    if (dx < 0 && dy < 0) add('overlap', desc(a) + ' X ' + desc(b) + ` ${Math.round(-dx)}x${Math.round(-dy)}px`);
    else if ((dy < 0 && dx < 8) || (dx < 0 && dy < 8)) add('tight', desc(a) + ' ~ ' + desc(b) + ` gap ${Math.round(Math.max(dx, dy))}`);
  }
  for (const c of controls) if (c.matches('button,select,input,textarea,[role=combobox],[role=switch]')) {
    const r = c.getBoundingClientRect();
    for (const sib of [c.previousElementSibling, c.nextElementSibling]) {
      if (!sib || sib.matches(controlSel) || !visible(sib) || !sib.innerText?.trim()) continue;
      const s = sib.getBoundingClientRect();
      const dx = Math.max(s.left - r.right, r.left - s.right), dy = Math.max(s.top - r.bottom, r.top - s.bottom);
      const d = dy < 0 ? dx : dx < 0 ? dy : 99;
      if (d < 4) add('touchesText', desc(c) + ' ~ ' + desc(sib) + ` gap ${Math.round(d)}`);
    }
  }

  // 3. browser-default controls + classes with no CSS rule
  for (const e of all) {
    const s = cs(e), t = e.tagName;
    if ((t === 'BUTTON' && s.borderStyle === 'outset') || (t === 'INPUT' && s.borderStyle === 'inset') ||
        (t === 'SELECT' && s.appearance !== 'none' && (s.borderRadius === '0px' || s.backgroundColor === 'rgb(255, 255, 255)' && parseFloat(s.height) < 24)) ||
        (t === 'INPUT' && /checkbox|radio|range|file|color|date|number/.test(e.type) && s.appearance !== 'none' && !(s.accentColor && s.accentColor !== 'auto')) ||
        (t === 'BUTTON' && s.backgroundColor === 'rgb(239, 239, 239)') ||
        (t === 'A' && s.color === 'rgb(0, 0, 238)'))
      add('native', desc(e) + (e.type ? ' type=' + e.type : ''));
  }
  const known = new Set();
  const walk = rules => { for (const r of rules) { if (r.selectorText) for (const m of r.selectorText.matchAll(/\.((?:\\.|[\w-])+)/g)) known.add(m[1].replace(/\\/g, '')); if (r.cssRules) walk(r.cssRules); } };
  for (const sh of document.styleSheets) { try { walk(sh.cssRules); } catch {} }
  const unk = new Map();
  for (const e of all) for (const c of e.classList) if (!known.has(c) && !/^(ri-|cm-|ͼ|is-|has-|univer|ProseMirror)/.test(c)) unk.set(c, (unk.get(c) || desc(e)));
  if (unk.size) out.noRule = [...unk].slice(0, 30).map(([c, d]) => c + ' <' + d.split(/[ .]/)[0] + '>');

  // 4. clipped / overflow / sideways scroll
  if (document.documentElement.scrollWidth > vw + 1) out.pageScrollX = document.documentElement.scrollWidth - vw;
  // Studio's document never scrolls (the page and dock scroll on their own), so test every scroll box too.
  const intended = '.measure-table-scroll,.table-scroll,pre,code,[role=tablist],.univer-sheet-container';
  for (const e of all) if (/(auto|scroll)/.test(cs(e).overflowX) && e.scrollWidth > e.clientWidth + 1 && !e.matches(intended))
    add('innerScrollX', desc(e) + ` ${e.scrollWidth}>${e.clientWidth}`);
  const scrolls = e => !!e.closest(intended);
  for (const e of all) {
    const s = cs(e), r = e.getBoundingClientRect();
    if (ownText(e) && e.scrollWidth > e.clientWidth + 1 && s.overflowX !== 'visible' && !/(auto|scroll)/.test(s.overflowX))
      add('clipped', desc(e) + ` ${e.scrollWidth}>${e.clientWidth}` + (s.textOverflow === 'ellipsis' ? ' (ellipsis' + (tipped(e) ? ', has tooltip)' : ', no tooltip)') : ''));
    else if (ownText(e) && s.display !== 'inline' && e.scrollHeight > e.clientHeight + 3 && s.overflowY === 'hidden') add('clipped', desc(e) + ' vertically');
    if (r.right > vw + 1 && !scrolls(e) && !scrolls(e.parentElement || e)) add('offRight', desc(e) + ` +${Math.round(r.right - vw)}px`);
    const p = e.parentElement;
    if (p && p !== document.body && s.position !== 'absolute' && s.position !== 'fixed' && cs(p).overflowX === 'visible' && cs(p).display !== 'inline') {
      const q = p.getBoundingClientRect();
      if (r.right > q.right + 2 || r.left < q.left - 2) add('escapesParent', desc(e) + ' out of ' + desc(p).slice(0, 50) + ` by ${Math.round(Math.max(r.right - q.right, q.left - r.left))}px`);
    }
  }

  // 5. heights / baselines in a row
  for (const row of rows) {
    const kids = [...row.children].flatMap(k => k.matches(controlSel) ? [k] : k.children.length === 1 && k.firstElementChild.matches(controlSel) ? [k.firstElementChild] : [])
      .filter(k => visible(k) && k.matches('button,input:not([type=checkbox]):not([type=radio]),select,[role=combobox],a[href]') && cs(k).display !== 'inline');
    if (kids.length < 2) continue;
    const rr = kids.map(k => k.getBoundingClientRect());
    const sameLine = rr.filter(x => Math.abs((x.top + x.bottom) / 2 - (rr[0].top + rr[0].bottom) / 2) < 14);
    if (sameLine.length < 2) continue;
    const h = sameLine.map(x => Math.round(x.height)), c = sameLine.map(x => Math.round((x.top + x.bottom) / 2));
    if (Math.max(...h) - Math.min(...h) > 2 || Math.max(...c) - Math.min(...c) > 2) add('rowAlign', kids.slice(0, 5).map((k, i) => desc(k) + ' h' + Math.round(rr[i].height) + '@' + Math.round((rr[i].top + rr[i].bottom) / 2)).join(' | '));
  }

  // 6. contrast + names
  const cvs = document.createElement('canvas'); cvs.width = cvs.height = 1;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });
  const rgba = c => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (f, b) => [0, 1, 2].map(i => f[i] * f[3] + b[i] * (1 - f[3])).concat(1);
  const bgOf = e => { const stack = []; for (let n = e; n; n = n.parentElement) { const s = cs(n); if (s.backgroundImage !== 'none') return null; const c = rgba(s.backgroundColor); if (c[3] > 0) stack.push(c); if (c[3] === 1) break; } let b = [255, 255, 255, 1]; for (const c of stack.reverse()) b = over(c, b); return b; };
  const lum = c => { const [r, g, b] = c.slice(0, 3).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  for (const e of all) if (ownText(e) && !e.closest(':disabled,[aria-disabled=true]')) {
    const bg = bgOf(e); if (!bg) { out.contrastSkipped = (out.contrastSkipped || 0) + 1; continue; }
    const s = cs(e), fg = over(rgba(s.color), bg), a = lum(fg), b = lum(bg);
    const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05), large = parseFloat(s.fontSize) >= 24 || parseFloat(s.fontSize) >= 18.66 && +s.fontWeight >= 700;
    if (ratio < (large ? 3 : 4.5)) add('contrast', desc(e) + ' ' + ratio.toFixed(2) + ' ' + s.color + ' on rgb(' + bg.slice(0, 3).map(Math.round) + ') ' + s.fontSize);
  }
  for (const c of controls) {
    const named = c.getAttribute('aria-label') || c.getAttribute('aria-labelledby') || c.title || c.innerText?.trim() || c.labels?.length ||
      c.querySelector('img[alt]:not([alt=""]),svg title,[aria-label]') || (c.tagName === 'INPUT' && /submit|button/.test(c.type) && c.value);
    if (!named) add('noName', desc(c) + (c.placeholder ? ' placeholder-only' : '') + ' ' + c.outerHTML.slice(0, 90));
  }
  // 7. icon-only controls squeezed out of square or too small to hit
  for (const c of controls) if (c.matches('button,a[href],summary') && !c.innerText?.trim() && c.querySelector('svg,i,img')) {
    const r = c.getBoundingClientRect();
    if (r.width < 28 || r.height < 28 || r.height - r.width > 4) add('squeezedIcon', desc(c) + ` ${Math.round(r.width)}x${Math.round(r.height)}`);
  }

  // 8. a heading or sentence said again by the area right below it
  const norm = e => (e.innerText || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
  const said = all.filter(e => e.matches('h1,h2,h3,h4,p,legend,[role=heading]') && norm(e).length >= 3);
  for (let i = 0; i < said.length; i++) for (let j = i + 1; j < said.length; j++) {
    const a = said[i], b = said[j];
    if (a.contains(b) || b.contains(a) || a.closest('li,tr,[role=row]') || b.closest('li,tr,[role=row]')) continue;
    const gap = b.getBoundingClientRect().top - a.getBoundingClientRect().bottom;
    if (gap < -4 || gap > 320) continue;
    const x = norm(a), y = norm(b);
    if (x === y || (Math.min(x.length, y.length) >= 24 && (x.includes(y) || y.includes(x)))) add('repeated', desc(a) + ' / ' + desc(b));
  }

  // 9. plain browser-looking fields or buttons beside styled ones in the same block
  const blocks = new Map();
  for (const c of controls) if (c.matches('button,select,textarea,input:not([type=checkbox]):not([type=radio]):not([type=range])')) {
    const block = c.closest('form,fieldset,[role=toolbar],dialog,section,article') || root;
    (blocks.get(block) || (blocks.set(block, []), blocks.get(block))).push(c);
  }
  const plain = c => { const s = cs(c); return /inset|outset/.test(s.borderStyle) || (s.borderRadius === '0px' && s.borderTopWidth !== '0px') || (c.tagName === 'SELECT' && s.appearance !== 'none' && s.paddingLeft === '0px'); };
  for (const [block, items] of blocks) {
    const bare = items.filter(plain);
    if (bare.length && bare.length < items.length) add('mixedNative', desc(block).slice(0, 50) + ' :: ' + bare.slice(0, 3).map(desc).join(' | '));
  }

  // 10. error text on screen (wrong unless the state being photographed is an error state)
  for (const e of all) if (e.matches('[role=alert],.error-notice') && e.innerText?.trim()) add('errorShown', desc(e));

  // 11. tabs that only link elsewhere (tabs or buttons that do nothing need the driver: click, then compare the DOM)
  for (const e of all) if (e.matches('a[href][role=tab],[role=tablist] a[href]') && !e.getAttribute('aria-selected')) add('linkTab', desc(e) + ' -> ' + e.getAttribute('href'));

  // 12. the same title in header, tab and body
  const titles = new Map();
  for (const e of all) if (e.matches('h1,h2,h3,[role=heading],[role=tab][aria-selected=true],[aria-current=page]:not(nav *)')) {
    const x = norm(e); if (x) (titles.get(x) || (titles.set(x, []), titles.get(x))).push(e);
  }
  for (const [x, els] of titles) if (els.filter(e => !els.some(o => o !== e && o.contains(e))).length > 1) add('sameTitle', x + ' x' + els.length + ' :: ' + els.map(e => e.tagName.toLowerCase()).join(','));

  // 13. fields asking for an ID, a tool name or raw JSON
  for (const c of controls) if (c.matches('input,textarea,select,[role=combobox]')) {
    const ask = [c.getAttribute('aria-label'), c.placeholder, c.name, ...[...(c.labels || [])].map(l => l.innerText)].filter(Boolean).join(' ');
    if (/\b(id|uuid|json|slug)\b|tool[ _]name/i.test(ask) || /^\s*[{[]\s*["{]/.test(c.value || c.placeholder || '')) add('technicalField', desc(c) + ' asks "' + ask.slice(0, 60) + '"');
  }

  // 14. IDs, error codes and programming leftovers in visible text
  const technical = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{13,}\b|\b[a-z]{2,8}_[0-9a-z]*\d[0-9a-z]{7,}\b|\bERR_\w+|\bE[A-Z]{4,}\b|\b[A-Z]{2,}(?:_[A-Z0-9]+)+\b|\[object \w+\]|\bundefined\b|\bNaN\b|\bsha256:|\b[0-9a-f]{32,}\b|\b(?:error|status|HTTP)\s*:?\s*[45]\d\d\b/;
  for (const e of all) if (ownText(e)) { const hit = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').match(technical); if (hit) add('technicalText', desc(e) + ' :: ' + hit[0].slice(0, 40)); }

  // 15. dark mode: light slabs, unthemed frames; in any mode: literal greys that no theme can change
  const dark = document.documentElement.getAttribute('data-color-scheme') === 'dark';
  if (dark) for (const e of all) { const c = rgba(cs(e).backgroundColor), r = e.getBoundingClientRect(); if (c[3] > .5 && lum(c) > .6 && r.width * r.height > 4000 && !e.matches('img,canvas,video')) add('lightInDark', desc(e) + ' ' + cs(e).backgroundColor); }
  for (const f of root.querySelectorAll('iframe')) {
    if (!visible(f)) continue;
    let body = null; try { body = f.contentDocument?.body; } catch {}
    if (!body) add('frameNotRead', desc(f) + ' ' + (f.title || '')); // count as "not seen" unless the photo shows it
    else if (dark) { const c = rgba(f.contentWindow.getComputedStyle(body).backgroundColor); if (c[3] > .5 && lum(c) > .6) add('lightInDark', 'iframe ' + (f.title || desc(f))); }
  }
  const literalGrey = v => { if (!v || v.includes('var(') || !/^(#|rgb)/.test(v)) return false; const c = rgba(v); return c[3] > 0 && Math.max(...c.slice(0, 3)) - Math.min(...c.slice(0, 3)) <= 12 && c[0] > 24 && c[0] < 235; };
  const greys = rules => { for (const r of rules) {
    if (r.cssRules) greys(r.cssRules);
    if (!r.selectorText || !r.style) continue;
    const bad = ['color', 'background-color', 'border-color', 'border-top-color', 'border-bottom-color'].find(p => literalGrey(r.style.getPropertyValue(p).trim()));
    if (!bad) continue;
    try { if (all.some(e => e.matches(r.selectorText))) add('fixedGrey', r.selectorText.slice(0, 60) + ' { ' + bad + ': ' + r.style.getPropertyValue(bad) + ' }'); } catch {}
  } };
  for (const sh of document.styleSheets) { try { greys(sh.cssRules); } catch {} }

  // 16. page padding (compared across pages by the merge step) and empty strips at middle widths
  const main = document.querySelector('main') || root, mr = main.getBoundingClientRect(), mp = cs(main);
  const h1 = main.querySelector('h1'), leaves = all.filter(e => main.contains(e) && (ownText(e) || e.matches(controlSel + ',img,canvas,table')));
  const used = leaves.reduce((m, e) => Math.max(m, e.getBoundingClientRect().right), mr.left);
  const pad = { main: mp.padding, titleLeft: h1 ? Math.round(h1.getBoundingClientRect().left - mr.left) : null, titleTop: h1 ? Math.round(h1.getBoundingClientRect().top - mr.top) : null };
  if (!modals.length && vw >= 700 && vw <= 1100 && leaves.length && mr.right - used > mr.width * .25) add('emptyStrip', Math.round(mr.right - used) + 'px unused on the right of ' + Math.round(mr.width));

  // 17. a modal keeps its heading and buttons on screen while only the body scrolls
  if (modals.length) {
    const m = root, vh = window.innerHeight, r = m.getBoundingClientRect();
    if (r.top < -1 || r.bottom > vh + 1) add('modalOffScreen', desc(m) + ` ${Math.round(r.top)}..${Math.round(r.bottom)} of ${vh}`);
    if (/(auto|scroll)/.test(cs(m).overflowY) && m.scrollHeight > m.clientHeight + 2) add('modalScrollsWhole', desc(m) + ' heading or buttons will scroll away');
    const head = m.querySelector('h1,h2,h3,[role=heading]'), buttons = [...m.querySelectorAll('button')].filter(visible);
    for (const e of [head, buttons.at(-1)].filter(Boolean)) { const b = e.getBoundingClientRect(); if (b.top < Math.max(0, r.top) - 1 || b.bottom > Math.min(vh, r.bottom) + 1) add('modalPartHidden', desc(e)); }
  }

  const html = document.documentElement;
  out.meta = { pad, url: location.pathname + location.search + location.hash, vw, controls: controls.length, modal: modals.length, h1: [...document.querySelectorAll('h1')].map(h => h.innerText).join('|'), theme: html.getAttribute('data-admin-theme'), scheme: html.getAttribute('data-color-scheme'),
    dock: !!document.querySelector('#om-chat') && visible(document.querySelector('#om-chat')) };
  return out;
}

// Driver helper for modals and menus: call after every Tab and after Escape.
// The walk must stay inside the modal, show a ring, and Escape must put focus back on the opener.
export function focusState() {
  const e = document.activeElement;
  if (!e || e === document.body) return { element: null, inModal: false, ring: false };
  const s = getComputedStyle(e);
  return {
    element: e.tagName.toLowerCase() + ' ' + (e.getAttribute('aria-label') || e.innerText || e.getAttribute('name') || '').slice(0, 30),
    inModal: !!e.closest('dialog[open],[aria-modal="true"],[role=menu],[role=dialog]'),
    // A box shadow that is present without focus also passes here; the photo decides.
    ring: (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none',
  };
}
