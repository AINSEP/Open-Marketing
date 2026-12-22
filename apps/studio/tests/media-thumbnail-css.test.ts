import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/widgets/workspace-canvas/ui/media-library.css', import.meta.url), 'utf8');

it('shows Media page pictures whole instead of cropping them to the card', () => {
  expect(css).toMatch(/\.jini-media-card-media \{[^}]*object-fit:contain/);
});
