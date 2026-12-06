import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { access, readFile, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { z } from 'zod';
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
  await symlink(await codexBinary(), join(isolated.base, 'bin', 'codex'));
}

function parseAuth({ raw }) {
  try { return JSON.parse(raw); } catch { return undefined; }
}

export async function configureCli({ ctx }) {
  await ctx.api({ path: '/api/assistant/settings?refresh=true' });
  const runtime = await until({ label: 'restricted signed-in Codex CLI', timeout: 60_000, check: async () => {
    const status = await ctx.api({ path: '/api/assistant/settings' });
    return status.runtimes?.find(({ runtimeId, available, fullAccessOnly, authStatus, models }) =>
      runtimeId === 'codex' && available && !fullAccessOnly && authStatus !== 'missing' && models.length);
  } });
  const model = runtime.models[0].id;
  const saved = await ctx.api({ path: '/api/assistant/settings', body: {
    mode: 'cli', provider: runtime.provider, runtimeId: runtime.runtimeId, model, connectionId: null, fullCliAccess: false,
  } });
  assert.equal(saved.settings?.mode, 'cli', 'Studio did not save CLI mode');
  await ctx.session.page.reload();
}
