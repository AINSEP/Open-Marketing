import { completed, tool } from './script.mjs';

const renderer = 'assistant_render_ui';
const configure = ({ provider }) => ({ do: 'api', path: '/api/addons/v1/set-enabled',
  body: { kind: 'plugin', id: 'charts-' + provider, enabled: false } });
const lead = ({ name, email, source }) => ({ do: 'tool', name: 'om_leads_add', operationId: 'demo-chart-' + email,
  input: { name, email, source, consent: 'unknown' } });
const labels = [{ label: 'Referral', value: 1 }, { label: 'Trade show', value: 2 }];
const chart = { id: 'root', component: 'recharts.bar-chart', data: labels.map(({ label, value }) => ({ source: label, leads: value })),
  categoryKey: 'source', valueKey: 'leads' };

export const demoChart = {
  id: '40', why: 'Playground draws real lead bars in the open tab immediately after enabling a chart add-on.',
  guards: 'Seed real Lead rows, read through the catalog tool, check values against SQLite and rendered marks without a page reload.',
  surfaces: ['web'], live: false,
  seed: ['chartjs', 'echarts', 'recharts'].map(provider => configure({ provider })),
  steps: [
    lead({ name: 'Riley Finch', email: 'riley@example.test', source: 'Trade show' }),
    lead({ name: 'Taylor Moss', email: 'taylor@example.test', source: 'Trade show' }),
    lead({ name: 'Rowan Moss', email: 'rowan@example.test', source: 'Referral' }),
    { do: 'click', target: { role: 'button', name: 'Open assistant' } },
    { do: 'click', target: { role: 'link', name: 'Playground' } },
    { do: 'prompt', text: 'Turn on Recharts and draw a bar chart of the Leads by source on Playground.' },
    { do: 'chartMarks', chart: '.playground-render-target [data-chart-provider="plugin.recharts"]', labels },
  ],
  modelTurns: [
    tool({ id: 'e2e-40-list', name: 'om_leads_list', input: { query: { page: { limit: 3 } } } }),
    tool({ id: 'e2e-40-enable', name: 'addons_set_enabled', input: { kind: 'plugin', id: 'charts-recharts', enabled: true },
      after: 'om_leads_list', resultIncludes: ['Trade show', 'Referral'] }),
    { after: 'addons_set_enabled', calls: [{ name: renderer, input: { components: [chart] } }] },
    { after: renderer, text: ['Fixture chart request finished.'] },
  ],
  expect: { noPost: true, calls: [completed({ name: 'om_leads_list' }), completed({ name: renderer, output: { status: 'rendered' } })],
    db: [{ sql: "SELECT json_extract(manual_profile,'$.source') AS label, COUNT(*) AS value FROM lead GROUP BY label ORDER BY label", rows: labels }] },
};
