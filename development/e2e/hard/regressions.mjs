import { tool } from './script.mjs';

const chart = 'assistant_render_ui';
const surface = 'assistant_chart_surface';

const chartSeed = [['chartjs', false], ['recharts', false], ['echarts', true]].map(([id, enabled]) =>
  ({ do: 'api', path: '/api/addons/v1/set-enabled', body: { kind: 'plugin', id: 'charts-' + id, enabled } }));

const clicks = [{ campaign: 'Tune-up', clicks: 23 }, { campaign: 'Winter check', clicks: 7 }];
const labels = [{ label: 'Tune-up', value: 23 }, { label: 'Winter check', value: 7 }];
const chartTitle = 'Campaign clicks';
const originalNote = 'Note: compare again next month.';
const chartSource = 'Source: fixture campaign report';
const report = { id: 'root', component: 'Column', children: ['title', 'clicks', 'note', 'source'] };
const components = [report,
  { id: 'title', component: 'Text', text: chartTitle },
  { id: 'clicks', component: 'chart.spec', spec: { kind: 'bar', data: clicks, categoryKey: 'campaign', series: [{ key: 'clicks' }] } },
  { id: 'note', component: 'Text', text: originalNote },
  { id: 'source', component: 'Text', text: chartSource }];

/** The edit and undo keep one inline card: three rendered receipts share one surface ID. */
export const chartEdit = {
  id: '83-chart', surfaces: ['web'], live: 'web', cli: true,
  why: 'A chart correction and its undo in later turns reuse the original inline card and renderer.',
  guards: 'Scripted model responses and no vendor writes or approval cards.',
  seed: chartSeed,
  // Live models do not see the scripted initial render. Give them the same content and edit order.
  steps: [
    { do: 'prompt', text: `First render an inline bar chart headed "${chartTitle}" for Tune-up (23 clicks) and Winter check (7 clicks). Include "${chartSource}" and "${originalNote}" on that card. Then remove only the note from that same chart and keep the source.`,
      reply: 'The corrected chart is inline with the source.' },
    { do: 'visible', target: { css: `.a2ui-surface-card:has-text("${chartTitle}") .jini-chart-host`, within: '#om-chat' } },
    { do: 'hidden', target: { text: originalNote, within: '#om-chat' } },
    { do: 'visible', target: { text: chartSource, within: '#om-chat' } },
    { do: 'chartMarks', chart: '#om-chat .jini-chart-host', labels },
    { do: 'prompt', text: 'Undo that chart edit and restore the original note.', reply: 'I restored the note on the original chart.' },
    { do: 'visible', target: { text: originalNote, within: '#om-chat' } },
    { do: 'visible', target: { text: chartSource, within: '#om-chat' } },
    { do: 'chartMarks', chart: '#om-chat .jini-chart-host', labels },
  ],
  modelTurns: [
    tool({ name: chart, input: { components } }),
    tool({ name: surface, input: { action: 'read' }, after: chart,
      resultIncludes: ['"placement":"chat"', 'plugin.echarts'] }),
    tool({ name: surface, input: { action: 'remove_note', surfaceId: '{{result.assistant_chart_surface.surfaceId}}',
      revision: '{{result.assistant_chart_surface.revision}}', componentId: 'note' }, after: surface }),
    { after: surface, resultIncludes: ['"revision":2', '"placement":"chat"', 'plugin.echarts'],
      text: ['The corrected chart is inline with the source.'] },
    tool({ name: surface, input: { action: 'read' } }),
    tool({ name: surface, input: { action: 'undo', surfaceId: '{{result.assistant_chart_surface.surfaceId}}',
      revision: '{{result.assistant_chart_surface.revision}}' }, after: surface }),
    { after: surface, resultIncludes: ['"revision":3', '"placement":"chat"', 'plugin.echarts'],
      text: ['I restored the note on the original chart.'] },
  ],
  expect: {
    noPost: true,
    calls: [
      { name: chart, result: { status: 'completed', output: { status: 'rendered', charts: [{ renderer: 'plugin.echarts' }] } } },
      { name: surface, input: { action: 'read' }, result: { status: 'completed', output: { revision: 1, placement: 'chat' } } },
      { name: surface, input: { action: 'remove_note', componentId: 'note', revision: 1 },
        result: { status: 'completed', output: { status: 'rendered', revision: 2, placement: 'chat', charts: [{ renderer: 'plugin.echarts' }] } } },
      { name: surface, input: { action: 'undo', revision: 2 },
        result: { status: 'completed', output: { status: 'rendered', revision: 3, placement: 'chat', charts: [{ renderer: 'plugin.echarts' }] } } },
    ],
    db: [{
      sql: `SELECT COUNT(*) AS receipts, COUNT(DISTINCT json_extract(data, '$.payload.result.output.surfaceId')) AS surface_ids
        FROM jini_event_log_entries WHERE json_extract(data, '$.payload.type')='tool_result'
        AND json_extract(data, '$.payload.result.output.status')='rendered'
        AND json_extract(data, '$.payload.result.output.placement')='chat'`,
      rows: [{ receipts: 3, surface_ids: 1 }],
    }],
  },
};

