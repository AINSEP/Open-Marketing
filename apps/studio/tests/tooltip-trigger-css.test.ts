import { fileURLToPath } from 'node:url';
import { preprocessCSS, resolveConfig } from 'vite';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

it('keeps a control with a tooltip in place when the kit styles its own bubble by the same class', async () => {
  const config = await resolveConfig({ root, configFile: false, logLevel: 'silent' }, 'build');
  const built = await preprocessCSS('@import "@jini-ai/ui-kit/react/native/styles.css";', root + 'src/probe.css', config);
  expect(built.code).toMatch(/:where\(\.jini-tooltip\[data-jini-part=['"]?kit\.tooltip['"]?\]\)/);
  expect(built.code).not.toContain(':where(.jini-tooltip) {');
});
