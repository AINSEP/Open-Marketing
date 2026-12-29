import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/widgets/om-chat/chat.css', import.meta.url), 'utf8');

it('wraps the header buttons below the chat title instead of squeezing it', () => {
  expect(css).toMatch(/\.jini-chat-pane__header \{ flex-wrap:wrap/);
  expect(css).toMatch(/\.jini-chat-pane__heading \{ flex:1 1 9em/);
  expect(css).toMatch(/\.jini-conv-title-button \{ flex:1 1 9em/);
});

// Jini wraps the kept header, so it is no longer a direct child of the pane.
it('shares the top bar line with the chat page header wherever the pane holds it', () => {
  expect(css).toMatch(/\.jini-chat-pane--workspace \.jini-chat-pane__header \{ min-height:56px/);
  expect(css).toMatch(/> \.topbar > \.topbar-actions \{ display:none/);
});
