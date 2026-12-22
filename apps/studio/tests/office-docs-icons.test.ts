import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { withDocsIcons } from '../src/pages/office/model/docs-icons.js';
import { DocsGlyph } from '../src/pages/office/ui/DocsGlyph.js';

it('draws a toolbar icon instead of its name', () => {
    const markup = renderToStaticMarkup(createElement(DocsGlyph, { name: 'paint-brush-line' }));
    expect(markup).toContain('ri-paint-brush-line');
    expect(markup).not.toContain('paint brush');
});

it('gives the editor the icon component and keeps the rest of the adapter', () => {
    const mountEditor = vi.fn((_options: object) => 'editor');
    const original = { mountEditor, other: 1 };
    const adapter = withDocsIcons({ adapter: original });
    expect(adapter.mountEditor({ html: '<p></p>' })).toBe('editor');
    expect(mountEditor).toHaveBeenCalledWith({ html: '<p></p>', Glyph: DocsGlyph });
    expect(adapter).toMatchObject({ other: 1 });
});
