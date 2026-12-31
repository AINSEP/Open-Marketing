import { chartColumnValue, formatChartColumn, type ChartSpec } from '@jini-ai/core/contracts/charts';
import { withSeriesLabels } from '@jini-ai/ui/charts';

/** Present Jini's own native fallback. Keep extra columns, the original rows and provider inputs intact. */
export function presentReportTable({ element, spec, label }: { element: HTMLElement; spec: ChartSpec; label: string }) {
    const table = element.querySelector<HTMLTableElement>('[data-chart-fallback] table');
    const header = table?.tHead?.rows[0];
    if (!table || !header || !spec.data.length) return;
    const categoryKey = spec.categoryKey;
    if (categoryKey && header.cells[0]) {
        const category = withSeriesLabels({ spec: { ...spec, series: [{ key: categoryKey }] } });
        header.cells[0].textContent = spec.axes?.x?.label || category.series[0].label!;
    }
    const totals = formatColumns({ table, spec });
    if (categoryKey && spec.data.length > 1 && totals.size) totalsRow({ table, totals, label });
}

function formatColumns({ table, spec }: { table: HTMLTableElement; spec: ChartSpec }) {
    const categoryKey = spec.categoryKey;
    const totals = new Map<number, string>();
    const keys = [...new Set([...(categoryKey ? [categoryKey] : []), ...spec.series.map(series => series.key)])];
    for (const column of spec.series) {
        const index = keys.indexOf(column.key);
        if (column.key === categoryKey) continue;
        const total = presentColumn({ spec, column, table, index });
        if (total) totals.set(index, total);
    }
    return totals;
}

type Column = ChartSpec['series'][number];

function columnFormat({ spec, column }: { spec: ChartSpec; column: Column }) {
    const format = spec.axes?.y?.format ?? spec.format;
    const label = column.label ?? column.key;
    const unit = /\b([A-Z]{3})\)?$/.exec(label)?.[1]
        ?? (spec.series.length === 1 ? /\b([A-Z]{3})\)?$/.exec(spec.axes?.y?.label ?? '')?.[1] : undefined);
    const currency = unit && Intl.supportedValuesOf('currency').includes(unit) ? unit : undefined;
    const options: Intl.NumberFormatOptions = currency
        ? { style: 'currency', currency } : { maximumFractionDigits: 12 };
    options.notation = format?.notation;
    try { return new Intl.NumberFormat(format?.locale ?? 'en-US', options); }
    catch { /* Unsupported locales use the default number format. */ return new Intl.NumberFormat('en-US', options); }
}

function presentColumn({ spec, column, table, index }: {
    spec: ChartSpec; column: Column; table: HTMLTableElement; index: number;
}) {
    const { key } = column;
    const legacy = columnFormat({ spec, column });
    // A column that declares its meaning keeps Jini's format. Older charts name the currency in a label.
    const format = ({ value }: { value: number }) => formatChartColumn({ spec, key, value }) ?? legacy.format(value);
    let total = 0;
    let complete = true;
    const rows = table.tBodies[0].rows;
    for (const [position, row] of spec.data.entries()) {
        const value = chartColumnValue({ spec, key, value: row[key] });
        if (typeof value !== 'number') { complete = false; continue; }
        rows[position].cells[index].textContent = format({ value });
        total += value;
    }
    // Never sum rates, averages, reach, or incomplete series.
    const additive = /^(spend|clicks|impressions|conversions|revenue|orders|leads)$/i.test(key);
    return additive && complete && Number.isFinite(total) ? format({ value: total }) : undefined;
}

function totalsRow({ table, totals, label }: { table: HTMLTableElement; totals: Map<number, string>; label: string }) {
    const footer = table.createTFoot().insertRow();
    const heading = table.ownerDocument.createElement('th');
    heading.scope = 'row';
    heading.textContent = label;
    footer.append(heading);
    for (let index = 1; index < table.tHead!.rows[0].cells.length; index++) {
        const cell = footer.insertCell();
        cell.dataset.numeric = 'true';
        cell.textContent = totals.get(index) ?? '';
    }
}
