import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { access, readdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { openChat } from './chat.mjs';
import { assertAgyArgs } from './agy-lock.mjs';
import { assertCliArgs } from './cli-lock.mjs';
import { assertClaudeArgs } from './claude-lock.mjs';
import { assertOpencodeArgs } from './opencode-lock.mjs';
import { cliSelection } from './cli-runtimes.mjs';
import { runtimeMenuOption } from './cli-menu.mjs';
import { rows } from './evidence.mjs';
import { until } from './environment.mjs';

async function cliBinary({ executable }) {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const path = resolve(directory, executable);
    if (await access(path, constants.X_OK).then(() => true, () => false)) return path;
  }
  throw new Error('The requested CLI binary is missing: ' + executable);
}

export async function stageCli({ isolated, runtime }) {
  // Local runs stay headed by default; cloud CI runs the same visible browser under Xvfb.
  assert(!process.env.CI || process.env.DISPLAY, 'The CLI lane in CI needs a virtual display (xvfb-run)');
  // OpenCode reads this key from the environment; it is never written to config, argv or evidence.
  if (process.env.SUBQ_API_KEY) Object.assign(isolated.env, { SUBQ_API_KEY: process.env.SUBQ_API_KEY, OM_CLI_PROVIDER_ENV: 'SUBQ_API_KEY' });
  const selection = cliSelection({ runtime });
  const binary = await cliBinary(selection);
  const host = homedir();
  const codexHome = process.env.CODEX_HOME ?? join(host, '.codex');
  const claudeHome = process.env.CLAUDE_CONFIG_DIR;
  if (runtime === 'codex') isolated.env.OM_E2E_CODEX_HOME = codexHome;
  const entry = { codex: ['./cli-lock.mjs', 'launchCodex'], claude: ['./claude-lock.mjs', 'launchClaude'],
    gemini: ['./agy-lock.mjs', 'launchAgy'], opencode: ['./opencode-lock.mjs', 'launchOpencode'] }[runtime];
  const lock = new URL(entry[0], import.meta.url).href;
  const args = JSON.stringify({ binary, base: isolated.base, codexHome, claudeHome, host });
  await writeFile(join(isolated.base, 'bin', selection.executable),
    // The daemon filters its environment, so the shim pins the picker's OpenCode model itself.
    '#!' + process.execPath + '\n' + modelPin() + 'import(' + JSON.stringify(lock) + ').then(m => m.' + entry[1] + '(' + args + '));\n', { mode: 0o700 });
}

function modelPin() {
  const model = process.env.OM_E2E_OPENCODE_MODEL;
  return model ? 'process.env.OM_E2E_OPENCODE_MODEL = ' + JSON.stringify(model) + ';\n' : '';
}

export async function configureCli({ ctx, runtime }) {
  const selected = cliSelection({ runtime });
  const { page } = ctx.session;
  assert(ctx.session.headed, 'The CLI picker regression requires a visible browser');
  const settingsPath = '/api/assistant/settings';
  if (runtime === 'opencode') await allowFullCliAccess({ ctx, settingsPath });
  else if (runtime !== 'gemini') await restrictCliPolicy({ ctx, runtime, settingsPath });
  await openChat({ page });
  const detected = await detectedCli({ ctx, selected, settingsPath });
  const writes = [];
  ctx.cliEvidence = { headed: ctx.session.headed, version: ctx.session.browserVersion, detected, writes };
  observePickerWrites({ page, writes });
  const picker = page.getByRole('button', { name: 'Choose AI runtime', exact: true });
  await picker.click();
  // The open picker may have loaded before OpenCode's key was chosen; a rescan refreshes its model list.
  if (runtime === 'opencode' || !advertisesModel({ runtime: detected, selected })) {
    await page.getByRole('button', { name: 'Rescan PATH', exact: true }).click();
    ctx.cliEvidence.detectedAfterRescan = await detectedCli({ ctx, selected, settingsPath, exact: true });
  }
  const runtimeOption = page.getByRole('radio', { name: selected.label });
  if (await runtimeOption.getAttribute('aria-checked', { timeout: 8_000 }) !== 'true')
    await runtimeOption.click({ timeout: 8_000 });
  if (await page.getByRole('dialog', { name: 'Choose AI runtime' }).isVisible()) await picker.click();
  await pickMenu({ page, label: 'Model', choice: selected.model });
  const settings = await savedPicker({ ctx, selected, settingsPath });
  if ((settings.effort ?? 'default') !== selected.effort) {
    await pickMenu({ page, label: 'Reasoning', choice: selected.effort });
    await savedPicker({ ctx, selected, settingsPath, effort: selected.effort });
  }
  if (runtime === 'opencode') await allowFullCliAccess({ ctx, settingsPath });
  else if (runtime !== 'gemini') await restrictCliPolicy({ ctx, runtime, settingsPath });
  await page.screenshot({ path: join(ctx.destination, 'picker-selected.png') });
}

function advertisesModel({ runtime, selected }) {
  return runtime.available && runtime.models.some(({ id }) => id === selected.model);
}

function detectedCli({ ctx, selected, settingsPath, exact }) {
  const label = selected.id + (exact ? ' to advertise ' + selected.model + ' after Rescan PATH' : ' CLI discovery');
  return until({ label, timeout: 45_000, check: async () => {
    const status = await ctx.api({ path: settingsPath });
    const runtime = status.runtimes?.find(({ runtimeId, discoveryPending, installed }) => runtimeId === selected.id && installed && !discoveryPending);
    return runtime && (!exact || advertisesModel({ runtime, selected })) && runtime;
  } });
}

