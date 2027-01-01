import { audienceMember } from './audience-witness.mjs';
import { playgroundReport } from './playground-report.mjs';
import { receiptPdf } from './f10-receipt-fixture.mjs';
import { formPdf } from './office-fixture.mjs';
import assert from 'node:assert/strict';
import { access, readdir, readFile, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { chatDocumentMaxBytes, studioNavigationTargetSchema } from '@open-marketing/contracts';
import { prompt, writePromptValues } from './chat.mjs';
import { assertWithinClocks } from './budget.mjs';
import { desktopLifecycle } from './desktop.mjs';
import { until } from './environment.mjs';
import { assertCalls, dig, inScriptOrder, matches, query, runRecords } from './evidence.mjs';
import { alternateImage, png } from './fake-services/sites.mjs';
import { substitute } from './model.mjs';
import { catalog, ownerHandoff, ownerTool, watch, watchSurfaces, apiKeys, branding, chromeReady, chromeWitness } from './journeys.mjs';
import { checkTurn, checkpoint, holdCheckpoint, settleAssistantSettings } from './checkpoints.mjs';
import { hardScenarios } from './hard/scenarios.mjs';
import { expectedRunStatus } from './hard/workflow-evidence.mjs';
import { exerciseCoverage } from './coverage.mjs';
import { chartMarks, screenshotFreeDock, terminalComposition } from './demo-witness.mjs';
import { visualSweep } from './visual-sweep.mjs';
import { pagePhotoWitness } from './page-photo-witness.mjs';
import { pickerWitness } from './picker-fixture.mjs';
import { backendFallback, fixtureSubmission, handoffRun, newChat, taskTabIsolation } from './browser-trust-witness.mjs';
import { keyPortal, keysUi, secureClear } from './connection-witness.mjs';
import { connectMatrix } from './connection-matrix.mjs';
import { faultWitness } from './fault-witness.mjs';
import { higgsfieldConnect } from './higgsfield-witness.mjs';
import { copyToolCatalog, rememberOperationEvidence, rememberToolEvidence } from './tool-coverage/om-evidence.mjs';
import { startupWitness } from './startup-witness.mjs';
import { loginRecovery } from './owner-recovery.mjs';
import { compareWatch } from './watch-witness.mjs';
import { advanceHardClock, hardAttachment, hardWitness } from './hard/witness.mjs';
import { fixtureForm, qualifyAttributedLead } from './hard/form-fixture.mjs';
import { verifyAnalytics } from './hard/analytics-evidence.mjs';
import { seedAlert } from './fake-services/alert.mjs';

const text = z.string().min(1).max(4096);
const selector = z.object({ role: text.optional(), name: text.optional(), label: text.optional(), text: text.optional(),
  handle: text.optional(), css: text.optional(), within: text.optional() }).strict();
const projection = z.object({ sql: text, params: z.array(z.json()).optional(), rows: z.array(z.json()) });
const decision = z.object({ pendingDb: projection.optional(), choice: z.enum(['allow', 'cancel']), fixtureSubmit: z.literal(true).optional(), labels: z.array(text).max(12).optional(), exact: z.boolean().optional(), hostOperationId: z.literal(true).optional(), optional: z.boolean().optional(), advanceMs: z.literal(345000).optional(), card: z.object({
  classification: z.enum(['write', 'destructive', 'spend']),
  arguments: z.object({ tool: text, input: z.union([z.record(z.string(), z.json()), z.literal('{{review}}')]) }).passthrough(),
}).passthrough() }).strict();
const action = z.discriminatedUnion('do', [
  z.object({ do: z.literal('prompt'), text, saveReview: text.optional(), reply: text.optional(), useDraft: z.literal(true).optional(), facts: z.array(text).optional(),
    decisions: z.array(decision).optional(),
    checkpoint: z.object({ calls: z.array(z.json()), required: z.array(z.json()).optional(),
      changes: z.record(z.string(), z.json()).optional(), question: z.array(text).optional(), noQuestion: z.literal(true).optional() }).optional(),
    approvalInCanvas: z.literal(true).optional(), withoutScreen: z.literal(true).optional(),
    midstream: z.object({ first: text.optional(), rememberDraft: text.optional(), status: z.literal(true).optional(), layout: z.boolean().optional(), reload: z.boolean().optional(), dropStartReceipt: z.boolean().optional() }).optional() }).strict(),
  z.object({ do: z.literal('click'), target: selector }),
  z.object({ do: z.literal('press'), target: selector, key: z.literal('Enter') }),
  z.object({ do: z.literal('viewport'), width: z.number().int().min(320).max(1600) }),
  z.object({ do: z.literal('saveSelection'), target: selector, save: text }),
  z.object({ do: z.literal('visible'), target: selector }),
  z.object({ do: z.literal('count'), target: selector, value: z.number().int().nonnegative() }),
  z.object({ do: z.literal('navigate'), route: studioNavigationTargetSchema }),
  z.object({ do: z.literal('focused'), target: selector }),
  z.object({ do: z.literal('hidden'), target: selector }),
  z.object({ do: z.literal('decodeImage'), target: selector }),
  z.object({ do: z.literal('playVideo'), target: selector }),
  z.object({ do: z.literal('checked'), target: selector, value: z.boolean() }),
  z.object({ do: z.literal('fill'), target: selector, value: text }),
  z.object({ do: z.literal('reload') }),
  z.object({ do: z.literal('restart') }),
  z.object({ do: z.literal('value'), target: selector, value: text }),
  z.object({ do: z.literal('deviceValue'), key: z.enum(['om.chat-display.v1', 'om.appearance.v1']), value: text }),
  z.object({ do: z.literal('upload'), target: selector, name: text, fixture: z.enum(['e2e-video.mp4', 'alternate-image', 'invalid-pdf', 'damaged-pdf', 'oversized-pdf', 'receipt-pdf']).optional() }),
  z.object({ do: z.literal('fixtureLocalImage') }),
  z.object({ do: z.literal('fixtureLocalVideo') }),
  z.object({ do: z.literal('fixtureUpload'), save: text, name: text.optional(), alternate: z.boolean().optional(), fixture: z.literal('form-pdf').optional() }),
  z.object({ do: z.literal('api'), path: text, body: z.json().optional(), expect: z.json().optional(), save: text.optional() }),
  z.object({ do: z.literal('backgroundPrompt'), text, save: text }),
  z.object({ do: z.literal('tool'), name: text, input: z.json(), save: text.optional(), operationId: text.optional(), ownerChoice: z.literal('allow').optional() }),
  z.object({ do: z.literal('catalog') }),
  z.object({ do: z.literal('watch') }),
  z.object({ do: z.literal('keys') }),
  z.object({ do: z.literal('branding') }),
  z.object({ do: z.literal('desktopLifecycle') }),
  z.object({ do: z.literal('handoff'), path: z.enum(['/sign-in', '/captcha', '/reports?page=2']) }),
  z.object({ do: z.literal('chrome') }),
  z.object({ do: z.literal('chromeReady') }),
  z.object({ do: z.literal('coverage') }),
  z.object({ do: z.literal('visualSweep'), dark: z.boolean() }),
  z.object({ do: z.literal('playgroundReport') }),
  z.object({ do: z.literal('pagePhotoWitness'), caption: text.optional() }),
  z.object({ do: z.literal('chartMarks'), chart: text, labels: z.array(z.object({ label: text, value: z.number() })).max(8) }),
  z.object({ do: z.literal('dockLayout') }),
  z.object({ do: z.literal('pickerWitness') }),
  z.object({ do: z.literal('audienceMember') }),
  z.object({ do: z.literal('longDrafts') }),
  z.object({ do: z.literal('backendFallback') }),
  z.object({ do: z.literal('newChat') }),
  z.object({ do: z.literal('taskTabIsolation') }),
  z.object({ do: z.literal('handoffRun') }),
  z.object({ do: z.literal('compareWatch') }),
  z.object({ do: z.literal('connectorFixtureConsent') }),
  z.object({ do: z.literal('connectMatrix'), pluginId: text.optional(), missingClient: z.enum(['meta-ads', 'google-ads', 'linkedin-ads']).optional() }),
  z.object({ do: z.literal('keysUi') }),
  z.object({ do: z.literal('secureClear') }),
  z.object({ do: z.literal('keyPortal') }),
  z.object({ do: z.literal('faultWitness') }),
  z.object({ do: z.literal('higgsfieldConnect') }),
  z.object({ do: z.literal('loginRecovery') }),
  z.object({ do: z.literal('startupTiming') }),
  z.object({ do: z.literal('toolCoverageCatalog') }),
  z.object({ do: z.literal('fixtureAlert') }),
  z.object({ do: z.literal('fixtureSubmission'), path: z.literal('/browser-trust/submitted') }),
  z.object({ do: z.literal('watchSurfaces') }),
  z.object({ do: z.literal('terminalComposition') }),
  z.object({ do: z.literal('verifyAnalytics') }),
  z.object({ do: z.literal('hold') }),
  z.object({ do: z.literal('hardWitness'), name: text }),
  z.object({ do: z.literal('hardClock') }),
  z.object({ do: z.literal('hardAttachment'), fixture: z.literal('leads').optional() }),
  z.object({ do: z.literal('hardQualify') }),
  z.object({ do: z.literal('hardForm'), mode: z.enum(['seed-lead', 'publish', 'submit']) }),
  projection.extend({ do: z.literal('db') }),
]);

const turn = z.object({ calls: z.array(z.object({ name: text, input: z.json() })).max(8).optional(),
  text: z.array(text).max(20).optional(), hold: z.boolean().optional(), failAfterHold: z.literal(true).optional(), unpriced: z.boolean().optional(), after: text.optional(), waitFor: text.optional(),
  promptIncludes: text.optional(), resultIncludes: z.array(text).optional() })
  // The agent withholds a trailing character that could start its hex run credential until more text arrives.
  .refine(({ hold, text: pieces }) => !hold || !/[0-9a-f]$/.test(pieces?.[0] ?? ''), 'A held first piece must not end in a hex digit');
const list = z.array(text).max(40).default([]);
const scenario = z.object({
  id: z.string().regex(/^\d\d(?:-[a-z]+)?$/), why: text, guards: text, knownRed: text.optional(), knownRedReason: text.optional(), quarantine: text.optional(), cli: z.literal(true).optional(), ainsep: z.literal('absent').optional(), hardFixture: z.enum(['browser-trust', 'higgsfield', 'analytics', 'single', 'dual', 'hard3-creative', 'hard3-deployment', 'hard3-attribution', 'hard3-organic', 'hard3-leads']).optional(),
  long: z.object({ turns: z.number().int().positive(), minutes: z.number().int().positive() }).strict().optional(),
  surfaces: z.array(z.enum(['web', 'desktop'])).min(1).max(2), live: z.union([z.literal(false), z.enum(['web', 'desktop'])]),
  seed: z.array(action).max(20), steps: z.array(action).min(1).max(60), modelTurns: z.array(turn).max(80),
  expect: z.object({ calls: z.array(z.json()).max(60).default([]), forbiddenCalls: list, forbidText: list, forbidAsk: list,
    operationReceipts: z.array(z.object({ name: text, input: z.record(z.string(), z.json()).optional(),
      state: z.discriminatedUnion('status', [
        z.object({ status: z.literal('completed'), output: z.json() }),
        z.object({ status: z.literal('cancelled') }),
      ]) })).max(15).default([]),
    cards: z.number().int().nonnegative().default(0), db: z.array(projection).max(15).default([]),
    guidance: list, companion: z.boolean().optional(), ui: z.array(selector).max(20).default([]), traffic: list, noPost: z.literal(true).optional(), reopenReply: z.boolean().optional() }),
}).strict();

export async function loadScenarios({ directory }) {
  const names = (await readdir(directory)).filter(name => name.endsWith('.json')).sort();
  const files = await Promise.all(names.map(async name => JSON.parse(await readFile(join(directory, name), 'utf8'))));
  const loaded = [...files, ...hardScenarios].map(entry => scenario.parse(entry));
  assert.equal(new Set(loaded.map(entry => entry.id)).size, loaded.length, 'Duplicate scenario ID');
  return loaded;
}

/** @param {{ page: import('playwright-core').Page, target: Record<string, string> }} required @returns {import('playwright-core').Locator} */
function locate({ page, target }) {
  const within = target.within ? page.locator(target.within) : page;
  if (target.role) return within.getByRole(target.role, { name: target.name, exact: true });
  if (target.label) return within.getByLabel(target.label, { exact: true });
  if (target.text) return within.getByText(target.text, { exact: true });
  if (target.handle) return within.locator('[data-agent-element=' + JSON.stringify(target.handle) + ']');
  assert(target.css, 'Missing accessible selector or DOM attribute');
  return within.locator(target.css);
}

function valueOf({ ctx, key }) {
  const [first, ...tail] = key.split('.');
  if (first === 'call') return callOperationId({ ctx, name: tail.join('.') });
  const value = dig({ value: ctx.values[first], keys: tail });
  assert(value !== undefined, 'Missing scenario value ' + key);
  return value;
}

function callOperationId({ ctx, name }) {
  const calls = runRecords({ db: ctx.files.db }).flatMap(run => run.calls).filter(call => call.name === name);
  assert.equal(calls.length, 1, 'Expected one recorded call for ' + name);
  return calls[0].operationId;
}

async function uploadFixture({ fixture }) {
  switch (fixture) {
    case 'e2e-video.mp4': return { mimeType: 'video/mp4', buffer: await readFile(new URL('./fixtures/e2e-video.mp4', import.meta.url)) };
    case 'invalid-pdf': return { mimeType: 'application/pdf', buffer: Buffer.from('This file is missing a PDF header.') };
    case 'damaged-pdf': return { mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj garbage\n%%EOF\n') };
    case 'receipt-pdf': return { mimeType: 'application/pdf', buffer: receiptPdf() };
    default: return { mimeType: 'image/png', buffer: fixture === 'alternate-image' ? alternateImage : png };
  }
}

function fixtureBytes({ step }) {
  if (step.fixture === 'form-pdf') return formPdf();
  return step.alternate ? alternateImage : png;
}

async function uploadScenarioFile({ ctx, target, step }) {
  const input = target.and(ctx.session.page.locator(':enabled'));
  if (step.fixture !== 'oversized-pdf') return input.setInputFiles({ name: step.name, ...await uploadFixture({ fixture: step.fixture }) });
  const path = join(ctx.base, 'oversized.pdf');
  await writeFile(path, receiptPdf());
  await truncate(path, chatDocumentMaxBytes + 1);
  return input.setInputFiles(path);
}

export async function perform({ ctx, step: raw }) {
  assertWithinClocks();
  const step = substitute({ value: raw, lookup: ({ key }) => valueOf({ ctx, key }) });
  /** @type {import('playwright-core').Page} */
  const page = ctx.session.page;
  const target = step.target ? locate({ page, target: step.target }) : undefined;
  switch (step.do) {
    case 'prompt': return promptStep({ ctx, step });
    case 'click': return target.click();
    case 'press': return target.press(step.key);
    case 'viewport': return page.setViewportSize({ width: step.width, height: 900 });
    case 'saveSelection': return saveSelection({ ctx, step, target });
    case 'visible': return target.waitFor();
    case 'count': return until({ label: 'element count ' + step.value, check: async () => await target.count() === step.value });
    case 'navigate': return page.goto(new URL('#' + step.route, page.url()).href);
    case 'focused': return until({ label: 'composer focus', check: () => target.evaluate(element => element === element.ownerDocument.activeElement) });
    case 'hidden': return target.waitFor({ state: 'hidden' });
    case 'decodeImage': return target.evaluate(/** @param {HTMLImageElement} image */ async image => { await image.decode(); });
    case 'playVideo': return playVideo({ target });
    case 'checked': return until({ check: async () => (await target.getAttribute('aria-checked')) === String(step.value), label: 'toggle state' });
    case 'fill': return target.fill(step.value);
    case 'reload': return page.reload();
    case 'restart': return restart({ ctx });
    case 'value': return until({ check: async () => await target.inputValue() === step.value, label: 'saved form value' });
    case 'deviceValue': return until({ check: async () => await page.evaluate(key => localStorage.getItem(key), step.key) === step.value, label: 'saved device setting' });
    case 'upload': return uploadScenarioFile({ ctx, target, step });
    case 'fixtureLocalImage': {
      const path = join(ctx.state, 'fixture-local-image.png');
      await writeFile(path, png, { mode: 0o600 });
      ctx.values.localImage = path;
      return;
    }
    case 'fixtureLocalVideo': {
      const path = join(ctx.state, 'fixture-local-video.mp4');
      await writeFile(path, await readFile(new URL('./fixtures/e2e-video.mp4', import.meta.url)), { mode: 0o600 });
      ctx.values.localVideo = path;
      return;
    }
    case 'fixtureUpload': ctx.values[step.save] = await ctx.api({ path: '/api/attachments?name=' + encodeURIComponent(step.name ?? 'e2e-draft.png'), body: fixtureBytes({ step }) }); return;
    case 'api': return apiStep({ ctx, step });
    case 'backgroundPrompt': return startBackgroundPrompt({ ctx, step });
    case 'tool': return ownerTool({ ctx, step });
    case 'catalog': return catalog({ ctx });
    case 'watch': return watch({ page });
    case 'keys': return apiKeys({ ctx });
    case 'branding': return branding({ page });
    case 'desktopLifecycle': ctx.session = await desktopLifecycle({ session: ctx.session, launch: ctx.launch }); return;
    case 'handoff': return ownerHandoff({ ctx, path: step.path });
    case 'chrome': return chromeWitness({ ctx });
    case 'chromeReady': return chromeReady({ ctx });
    case 'coverage': return exerciseCoverage({ ctx });
    case 'visualSweep': return visualSweep({ ctx, dark: step.dark });
    case 'playgroundReport': return playgroundReport({ ctx });
    case 'pagePhotoWitness': return pagePhotoWitness({ ctx, caption: step.caption });
    case 'chartMarks': return chartMarks({ page, target: step.chart, labels: step.labels });
    case 'dockLayout': return screenshotFreeDock({ page });
    case 'pickerWitness': return pickerWitness({ ctx });
    case 'audienceMember': return audienceMember({ ctx });
    case 'longDrafts': return longDrafts({ ctx });
    case 'backendFallback': return backendFallback({ ctx });
    case 'newChat': return newChat({ page });
    case 'taskTabIsolation': return taskTabIsolation({ ctx });
    case 'handoffRun': return handoffRun({ ctx });
    case 'compareWatch': return compareWatch({ ctx });
    case 'connectorFixtureConsent': return (await import('./fake-services/hosted-connectors.mjs')).completeHostedConnectorFixture({ ctx });
    case 'connectMatrix': return connectMatrix({ ctx, missingClient: step.missingClient, pluginId: step.pluginId });
    case 'keysUi': return keysUi({ ctx });
    case 'secureClear': return secureClear({ ctx });
    case 'keyPortal': return keyPortal({ ctx });
    case 'faultWitness': return faultWitness({ ctx });
    case 'higgsfieldConnect': return higgsfieldConnect({ ctx });
    case 'toolCoverageCatalog': return copyToolCatalog({ ctx });
    case 'fixtureAlert': return seedAlert({ ctx });
    case 'startupTiming': return startupWitness({ ctx });
    case 'loginRecovery': return loginRecovery({ ctx });
    case 'fixtureSubmission': return fixtureSubmission({ ctx, path: step.path });
    case 'watchSurfaces': return watchSurfaces({ page });
    case 'terminalComposition': return terminalComposition({ page });
    case 'verifyAnalytics': return verifyAnalytics({ ctx });
    case 'hold': return holdCheckpoint({ ctx });
    case 'hardWitness': return hardWitness({ ctx, name: step.name });
    case 'hardClock': return advanceHardClock({ ctx });
    case 'hardAttachment': return hardAttachment({ ctx, fixture: step.fixture });
    case 'hardQualify': return qualifyAttributedLead({ ctx });
    case 'hardForm': return fixtureForm({ ctx, mode: step.mode });
    case 'db': return dbExpectation({ ctx, item: step });
    default: throw new Error('Unknown scenario action');
  }
}

async function promptStep({ ctx, step }) {
  if (step.checkpoint) await settleAssistantSettings({ ctx });
  const before = step.checkpoint && await checkpoint({ ctx });
  const run = await prompt({ ctx, step: ctx.live ? { ...step, reply: undefined } : step });
  if (step.saveReview) {
    const calls = run.calls.filter(({ name }) => name === step.saveReview);
    assert.equal(calls.length, 1, 'Expected one review to carry into the next prompt');
    const { result } = calls[0];
    assert.equal(result?.status, 'completed');
    ctx.values.review = result.output;
  }
  if (before) await checkTurn({ ctx, before, run, expected: step.checkpoint });
}

/** @param {{ target: import('playwright-core').Locator }} required */
async function playVideo({ target }) {
  await target.evaluate(/** @param {HTMLVideoElement} video */ video => {
    video.muted = true;
    void video.play().catch(() => { /* The browser may refuse autoplay. The control remains available. */ });
  });
  await until({ check: () => target.evaluate(/** @param {HTMLVideoElement} video */ video => video.currentTime > 0 && video.videoWidth > 0 && !video.error), label: 'MP4 playback advances in the lightbox' });
  await target.evaluate(/** @param {HTMLVideoElement} video */ video => video.pause());
}

async function restart({ ctx }) {
  await ctx.session.close();
  ctx.session = undefined;
  ctx.session = await ctx.launch();
  await studioLandmark(ctx.session);
}

async function saveSelection({ ctx, step, target }) {
  await target.waitFor();
  const campaignId = await target.getAttribute('data-agent-selection-id');
  assert(campaignId, 'Expected an open campaign selection');
  ctx.values[step.save] = { campaignId };
}

async function apiStep({ ctx, step }) {
  const output = await ctx.api({ path: step.path, body: step.body });
  if (step.expect !== undefined) assert(matches({ value: output, expected: step.expect }), 'Owner API state differs at ' + step.path);
  if (step.save) ctx.values[step.save] = output;
}

async function startBackgroundPrompt({ ctx, step }) {
  assert(!ctx.live, 'Background prompt requires a scripted scenario');
  await writePromptValues({ ctx, text: step.text });
  ctx.values[step.save] = await ctx.api({ path: '/api/runs', body: { prompt: step.text } });
}

export async function executeScenario({ ctx }) {
  for (const [index, step] of ctx.scenario.seed.entries()) await labelled({ label: 'seed ' + (index + 1) + ' (' + step.do + ')', work: () => perform({ ctx, step }) });
  // The startup witness must observe first navigation before configuring a model, which reloads the page.
  if (ctx.scenario.steps[0]?.do !== 'startupTiming') {
    await labelled({ label: 'model setup', work: () => ctx.configureModel() });
  }
  for (const [index, step] of ctx.scenario.steps.entries()) await labelled({ label: 'step ' + (index + 1) + ' (' + step.do + ')', work: () => perform({ ctx, step }) });
  await labelled({ label: 'expectations', work: () => verify({ ctx }) });
}

// Name the failing step in the report while keeping the error's own flags (infrastructure, unwantedQuestion).
async function labelled({ label, work }) {
  try { return await work(); }
  catch (error) {
    if (error instanceof Error) error.message = label + ': ' + error.message;
    throw error;
  }
}

async function verify({ ctx }) {
  const { expect } = ctx.scenario;
  const runs = runRecords({ db: ctx.files.db });
  const calls = inScriptOrder({ calls: runs.flatMap(run => run.calls), turns: ctx.scenario.modelTurns });
  const expected = substitute({ value: expect.calls, lookup: ({ key }) => valueOf({ ctx, key }) });
  assertCalls({ calls, expected });
  rememberToolEvidence({ ctx, expected });
  rememberOperationEvidence({ ctx, expected: substitute({ value: expect.operationReceipts, lookup: ({ key }) => valueOf({ ctx, key }) }) });
  await verifyGuidance({ ctx, runs, expect });
  assert(!calls.some(call => expect.forbiddenCalls.includes(call.name)), 'Forbidden agent tool was requested');
  assert.equal(runs.flatMap(run => run.cards).length, expect.cards, 'Unexpected scenario approval count');
  assert(runs.every(run => expectedRunStatus({ ctx, run }) && run.engine === 'daemon' && run.recoveries === 0),
    'Run did not reach its expected terminal status through the real daemon on its original attempt');
  for (const item of expect.db) await dbExpectation({ ctx, item });
  for (const target of expect.ui) await locate({ page: ctx.session.page, target }).waitFor();
  for (const path of expect.traffic)
    assert(ctx.sites.contacts.some(({ path: seen, refused }) => seen === path && !refused), 'Fixture request missing for ' + path);
}

async function verifyGuidance({ ctx, runs, expect }) {
  const guidance = new Set(runs.flatMap(({ guidance: ids }) => ids));
  for (const plugin of expect.guidance) assert(guidance.has(plugin), 'Run did not select ' + plugin);
  if (expect.companion === undefined) return;
  const companion = await access(join(ctx.state, 'e2e-ainsep.log')).then(() => true, () => { /* The companion marker is optional for the scenario. */ return false; });
  assert.equal(companion, expect.companion, 'AINSEP companion launch differs from expectation');
}

async function dbExpectation({ ctx, item }) {
  const params = substitute({ value: item.params ?? [], lookup: ({ key }) => valueOf({ ctx, key }) });
  await until({ label: 'read-only SQLite projection', check: () => matches({
    value: query({ db: ctx.files.db, sql: item.sql, params }), expected: item.rows,
  }) });
}

export async function studioLandmark({ page }) {
  page.setDefaultTimeout(30_000);
  await page.getByRole('navigation', { name: 'Features' }).waitFor();
}


async function longDrafts({ ctx }) {
  for (let index = 0; index < 8; index++) {
    await ownerTool({ ctx, step: { name: 'om_email_draft_save', input: { subject: '春 ' + index, body: '春'.repeat(4000) } } });
  }
}
