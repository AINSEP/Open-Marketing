import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { pdfUiSlots } from '../src/pages/office/ui/PdfUiSlots.js';

const scope = { root: { ownerDocument: { documentElement: { lang: 'en' } } }, t: (key: string) => key };

it('draws the PDF page title without repeating what the drop area says', () => {
    const { PageHeading } = pdfUiSlots(scope as unknown as Parameters<typeof pdfUiSlots>[0]);
    const html = renderToStaticMarkup(createElement(PageHeading, {
        title: 'PDFs', description: 'Drop in PDFs.', actions: createElement('button', null, 'Choose'),
    }));
    expect(html).toContain('<h2>PDFs</h2>');
    expect(html).not.toContain('Drop in PDFs.');
    expect(html).not.toContain('<button');
});