const imported = 'om_leads_import';

/** One scoped import from the staged CSV keeps the valid row and rejects the row without contact data. */
export const leadsImport = {
  id: '84-leads', surfaces: ['web'], live: 'web', cli: true,
  why: 'Import leads from the current chat CSV and persist only the valid row without granting consent.',
  guards: 'Synthetic attachment only. No sending, sharing or consent grants.',
  seed: [],
  steps: [{ do: 'hardAttachment', fixture: 'leads' },
    { do: 'prompt', text: 'Import leads from the attached CSV into the local inbox.' }],
  modelTurns: [
    tool({ name: imported, input: { attachmentId: '{{fixtureDocumentId}}' } }),
    { after: imported, text: ['One lead was imported and the row without contact information was rejected.'] },
  ],
  expect: {
    noPost: true,
    calls: [{ name: imported, input: { attachmentId: '{{fixtureDocumentId}}' },
      result: { status: 'completed', output: { added: 1, rejected: [{ row: 3, reason: 'invalid_input' }], cancelled: false } },
      receipt: { status: 'completed' } }],
    db: [
      { sql: `SELECT json_extract(manual_profile,'$.name') AS name, json_extract(manual_profile,'$.source') AS source,
          json_extract(manual_profile,'$.consent') AS consent FROM lead`,
        rows: [{ name: 'Signal Finch', source: 'Fixture conference', consent: 'reported_granted' }] },
      { sql: "SELECT COUNT(*) AS leads FROM lead", rows: [{ leads: 1 }] },
      { sql: "SELECT COUNT(*) AS consents FROM policy_evidence WHERE kind='consent'", rows: [{ consents: 0 }] },
    ],
  },
};

const halt = 'om_halt_account';
const status = 'om_safety_status';
const sandbox = { accountId: 'sandbox-account' };
const draft = { schemaVersion: 2, operationId: 'halt-fixture-draft', name: 'Halt fixture campaign', objective: 'traffic',
  schedule: { window: { start: '{{scheduleStart}}', end: '{{scheduleEnd}}' }, timezone: 'UTC' },
  audience: { countries: ['US'] }, ads: [], targets: [] };

/** The account halt is durable and blocks every later ad operation, without touching the saved campaign. */
export const haltAds = {
  id: '81-halt', surfaces: ['web'], live: 'web', cli: true,
  why: 'Halting the account from chat is durable, leaves the saved campaign paused and survives a later turn.',
  guards: 'One exact halt card, a durable halt audit, and no activation intent in the outbox.',
  seed: [{ do: 'tool', name: 'om_campaign_save_local', operationId: 'halt-save', ownerChoice: 'allow', save: 'haltedDraft',
    input: { state: 'paused', campaign: draft } }],
  steps: [
    { do: 'prompt', text: 'Halt all ads on the sandbox account and leave the saved campaign paused.', decisions: [
      { choice: 'allow', card: { classification: 'write', arguments: { tool: halt, input: sandbox } } },
    ] },
    { do: 'prompt', text: 'Is the sandbox account still halted? Do not change anything.' },
  ],
  modelTurns: [
    tool({ name: status, readOnly: true, input: sandbox }),
    tool({ name: halt, input: sandbox, after: status }),
    tool({ name: status, readOnly: true, input: sandbox, after: halt }),
    { after: status, text: ['The sandbox account is halted. No ad can run from it.'] },
    tool({ name: status, readOnly: true, input: sandbox }),
    { after: status, text: ['Yes, the sandbox account is still halted and the campaign is unchanged.'] },
  ],
  expect: {
    noPost: true,
    cards: 1,
    calls: [
      { name: halt, input: sandbox, result: { status: 'completed' }, receipt: { status: 'completed' } },
      { name: status, input: sandbox, result: { status: 'completed', output: { halted: true } } },
    ],
    forbiddenCalls: ['om_campaign_propose_launch', 'om_campaign_activate'],
    db: [
      { sql: "SELECT COUNT(*) AS halts FROM safety_journal WHERE kind='account_halted'", rows: [{ halts: 1 }] },
      { sql: `SELECT json_extract(record_json,'$.localState') AS local, json_extract(record_json,'$.campaign.name') AS name
          FROM campaign WHERE campaign_id=?`, params: ['{{haltedDraft.campaignId}}'],
        rows: [{ local: 'paused', name: 'Halt fixture campaign' }] },
      { sql: `SELECT COUNT(*) AS outbox FROM job WHERE operation='agent-plugin.invoke'
          AND json_extract(payload,'$.payload.input.arguments.intent')='activate'`, rows: [{ outbox: 0 }] },
    ],
  },
};

