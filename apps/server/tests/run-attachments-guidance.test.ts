import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type PptxGenJs from 'pptxgenjs';
import { expect, it } from 'vitest';
import { createRunFileReader, runAttachmentDefinition, runFileResult } from '../src/om-tools/run-attachments.js';

const attachmentId = '52e3ad41-8900-4ce2-b641-4a00ec9930eb';
const page = { header: ['segment', 'conversion'], rows: [['Mens E-Mail', '1']] };
const csv = ({ nextCursor }: { nextCursor?: string }) => ({ ok: true as const, name: 'hillstrom.csv', mime: 'text/csv', size: 3_964_977,
    content: { kind: 'csv' as const, ...page, ...(nextCursor === undefined ? {} : { nextCursor }) } });

// Root: a 64k-row CSV was paged into the model ten times and the run stopped; nothing pointed it at spreadsheet_query.
it('points a spreadsheet that continues past one page at spreadsheet_query with the attachment ID', () => {
    const outcome = runFileResult({ result: csv({ nextCursor: '2000' }), attachmentId });
    expect(outcome.ok && outcome.value.guidance).toContain(`"attachment:${attachmentId}"`);
    expect(outcome.ok && outcome.value.guidance).toContain('spreadsheet_query');
});

it('adds no guidance when the whole spreadsheet fits in one page', () => {
    const outcome = runFileResult({ result: csv({}), attachmentId });
    expect(outcome.ok && outcome.value.guidance).toBeUndefined();
});

it('flags a workbook sheet that continues', () => {
    const result = { ok: true as const, name: 'book.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 9,
        content: { kind: 'workbook' as const, sheets: [{ name: 'Sheet1', ...page, nextCursor: '2000' }] } };
    const outcome = runFileResult({ result, attachmentId });
    expect(outcome.ok && outcome.value.guidance).toContain('spreadsheet_query');
});

// Root: a workbook past the reader's limits was refused with no next step, and the model retried the same read (bug 7774).
it('points a file refused as too large at spreadsheet_query', () => {
    const outcome = runFileResult({ result: { ok: false, code: 'too_large', message: 'Too large.' }, attachmentId });
    expect(!outcome.ok && outcome.error.code).toBe('limit_exceeded');
    expect(!outcome.ok && outcome.error.message).toContain(`spreadsheet_query (search_tools "spreadsheet query") with jiniAttachmentId "attachment:${attachmentId}"`);
});

it('tells the model to aggregate spreadsheets instead of paging them', async () => {
    const definition = runAttachmentDefinition({ read: async () => ({ ok: true, value: { ...csv({}), untrusted: true } }) as never });
    expect(definition.description).toContain('use spreadsheet_query');
    const playbook = await readFile(new URL('../../../content/agent-plugins/om-playbook/skills/om-playbook/SKILL.md', import.meta.url), 'utf8');
    expect(playbook).toContain('## Analyse an attached spreadsheet');
});

// Root: no PowerPoint extractor was registered, so an attached template could not be read (bug 7889).
it('reads the slide text, colors and fonts of an attached PowerPoint file', async () => {
    const PowerPoint = createRequire(import.meta.url)('pptxgenjs') as typeof PptxGenJs.default;
    const deck = new PowerPoint();
    deck.addSlide().addText('Autumn launch plan', { x: 1, y: 1, w: 5, h: 1 });
    const bytes = new Uint8Array(await deck.write({ outputType: 'nodebuffer' }) as Buffer);
    const result = await createRunFileReader({}).read({ attachmentId }, { attachments: { resolveAttachment: async () => ({ bytes, name: 'Launch.pptx',
        mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }) } });
    const outcome = JSON.stringify(runFileResult({ result, attachmentId }));
    expect(outcome).toContain('Autumn launch plan');
    expect(outcome).toContain('Colors: ');
    expect(outcome).toContain('Fonts: ');
});

it.each([
    ['large.pdf', 'smaller page ranges'],
    ['large.docx', 'separate smaller Word documents'],
    ['large.pptx', 'needed slide ranges'],
    ['large.csv', 'export the needed rows and columns'],
    ['large.txt', 'breaking very long lines'],
])('gives a usable next step when the extractor refuses %s', (name, step) => {
    const outcome = runFileResult({ result: { ok: false, code: 'too_large', message: 'Reader limit reached.' }, attachmentId, name });
    expect(outcome).toMatchObject({ ok: false, error: { code: 'limit_exceeded', message: expect.stringContaining(step) } });
});
