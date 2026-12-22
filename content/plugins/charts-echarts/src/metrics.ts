import type { ChartSpec } from '@jini-ai/core/contracts/charts';

type Metric = Pick<ChartSpec, 'format' | 'axes' | 'series'>;

/** The current chart ABI carries units in axis/series labels, never in numeric cells. */
export function metricFormat({ spec, index, overrides }: { spec: Metric; index: number; overrides?: Intl.NumberFormatOptions }) {
  const label = spec.series[index].label ?? spec.series[index].key;
  const fallback = spec.series.length === 1 ? spec.axes?.y?.label : undefined;
  const unit = /\b([A-Z]{3})\)?$/.exec(label)?.[1] ?? /\b([A-Z]{3})\)?$/.exec(fallback ?? '')?.[1];
  const currency = unit && Intl.supportedValuesOf('currency').includes(unit) ? unit : undefined;
  return formatter({ format: spec.axes?.y?.format ?? spec.format, currency, overrides });
}

export function formatter({ format, currency, overrides }: { format: ChartSpec['format']; currency?: string; overrides?: Intl.NumberFormatOptions }) {
  const options: Intl.NumberFormatOptions = currency
    ? { style: 'currency', currency } : { maximumFractionDigits: 12 };
  options.notation = format?.notation;
  Object.assign(options, overrides);
  let number: Intl.NumberFormat;
  try { number = new Intl.NumberFormat(format?.locale ?? 'en-US', options); }
  catch { number = new Intl.NumberFormat('en-US', options); }
  return ({ value }: { value: unknown }): string => {
    const scalar = Array.isArray(value) ? value.at(-1) : value;
    return typeof scalar === 'number' ? number.format(scalar) : String(scalar ?? '—');
  };
}
