/** Stand-in for the published devtools widget, wired by the override in pnpm-workspace.yaml.
 * The real one fetches code from a public CDN when react-lang runs in development. This one does nothing.
 */
export function OpenUIDevtools() { return null; }
