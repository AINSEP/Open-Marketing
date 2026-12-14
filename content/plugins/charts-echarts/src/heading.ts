import type { ChartSpec } from '@jini-ai/core/contracts/charts';

/** Separate DOM rows let long titles and units wrap without consuming plot coordinates. */
export function renderHeading({ heading, spec }: { heading: HTMLElement; spec: ChartSpec }) {
  heading.replaceChildren();
  const title = spec.title ?? spec.axes?.y?.label ?? spec.series[0].label;
  const unit = spec.axes?.y?.label;
  const caption = heading.ownerDocument.createElement('div');
  caption.className = 'om-plot-caption';
  const context = [unit, spec.axes?.x?.label].filter(label => label && !title?.includes(label));
  caption.textContent = [title, ...context].filter(Boolean).join(' · ');
  if (caption.textContent) heading.append(caption);
}
