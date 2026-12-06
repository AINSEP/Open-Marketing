import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { access, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { z } from 'zod';
import { assertCliArgs } from './cli-lock.mjs';
import { assertClaudeArgs } from './claude-lock.mjs';
import { cliSelection } from './cli-runtimes.mjs';
import { rows } from './evidence.mjs';
import { until } from './environment.mjs';

const signIn = z.object({ auth_mode: z.literal('chatgpt').optional(), OPENAI_API_KEY: z.null().optional(),
  tokens: z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1) }).passthrough() }).passthrough();

async function cliBinary({ executable }) {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const path = resolve(directory, executable);
    if (await access(path, constants.X_OK).then(() => true, () => false)) return path;
  }
  throw new Error('The requested CLI binary is missing: ' + executable);
}

export async function stageCli({ isolated, runtime }) {
  assert(!process.env.CI && !process.env.GITHUB_ACTIONS, 'Live CLI is local only');
  const selection = cliSelection({ runtime });
  assert(runtime !== 'gemini', 'Gemini blocked: the product agy launcher requires full CLI access. Its shared Keychain sign-in has no verified scratch credential path on this host.');
  const entry = runtime === 'codex' ? await stageCodexAuth({ isolated }) : await stageClaudeAuth({ isolated });
  const lock = new URL(entry.module, import.meta.url).href;
  const args = JSON.stringify({ binary: await cliBinary(selection), base: isolated.base });
  await writeFile(join(isolated.base, 'bin', selection.executable),
    '#!' + process.execPath + '\nimport(' + JSON.stringify(lock) + ').then(m => m.' + entry.launch + '(' + args + '));\n', { mode: 0o700 });
}

async function stageCodexAuth({ isolated }) {
  const home = process.env.CODEX_HOME ?? join(homedir(), '.codex');
  const auth = signIn.safeParse(await credential({ home, name: 'auth.json' }));
  assert(auth.success, 'A file-backed ChatGPT Codex sign-in is required. API-key auth is not accepted.');
  await writeFile(join(isolated.env.CODEX_HOME, 'auth.json'), JSON.stringify(auth.data), { mode: 0o600, flag: 'wx' });
  return { module: './cli-lock.mjs', launch: 'launchCodex' };
}

const claudeSignIn = z.object({ claudeAiOauth: z.object({
  accessToken: z.string().min(1), refreshToken: z.string().min(1), expiresAt: z.number(),
  scopes: z.array(z.string()), subscriptionType: z.enum(['pro', 'max', 'team', 'enterprise']),
  rateLimitTier: z.string().nullable().optional(),
}) });

async function stageClaudeAuth({ isolated }) {
  const home = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
  const auth = claudeSignIn.safeParse(await credential({ home, name: '.credentials.json' }));
  assert(auth.success, 'Claude blocked: a file-backed Claude subscription sign-in is required. A fresh config directory cannot use the original macOS Keychain entry. The harness never exports that entry or uses an API key.');
  await writeFile(join(isolated.env.CLAUDE_CONFIG_DIR, '.credentials.json'), JSON.stringify(auth.data), { mode: 0o600, flag: 'wx' });
  return { module: './claude-lock.mjs', launch: 'launchClaude' };
}

async function credential({ home, name }) {
  const raw = await readFile(join(home, name), 'utf8').catch(() => '');
  return parseAuth({ raw });
}

function parseAuth({ raw }) {
  try { return JSON.parse(raw); } catch { return undefined; }
}

export async function configureCli({ ctx, runtime }) {
  const selected = cliSelection({ runtime });
  await ctx.api({ path: '/api/assistant/settings?refresh=true' });
  const detected = await until({ label: 'restricted signed-in ' + selected.id + ' advertising ' + selected.model, timeout: 60_000, check: async () => {
    const status = await ctx.api({ path: '/api/assistant/settings' });
    return status.runtimes?.find(({ runtimeId, available, fullAccessOnly, authStatus, models }) =>
      runtimeId === selected.id && available && !fullAccessOnly && authStatus !== 'missing' && models.some(({ id }) => id === selected.model));
  } });
  const model = detected.models.find(({ id }) => id === selected.model);
  assert(selected.effort === 'default' || (model.reasoning ?? detected.reasoningOptions ?? []).some(({ id }) => id === selected.effort),
    'Requested reasoning effort is not advertised');
  const saved = await ctx.api({ path: '/api/assistant/settings', body: {
    mode: 'cli', provider: detected.provider, runtimeId: detected.runtimeId, model: selected.model,
    effort: selected.effort, connectionId: null, fullCliAccess: false,
  } });
  assert.deepEqual([saved.settings?.mode, saved.settings?.runtimeId, saved.settings?.model, saved.settings?.effort, saved.settings?.fullCliAccess],
    ['cli', selected.id, selected.model, selected.effort, false], 'Studio did not save the exact restricted CLI selection');
  await ctx.session.page.reload();
}

export async function verifyCliLaunches({ ctx, runtime, runs }) {
  const selected = cliSelection({ runtime });
  const launches = await ctx.api({ path: '/api/assistant/cli-launches' });
  const lock = rows({ file: join(ctx.state, 'e2e-cli-lock.jsonl') });
  const turns = runtime === 'codex'
    ? await effectiveTurns({ home: join(ctx.state, 'codex-state') })
    : await claudeTurns({ home: ctx.env.CLAUDE_CONFIG_DIR });
  ctx.cliEvidence = { headed: ctx.session.headed, version: ctx.session.browserVersion, launches, lock, turns };
  assert(!lock.some(({ refused }) => refused), 'Model execution refused by the fixture launch guard');
  assert.equal(lock.length, launches.length, 'A CLI launch did not pass the process MCP lock');
  assert(ctx.session.headed && launches.length, 'No visible Chromium or actual launch receipt');
  for (const launch of launches) verifyLaunch({ launch, selected, runtime });
  assert(turns.length && turns.every(({ model }) => model === selected.model), 'CLI session did not verify the effective model');
  if (runtime === 'codex') assert(turns.every(({ effort }) => effort === selected.effort), 'Codex did not verify effective reasoning effort');
  for (const { id } of runs)
    assert(launches.some(({ runId }) => runId === id || runId === id + ':fresh'), 'No verified CLI launch for ' + id);
}

function verifyLaunch({ launch, selected, runtime }) {
  assert(launch.runtimeId === selected.id && launch.executable === selected.executable, 'Unexpected runtime launch receipt');
  if (runtime === 'codex') assertCliArgs(launch);
  else assertClaudeArgs(launch);
}

async function claudeTurns({ home }) {
  const dir = join(home, 'projects');
  const files = await readdir(dir, { recursive: true }).catch(() => []);
  return files.filter(file => file.endsWith('.jsonl')).slice(0, 32).flatMap(file =>
    rows({ file: join(dir, file) }).filter(({ type, message }) =>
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
