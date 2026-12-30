// Page-side layout rules of measureDom: fonts, spacing, browser defaults, overflow and rows. See dom-base.mjs.
import { add, cs, desc, family, gaps, group, ownText, tipped, visible } from './dom-base.mjs';

/** @typedef {import('./dom-base.mjs').Measure} Measure */

export function fontSig({ m, e }) {
  return cs({ m, e }).fontFamily.split(',')[0].replace(/"/g, '') + ' ' + cs({ m, e }).fontSize;
}

/** @param {{ m: Measure, parent: HTMLElement, els: HTMLElement[] }} required */
export function mixedFonts({ m, parent, els }) {
  const fam = new Set(els.map(e => cs({ m, e }).fontFamily));
  const same = els.filter(e => e.tagName === els[0].tagName && e.className === els[0].className);
  if (fam.size > 1 || new Set(same.map(e => fontSig({ m, e }))).size > 1)
    add({ m, key: 'font', value: desc({ e: parent }) + ' :: ' + els.slice(0, 4).map(e => desc({ e }) + '=' + fontSig({ m, e })).join(' | ') });
}

// 1. font mismatch among siblings / in a row
/** @param {{ m: Measure }} required */
export function fontRule({ m }) {
  const groups = new Map();
  for (const e of m.all) if (ownText({ e }) && !/^(H[1-6]|CODE|PRE|KBD|SMALL|SUP|SUB)$/.test(e.tagName))
    group({ map: groups, key: e.parentElement, item: e });
  for (const [parent, els] of groups) mixedFonts({ m, parent, els });
}

export function fieldText({ e }) {
  return ownText({ e }) || e.tagName === 'INPUT' || e.tagName === 'SELECT';
}

/** @param {{ m: Measure }} required */
export function controlFontRule({ m }) {
  const count = new Map();
  for (const c of m.controls) count.set(family({ m, e: c }), (count.get(family({ m, e: c })) || 0) + 1);
  if (count.size <= 1) return;
  const main = [...count].sort((a, b) => b[1] - a[1])[0][0];
  for (const c of m.controls) if (fieldText({ e: c }) && family({ m, e: c }) !== main)
    add({ m, key: 'controlFont', value: desc({ e: c }) + ' = ' + cs({ m, e: c }).fontFamily.slice(0, 40) });
}

/** @param {{ m: Measure }} required */
export function serifRule({ m }) {
  for (const e of m.all) if (ownText({ e }) && /^(Times|serif|-webkit-standard)/i.test(cs({ m, e }).fontFamily))
    add({ m, key: 'serif', value: desc({ e }) });
}

// 2. spacing / overlap between controls; also control touching adjacent text
export function segmented({ a, b }) {
  return a.parentElement === b.parentElement && /tablist|radiogroup|group|menu|listbox/.test(a.parentElement.getAttribute('role') || '');
}

export function skipPair({ a, b }) {
  if (a.contains(b) || b.contains(a) || segmented({ a, b })) return true;
  return Boolean(a.closest('nav,[role=menu],[role=listbox]') && b.closest('nav,[role=menu],[role=listbox]'));
}

export function spacingPair({ m, a, b }) {
  if (skipPair({ a: a.el, b: b.el })) return;
  const { dx, dy } = gaps({ r: a.rect, s: b.rect });
  if (dx < 0 && dy < 0)
    add({ m, key: 'overlap', value: desc({ e: a.el }) + ' X ' + desc({ e: b.el }) + ` ${Math.round(-dx)}x${Math.round(-dy)}px` });
  else if ((dy < 0 && dx < 8) || (dx < 0 && dy < 8))
    add({ m, key: 'tight', value: desc({ e: a.el }) + ' ~ ' + desc({ e: b.el }) + ` gap ${Math.round(Math.max(dx, dy))}` });
}

/** @param {{ m: Measure }} required */
export function spacingRule({ m }) {
  const boxes = m.controls.map(el => ({ el, rect: el.getBoundingClientRect() }));
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) spacingPair({ m, a: boxes[i], b: boxes[j] });
}

export function textBeside({ m, sib }) {
  return Boolean(sib && !sib.matches(m.controlSel) && visible({ m, e: sib }) && sib.innerText?.trim());
}

