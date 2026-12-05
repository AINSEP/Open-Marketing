import type { createAgentRuntimeBindings } from '@jini-ai/agent-runtime';
import { join, resolve } from 'node:path';

type Bindings = ReturnType<typeof createAgentRuntimeBindings>;
type Files = Pick<typeof import('node:fs/promises'), 'mkdir' | 'readdir' | 'symlink'>;
const nativeSettings = new Set(['AGENTS.md', 'AGENTS.override.md', 'agents', 'hooks.json', 'plugins', 'rules', 'skills']);

async function linkNativeSettings(required: { files: Files; runHome: string; sourceHome: string }): Promise<void> {
 const { files, runHome, sourceHome } = required;
 const entries = await files.readdir(sourceHome, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return [];
  throw error;
 });
 for (const entry of entries) {
  if (!nativeSettings.has(entry.name)) continue;
  await files.symlink(resolve(sourceHome, entry.name), join(runHome, entry.name), entry.isDirectory() ? 'junction' : 'file');
 }
}

async function linkCodexState(required: { files: Files; store: string; runHome: string; sourceHome: string }): Promise<void> {
 const { files, store, runHome, sourceHome } = required;
 for (const name of ['sessions', 'archived_sessions']) {
  const target = join(store, name);
  await files.mkdir(target, { recursive: true, mode: 0o700 });
  await files.symlink(target, join(runHome, name), 'junction');
 }
 await files.symlink(resolve(sourceHome, 'auth.json'), join(runHome, 'auth.json'), 'file');
}

/** Keep Jini's per-run MCP config and native login, but never link the operator's rollout or SQLite state.
 * Replace this wrapper when Jini exposes separate persistent Codex state and per-run config roots.
 */
export function bindCodexSessionStore(required: { bindings: Bindings; store: string; files: Files }): Bindings {
 const { bindings, store, files } = required;
 const { defs, strategies } = bindings;
 return { ...bindings, defs: { ...defs, get(args) {
  const def = defs.get(args);
  if (def?.id !== 'codex') return def;
  // A CLI override wins over sqlite_home inherited in the user's config.toml.
  return { ...def, buildArgs: (input, options) => ['-c', 'sqlite_home=' + JSON.stringify(store), ...def.buildArgs(input, options)] };
 } }, strategies: { ...strategies, for(args) {
  const slots = strategies.for(args);
  const home = slots.mcpHome;
  if (args.def.id !== 'codex' || !home) return slots;
  return { ...slots, mcpHome: { ...home, stage: (input, options) => home.stage({
   ...input, io: { ...input.io, linkSessionStore: async ({ runHome, sourceHome }, inheritance) => {
    await linkCodexState({ files, store, runHome, sourceHome });
    if (inheritance?.inheritUserConfig !== false) await linkNativeSettings({ files, runHome, sourceHome });
   } },
  }, options) } };
 } } };
}
