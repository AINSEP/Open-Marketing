import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindCodexSessionStore } from '../src/composition/codex-session-store.js';
import { cliFixture } from './support/cli.js';

type Bindings = Parameters<typeof bindCodexSessionStore>[0]['bindings'];
type LinkSessionStore = (required: { runHome: string; sourceHome: string }, optional?: { inheritUserConfig?: boolean }) => Promise<void>;

/** Jini's staging seam, reduced to the one call OM replaces. */
function stagingBindings(required: { sourceHome: string; runHome: string }): Bindings {
 const stage = async (input: { io: { linkSessionStore: LinkSessionStore } }) => {
  await input.io.linkSessionStore({ runHome: required.runHome, sourceHome: required.sourceHome }, { inheritUserConfig: true });
  return { kind: 'staged' };
 };
 return { defs: { get: () => undefined }, strategies: { for: () => ({ mcpHome: { stage } }) } } as unknown as Bindings;
}

describe('OM Codex session store', () => {
 it('takes the native login from the CODEX_HOME override, not ~/.codex', async () => {
  const f = await cliFixture({ adapter: 'jini' });
  try {
   const override = join(f.home, '.codex');
   expect(override).not.toBe(join(homedir(), '.codex'));
   expect(f.native.hostEnv.CODEX_HOME).toBe(override);
   await writeFile(join(override, 'auth.json'), '{"source":"override"}');
   await f.runtime.startRun(f.request); await f.entered;
   const runHome = f.launches[0].env.CODEX_HOME!;
   expect(await realpath(join(runHome, 'auth.json'))).toBe(await realpath(join(override, 'auth.json')));
   await f.emitText({ text: 'Reply' }); await f.finish(); await f.ended;
  } finally { await f.close(); }
 });

 it('links only the private rollout dirs, auth and named settings, never the owner index, history or locks', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'om-codex-store-'));
  const sourceHome = join(directory, 'owner-codex'); const runHome = join(directory, 'run-home'); const store = join(directory, 'store');
  try {
   await mkdir(join(sourceHome, 'sessions', '.writer-lock'), { recursive: true }); await mkdir(runHome); await mkdir(join(sourceHome, 'skills')); await mkdir(join(sourceHome, 'thread-locks'));
   for (const name of ['auth.json', 'history.jsonl', 'session_index.jsonl', 'history.jsonl.lock', 'session_index.lock', 'state_5.sqlite', 'AGENTS.md']) {
    await writeFile(join(sourceHome, name), name);
   }
   const bindings = bindCodexSessionStore({ bindings: stagingBindings({ sourceHome, runHome }), store, files: { mkdir, readdir, symlink } });
   const slots = bindings.strategies.for({ def: { id: 'codex' } } as unknown as Parameters<Bindings['strategies']['for']>[0]);
   await slots.mcpHome!.stage({ io: {} } as unknown as Parameters<NonNullable<typeof slots.mcpHome>['stage']>[0]);
   expect((await readdir(runHome)).sort()).toEqual(['AGENTS.md', 'archived_sessions', 'auth.json', 'sessions', 'skills']);
   for (const name of ['sessions', 'archived_sessions']) expect(await realpath(join(runHome, name))).toBe(await realpath(join(store, name)));
   expect(await readdir(join(runHome, 'sessions'))).toEqual([]);
   expect(await realpath(join(runHome, 'auth.json'))).toBe(await realpath(join(sourceHome, 'auth.json')));
  } finally { await rm(directory, { recursive: true, force: true }); }
 });
});