export function touchSide({ m, c, sib }) {
  if (!textBeside({ m, sib })) return;
  const { dx, dy } = gaps({ r: c.getBoundingClientRect(), s: sib.getBoundingClientRect() });
  const d = dy < 0 ? dx : dx < 0 ? dy : 99;
  if (d < 4) add({ m, key: 'touchesText', value: desc({ e: c }) + ' ~ ' + desc({ e: sib }) + ` gap ${Math.round(d)}` });
}

/** @param {{ m: Measure }} required */
export function touchRule({ m }) {
  for (const c of m.controls) if (c.matches('button,select,input,textarea,[role=combobox],[role=switch]'))
    for (const sib of [c.previousElementSibling, c.nextElementSibling]) touchSide({ m, c, sib });
}

// 3. browser-default controls + classes with no CSS rule
export function nativeButton({ s }) {
  return s.borderStyle === 'outset' || s.backgroundColor === 'rgb(239, 239, 239)';
}

export function nativeSelect({ s }) {
  return s.appearance !== 'none' &&
    (s.borderRadius === '0px' || s.backgroundColor === 'rgb(255, 255, 255)' && parseFloat(s.height) < 24);
}

export function nativeInput({ e, s }) {
  if (s.borderStyle === 'inset') return true;
  return /checkbox|radio|range|file|color|date|number/.test(e.type) && s.appearance !== 'none' &&
    !(s.accentColor && s.accentColor !== 'auto');
}

export function isNative({ e, s }) {
  if (e.tagName === 'BUTTON') return nativeButton({ s });
  if (e.tagName === 'INPUT') return nativeInput({ e, s });
  if (e.tagName === 'SELECT') return nativeSelect({ s });
  return e.tagName === 'A' && s.color === 'rgb(0, 0, 238)';
}

/** @param {{ m: Measure }} required */
export function nativeRule({ m }) {
  for (const e of m.all) if (isNative({ e, s: cs({ m, e }) }))
    add({ m, key: 'native', value: desc({ e }) + (e.type ? ' type=' + e.type : '') });
}

export function addClasses({ selector, known }) {
  for (const found of selector.matchAll(/\.((?:\\.|[\w-])+)/g)) known.add(found[1].replace(/\\/g, ''));
}

export function walkClasses({ rules, known }) {
  for (const r of rules) {
    if (r.selectorText) addClasses({ selector: r.selectorText, known });
    if (r.cssRules) walkClasses({ rules: r.cssRules, known });
  }
}

export function sheetClasses({ sheet, known }) {
  try { walkClasses({ rules: sheet.cssRules, known }); } catch { /* Cross-origin CSSOM is unreadable. Continue with the other style sheets. */ }
}

export function unknownClasses({ e, known, found }) {
  for (const c of e.classList) if (!known.has(c) && !/^(ri-|cm-|ͼ|is-|has-|univer|ProseMirror)/.test(c))
    found.set(c, (found.get(c) || desc({ e })));
}

/** @param {{ m: Measure }} required */
export function noRuleRule({ m }) {
  const known = new Set(), found = new Map();
  for (const sheet of document.styleSheets) sheetClasses({ sheet, known });
  for (const e of m.all) unknownClasses({ e, known, found });
  if (found.size) m.out.noRule = [...found].slice(0, 30).map(([c, d]) => c + ' <' + d.split(/[ .]/)[0] + '>');
}

// 4. clipped / overflow / sideways scroll
export function intended() {
  return '.measure-table-scroll,.table-scroll,pre,code,[role=tablist],.univer-sheet-container';
}

/** @param {{ m: Measure }} required */
export function sidewaysRule({ m }) {
  const width = document.documentElement.scrollWidth;
  if (width > m.vw + 1) m.out.pageScrollX = width - m.vw;
  // Studio's document never scrolls (the page and dock scroll on their own), so test every scroll box too.
  for (const e of m.all) if (/(auto|scroll)/.test(cs({ m, e }).overflowX) && e.scrollWidth > e.clientWidth + 1 && !e.matches(intended()))
    add({ m, key: 'innerScrollX', value: desc({ e }) + ` ${e.scrollWidth}>${e.clientWidth}` });
}

