import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/pages/office/ui/office.css', import.meta.url), 'utf8');

it('keeps the document editor on screen when its title is one very long word', () => {
    // Jini's two grids size their only column to the widest child, so the column has to be allowed to shrink.
    expect(css).toMatch(/\.om-office__plugin :is\(\.jini-office, \.jini-office-docs\) \{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.om-office__plugin \.jini-office-docs-title \{[^}]*overflow-wrap:\s*anywhere/);
});
