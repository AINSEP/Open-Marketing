import { useT } from '@jini-ai/ui';
import { useStudioChartProviders } from '../../features/chart-providers/index.js';
import type { ChartProviderRegistry, StudioChartHost, useChartProviderPreference } from '../../features/chart-providers/index.js';

type ChartPreference = ReturnType<typeof useChartProviderPreference>;
type Charts = { host: StudioChartHost; revision: number };

export function ChartProviderPicker({ charts, preference }: { charts: Charts; preference: ChartPreference }) {
  const t = useT();
  const { providers, loading, error } = useStudioChartProviders(charts);
  const choices = providers.list();
  const selected = providers.resolveById({ id: preference.provider })?.id ?? '';
  return <div className="settings-card appearance-control">
    <label htmlFor="appearance-chart-provider">{t('Chart renderer')}</label>
    <select className="jini-input" id="appearance-chart-provider" value={selected} onChange={preference.change} disabled={loading || Boolean(error)}>
      <option value="">{t('Default')}</option>
      {choices.map(providerChoice)}
    </select>
  </div>;
}

const providerLabels = new Map([['plugin.echarts', 'Apache ECharts'], ['plugin.recharts', 'Recharts'], ['plugin.chartjs', 'Chart.js']]);
function providerChoice({ id }: ReturnType<ChartProviderRegistry['list']>[number]) {
  return <option key={id} value={id}>{providerLabels.get(id) ?? id}</option>;
}
