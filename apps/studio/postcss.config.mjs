/** Jini's kit styles its tooltip bubble by the class TooltipLayer also requires on a control with a tip,
 * so every such control was drawn as a bubble, off the screen. Only the bubble has no `data-tooltip`.
 * A stylesheet of ours could not undo it without also undoing the kit's other styles on those controls.
 * A PostCSS config reaches the build, the dev server and the browser tests alike. */
const kitTooltipBubbleOnly = {
  postcssPlugin: 'om-kit-tooltip-bubble-only',
  /** @param {{ selector: string }} rule */
  Rule(rule) {
    if (rule.selector === ':where(.jini-tooltip)') rule.selector = ':where(.jini-tooltip:not([data-tooltip]))';
  },
};

export default { plugins: [kitTooltipBubbleOnly] };
