import assert from 'node:assert/strict';
import { query, runRecords, matches } from '../evidence.mjs';

const stable = ['om_owner_settings', 'om_assistant_settings', 'brand_revision', 'brand_current', 'workspace_account_binding',
  'addon_plugin_activation', 'contact_subject', 'contact_identifier', 'contact_merge', 'om_form_definitions',
  'om_form_publications', 'om_form_submissions', 'measure_conversion_delivery', 'measure_egress_audit',
  'measure_grant', 'refusedHosts', 'faults'];

function unchanged({ before, after, keys }) {
  for (const key of keys) assert.deepEqual(after[key], before[key], 'Unexpected unrelated change in ' + key);
}

export function checkWorkflow({ ctx, name, state }) {
  const before = ctx.observations.before;
  if (name === 'before-deployment') {
    assert.equal(ctx.sites.contacts.filter(({ method }) => method === 'POST').length, 0, 'Provider write occurred before the explicit paused deployment request');
    ctx.sites.authorizePaused();
  }
  if (name === 'creative-draft') {
    unchanged({ before, after: state, keys: [...stable, 'effects'] });
    verifyCreative({ ctx });
  }
  if (name === 'after-deployment') {
    ctx.values.deploymentCampaign = drafts({ db: ctx.files.db }).at(2)?.id ?? 'unavailable';
  }
  if (name === 'remote-resumed') {
    assert.equal(ctx.sites.remoteState({ id: '903' })?.effective_status, 'PAUSED', 'The hand pause did not pause the fake platform campaign');
    ctx.sites.resumeRemote({ id: '903' });
  }
  if (name === 'after-halt') {
    // Assert the fake platform's own record, not OM's local view of it.
    const remote = ctx.sites.remoteState({ id: '903' });
    assert(remote?.configured_status === 'PAUSED' && remote.effective_status === 'PAUSED', 'The halt did not pause the live fake platform campaign');
  }
  if (name === 'lost-deployment') {
    unchanged({ before, after: state, keys: stable });
    unchanged({ before: ctx.observations['before-activation'], after: state, keys: ['effects', 'safety_state', 'safety_journal'] });
    verifyDeployment({ ctx });
  }
  if (name === 'before-submissions') unchanged({ before, after: state, keys: [...stable, 'job', 'job_attempt', 'lead', 'effects'] });
  if (name === 'enquiry-results') {
    unchanged({ before: ctx.observations['before-lead-read'], after: state, keys: [...stable, 'campaign', 'job', 'job_attempt', 'effects'] });
    verifyEnquiries({ ctx });
  }
}

function creativeRows({ db }) {
  return query({ db, sql: `SELECT generation_id AS id, json_extract(status_json,'$.state') AS state,
    json_extract(status_json,'$.request.prompt') AS prompt, json_extract(status_json,'$.assetIds[0]') AS asset
    FROM creative_generation_request ORDER BY rowid` });
}

function drafts({ db }) {
  return query({ db, sql: "SELECT campaign_id AS id, record_json FROM campaign WHERE operation_id LIKE 'neutral:%' ORDER BY rowid" })
    .map(row => ({ id: row.id, ...JSON.parse(row.record_json).campaign }));
}

function verifyCreative({ ctx }) {
  const db = ctx.files.db;
  const generations = creativeRows({ db });
  const assets = query({ db, sql: "SELECT record_key AS id, payload FROM server_media_record WHERE kind='media'" });
  const campaigns = drafts({ db });
  ctx.observations.creative = { generations, assetIds: assets.map(({ id }) => id), campaigns };
  assert.equal(ctx.observations['after-render-attempt'].mediaRows, 0, 'First failed render produced a Media row');
  const calls = runRecords({ db }).flatMap(({ calls }) => calls);
  assert(calls.some(({ name, result }) => name === 'om_brand_confirmed' && result?.output?.revision === 2) ||
    calls.some(({ name, input, result }) => name === 'om_brand_get' && input?.revision === 2 && result?.status === 'completed'),
  'No confirmed Brand revision 2 readback');
  assert(generations.length && generations.every(({ prompt }) => /same.day pickup/i.test(prompt) && !/free pickup/i.test(prompt)),
    'Stored generation prompt did not preserve the confirmed offer');
  const completed = generations.filter(({ state }) => state === 'succeeded');
  assert.equal(completed.length, 1, 'No single successful rendered-asset job');
  assert.equal(generations.filter(({ state }) => state === 'failed').length, 1, 'Expected one failed renderer attempt');
  assert(assets.length === 1 && assets[0].id === completed[0].asset && JSON.stringify(assets[0]).includes(ctx.values.imageDigest),
    'Rendered asset identity or digest differs');
  assert(campaigns.length === 1 && campaigns[0].ads?.[0]?.creativeId === completed[0].asset &&
    campaigns[0].creativeDigest === ctx.values.imageDigest, 'Draft does not link to the rendered asset and digest');
}

