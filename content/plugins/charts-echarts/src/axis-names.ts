import type { ChartSpec } from '@jini-ai/core/contracts/charts';

type Named = Pick<ChartSpec, 'kind' | 'categoryKey' | 'axes' | 'series'>;
export type AxisNames = { x?: string; y?: string; y2?: string };

/** A raw key reads as a name only when it is plain words (no underscores, digits or camelCase). */
function readableKey({ key }: { key?: string }): string | undefined {
  if (!key || /[_\d-]|[a-z][A-Z]/.test(key)) return undefined;
  return key.charAt(0).toUpperCase() + key.slice(1);
}

const clean = ({ text }: { text?: string }) => text?.trim() || undefined;

/** The names drawn beside the axes. Pie and funnel have no axes; a heatmap names only an explicit y. */
export function axisNames({ spec }: { spec: Named }): AxisNames {
  if (spec.kind === 'pie' || spec.kind === 'funnel') return {};
  const explicitY = clean({ text: spec.axes?.y?.label });
  const x = clean({ text: spec.axes?.x?.label }) ?? readableKey({ key: spec.categoryKey });
  if (spec.kind === 'heatmap') return { x, y: explicitY };
  if (spec.kind === 'combo') {
    const [first, second] = spec.series;
    return { x, y: explicitY ?? clean({ text: first?.label }) ?? readableKey({ key: first?.key }),
      y2: clean({ text: spec.axes?.y2?.label }) ?? clean({ text: second?.label }) ?? readableKey({ key: second?.key }) };
  }
  const single = spec.series.length === 1 ? spec.series[0] : undefined;
  return { x, y: explicitY ?? clean({ text: single?.label }) ?? readableKey({ key: single?.key }) };
}
