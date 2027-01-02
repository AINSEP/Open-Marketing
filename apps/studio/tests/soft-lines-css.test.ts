import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = ({ path }: { path: string }) => readFileSync(new URL(path, import.meta.url), 'utf8');
const shared = read({ path: '../src/ui-standard.css' });
const chat = read({ path: '../src/widgets/om-chat/chat.css' });

it('outlines buttons with the soft line and leaves fields the theme border', () => {
  expect(shared).toMatch(/--jini-line-soft:color-mix\(in srgb, var\(--jini-control-border\) 30%, var\(--jini-border\)\)/);
  expect(shared).toMatch(/button:not\(\.jini-select-trigger\)\),\s*:root input\[type="file"\]::file-selector-button \{ --jini-control-border:var\(--jini-line-soft\) \}/);
  expect(shared).toMatch(/input:where\([^{]*\{\s*background-color:var\(--jini-app-bg\);\s*border-color:var\(--jini-control-border\)/);
});

it('draws no strong border on the chat box, its dividers or its segmented controls', () => {
  expect(chat).not.toMatch(/--jini-chat-(border-strong|settings-border):var\(--jini-control-border\)/);
  expect(shared).toMatch(/\.jini-composer:focus-within \{ background:var\(--jini-bg\); border:1px solid var\(--jini-line-soft\) \}/);
  expect(shared).toMatch(/\.jini-composer:focus-within \{ border-color:var\(--jini-accent-ring, var\(--jini-accent-strong\)\) \}/);
});
