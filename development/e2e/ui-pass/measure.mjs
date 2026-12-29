// Reports, per rule, up to 12 hits (n_<rule> holds the full count). Rules read rendered DOM and computed
// style only, never screenshot pixels. Hits are leads for a reviewer, not verdicts.
import * as base from './dom-base.mjs';
import * as content from './dom-content.mjs';
import * as layout from './dom-layout.mjs';

const { createMeasure } = base;
const { contrastRule, errorRule, iconRule, linkTabRule, mixedRule, modalRule, nameRule, pageMeta, pageShape,
  repeatRule, sameTitleRule, technicalFieldRule, technicalTextRule, themeRule } = content;
const { controlFontRule, fontRule, nativeRule, noRuleRule, overflowRule, rowRule, serifRule, sidewaysRule,
  spacingRule, touchRule } = layout;

/** Runs in the browser, in this order: the order fixes the order of the reported rules. */
function runMeasure() {
  const m = createMeasure();
  const rules = [fontRule, controlFontRule, serifRule, spacingRule, touchRule, nativeRule, noRuleRule, sidewaysRule,
    overflowRule, rowRule, contrastRule, nameRule, iconRule, repeatRule, mixedRule, errorRule, linkTabRule,
    sameTitleRule, technicalFieldRule, technicalTextRule, themeRule];
  for (const rule of rules) rule({ m });
  const pad = pageShape({ m });
  modalRule({ m });
  m.out.meta = pageMeta({ m, pad });
  return m.out;
}

const pageFunctions = [base, layout, content].flatMap(part => Object.values(part));
const script = '(() => {\n' + [...pageFunctions, runMeasure].map(String).join('\n') + '\nreturn runMeasure();\n})()';

/** @param {{ page: import('playwright-core').Page }} required */
export function measureDom({ page }) {
  return page.evaluate(script);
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