async function savedPicker({ ctx, selected, settingsPath, effort }) {
  return until({ label: 'Studio saving the exact CLI selection made in chat', check: async () => {
    const { settings } = await ctx.api({ path: settingsPath });
    return settings?.mode === 'cli' && settings.runtimeId === selected.id && settings.model === selected.model &&
      (!effort || (settings.effort ?? 'default') === effort) && settings;
  } });
}

/** @param {{ page: import('playwright-core').Page, writes: unknown[] }} required */
function observePickerWrites({ page, writes }) {
  page.on('response', response => recordPickerWrite({ response, writes }));
}

function recordPickerWrite({ response, writes }) {
  const request = response.request();
  if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/tools/call') return;
  const call = request.postDataJSON();
  if (call?.name !== 'om_assistant_settings_set') return;
  const { runtimeId, model, effort } = call.input ?? {};
  writes.push({ runtimeId, model, effort, status: response.status() });
}

async function allowFullCliAccess({ ctx, settingsPath }) {
  const { settings } = await ctx.api({ path: settingsPath });
  // OpenCode receives its provider key only after the owner picks it for that CLI (assistant settings cliProviderKeys).
  const cliProviderKeys = { ...settings.cliProviderKeys, opencode: ['subq'] };
  if (settings.fullCliAccess === true && settings.cliProviderKeys?.opencode?.includes('subq')) return;
  await ctx.api({ path: settingsPath, body: { ...settings, fullCliAccess: true, cliProviderKeys } });
}

async function restrictCliPolicy({ ctx, runtime, settingsPath }) {
  const { settings } = await ctx.api({ path: settingsPath });
  const browser = runtime === 'claude' ? { nativeBrowserExtensions: { ...settings.nativeBrowserExtensions, claude: false } } : {};
  if (settings.fullCliAccess === false && (runtime !== 'claude' || settings.nativeBrowserExtensions?.claude === false)) return;
  await ctx.api({ path: settingsPath, body: { ...settings, ...browser, fullCliAccess: false } });
}

async function pickMenu({ page, label, choice }) {
  const option = await runtimeMenuOption({ page, label, choice, timeout: 8_000 });
  await option.click({ timeout: 8_000 });
}

export async function verifyCliLaunches({ ctx, runtime, runs }) {
  const selected = cliSelection({ runtime });
  const launches = await ctx.api({ path: '/api/assistant/cli-launches' });
  const lock = rows({ file: join(ctx.state, 'e2e-cli-lock.jsonl') });
  const turns = runtime === 'codex'
    ? await effectiveTurns({ home: join(ctx.state, 'codex-state') })
    : runtime === 'claude' ? await claudeTurns({ lock }) : [];
  ctx.cliEvidence = { ...ctx.cliEvidence, headed: ctx.session.headed, version: ctx.session.browserVersion, launches, lock, turns };
  assert(!lock.some(({ refused }) => refused), 'Model execution refused by the fixture launch guard');
  assert.equal(lock.length, launches.length, 'A CLI launch did not pass the process MCP lock');
  assert(ctx.session.headed && launches.length, 'No visible Chromium or actual launch receipt');
  for (const launch of launches) verifyLaunch({ launch, selected, runtime });
  verifyEffectiveModel({ runtime, selected, lock, turns });
  if (runtime === 'codex') assert(turns.every(({ effort }) => effort === selected.effort), 'Codex did not verify effective reasoning effort');
  for (const { id } of runs)
    assert(launches.some(({ runId }) => runId === id || runId === id + ':fresh'), 'No verified CLI launch for ' + id);
}

/** Runtimes without a readable session log prove the model through the launch lock row instead. */
const lockedModel = {
  gemini: { mcp: 'fixture stdio only', message: 'Antigravity did not use the exact model with the fixture registry' },
  opencode: { mcp: 'fixture http only', message: 'OpenCode did not use the exact model with the fixture connector' },
};

function verifyEffectiveModel({ runtime, selected, lock, turns }) {
  const expected = lockedModel[runtime];
  if (expected) {
    assert(lock.every(({ model, mcp }) => model === selected.model && mcp === expected.mcp), expected.message);
    return;
  }
  assert(turns.length && turns.every(({ model }) => model === selected.model), 'CLI session did not verify the effective model');
}

function verifyLaunch({ launch, selected, runtime }) {
  assert(launch.runtimeId === selected.id && launch.executable === selected.executable, 'Unexpected runtime launch receipt');
  if (runtime === 'codex') assertCliArgs(launch);
  else if (runtime === 'claude') assertClaudeArgs(launch);
  else if (runtime === 'opencode') assertOpencodeArgs(launch);
  else assertAgyArgs(launch);
}

/** @param {{ lock: { project: string }[] }} required */
async function claudeTurns({ lock }) {
  const home = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
  const projects = [...new Set(lock.map(row => row.project))].filter(name => /^-[-a-zA-Z0-9]+$/.test(name));
  const files = (await Promise.all(projects.map(async name => {
    const dir = join(home, 'projects', name);
    return (await readdir(dir).catch(() => [])).filter(file => /^[a-f0-9-]+\.jsonl$/i.test(file)).map(file => join(dir, file));
  }))).flat();
  return files.slice(0, 32).flatMap(file =>
    rows({ file }).filter(({ type, message }) =>
      type === 'assistant' && typeof message?.model === 'string' && message.model !== '<synthetic>')
      .map(({ message }) => ({ model: message.model })));
}

async function effectiveTurns({ home }) {
  const dir = join(home, 'sessions');
  const files = await readdir(dir, { recursive: true }).catch(() => []);
  const turns = await Promise.all(files.filter(file => file.endsWith('.jsonl')).slice(0, 32).map(async file =>
    rows({ file: join(dir, file) }).filter(({ type }) => type === 'turn_context').map(({ payload }) =>
      ({ model: payload.model, effort: payload.effort ?? payload.reasoning_effort }))));
  return turns.flat();
}