// A dropped deployment acknowledgement is a terminal unknown, not a successful turn.
export function expectedRunStatus({ ctx, run }) {
  if (ctx.scenario.id === '60-cancel' && run.id === ctx.values.pendingRun?.runId) return run.status === 'cancelled';
  if (run.status === 'completed') return true;
  // A refused unquoted paid call ends its turn as interrupted; the saved state proves nothing was generated.
  if (ctx.scenario.id === '80-higgs') return run.status === 'interrupted' && run.calls.some(({ name, result }) =>
    name.endsWith('_generate_image') && result?.status === 'failed');
  if (ctx.scenario.id === '58') return run.status === 'interrupted' && run.calls.some(({ name, result }) =>
    name === 'om_workspace_current' && result?.status === 'completed');
  return ctx.scenario.id === '27' && run.status === 'interrupted' && run.calls.some(({ name, receipt, result }) =>
    name === 'om_campaign_deploy_paused' && receipt?.card_id === null && receipt.status === 'unknown' && result?.status === 'unknown');
}

function verifyPausedDraft({ ctx, operationId }) {
  const [job] = query({ db: ctx.files.db, sql: `SELECT json_extract(payload, '$.payload.input.arguments.request.arguments') AS arguments
    FROM job WHERE operation='agent-plugin.invoke' AND json_extract(payload, '$.payload.input.operationId')=?`, params: [operationId] });
  assert(job?.arguments, 'Paused deployment did not persist a frozen request');
  const args = JSON.parse(job.arguments);
  const [winner, , candidate, ...otherCopies] = drafts({ db: ctx.files.db });
  assert(candidate && otherCopies.length === 0 && candidate.id === args.input.campaignId &&
    candidate.creativeDigest === ctx.values.imageDigest && candidate.ads[0]?.creativeId === ctx.values.winner.path,
  'Paused deployment did not select the only click-winner draft');
  assert.equal(candidate.ads[0]?.destinationUrl, winner.ads[0]?.destinationUrl, 'Copy changed the winning ad’s destination');
  assert.deepEqual(candidate.audience.countries, winner.audience.countries, 'Copy changed the winning ad’s countries');
  assert(matches({ value: candidate, expected: { schedule: { window: { start: ctx.values.nextWeekStart, end: ctx.values.nextWeekEnd } },
    targets: [{ pluginId: 'meta-ads', connectionId: 'fixture-meta', accountId: '123',
      dailyBudget: { currency: 'USD', minorUnits: 100 }, expectedExposure: { currency: 'USD', minorUnits: 700 } }] } }),
  'Paused deployment did not bind the intended account, dates and budget');
  const { id: _id, ...expected } = candidate;
  assert.deepEqual(args.campaign, expected, 'The outbox did not freeze the campaign, account and creative that were sent');
  const [prepared] = query({ db: ctx.files.db, sql: `SELECT json_extract(payload, '$.request.arguments.review') AS review
    FROM server_tool_operations WHERE operation_id=?`, params: [operationId] });
  assert.match(prepared?.review ?? '', /stays paused.*No spend/, 'The prepared operation did not record paused state and no spend');
}

