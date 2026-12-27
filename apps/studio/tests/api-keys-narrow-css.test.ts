import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/widgets/om-chat/chat.css', import.meta.url), 'utf8');

it('keeps the API keys fields inside a phone-width dialog beside a long callback address', () => {
  // Each grid around a card sizes its only column to the widest child unless the column may shrink.
  expect(css).toMatch(/\.om-keys-content > ul \{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  expect(css).toMatch(/\.om-keys-content > ul > li \{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  expect(css).toMatch(/\.om-keys-content code \{[^}]*overflow-wrap:\s*anywhere/);
});