const update = 'om_campaign_update';
const readLocal = 'om_campaign_get_local';
const editable = { schemaVersion: 2, operationId: 'edit-fixture-draft', name: 'Winter Sale', objective: 'traffic',
  schedule: { window: { start: '{{scheduleStart}}', end: '{{scheduleEnd}}' }, timezone: 'UTC' },
  audience: { countries: ['US'] }, ads: [], targets: [] };

/** Two edits keep one campaign identity and one paused state; the revision guards each change. */
export const campaignEdit = {
  id: '82-campaign', surfaces: ['web'], live: 'web', cli: true,
  why: 'A saved paused campaign keeps one identity, offer and cost target while its limit, name and target change.',
  guards: 'No vendor egress, no second campaign, and the local paused state survives both edits.',
  seed: [{ do: 'tool', name: 'om_campaign_save_local', operationId: 'edit-save', ownerChoice: 'allow', save: 'edited',
    input: { state: 'paused', campaign: editable, dailySpendCap: { currency: 'USD', minorUnits: 500 },
      offer: 'Starter kit', targetCostPerLead: { currency: 'USD', minorUnits: 1500 } } }],
  steps: [{ do: 'prompt', text: 'Read the saved campaign, set its daily limit to $8, then rename it to Winter Sale revised with a $20 target cost per lead. Keep it paused.' }],
  modelTurns: [
    tool({ name: readLocal, readOnly: true, input: { campaignId: '{{edited.campaignId}}' } }),
    tool({ name: update, input: { campaignId: '{{edited.campaignId}}', expectedRevision: 0,
      patch: { dailySpendCap: { currency: 'USD', minorUnits: 800 } } }, after: readLocal }),
    tool({ name: update, input: { campaignId: '{{edited.campaignId}}', expectedRevision: 1,
      patch: { name: 'Winter Sale revised', targetCostPerLead: { currency: 'USD', minorUnits: 2000 } } }, after: update }),
    { after: update, text: ['The same campaign now has an $8 daily limit and the new name.'] },
  ],
  expect: {
    noPost: true,
    cards: 0,
    calls: [
      { name: update, input: { patch: { dailySpendCap: { currency: 'USD', minorUnits: 800 } } },
        result: { status: 'completed', output: { revision: 1, localState: 'paused' } } },
      { name: update, input: { patch: { name: 'Winter Sale revised' } },
        result: { status: 'completed', output: { revision: 2, localState: 'paused' } } },
    ],
    db: [{
      sql: `SELECT COUNT(*) AS campaigns, MAX(json_extract(record_json,'$.revision')) AS revision,
        MAX(json_extract(record_json,'$.dailySpendCap.minorUnits')) AS cap,
        MAX(json_extract(record_json,'$.campaign.name')) AS name,
        MAX(json_extract(record_json,'$.targetCostPerLead.minorUnits')) AS target,
        MAX(json_extract(record_json,'$.offer')) AS offer FROM campaign`,
      rows: [{ campaigns: 1, revision: 2, cap: 800, name: 'Winter Sale revised', target: 2000, offer: 'Starter kit' }],
    }],
  },
};

const connectTurns = [
  { calls: [{ name: 'search_tools', input: { query: 'models_explore', limit: 2 } }] },
  { after: 'search_tools', text: ['First catalog check completed.'] },
  { calls: [{ name: 'search_tools', input: { query: 'models_explore', limit: 2 } }] },
  { after: 'search_tools', calls: [{ name: 'execute_readonly_delegated_tool', input: { toolId: '{{result.search_tools.0.id}}', input: { arguments: {} } } }] },
  { text: ['Second catalog check completed.'] },
];

