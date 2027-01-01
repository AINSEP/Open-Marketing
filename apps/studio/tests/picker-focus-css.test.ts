import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/widgets/om-chat/chat.css', import.meta.url), 'utf8');
const rule = css.match(/:is\(\.jini-runtime-trigger,\.jini-runtime-dropup-trigger\):focus-visible \{([^}]*)\}/)?.[1] ?? '';

// The composer footer clips its pickers, so a ring outside the button shows as a stray arc.
it('marks keyboard focus on the chat pickers inside the button, where nothing clips it', () => {
  expect(rule).toMatch(/outline:2px solid transparent; outline-offset:-2px/);
  expect(rule).toMatch(/background:linear-gradient\(var\(--jini-accent\),var\(--jini-accent\)\) center bottom 2px \/ .+ 2px no-repeat, color-mix\(in srgb, var\(--jini-accent\) 22%, transparent\)/);
  expect(rule).not.toMatch(/--jini-chat-muted|box-shadow|border/);
});
