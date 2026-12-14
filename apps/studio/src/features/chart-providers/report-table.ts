import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import { withSeriesLabels } from '@jini-ai/ui/charts';

/** Present Jini's own native fallback. Keep extra columns, the original rows and provider inputs intact. */
export function presentReportTable({ element, spec }: { element: HTMLElement; spec: ChartSpec }) {
    const table = element.querySelector<HTMLTableElement>('[data-chart-fallback] table');
    const header = table?.tHead?.rows[0];
    if (!table || !header) return;
    const categoryKey = spec.categoryKey;
    if (categoryKey && header.cells[0]) {
        const category = withSeriesLabels({ spec: { ...spec, series: [{ key: categoryKey }] } });
        header.cells[0].textContent = spec.axes?.x?.label || category.series[0].label!;
    }
}
