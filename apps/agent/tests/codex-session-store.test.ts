import { describe, expect, it } from 'vitest';
import { realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { cliFixture } from './support/cli.js';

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

});
