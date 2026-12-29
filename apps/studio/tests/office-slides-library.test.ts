/** @vitest-environment jsdom */
import { expect, it, vi } from 'vitest';
import type { Outcome, OfficeReply } from '@open-marketing/contracts';
import { libraryPage, openImportedFiles, slidesLibrary } from '../src/pages/office/model/office-slides-library.js';

const item = ({ id, name }: { id: string; name: string }) => ({ id, name, created: '2026-12-22T00:00:00.000Z' });

function library() {
  const listed: Record<string, ReturnType<typeof item>[]> = {
    image: [item({ id: 'i1', name: 'Banner.png' })],
    slides: [item({ id: 'p1', name: 'Pitch.pptx' })],
    sheet: [item({ id: 's1', name: 'Sales.xlsx' }), item({ id: 's2', name: 'Leads.csv' })],
  };
  const officeCommand = vi.fn(async ({ input }: { input: Record<string, unknown> }): Promise<Outcome<OfficeReply>> =>
    ({ ok: true, value: { kind: 'value', value: { items: listed[input.kind as string], cursor: null } } }));
  const upload = vi.fn(async ({ file }: { file: File }) => ({ ok: true as const, value: { path: 'new-' + file.name, name: file.name, size: file.size, kind: 'image' as const } }));
  const session = { getSnapshot: () => ({ tools: [] }), subscribe: () => () => undefined };
  const connection = { api: { officeCommand, attachments: { upload } }, signal: new AbortController().signal, session };
  const report = vi.fn();
  return { upload, report, files: slidesLibrary({ connection: connection as never, translate: { current: key => key }, report }) };
}

it('answers each picker with its own kind of Library file', async () => {
  const { library: ports } = library().files;
  expect((await ports.library.request({ filter: { kinds: ['image'], query: 'ban' } })).items.map(({ id }) => id)).toEqual(['i1']);
  expect((await ports.library.request({ filter: { query: '.pptx', limit: 100 } })).items.map(({ id }) => id)).toEqual(['p1']);
  expect((await ports.sheets.request({ format: 'csv' })).items.map(({ id }) => id)).toEqual(['s2']);
  expect((await ports.sheets.request({ format: 'xlsx' })).items.map(({ id }) => id)).toEqual(['s1']);
});

it('saves dropped files to the Library and tells the lists to reload', async () => {
  const { files, upload } = library();
  const changed = vi.fn();
  files.library.library.onChanged({ listener: changed });
  const result = await files.ui.dropLibraryFiles(undefined, [new File(['a'], 'a.png')]);
  expect(result).toEqual({ imported: 1, ids: ['new-a.png'], failed: [] });
  expect(upload).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(files.ui.importMessage(result)).toBe('Presentations imported: 1.');
});

it("gives Jini's page nothing that needs Studio's React", async () => {
  const { files, report } = library();
  // The page has its own React, so a Studio hook here would blank it. Outside any render a hook throws.
  const dropped = vi.fn();
  const { handlers } = files.ui.useFileDrop(dropped) as { handlers: { onDrop(event: { preventDefault(): void; dataTransfer: object }): void } };
  const file = new File(['a'], 'a.pptx');
  handlers.onDrop({ preventDefault: () => undefined, dataTransfer: { types: ['Files'], files: [file] } });
  expect(dropped).toHaveBeenCalledWith([file]);
  const action = files.ui.useLibraryAction();
  await action.run({ work: async () => { throw new Error('Drop PowerPoint (.pptx) files'); } });
  expect(report).toHaveBeenLastCalledWith({ message: 'Drop PowerPoint (.pptx) files', failed: true });
  expect(files.ui).not.toHaveProperty('useLibraryQuery');
});

it('pages the matches by offset', () => {
  const files = ['a', 'b', 'c'].map(name => item({ id: name, name }));
  expect(libraryPage({ files, limit: 2 })).toEqual({ items: files.slice(0, 2), more: true });
  expect(libraryPage({ files, offset: 2, limit: 2 })).toEqual({ items: files.slice(2), more: false });
});

it('downloads an imported presentation instead of opening an address Studio has no page for', () => {
  const root = document.createElement('div');
  root.innerHTML = '<a href="#/files/p1">Pitch.pptx</a>';
  const release = openImportedFiles({ root });
  const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  root.querySelector('a')!.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(clicked).toHaveBeenCalledTimes(1);
  clicked.mockRestore();
  release();
});
