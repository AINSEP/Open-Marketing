/** Records one timed step as one app release, in a process of its own: each process start is one launch. */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bindObservability } from '../src/composition/observability.js';
import { createNodeBootIo } from '../src/composition/serve.js';

const [root, version] = process.argv.slice(2) as [string, string];
const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const io = createNodeBootIo({ projectRoot, studioRoot: root, ready() {} });
const observability = await bindObservability({ config: { path: join(root, 'observability.sqlite'), scenario: 'default', commit: 'release', capture: 'metadata' },
    openSqlite: io.openSqlite, loadModule: io.loadPluginModule, appDb: join(root, 'app.sqlite'), projectRoot,
    clock: { now: () => Date.now() }, env: { OM_APP_VERSION: version }, ownerToken: 'o'.repeat(32), sessionTokens: [] });
observability.port.trackOperation({ name: 'fixture.work' }).end({ outcome: 'ok', failed: false });
await observability.dispose();
