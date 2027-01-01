import { chartValueAxisKey, formatChartColumn, type ChartSpec, type ChartValue } from '@jini-ai/core/contracts/charts';

type MetricInput = { spec: ChartSpec; index: number; overrides?: Intl.NumberFormatOptions };
const currencyCodes = new Set(Intl.supportedValuesOf('currency'));

function seriesAxis({ spec, index }: MetricInput) {
  return spec.kind === 'combo' && index > 0 ? spec.axes?.y2 : spec.axes?.y;
}

function currencyIn({ text }: { text?: string }): string | undefined {
  const codes = new Set(text?.match(/\b[A-Z]{3}\b/g)?.filter(code => currencyCodes.has(code)));
  if (codes.size === 1) return codes.values().next().value;
}

function sharedCurrency({ spec, index }: MetricInput): string | undefined {
  if (spec.kind === 'combo' && index !== 0) return;
  if (spec.kind !== 'combo' && spec.series.some(({ label, key }) => currencyIn({ text: label ?? key }))) return;
  return currencyIn({ text: spec.axes?.y?.label }) ?? currencyIn({ text: spec.title });
}

function hasMeaning({ spec, key }: { spec: ChartSpec; key: string }): boolean {
  return Boolean(spec.columns && Object.hasOwn(spec.columns, key) && spec.columns[key]!.meaning);
}

/** Jini formats a column that declares its meaning. */
function declaredFormat({ spec, index, overrides }: MetricInput) {
  const { key } = spec.series[index];
  const format = { ...(seriesAxis({ spec, index })?.format ?? spec.format) };
  format.locale ??= 'en-US';
  format.notation = overrides?.notation === 'compact' ? 'compact' : format.notation;
  format.precision = overrides?.maximumFractionDigits ?? format.precision;
  const styled: ChartSpec = { ...spec, axes: undefined, format };
  return ({ value }: { value: unknown }): string => formatChartColumn({ spec: styled, key, value: value as ChartValue }) ?? String(value ?? '—');
}

/** A declared column says its own unit. Charts saved without one carry it in the axis or series label. */
export function metricFormat({ spec, index, overrides }: MetricInput) {
  if (hasMeaning({ spec, key: spec.series[index].key })) return declaredFormat({ spec, index, overrides });
  const label = spec.series[index].label ?? spec.series[index].key;
  const currency = currencyIn({ text: label }) ?? sharedCurrency({ spec, index });
  return formatter({ format: seriesAxis({ spec, index })?.format ?? spec.format, currency, overrides });
}

/** Series that declare different units share plain axis numbers. */
export function axisFormat({ spec, index }: MetricInput) {
  const declared = spec.series.some(({ key }) => hasMeaning({ spec, key }));
  if (spec.kind === 'combo' || !declared || chartValueAxisKey({ spec })) return metricFormat({ spec, index });
  return formatter({ format: spec.axes?.y?.format ?? spec.format });
}

export function formatter({ format, currency, overrides }: { format: ChartSpec['format']; currency?: string; overrides?: Intl.NumberFormatOptions }) {
  const options: Intl.NumberFormatOptions = currency
    ? { style: 'currency', currency } : { maximumFractionDigits: 12 };
  options.notation = format?.notation;
  Object.assign(options, overrides);
  let number: Intl.NumberFormat;
  try { number = new Intl.NumberFormat(format?.locale ?? 'en-US', options); }
  catch { /* Unsupported chart locales use the default number format. */ number = new Intl.NumberFormat('en-US', options); }
  return ({ value }: { value: unknown }): string => {
    const scalar = Array.isArray(value) ? value.at(-1) : value;
    return typeof scalar === 'number' ? number.format(scalar) : String(scalar ?? '—');
  };
}