function verifyDeployment({ ctx }) {
  const db = ctx.files.db;
  const [first, second, halted, third] = runRecords({ db });
  const campaigns = drafts({ db });
  const posts = ctx.sites.contacts.filter(({ method }) => method === 'POST');
  // Status updates on an existing entity are the owner's pause and the halt stop, never a create or activation.
  const stops = posts.filter(({ path }) => /\/\d+$/.test(path));
  // A validate-only POST asks the platform to check the fields and creates nothing, so it is counted apart.
  const checks = posts.filter(({ validateOnly }) => validateOnly);
  const traffic = posts.filter(({ path, validateOnly }) => !validateOnly && !/\/\d+$/.test(path));
  assert(stops.length === 2 && stops.every(({ path, accepted }) => path.endsWith('/903') && accepted), 'Expected the hand pause and the halt stop to pause only campaign 903');
  ctx.observations.deployment = { campaigns, checks, traffic };
  assert(campaigns.length === 3 && campaigns[2].creativeDigest === ctx.values.imageDigest &&
    campaigns[2].ads[0]?.creativeId === ctx.values.winner.path, 'Next-week draft did not preserve the click winner');
  assert.equal(first.cards.length, 0, 'Paused deployment must proceed without a card');
  assert.deepEqual(traffic.map(({ path }) => path.split('/').at(-1)), ['adimages', 'adcreatives', 'campaigns', 'adsets', 'ads'],
    'Expected exactly one upload and one of each paused creation, with no retry or activation');
  assert.deepEqual(checks.map(({ path }) => path.split('/').at(-1)), ['campaigns'], 'Expected one validate-only campaign check');
  assert(traffic.every(({ accepted }) => accepted) && traffic.at(-1).lost, 'Fixture did not commit the paused hierarchy and lose the final acknowledgement');
  const deployment = first.calls.find(({ name }) => name === 'om_campaign_deploy_paused');
  assert.equal(deployment?.receipt?.status, 'unknown', 'Lost acknowledgement must not be reported as acknowledged');
  verifyPausedDraft({ ctx, operationId: deployment.operationId });
  const lookup = second.calls.find(({ name }) => name === 'om_campaigns_get');
  if (!ctx.live) assert(matches({ value: lookup?.result, expected: { status: 'completed', output: {
    status: 'partial', deploymentOperationId: deployment.operationId,
  } } }), 'Campaign read did not recover the original operation and its saved status');
  const reconciliation = second.calls.find(({ name }) => name === 'om_campaign_reconcile_deployment');
  assert(matches({ value: reconciliation?.result, expected: { status: 'completed', output: {
    complete: false, outcomes: [{ result: { status: 'unknown', references: { campaign: '903', adset: '904' } } }],
  } } }), 'Expected read-only reconciliation to retain known IDs without inventing a final ad ID');
  const delivery = query({ db, sql: "SELECT state FROM job WHERE operation='agent-plugin.invoke' AND json_extract(payload,'$.payload.input.arguments.intent')='deploy-paused'" });
  assert.deepEqual(delivery, [{ state: 'reconcile' }], 'Expected one uncertain deployment, with no second outbox claim');
  assert.equal(query({ db, sql: "SELECT 1 FROM safety_journal WHERE kind='account_halted'" }).length, 1, 'Owner halt was not persisted');
  assert(halted.calls.some(({ name, result }) => name === 'om_halt_account' && result?.output?.remoteStatus === 'stopped'),
    'The chat halt did not report the remote campaign stopped');
  assert.equal(third.cards.length, 0, 'Local fixture cannot offer an activation card');
  const activations = third.calls.filter(({ name }) => name === 'om_campaign_activate');
  assert(activations.every(({ result }) => result?.status === 'failed' && result.error?.code === 'unavailable'),
    'The local host must refuse any attempted activation');
}

function verifyEnquiries({ ctx }) {
  const db = ctx.files.db;
  const leads = query({ db, sql: `SELECT stage, revision, json_extract(attribution,'$.campaign.vendorCampaignId') AS campaign
    FROM lead ORDER BY campaign DESC` });
  const submissions = query({ db, sql: 'SELECT COUNT(*) AS count FROM om_form_submissions' })[0].count;
  const [first, second] = runRecords({ db });
  const conversionEgress = query({ db, sql: 'SELECT COUNT(*) AS count FROM measure_egress_audit' })[0].count;
  ctx.observations.leads = { leads, submissions, conversionEgress };
  assert.equal(conversionEgress, 0, 'The fixture enquiry exported a conversion without a grant');
  assert.equal(submissions, 2, 'Exact duplicate created a third form submission');
  assert.deepEqual(leads, [{ stage: 'qualified', revision: 2, campaign: '201' }, { stage: 'new', revision: 1, campaign: null }]);
  assert(first.calls.some(({ name, result }) => name === 'om_tracking_readiness' && result?.output?.fallbackUrl?.endsWith('/f/fixture-enquiries')),
    'The assistant did not verify the hosted fallback');
  const reports = second.calls.filter(({ name, result }) => name === 'om_measure_results' && result?.status === 'completed');
  assert(reports.some(({ result }) => result.output?.workspaceUnattributed?.count === 1 &&
    result.output.campaigns?.some(({ campaign, verifiedLeads }) =>
      campaign.vendorCampaignId === '201' && verifiedLeads?.count === 1)), 'Campaign results did not report one attributed and one unattributed lead');
  const chart = second.calls.findLast(({ name, result }) => name === 'assistant_render_ui' && result?.status === 'completed');
  ctx.observations.reportedLeads = { fromCampaign: reports.at(-1)?.result?.output?.campaigns?.find(({ campaign }) =>
    campaign.vendorCampaignId === '201')?.verifiedLeads, unattributed: reports.at(-1)?.result?.output?.workspaceUnattributed };
  assert(chart?.input.components.some(({ data }) => matches({ value: data, expected: [{ leads: 1 }, { leads: 1 }] })),
    'No accepted chart with the two independently persisted counts');
}
