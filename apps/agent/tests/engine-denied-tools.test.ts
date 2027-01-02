import { expect, it } from 'vitest';
import { madeFiles } from './support/engine-made-files.js';

// The subagent's half is in engine-permissions.test.ts. This half needs the agent harness to honour the setting too.
it("keeps the person's own denial of shell commands and edits in the main agent", async () => {
 expect(await madeFiles({ permission: { bash: 'deny', edit: 'deny' }, subagent: false })).toEqual([]);
}, 60_000);
