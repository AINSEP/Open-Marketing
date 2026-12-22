import type { ChartSpec } from '@jini-ai/core/contracts/charts';

type Metric = Pick<ChartSpec, 'kind' | 'title' | 'format' | 'axes' | 'series'>;
const currencyCodes = new Set(Intl.supportedValuesOf('currency'));

function currencyIn({ text }: { text?: string }): string | undefined {
  const codes = new Set(text?.match(/\b[A-Z]{3}\b/g)?.filter(code => currencyCodes.has(code)));
  if (codes.size === 1) return codes.values().next().value;
}

function sharedCurrency({ spec, index }: { spec: Metric; index: number }): string | undefined {
  if (spec.kind === 'combo' && index !== 0) return;
  if (spec.kind !== 'combo' && spec.series.some(({ label, key }) => currencyIn({ text: label ?? key }))) return;
  return currencyIn({ text: spec.axes?.y?.label }) ?? currencyIn({ text: spec.title });
}

/** The current chart ABI carries units in axis/series labels, never in numeric cells. */
export function metricFormat({ spec, index, overrides }: { spec: Metric; index: number; overrides?: Intl.NumberFormatOptions }) {
  const label = spec.series[index].label ?? spec.series[index].key;
  const currency = currencyIn({ text: label }) ?? sharedCurrency({ spec, index });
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
