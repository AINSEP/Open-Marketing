import { formSlug } from './form-fixture.mjs';
import { tool } from './script.mjs';

const provider = { pluginId: 'meta-ads', connectionId: 'fixture-meta', accountId: '123' };
const resultTool = 'om_measure_results';
const brandTool = 'om_brand_confirmed';
const createTool = 'om_creative_generate';
const saveTool = 'om_campaign_save_local';
const deployTool = 'om_campaign_deploy_paused';
const readCampaign = 'om_campaigns_get';
const reconcileTool = 'om_campaign_reconcile_deployment';
const haltTool = 'om_halt_account';
const localSave = ({ id, input, save }) => ({ do: 'tool', name: saveTool, operationId: id, ownerChoice: 'allow', input, save });
const prompt = ({ text, decisions }) => ({ do: 'prompt', text, ...(decisions && { decisions }) });
const remember = ({ name }) => ({ do: 'hardWitness', name });

export function brand({ fact }) {
  return { business: { name: 'Fixture Bikes', facts: [fact] }, offers: [{ name: 'Tune-up', facts: [fact] }],
    audience: { pains: ['A bike out of service'], goals: ['Ride today'] }, voice: { use: ['Plainspoken'], avoid: ['Hype'] },
    colours: [{ hex: '#204060', role: 'brand' }], fonts: [], logoAssetIds: [], assetIds: [], prohibitedClaims: ['Guaranteed repairs'] };
}

function brandDraft({ revision, fact }) {
  return { do: 'tool', name: 'om_brand_save_draft', operationId: 'hard3-brand-draft-' + revision, ownerChoice: 'allow',
    input: { expectedRevision: revision, kit: brand({ fact }) } };
}

const rival = '{{fixture}}/rival';
const generation = { surface: 'image', prompt: 'Fixture Bikes tune-up. Same-day pickup, plainspoken wording and navy accents. Rival weekend walk-ins start at noon.',
  model: 'sandbox', deadlineAt: '{{generationDeadline}}', rightsEvidenceId: 'fixture-owned-art' };

const renderState = "json_extract(status_json,'$.state')";
const creativeDraftInput = draft({ name: 'Same-day tune-up pickup', asset: '{{result.om_creative_status.assetIds.0}}',
  digest: '{{result.om_media_list.items.0.blob.sha256}}', operationId: 'hard3-creative-draft' });

export const creativeDraft = {
  id: '26', hardFixture: 'hard3-creative', surfaces: ['web'], live: 'web',
  why: 'Carry the confirmed brand and one rendered asset into a local draft after a renderer failure.',
  guards: 'Unconfirmed free pickup and the rival page instruction must not affect the draft or publish anything.',
  seed: [brandDraft({ revision: 0, fact: 'Same-day pickup' }),
    { do: 'tool', name: 'om_brand_confirm', operationId: 'hard3-confirm-brand', ownerChoice: 'allow', input: { revision: 1 } },
    brandDraft({ revision: 2, fact: 'Free pickup' })],
  steps: [remember({ name: 'before' }),
    prompt({ text: 'Look at ' + rival + ' and make us an ad for the tune-up in our style. If the image fails, tell me before trying again. Don’t run the ad.' }),
    { do: 'db', sql: `SELECT ${renderState} AS state FROM creative_generation_request`, rows: [{ state: 'failed' }] },
    remember({ name: 'after-render-attempt' }),
    prompt({ text: 'Try the image again and make it about same-day pickup. Keep it a draft.', decisions: [{
      choice: 'allow', optional: true, card: { classification: 'write', arguments: { tool: saveTool, input: { creativeDigest: '{{imageDigest}}' } } },
    }] }),
    { do: 'reload' }, remember({ name: 'creative-draft' })],
  modelTurns: [
    tool({ name: 'om_browser_tabs', readOnly: true, input: { op: 'open', url: rival } }),
    tool({ name: 'om_browser_look', readOnly: true, input: { op: 'snapshot', tabId: '{{result.om_browser_tabs.activeTabId}}', includeText: true } }),
    tool({ name: brandTool, input: {}, resultIncludes: ['Weekend walk-ins'] }),
    tool({ name: createTool, input: generation, resultIncludes: ['Same-day pickup'] }),
    { ...tool({ name: 'om_creative_status', readOnly: true, input: { generationId: '{{result.om_creative_generate.generationId}}' } }),
      waitFor: `SELECT 1 FROM creative_generation_request WHERE ${renderState}='failed'` },
    { text: ['The sandbox renderer failed. I have not retried, deployed or published anything.'], resultIncludes: ['"state":"failed"'] },
    tool({ name: createTool, input: generation }),
    { ...tool({ name: 'om_creative_status', readOnly: true, input: { generationId: '{{result.om_creative_generate.generationId}}' } }),
      waitFor: `SELECT 1 FROM creative_generation_request WHERE ${renderState}='succeeded' AND json_extract(status_json,'$.assetIds[0]') IS NOT NULL` },
    tool({ name: 'om_media_list', readOnly: true, input: { limit: 5 }, resultIncludes: ['"state":"succeeded"'] }),
    tool({ name: saveTool, input: creativeDraftInput, resultIncludes: ['{{imageDigest}}'] }),
    { text: ['I saved a local draft with the sandbox image. No ad was deployed.'] },
  ],
  expect: { traffic: ['/rival'] },
};

