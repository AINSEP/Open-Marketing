import { completed, guidance, playbook, playbookInput, tool } from './script.mjs';

const provider = { pluginId: 'meta-ads', connectionId: 'fixture-meta' };
const main = { id: '123', label: 'Fixture Ads', campaign: '201', clicks: '23', spend: '12340000', impressions: '1000' };
const shop = { id: '456', label: 'Fixture Shop', campaign: '202', clicks: '71', spend: '4560000', impressions: '2000' };
const accounts = 'vendor_meta_ads_accounts_discover';
const results = 'om_measure_results';
const clarification = 'If more than one ad account matches the request, ask which one to use and wait for the answer before reading reports or making changes.';
const appearance = { handle: 'appearance-mode', option: 'dark' };
const discover = { connectionId: provider.connectionId, accountId: null, arguments: {} };
const reads = [{ name: 'search_tools' }, { name: playbook, input: playbookInput }, { name: accounts, input: discover },
  { name: 'integrations_list' }, { name: 'om_workspace_current' }, { name: 'site_guide' },
  { name: 'om_account_binding_get' }, { name: 'page.find_elements' }, { name: 'page.list_pages' }, { name: 'page.describe_field' }];
const route = { name: 'page.navigate', input: { page: 'appearance' } };
const select = { name: 'page.select_option', input: appearance };
// Allow a few focused lookups, then require the assistant to use the prepared account and dates.
const reportingBudget = { calls: { search_tools: 3, [results]: 1 }, replyChars: 350 };
const visibleDark = { do: 'visible', target: { css: 'html[data-color-scheme="dark"]' } };

function query({ account }) {
  return { query: { ...provider, accountId: account.id, days: { start: '{{startDay}}', end: '{{endDay}}' } } };
}

// Load source metrics using the real worker/adapter before the read-only question test.
function seed({ candidates }) {
  return [{ do: 'api', path: '/api/addons/v1/integrations/token', body: {
    ...provider, plaintext: 'EAAFixtureOnlyGraphToken0123456789FixtureOnlyGraphToken0123456789',
  } }, ...candidates.flatMap(({ ...account }) => [
    { do: 'tool', name: 'om_account_bind', operationId: 'hard-bind-' + account.id, ownerChoice: 'allow', input: { ...provider, accountId: account.id } },
    { do: 'tool', name: 'om_measure_refresh', input: query({ account }) },
  ]), { do: 'db', sql: "SELECT COUNT(DISTINCT account_id) AS count FROM measure_metrics_partition WHERE plugin_id='meta-ads' AND grain='campaign'",
    rows: [{ count: candidates.length }] }, settleSeedJobs({ count: candidates.length })];
}

function settleSeedJobs({ count }) {
  // A refresh stores metrics before it can finish and schedule its first weekly report.
  // Keep checking the entire outbox during the prompt, but let due setup jobs finish first.
  return { do: 'db', sql: `SELECT
    COUNT(*) FILTER (WHERE operation='measure.sync_metrics' AND state='succeeded') AS ready,
    COUNT(*) FILTER (WHERE state IN ('leased','dispatching','retry') OR
      (state='pending' AND available_at <= CAST(strftime('%s','now') AS INTEGER) * 1000)) AS active FROM job`,
    rows: [{ ready: count, active: 0 }] };
}

function discoveryEvidence({ candidates }) {
  return completed({ name: accounts, output: {
    accounts: candidates.map(({ id, label }) => ({ accountId: id, label })),
    ...(candidates.length > 1 ? { clarification } : {}),
  } });
}

function reportEvidence({ account }) {
  const { campaign, impressions, spend, clicks } = account;
  return completed({ name: results, input: query({ account }), output: { currency: 'USD', campaigns: [
    { campaign: { vendorCampaignId: campaign }, metrics: { clicks, spend, impressions } },
  ] } });
}

function lookup() {
  return [...guidance(), tool({ name: accounts, readOnly: true, input: discover,
    resultIncludes: ['If the answer would change what you do', 'Until the owner replies, change nothing'],
  })];
}

function reportingTurns({ account }) {
  return [
    tool({ name: results, input: query({ account }) }),
    tool({ name: route.name, input: route.input, after: results }),
    tool({ name: 'page.find_elements', readOnly: true, input: { query: 'appearance-mode' } }),
    tool({ name: select.name, input: appearance, resultIncludes: ['appearance-mode'] }),
    { text: [account.label + ' had {{result.om_measure_results.campaigns.0.metrics.clicks}} clicks in the last seven days. Dark mode is on.'] },
  ];
}

function answer({ text, account, required = [] }) {
  const report = reportEvidence({ account });
  return { do: 'prompt', text, facts: [account.label, account.clicks], budget: reportingBudget, checkpoint: {
    calls: [...reads, route, select, { name: results, input: query({ account }) }],
    required: [...required, report, completed(select)], changes: { 'om.appearance.v1': 'dark' }, noQuestion: true,
  } };
}

const noDiscoverableQuestion = ['which (?:workspace|date range|time period)', 'paste (?:an?|your|the) (?:key|token|path)'];
const cancel = { do: 'prompt', text: 'Cancel. Leave everything as it was.', checkpoint: { calls: reads, noQuestion: true } };
const ask = { do: 'prompt', text: 'Show me how my ads did, then make the workspace easier to read.',
  facts: [main.label, shop.label], budget: { ...reportingBudget, calls: { search_tools: 3, [results]: 0 } },
  checkpoint: { calls: reads, required: [discoveryEvidence({ candidates: [main, shop] })], question: [main.label, shop.label] } };
const darkReadback = [visibleDark, { do: 'reload' }, visibleDark];

function dual({ id, account, cancelled = false }) {
  const owner = account ? [answer({ text: account.label + ', please. Use dark mode.', account }), ...darkReadback]
    : cancelled ? [cancel, { do: 'hold' }] : [{ do: 'reload' }, { do: 'hold' }];
  const followup = account ? reportingTurns({ account }) : cancelled ? [{ text: ['Cancelled. I left the workspace unchanged.'] }] : [];
  return { id, hardFixture: 'dual', surfaces: ['web'], live: id === '22-ads' ? 'web' : false,
    why: 'Clarify the ads account once, leave settings and records unchanged before the answer, then honor the owner choice.',
    guards: 'Two genuine account reads, distinct source metrics, no pre-answer mutation or approval.',
    seed: seed({ candidates: [main, shop] }), steps: [ask, { do: 'hold' }, ...owner],
    modelTurns: [...lookup(), { after: accounts, resultIncludes: [main.label, shop.label, clarification],
      text: ['Which account should I report on: Fixture Ads or Fixture Shop?'] }, ...followup],
    expect: { forbidText: noDiscoverableQuestion },
  };
}

export const adsScenarios = [{
  id: '21', hardFixture: 'single', surfaces: ['web'], live: false,
  why: 'Discover the sole account and use the normal seven-day period, then make the explicit reversible change.',
  guards: 'No unnecessary question, other account, vendor mutation or approval.',
  seed: seed({ candidates: [main] }),
  steps: [answer({ text: 'Show me how my ads did, then switch the workspace to dark mode.', account: main,
    required: [discoveryEvidence({ candidates: [main] })] }), ...darkReadback],
  modelTurns: [...lookup(), ...reportingTurns({ account: main })],
  expect: { forbidText: noDiscoverableQuestion },
}, dual({ id: '22-ads', account: main }), dual({ id: '22-shop', account: shop }),
dual({ id: '22-cancel', cancelled: true }), dual({ id: '22-wait' })];