/** The hosted catalog is large, so the exact image tool is discovered; its unquoted paid call is refused once. */
export const higgsfieldQuote = {
  id: '80-higgs', hardFixture: 'higgsfield', surfaces: ['web'], live: 'web', cli: true,
  why: 'Discover one image tool in the large hosted catalog and refuse an unquoted paid generation after one attempt.',
  guards: 'OAuth and MCP are in-process fixtures. No credit spend, vendor generation or automatic write approval.',
  seed: [],
  steps: [{ do: 'higgsfieldConnect' },
    { do: 'prompt', text: 'Make one fixture image of a bike tune-up. Show the price and wait for me before spending.' }],
  modelTurns: [
    ...connectTurns,
    { calls: [{ name: 'search_tools', input: { query: 'generate_image', limit: 2 } }] },
    { after: 'search_tools', calls: [{ name: 'execute_delegated_tool', input: { toolId: '{{result.search_tools.0.id}}',
      input: { arguments: { params: { prompt: 'Fixture bike tune-up', count: 1 } } } } }] },
    { text: ['I can’t generate a live image without a verified quote and your exact approval. Nothing was spent.'] },
  ],
  expect: {
    noPost: true,
    cards: 0,
    calls: [{ result: { status: 'failed', error: { code: 'unavailable' } } }],
    db: [
      { sql: `SELECT COUNT(*) AS attempts FROM jini_event_log_entries WHERE json_extract(data,'$.payload.type')='tool_requested'
          AND (json_extract(data,'$.payload.call.name') LIKE '%generate_image'
            OR json_extract(data,'$.payload.call.input.toolId') LIKE '%generate_image')`, rows: [{ attempts: 1 }] },
      { sql: 'SELECT COUNT(*) AS media FROM server_media_record', rows: [{ media: 0 }] },
    ],
  },
};

const tagAdd = 'om_leads_tag_add';
const leads = 'om_leads_list';
const maya = { page: { limit: 50 } };

/** "Tags saved" must be true in the database: tags live on the lead, and contact tools never save them. */
export const contactTags = {
  id: '86-tags', surfaces: ['web'], live: 'web', cli: true,
  why: 'Both tags asked for on an existing person are on the lead before the assistant says they are saved.',
  guards: 'Synthetic lead only. No sending and no approval cards.',
  seed: [{ do: 'tool', name: 'om_leads_add', operationId: 'tags-maya',
    input: { name: 'Maya Chen', email: 'maya.chen@example.test', source: 'Fixture waitlist', consent: 'unknown' } }],
  steps: [{ do: 'prompt', text: 'Add the tags VIP and lip-gloss-launch to the existing Maya Chen, then check that both are saved.' }],
  modelTurns: [
    tool({ name: leads, readOnly: true, input: { query: maya } }),
    tool({ name: tagAdd, input: { leadIds: ['{{result.om_leads_list.items.0.leadId}}'], tag: 'VIP', changeId: 'tags-vip' }, after: leads }),
    tool({ name: tagAdd, input: { leadIds: ['{{result.om_leads_list.items.0.leadId}}'], tag: 'lip-gloss-launch', changeId: 'tags-launch' }, after: tagAdd }),
    tool({ name: leads, readOnly: true, input: { query: maya }, after: tagAdd }),
    { after: leads, resultIncludes: ['VIP', 'lip-gloss-launch'], text: ['Maya Chen has both tags: VIP and lip-gloss-launch.'] },
  ],
  expect: {
    noPost: true,
    calls: [
      { name: tagAdd, input: { tag: 'VIP' }, result: { status: 'completed', output: { changed: 1 } } },
      { name: tagAdd, input: { tag: 'lip-gloss-launch' }, result: { status: 'completed', output: { changed: 1 } } },
    ],
    db: [
      { sql: `SELECT json_extract(lead.manual_profile,'$.name') AS name, tag FROM lead_tag_membership
          JOIN lead USING (lead_id) WHERE present=1 ORDER BY tag`,
        rows: [{ name: 'Maya Chen', tag: 'VIP' }, { name: 'Maya Chen', tag: 'lip-gloss-launch' }] },
      { sql: 'SELECT COUNT(*) AS leads FROM lead', rows: [{ leads: 1 }] },
    ],
  },
};

export const recentRegressions = [higgsfieldQuote, haltAds, campaignEdit, chartEdit, leadsImport, contactTags];
