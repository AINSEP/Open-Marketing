import { useT } from '@jini-ai/ui';
import { Select } from '@jini-ai/ui-kit/react';
import { useStudioChartProviders } from '../../features/chart-providers/index.js';
import type { ChartProviderRegistry, StudioChartHost, useChartProviderPreference } from '../../features/chart-providers/index.js';

type ChartPreference = ReturnType<typeof useChartProviderPreference>;
type Charts = { host: StudioChartHost; revision: number };

export function ChartProviderPicker({ charts, preference }: { charts: Charts; preference: ChartPreference }) {
  const t = useT();
  const { providers, loading, error } = useStudioChartProviders(charts);
  const choices = providers.list();
  const defaultProvider = choices.find(isDefaultProvider);
  const defaultLabel = defaultProvider ? t('Default') + ' · ' + providerChoice(defaultProvider).label : t('Default');
  const selected = providers.resolveById({ id: preference.provider })?.id ?? '';
  return <div className="settings-card appearance-control">
    <Select className="jini-input" label={t('Chart renderer')} agentHandle={false} attrs={{ id: 'appearance-chart-provider' }}
      value={selected} onValueChange={preference.change} disabled={loading || Boolean(error)}
      options={[{ value: '', label: defaultLabel }, ...choices.map(providerChoice)]} />
  </div>;
}

function isDefaultProvider({ default: selected }: ReturnType<ChartProviderRegistry['list']>[number]) {
  return selected === true;
}

const providerLabels = new Map([['plugin.echarts', 'Apache ECharts'], ['plugin.recharts', 'Recharts'], ['plugin.chartjs', 'Chart.js']]);
function providerChoice({ id, label }: ReturnType<ChartProviderRegistry['list']>[number]) {
  return { value: id, label: label || providerLabels.get(id) || id };
}
