import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/widgets/workspace-canvas/ui/media-library.css', import.meta.url), 'utf8');

it('shows the Empty Trash label: red on a clear background, not red on the danger fill', () => {
  const rule = css.match(/\.media-library \.media-empty-control button \{([^}]*)\}/)?.[1] ?? '';
  expect(rule).toMatch(/(?<!-)color:\s*var\(--jini-danger\)/);
  expect(rule).toMatch(/background:\s*transparent/);
});

it('keeps a media error compact, with its button beside the message', () => {
  const rule = css.match(/\.media-library \.jini-media-library > \.jini-notice-error \{([^}]*)\}/)?.[1] ?? '';
  expect(rule).toMatch(/display:\s*flex/);
  expect(rule).toMatch(/justify-self:\s*start/);
});