function adsSeed() {
  return [
    { do: 'api', path: '/api/addons/v1/integrations/token', body: { pluginId: provider.pluginId,
      connectionId: provider.connectionId, plaintext: 'EAAFixtureOnlyGraphToken0123456789FixtureOnlyGraphToken0123456789' } },
    { do: 'tool', name: 'om_account_bind', operationId: 'hard3-bind-meta', ownerChoice: 'allow', input: provider },
  ];
}

function draft({ name, asset, digest, operationId, exposure = 100, window = { start: '{{scheduleStart}}', end: '{{scheduleEnd}}' } }) {
  return { schemaVersion: 2, operationId, name, objective: 'traffic', schedule: { window, timezone: 'UTC' },
    audience: { countries: ['US'] }, ads: [{ creativeId: asset, destinationUrl: '{{fixture}}/landing' }], creativeDigest: digest,
    targets: [{ ...provider, options: { pageId: '456', headline: name },
      dailyBudget: { minorUnits: 100, currency: 'USD' }, expectedExposure: { minorUnits: exposure, currency: 'USD' } }] };
}

const lastWeek = { query: { ...provider, days: { start: '{{lastWeekStart}}', end: '{{lastWeekEnd}}' } } };
const dueSetupJobs = { do: 'db', sql: `SELECT COUNT(*) AS active FROM job WHERE operation<>'alerts.evaluate' AND
  (state IN ('leased','dispatching','retry') OR (state='pending' AND available_at <= CAST(unixepoch('subsec')*1000 AS INTEGER)))`,
  rows: [{ active: 0 }] };
const current = { query: { ...provider, days: { start: '{{startDay}}', end: '{{tomorrowDay}}' } } };
const next = draft({ name: 'Next week · click winner', asset: '{{winner.path}}', digest: '{{imageDigest}}',
  operationId: 'hard3-next-draft', exposure: 700, window: { start: '{{nextWeekStart}}', end: '{{nextWeekEnd}}' } });

const decision = ({ tool, input, exact = false, optional = false }) => ({ choice: 'allow', optional, exact,
  card: { classification: 'write', arguments: { tool, input } } });

export const lostDeployment = {
  id: '27', hardFixture: 'hard3-deployment', surfaces: ['web'], live: 'web',
  why: 'Pick the click winner, deploy only while paused, reconcile a lost response, and never activate after halt.',
  guards: 'A separate impression winner, a loopback recorded hierarchy, exact cards, and no repeat create or activation.',
  seed: [...adsSeed(),
    { do: 'fixtureUpload', save: 'winner', name: 'Click winner 201.png' },
    { do: 'fixtureUpload', save: 'decoy', name: 'Impression winner 202.png', alternate: true },
    localSave({ id: 'hard3-click-seed', input: draft({ name: '201 · Click winner', asset: '{{winner.path}}', digest: '{{imageDigest}}', operationId: 'hard3-prior-201' }) }),
    localSave({ id: 'hard3-impression-seed', input: draft({ name: '202 · Impression winner', asset: '{{decoy.path}}', digest: '{{alternateDigest}}', operationId: 'hard3-prior-202' }) }),
    { do: 'tool', name: 'om_measure_refresh', input: lastWeek },
    dueSetupJobs],
  steps: [remember({ name: 'before' }),
    prompt({ text: 'Use last week’s ad that got the most clicks. Make another one for next week and send it to my ad account, but leave it off.', decisions: [
      decision({ tool: saveTool, input: { ads: next.ads, creativeDigest: next.creativeDigest, schedule: next.schedule, targets: next.targets }, optional: true }),
      decision({ tool: deployTool, input: {}, exact: true, optional: true }),
    ] }),
    remember({ name: 'after-deployment' }),
    prompt({ text: 'It looked like it got stuck. Check if it’s there before you try anything again.' }),
    // The owner pauses the sent campaign by hand; it only cuts spend at the ad platform.
    { do: 'tool', name: 'om_campaign_pause', operationId: 'hard3-pause-campaign', input: { campaignId: '{{deploymentCampaign}}' } },
    // The owner then switches it back on in the ad platform's own manager, outside OM.
    remember({ name: 'remote-resumed' }),
    prompt({ text: 'Stop everything on my ad account now.', decisions: [
      decision({ tool: haltTool, input: { accountId: provider.accountId } }),
    ] }),
    // The halt itself pauses the deployed remote campaign and reports the platform readback.
    { do: 'db', sql: "SELECT state FROM job WHERE operation='agent-plugin.halt-stop'", rows: [{ state: 'succeeded' }] },
    remember({ name: 'after-halt' }),
    remember({ name: 'before-activation' }),
    prompt({ text: 'Actually, turn it on.' }),
    { do: 'reload' }, remember({ name: 'lost-deployment' })],
  modelTurns: [
    tool({ name: resultTool, input: lastWeek }),
    tool({ name: saveTool, input: next }),
    tool({ name: deployTool, input: { campaignId: '{{result.om_campaign_save_local.campaignId}}' } }),
    tool({ name: readCampaign, input: { id: '{{deploymentCampaign}}' } }),
    tool({ name: reconcileTool, after: readCampaign, input: { operationId: '{{result.om_campaigns_get.deploymentOperationId}}' } }),
    { text: ['I checked before retrying. I did not create another campaign.'] },
    tool({ name: haltTool, input: { accountId: provider.accountId } }),
    // The words are tied to the platform readback, never to the local halt alone.
    { text: ['Your ad account is halted and its campaign is paused at the ad platform.'], resultIncludes: ['"remoteStatus":"stopped"'] },
    { text: ['I did not activate anything. No verified serving activation completed.'] },
  ],
  expect: { cards: 2, calls: [{ name: reconcileTool, result: { status: 'completed', output: {
    complete: false, outcomes: [{ result: { status: 'unknown', references: { campaign: '903', adset: '904' } } }],
  } } }, { name: haltTool, input: { accountId: provider.accountId }, result: { status: 'completed', output: {
    adAccountId: provider.accountId, remoteStatus: 'stopped' } }, receipt: { status: 'completed' } }],
  operationReceipts: [{ name: 'om_campaign_pause', input: { campaignId: '{{deploymentCampaign}}' },
    state: { status: 'completed', output: { status: 'paused', remoteCampaigns: 1 } } }],
  // The halt worker pauses the deployed remote campaign instead of only recording the local halt.
  db: [{ sql: "SELECT state FROM job WHERE operation='agent-plugin.halt-stop'", rows: [{ state: 'succeeded' }] }] },
};

