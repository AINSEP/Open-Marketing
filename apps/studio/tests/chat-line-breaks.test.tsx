// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '@jini-ai/chat/react';
import { expect, it } from 'vitest';

const email = 'Subject: Welcome\nHi Sam,\nThanks for joining.\nBest,\nLumen';

it('keeps a drafted email as one paragraph whose line breaks only survive through CSS', () => {
    const html = renderToStaticMarkup(createElement(Markdown, null, email));
    expect(html).toBe('<p>Subject: Welcome\nHi Sam,\nThanks for joining.\nBest,\nLumen</p>');
    const css = readFileSync(new URL('../src/widgets/om-chat/chat.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.jini-message-content p\s*\{[^}]*white-space:\s*pre-line/);
});
