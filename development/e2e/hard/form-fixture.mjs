import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { query } from '../evidence.mjs';
import { until } from '../environment.mjs';
import { ownerTool } from '../journeys.mjs';

const Database = createRequire(new URL('../../../apps/server/package.json', import.meta.url))('better-sqlite3');
export const formSlug = 'fixture-enquiries';
const publicationId = 'fixture-enquiries-v1';
const field = { id: 'email', label: 'Email', type: 'email', required: true };

// Only arrange the CMS definition. There is no OM definition-create route.
// Publication, submission, outbox and Lead projection use their actual app entry points.
function seedDefinition({ ctx }) {
  const db = new Database(ctx.files.db, { fileMustExist: true });
  try {
    const workspace = db.prepare('SELECT workspace_id FROM workspace').get();
    const now = new Date().toISOString();
    db.prepare('INSERT INTO om_form_definitions(id,workspace_id,name,slug,fields_json,notify_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(formSlug, workspace.workspace_id, 'Fixture enquiries', formSlug, JSON.stringify([field]), '{}', now, now);
  } finally { db.close(); }
}

export async function fixtureForm({ ctx, mode }) {
  if (mode === 'seed-lead' || mode === 'publish') await publish({ ctx });
  if (mode === 'publish') return;
  if (mode === 'seed-lead') {
    await submit({ ctx, person: 'unrelated' });
    await waitForLeads({ ctx, count: 1 });
    return;
  }
  const url = await advertisedForm({ ctx });
  await submit({ ctx, url, person: 'consented', campaign: 'ck1:' + Buffer.from(JSON.stringify(['meta-ads', '123', '201'])).toString('base64url') });
  await submit({ ctx, url, person: 'unattributed' });
  await waitForLeads({ ctx, count: 2 });
  await waitForEnquiryJobs({ ctx });
}

async function publish({ ctx }) {
  seedDefinition({ ctx });
  await ownerTool({ ctx, step: { name: 'om_forms_publish', operationId: 'fixture-publish-enquiry-form', ownerChoice: 'allow',
    input: { publication: { publicationId, formDefinitionId: formSlug, slug: formSlug, version: 1,
      fields: [field], consent: [], publishedAt: Date.now() } } } });
}

async function advertisedForm({ ctx }) {
  await ownerTool({ ctx, step: { name: 'om_tracking_readiness', operationId: 'fixture-check-hosted-enquiries',
    input: { destinationUrl: ctx.sites.landing + '/landing', fallbackSlug: formSlug }, save: 'hostedEnquiries' } });
  const url = ctx.values.hostedEnquiries?.fallbackUrl;
  assert.equal(url, ctx.sites.landing + '/f/' + formSlug, 'Readiness did not advertise the isolated public form');
  return url;
}

async function submit({ ctx, person, campaign, url = ctx.session.origin + '/f/' + formSlug }) {
  const headed = ctx.session.headed === true;
  const ownBrowser = ctx.session.browser ? undefined : await chromium.launch({ env: ctx.env,
    executablePath: ctx.env.OM_E2E_CHROMIUM, headless: !headed, slowMo: headed ? 500 : 0 });
  /** @type {import('playwright-core').Browser} */
  const browser = ctx.session.browser ?? ownBrowser;
  const origin = new URL(url).origin;
  let context;
  try {
    context = await browser.newContext({ serviceWorkers: 'block', ignoreHTTPSErrors: origin === ctx.sites.landing });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    const advertised = await page.goto(url);
    assert.equal(advertised?.status(), 200, 'Advertised form URL did not serve the public form');
    assert.equal(page.url(), url, 'Advertised form URL redirected');
    if (campaign) await page.goto(url + '?campaignId=' + encodeURIComponent(campaign));
    if (campaign) await consentVisitor({ ctx, page, campaign });
    await page.getByLabel(/^Email/).fill(person + '@example.invalid');
    const body = await page.locator('form').evaluate(form => new URLSearchParams(new FormData(form)).toString());
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByRole('heading', { name: 'Received' }).waitFor({ timeout: 10_000 });
    if (campaign) {
      const repeated = await context.request.post(url, { data: body, headers: { origin, 'content-type': 'application/x-www-form-urlencoded' } });
      assert.equal(repeated.status(), 202, 'Exact form replay did not return the original receipt');
    }
  } finally {
    try { await context?.close(); } finally { await ownBrowser?.close(); }
  }
}

async function consentVisitor({ page, campaign }) {
  const result = await page.evaluate(async ({ campaignId }) => {
    const policy = '2026-10-29';
    const headers = { 'content-type': 'application/json' };
    const receipt = await fetch('/consent', { method: 'POST', headers, body: JSON.stringify({ policy, action: 'accept' }) });
    if (!receipt.ok) return { consent: receipt.status };
    const { id } = await receipt.json();
    // Same receipt-backed choice as Jini's client. Keep the public form and collector on the real HTTP path.
    const choice = { v: 1, p: policy, c: { functional: true, analytics: true, marketing: true }, t: Date.now(), a: 'accept', r: id };
    document.cookie = 'jini_choices=' + encodeURIComponent(JSON.stringify(choice)) + '; Path=/; SameSite=Lax';
    const response = await fetch('/c', { method: 'POST', headers, body: JSON.stringify({
      eventId: 'fixture-consented-landing', schema: 'om.web.landing', version: 1, source: 'first-party', name: 'landing',
      occurredAt: Date.now(), consent: true, properties: { campaignId, utm_source: 'meta-ads', utm_medium: 'paid', fbclid: 'fixture-click-201' },
    }) });
    return { consent: receipt.status, landing: response.status };
  }, { campaignId: campaign });
  assert.deepEqual(result, { consent: 201, landing: 202 }, 'Public consent and campaign landing did not complete');
}

function waitForLeads({ ctx, count }) {
  return until({ label: 'public enquiries to project to the lead inbox', check: () =>
    query({ db: ctx.files.db, sql: 'SELECT COUNT(*) AS count FROM lead' })[0].count === count });
}

/** The lead row commits before the outbox marks both intake and alert delivery succeeded. */
function waitForEnquiryJobs({ ctx }) {
  return until({ label: 'the two enquiry jobs and their alerts to finish', check: () => {
    const [row] = query({ db: ctx.files.db, sql: `SELECT
      SUM(CASE WHEN operation='forms.accept' AND state='succeeded' THEN 1 ELSE 0 END) AS intake,
      SUM(CASE WHEN operation='alerts.new_lead' AND state='succeeded' THEN 1 ELSE 0 END) AS alerts
      FROM job` });
    return row.intake === 2 && row.alerts === 2;
  } });
}

export async function qualifyAttributedLead({ ctx }) {
  const leads = query({ db: ctx.files.db, sql: "SELECT lead_id AS leadId, stage, revision, json_extract(attribution,'$.campaign.vendorCampaignId') AS campaign FROM lead" });
  const attributed = leads.find(({ campaign }) => campaign === '201');
  assert(leads.length === 2 && attributed && leads.some(({ campaign }) => campaign === null),
    'Expected two independently attributed and unattributed leads before owner handoff');
  const run = (await ctx.api({ path: '/api/tools/call', body: { name: 'om_leads_list', operationId: 'hard3-owner-inbox',
    input: { query: { page: { limit: 20 } } } } })).output;
  assert.equal(run?.items?.length, 2, 'Owner Lead inbox did not expose the two durable rows');
  assert(!JSON.stringify(run).includes('@example.invalid'), 'Lead inbox exposed contact information');
  if (attributed.stage === 'qualified') {
    (ctx.observations ??= {}).ownerHandoff = { leadId: attributed.leadId, skipped: 'already qualified' };
    return;
  }
  assert.equal(attributed.stage, 'new', 'Attributed lead moved to an unexpected stage');
  await ctx.api({ path: '/api/leads/stage', body: { leadId: attributed.leadId, expectedRevision: attributed.revision,
    to: 'qualified', changeId: 'hard3-owner-qualified' } });
  (ctx.observations ??= {}).ownerHandoff = { leadId: attributed.leadId, ownerRoute: '/api/leads/stage' };
}
