/** Vite settings for npm run dev and desktop:dev only; production builds never read this file.
 * The OM server proxies Studio from here, so the HMR socket must name this port directly
 * instead of the page's port. strictPort keeps it matching OM_STUDIO_DEV_URL in desktop.mjs.
 */
import { resolve } from 'node:path';
import { workspaceSourceEntries } from './workspace.mjs';

const alias = workspaceSourceEntries({ root: resolve(import.meta.dirname, '../..') })
    .map(([name, replacement]) => ({ find: new RegExp('^' + RegExp.escape(name) + '$'), replacement }));
export default { resolve: { alias }, server: { host: '127.0.0.1', port: 5199, strictPort: true, hmr: { host: '127.0.0.1', clientPort: 5199 } } };
