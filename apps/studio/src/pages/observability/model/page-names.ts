import type { ObservabilityPageData, ObservabilityQuery, ObservabilityRead } from '@jini-ai/core/contracts/observability-module';
import type { useT } from '@jini-ai/ui';
import { ROUTES } from '../../../shared/navigation/index.js';
import { pageLabel } from '../../../shared/observability/index.js';

type Translate = ReturnType<typeof useT>;

/** The sidebar names, keyed the way `page.open` labels pages. */
const pageNames = new Map(Object.entries(ROUTES).map(([route, page]) => [pageLabel({ page: route }), page.label]));
const sections: Readonly<Record<string, string>> = { 'marketplace-plugins': 'Marketplace', 'addons-plugins': 'Add-ons', connect: 'Setup' };

export function pageTitle({ label, t }: { label: string; t: Translate }): string {
  const name = pageNames.get(label);
  if (!name) return label;
  const section = sections[label];
  return section ? `${t(name)} (${t(section)})` : t(name);
}

function namedPageRows<Row extends { readonly page: string }>({ read, t }: { read: ObservabilityRead<ObservabilityQuery, Row>; t: Translate }): ObservabilityRead<ObservabilityQuery, Row> {
  return async query => {
    const page = await read(query);
    return { ...page, rows: page.rows.map(row => ({ ...row, page: pageTitle({ label: row.page, t }) })) };
  };
}

export function withPageNames({ data, t }: { data: ObservabilityPageData | undefined; t: Translate }): ObservabilityPageData | undefined {
  if (!data) return data;
  const { readPagePaints, readPagePaintTotals } = data;
  return { ...data,
    ...(readPagePaints && { readPagePaints: namedPageRows({ read: readPagePaints, t }) }),
    ...(readPagePaintTotals && { readPagePaintTotals: namedPageRows({ read: readPagePaintTotals, t }) }) };
}
