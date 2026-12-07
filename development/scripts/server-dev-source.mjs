/** Preload only in the desktop dev server child. Production uses normal package exports. */
import 'tsx';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { workspaceSourceEntries } from './workspace.mjs';

const entries = new Map(workspaceSourceEntries({ root: resolve(import.meta.dirname, '../..') }));
registerHooks({
    // Node's resolver ABI delegates TypeScript loading and relative imports to tsx.
    resolve(specifier, context, nextResolve) {
        const entry = entries.get(specifier);
        return nextResolve(entry ? pathToFileURL(entry).href : specifier, context);
    },
});
