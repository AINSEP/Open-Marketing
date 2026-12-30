import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/pages/office/ui/office.css', import.meta.url), 'utf8');

it('gives the Office toolbar controls one height, border and corner radius on one line', () => {
    expect(css).toMatch(/\.om-office__controls \{[^}]*align-items:\s*flex-end;\s*flex-wrap:\s*wrap/);
    const shared = css.match(/\.om-office__controls :is\(input, select, button\) \{([^}]*)\}/)?.[1] ?? '';
    expect(shared).toMatch(/block-size:\s*var\(--jini-control-height/);
    expect(shared).toMatch(/border:[^;]*var\(--jini-control-border\)/);
    expect(shared).toMatch(/border-radius:\s*var\(--jini-radius-sm\)/);
});

it('keeps an empty file picker as wide as the title field', () => {
    // The label carries the cap and the control fills it, so an empty picker matches the title field.
    expect(css).toMatch(/\.om-office__controls label \{[^}]*max-inline-size:\s*16rem/);
    expect(css).toMatch(/\.om-office__controls :is\(input, select\) \{[^}]*inline-size:\s*100%/);
});