export function cutAcross({ e, s }) {
  return ownText({ e }) && e.scrollWidth > e.clientWidth + 1 && s.overflowX !== 'visible' && !/(auto|scroll)/.test(s.overflowX);
}

export function cutDown({ e, s }) {
  return ownText({ e }) && s.display !== 'inline' && e.scrollHeight > e.clientHeight + 3 && s.overflowY === 'hidden';
}

export function ellipsisNote({ e, s }) {
  if (s.textOverflow !== 'ellipsis') return '';
  return ' (ellipsis' + (tipped({ e }) ? ', has tooltip)' : ', no tooltip)');
}

export function clippedCheck({ m, e }) {
  const s = cs({ m, e });
  if (cutAcross({ e, s }))
    add({ m, key: 'clipped', value: desc({ e }) + ` ${e.scrollWidth}>${e.clientWidth}` + ellipsisNote({ e, s }) });
  else if (cutDown({ e, s })) add({ m, key: 'clipped', value: desc({ e }) + ' vertically' });
}

export function offRightCheck({ m, e }) {
  const r = e.getBoundingClientRect();
  if (r.right > m.vw + 1 && !e.closest(intended()) && !(e.parentElement || e).closest(intended()))
    add({ m, key: 'offRight', value: desc({ e }) + ` +${Math.round(r.right - m.vw)}px` });
}

export function holds({ m, e }) {
  const p = e.parentElement, position = cs({ m, e }).position;
  if (!p || p === document.body || position === 'absolute' || position === 'fixed') return false;
  return cs({ m, e: p }).overflowX === 'visible' && cs({ m, e: p }).display !== 'inline';
}

export function escapeCheck({ m, e }) {
  if (!holds({ m, e })) return;
  const p = e.parentElement, r = e.getBoundingClientRect(), q = p.getBoundingClientRect();
  if (r.right > q.right + 2 || r.left < q.left - 2)
    add({ m, key: 'escapesParent', value: desc({ e }) + ' out of ' + desc({ e: p }).slice(0, 50) +
      ` by ${Math.round(Math.max(r.right - q.right, q.left - r.left))}px` });
}

/** @param {{ m: Measure }} required */
export function overflowRule({ m }) {
  for (const e of m.all) {
    clippedCheck({ m, e });
    offRightCheck({ m, e });
    escapeCheck({ m, e });
  }
}

// 5. heights / baselines in a row
export function isRow({ m, e }) {
  const s = cs({ m, e });
  return (s.display.includes('flex') && s.flexDirection.startsWith('row')) || e.tagName === 'TR';
}

export function rowControl({ m, k }) {
  if (k.matches(m.controlSel)) return [k];
  return k.children.length === 1 && k.firstElementChild.matches(m.controlSel) ? [k.firstElementChild] : [];
}

export function alignable({ m, e }) {
  return visible({ m, e }) && e.matches('button,input:not([type=checkbox]):not([type=radio]),select,[role=combobox],a[href]') &&
    cs({ m, e }).display !== 'inline';
}

export function middle({ box }) {
  return (box.top + box.bottom) / 2;
}

export function spread({ values }) {
  return Math.max(...values) - Math.min(...values);
}

/** @param {{ m: Measure, row: HTMLElement }} required */
export function alignRow({ m, row }) {
  const kids = [...row.children].flatMap(k => rowControl({ m, k })).filter(k => alignable({ m, e: k }));
  if (kids.length < 2) return;
  const boxes = kids.map(k => k.getBoundingClientRect());
  const line = boxes.filter(box => Math.abs(middle({ box }) - middle({ box: boxes[0] })) < 14);
  if (line.length < 2) return;
  const h = line.map(box => Math.round(box.height)), c = line.map(box => Math.round(middle({ box })));
  if (spread({ values: h }) > 2 || spread({ values: c }) > 2)
    add({ m, key: 'rowAlign', value: kids.slice(0, 5).map((k, i) =>
      desc({ e: k }) + ' h' + Math.round(boxes[i].height) + '@' + Math.round(middle({ box: boxes[i] }))).join(' | ') });
}

/** @param {{ m: Measure }} required */
export function rowRule({ m }) {
  for (const row of m.all.filter(e => isRow({ m, e }))) alignRow({ m, row });
}
