import { defineConfig } from 'vitest/config';

/** Boot-level tests seed every bundled Agent Plugin into a fresh state root and spawn real children; the 5 s default is too tight. */
export default defineConfig({ test: {
    // Vitest workers do not inherit the file filters passed to the runner.
    env: { OM_BROWSER_REQUIRED: process.argv.some(arg => /boot\.test|oauth-live/.test(arg)) ? 'yes' : 'no' },
    // Installed bundles are already executable ESM. Load their revision URLs with Node as production does.
    server: { deps: { external: [/\/agent-plugins\/ws\/[^/]+\/[^/]+\/package\/sha256\/[a-f0-9]{64}\/io\.github\.ainsep\.openmarketing\/dist\/index\.mjs(?:\?|$)/] } },
    testTimeout: 60000, hookTimeout: 60000 } });
