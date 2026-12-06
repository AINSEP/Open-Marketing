import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { access, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { z } from 'zod';
import { assertCliArgs, cliEffort, cliModel } from './cli-lock.mjs';
import { rows } from './evidence.mjs';
import { until } from './environment.mjs';

const signIn = z.object({ auth_mode: z.literal('chatgpt').optional(), OPENAI_API_KEY: z.null().optional(),
  tokens: z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1) }).passthrough() }).passthrough();

async function codexBinary() {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const path = resolve(directory, 'codex');
    if (await access(path, constants.X_OK).then(() => true, () => false)) return path;
  }
  throw new Error('Install and sign in to Codex CLI before selecting the local live lane');
}

export async function stageCli({ isolated }) {
  assert(!process.env.CI && !process.env.GITHUB_ACTIONS, 'Live CLI is local only');
  const home = process.env.CODEX_HOME ?? join(homedir(), '.codex');
  const raw = await readFile(join(home, 'auth.json'), 'utf8').catch(() => '');
  const auth = signIn.safeParse(raw ? parseAuth({ raw }) : undefined);
  assert(auth.success, 'A file-backed ChatGPT Codex sign-in is required. API-key auth is not accepted.');
  // Auth alone is copied into the isolated host. No user config, sessions, hooks, or API keys.
  await writeFile(join(isolated.env.CODEX_HOME, 'auth.json'), JSON.stringify(auth.data), { mode: 0o600 });
  const lock = new URL('./cli-lock.mjs', import.meta.url).href;
  const args = JSON.stringify({ binary: await codexBinary(), base: isolated.base });
  await writeFile(join(isolated.base, 'bin', 'codex'),
    '#!' + process.execPath + '\nimport(' + JSON.stringify(lock) + ').then(m => m.launchCodex(' + args + '));\n', { mode: 0o700 });
}

function parseAuth({ raw }) {
  try { return JSON.parse(raw); } catch { return undefined; }
}

export async function configureCli({ ctx }) {
  await ctx.api({ path: '/api/assistant/settings?refresh=true' });
  const runtime = await until({ label: 'restricted signed-in Codex CLI advertising ' + cliModel, timeout: 60_000, check: async () => {
    const status = await ctx.api({ path: '/api/assistant/settings' });
    return status.runtimes?.find(({ runtimeId, available, fullAccessOnly, authStatus, models }) =>
      runtimeId === 'codex' && available && !fullAccessOnly && authStatus !== 'missing' && models.some(({ id }) => id === cliModel));
  } });
  const model = runtime.models.find(({ id }) => id === cliModel);
  assert((model.reasoning ?? runtime.reasoningOptions ?? []).some(({ id }) => id === cliEffort),
    'Requested Codex high reasoning is not advertised');
  const saved = await ctx.api({ path: '/api/assistant/settings', body: {
    mode: 'cli', provider: runtime.provider, runtimeId: runtime.runtimeId, model: cliModel, effort: cliEffort, connectionId: null, fullCliAccess: false,
  } });
  assert.deepEqual([saved.settings?.mode, saved.settings?.model, saved.settings?.effort, saved.settings?.fullCliAccess],
    ['cli', cliModel, cliEffort, false], 'Studio did not save the exact restricted CLI selection');
  await ctx.session.page.reload();
}

export async function verifyCliLaunches({ ctx, runs }) {
  const launches = await ctx.api({ path: '/api/assistant/cli-launches' });
  const launched = launches.filter(({ executable }) => executable === 'codex');
  const lock = rows({ file: join(ctx.state, 'e2e-cli-lock.jsonl') });
  const turns = await effectiveTurns({ home: join(ctx.state, 'codex-state') });
  ctx.cliEvidence = { headed: ctx.session.headed, version: ctx.session.browserVersion, launches: launched, lock, turns };
  assert(!lock.some(({ refused }) => refused), 'Codex model execution refused by the harness launch guard');
  assert.equal(lock.length, launched.length, 'A Codex launch did not pass the process MCP lock');
  assert(ctx.session.headed && launched.length, 'No visible Chromium or actual Codex launch receipt');
  for (const launch of launched) assertCliArgs(launch);
  assert(turns.length && turns.every(({ model, effort }) => model === cliModel && effort === cliEffort),
    'Codex session did not verify the effective model and effort');
  for (const { id } of runs)
    assert(launched.some(({ runId }) => runId === id || runId === id + ':fresh'), 'No verified Codex launch for ' + id);
}

async function effectiveTurns({ home }) {
  const dir = join(home, 'sessions');
  const files = await readdir(dir, { recursive: true }).catch(() => []);
  const turns = await Promise.all(files.filter(file => file.endsWith('.jsonl')).slice(0, 32).map(async file =>
    rows({ file: join(dir, file) }).filter(({ type }) => type === 'turn_context').map(({ payload }) =>
      ({ model: payload.model, effort: payload.effort ?? payload.reasoning_effort }))));
  return turns.flat();
}
