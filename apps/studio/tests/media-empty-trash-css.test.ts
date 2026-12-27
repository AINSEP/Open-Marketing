import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/widgets/workspace-canvas/ui/media-library.css', import.meta.url), 'utf8');

it('shows the Empty Trash label: red on a clear background, not red on the danger fill', () => {
  const rule = css.match(/\.media-library \.media-empty-control button \{([^}]*)\}/)?.[1] ?? '';
  expect(rule).toMatch(/(?<!-)color:\s*var\(--jini-danger\)/);
  expect(rule).toMatch(/background:\s*transparent/);
});