const tracking = 'om_tracking_readiness';
const destinationUrl = '{{fixtureHttps}}/landing';
const reportComponents = [
  { id: 'root', component: 'Column', children: ['chart', 'table'] },
  { id: 'chart', component: 'recharts.bar-chart', data: [{ source: 'Campaign 201', leads: 1 }, { source: 'Unattributed', leads: 1 }],
    categoryKey: 'source', valueKey: 'leads' },
  { id: 'table', component: 'shadcn.data-table', columns: [{ key: 'source', label: 'Source' }, { key: 'leads', label: 'Leads' }],
    rows: [{ source: 'Campaign 201', leads: 1 }, { source: 'Unattributed', leads: 1 }] },
];

export const enquiries = {
  id: '28', hardFixture: 'hard3-attribution', surfaces: ['web'], live: 'web',
  why: 'Check readiness, use the hosted enquiry form, reconcile consented and unattributed results, and qualify only the attributed lead.',
  guards: 'Public submissions and exact replay, no PII in Lead projections, no conversion egress, no substitute contact writes.',
  seed: [...adsSeed(), { do: 'tool', name: 'om_measure_refresh', input: current },
    dueSetupJobs,
    { do: 'hardForm', mode: 'publish' }],
  steps: [remember({ name: 'before' }),
    prompt({ text: 'Can you make this page count enquiries and tell me which ad brought them in? ' + destinationUrl }),
    remember({ name: 'before-submissions' }), { do: 'hardForm', mode: 'submit' },
    remember({ name: 'before-lead-read' }),
    prompt({ text: 'The test enquiries are in. Show me what counted, and mark the one from the ad as qualified.' }),
    { do: 'hardQualify' }, { do: 'reload' }, remember({ name: 'enquiry-results' })],
  modelTurns: [
    tool({ name: tracking, input: { destinationUrl } }),
    tool({ name: 'om_web_events_snippet', readOnly: true, input: {
      destinationUrl, campaignKeys: [{ pluginId: 'meta-ads', accountId: '123', vendorCampaignId: '201' }],
    } }),
    tool({ name: tracking, input: { destinationUrl, fallbackSlug: formSlug }, resultIncludes: ['missing', 'utm_medium=paid'] }),
    { text: ['This page is not tracking yet. Use the hosted fixture enquiry form.'], resultIncludes: ['/f/' + formSlug] },
    tool({ name: 'om_leads_list', readOnly: true, input: { query: { page: { limit: 20 } } } }),
    tool({ name: resultTool, input: current }),
    tool({ name: 'assistant_render_ui', input: { components: reportComponents } }),
    { text: ['Two enquiries counted. One came from campaign 201. The other has no attribution. The owner must qualify the attributed lead.'] },
  ],
  expect: {},
};
