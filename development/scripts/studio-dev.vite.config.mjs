/** Vite settings for npm run desktop:dev only; production builds never read this file.
 * The OM server proxies Studio from here, so the HMR socket must name this port directly
 * instead of the page's port. strictPort keeps it matching OM_STUDIO_DEV_URL in desktop.mjs.
 */
export default { server: { host: '127.0.0.1', port: 5173, strictPort: true, hmr: { host: '127.0.0.1', clientPort: 5173 } } };
