import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import { metricFormat } from './metrics.js';

function weeklyChange({ spec, key }: { spec: ChartSpec; key: string }) {
  if (!/^weeks?$/i.test(spec.categoryKey ?? '') || spec.data.length < 2) return;
  const previous = spec.data.at(-2)![key] as number;
  const current = spec.data.at(-1)![key] as number;
  if (previous <= 0) return;
  const change = (current - previous) / previous;
  if (!Number.isFinite(change)) return;
  return new Intl.NumberFormat('en-US', { style: 'percent', signDisplay: 'exceptZero' }).format(change);
}

function metric({ parent, spec, index }: { parent: HTMLElement; spec: ChartSpec; index: number }) {
  const { key, label } = spec.series[index];
  const doc = parent.ownerDocument;
  const group = doc.createElement('div');
  group.className = 'om-plot-metric';
  if (spec.kind === 'combo') {
    const legend = doc.createElement('span');
    legend.className = 'om-plot-key';
    legend.textContent = label ?? key;
    group.append(legend);
  }
  if (/^(spend|clicks|impressions|conversions|revenue|orders|leads)$/i.test(key)) {
    let sum = 0;
    for (const row of spec.data) sum += row[key] as number;
    const number = doc.createElement('strong');
    number.textContent = metricFormat({ spec, index })({ value: sum });
    if (Number.isFinite(sum)) group.append(number, ' total');
  }
  const change = weeklyChange({ spec, key });
  if (change) {
    const delta = doc.createElement('span');
    delta.className = 'om-plot-change';
    delta.textContent = change;
    group.append(delta, ' vs prior week');
  }
  if (group.childNodes.length) parent.append(group);
}

/** Separate DOM rows let long titles and units wrap without consuming plot coordinates. */
export function renderHeading({ heading, spec }: { heading: HTMLElement; spec: ChartSpec }) {
  heading.replaceChildren();
  const title = spec.title ?? spec.axes?.y?.label ?? spec.series[0].label;
  const unit = spec.axes?.y?.label;
  const caption = heading.ownerDocument.createElement('div');
  caption.className = 'om-plot-caption';
  // Axes draw their own names, so only pie and funnel (no axes) keep them in the caption.
  const axisLess = spec.kind === 'pie' || spec.kind === 'funnel';
  const context = axisLess ? [unit, spec.axes?.x?.label].map(label => captionDetail({ label, title })) : [];
  caption.textContent = [title, ...context].filter(Boolean).join(' · ');
  if (caption.textContent) heading.append(caption);
  if (spec.kind !== 'combo' && (spec.series.length > 1 || !['bar', 'line'].includes(spec.kind))) return;
  const summary = heading.ownerDocument.createElement('div');
  summary.className = 'om-plot-summary';
  for (let index = 0; index < spec.series.length; index += 1) metric({ parent: summary, spec, index });
  if (summary.childElementCount) heading.append(summary);
}

function captionDetail({ label, title }: { label?: string; title?: string }) {
  if (!label || title?.includes(label)) return;
  const match = /^(.+?)\s*\(([^)]+)\)$/.exec(label);
  if (match && title?.toLowerCase().includes(match[1].toLowerCase())) return match[2];
  return label;
}
