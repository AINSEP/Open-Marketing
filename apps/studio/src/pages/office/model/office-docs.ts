import { z } from 'zod';
import { failure, downloadOfficeFile, importOfficePage, officeAction, officeField, officeLibraryPicker, openOfficeRecord, readOfficePiece, runOfficeTool } from './office-piece.js';
import type { PieceAdapter, PieceConnection, PieceScope } from './office-piece.js';

const listenerSchema = z.function({ input: [z.unknown()] });
const id = z.object({ id: z.string() });
const documentList = z.object({ items: z.array(z.object({ id: z.string(), title: z.string() })) });
const documentSnapshot = z.object({ title: z.string(), revision: z.number() }).passthrough();
const openDocument = z.function({ input: [z.string(), z.string(), z.object({ ref: z.string().optional() }).optional()] })
    .implement((_piece, _view, params) => openOfficeRecord({ piece: 'docs', ref: params?.ref }));
const docCommands = {
    create: 'om_doc_create', duplicate: 'om_doc_duplicate', edit: 'om_doc_edit', export: 'om_doc_export',
    import_files: 'om_doc_import_files', rename: 'om_doc_rename', trash: 'om_doc_trash', undo: 'om_doc_undo',
} as const;
type DocCommand = keyof typeof docCommands;
type DocTarget = { ref: string; expectedRevision: number };
type MountDocs = (hooks: Record<string, unknown>) => PieceAdapter;

export async function connectDocs(connection: PieceConnection) {
    const createDocsPage = await importOfficePage<MountDocs>({ ...connection, piece: 'docs', name: 'createDocsPage' });
    return {
        invoke: async () => documentList.parse(await readOfficePiece({ ...connection, name: 'doc.list' })).items,
        async mount(scope: PieceScope) {
            const tools = docsTools({ ...connection, signal: scope.signal });
            let publish: ReturnType<typeof listenerSchema.parse> | undefined;
            const subscribe = z.function({ input: [z.unknown(), listenerSchema] }).implement((_target, listener) => {
                publish = listener;
                return () => { publish = undefined; };
            });
            const controls = await documentControls({ scope, tools, connection, changed: ({ value }) => { publish?.(value); } });
            const page = createDocsPage({
                docs: tools.docPort,
                subscribe,
                loadEditor: async () => {
                    await import('@jini-ai/office/docs/styles.css');
                    return import('@jini-ai/office/docs/tiptap');
                },
                delivery: { download: z.function({ input: [z.unknown()] }).implement(file => downloadOfficeFile({ file, root: scope.root })) },
            });
            const release = await page.mount({ ...scope, open: openDocument });
            scope.root.prepend(controls);
            return release;
        },
    };
}

function docsTools(connection: Pick<PieceConnection, 'api' | 'runtime' | 'signal'>) {
    const open = ({ ref }: { ref: string }) => readOfficePiece({ ...connection, name: 'doc.get', input: { id: ref } });
    const run = ({ name, input }: { name: DocCommand; input: unknown }) => runOfficeTool({ ...connection, name: docCommands[name], input });
    const update = async ({ name, target, fields }: { name: DocCommand; target: DocTarget; fields?: Record<string, unknown> }) => {
        await run({ name, input: { id: target.ref, revision: target.expectedRevision, ...fields } });
        return open(target);
    };
    return { open, run, docPort: {
        open, edit: ({ patch, ...target }: DocTarget & { patch: { html: string; review?: boolean } }) => {
            if (patch.review) throw failure({ code: 'missing-capability', message: 'Open Marketing does not save document suggestions.' });
            return update({ name: 'edit', target, fields: { html: patch.html } });
        },
        undo: (target: DocTarget) => update({ name: 'undo', target }),
        export: ({ ref, expectedRevision, format }: DocTarget & { format: string }) =>
            run({ name: 'export', input: { id: ref, revision: expectedRevision, format } }),
    } };
}

async function documentControls({ scope, tools, connection, changed }: {
    scope: PieceScope; tools: ReturnType<typeof docsTools>; connection: PieceConnection; changed(input: { value: unknown }): void;
}) {
    const { root, route, signal, t } = scope;
    const toolbar = root.ownerDocument.createElement('div');
    toolbar.className = 'om-office__controls';
    const status = root.ownerDocument.createElement('p');
    status.setAttribute('role', 'status');
    const title = officeField({ root, label: t('Document title'), name: 'title' });
    const ref = route.params?.ref;
    const snapshot = ref ? documentSnapshot.parse(await tools.open({ ref })) : undefined;
    title.input.value = snapshot?.title ?? '';
    const open = ({ value }: { value: unknown }) => openOfficeRecord({ piece: 'docs', ref: id.parse(value).id });
    if (ref) toolbar.append(officeAction({ root, label: t('All documents'), run: () => openOfficeRecord({ piece: 'docs' }) }));
    const submit = ({ name, input }: { name: DocCommand; input(): unknown }) => () => {
        status.textContent = '';
        void tools.run({ name, input: input() }).then(value => { if (!signal.aborted) open({ value }); })
            .catch((error: unknown) => { if (!signal.aborted) status.textContent = error instanceof Error ? error.message : String(error); });
    };
    if (ref && snapshot) {
        const current = async () => documentSnapshot.parse(await tools.open({ ref }));
        const rename = async () => {
            try {
                const { revision } = await current();
                await tools.run({ name: 'rename', input: { id: ref, revision, title: title.input.value } });
                status.textContent = t('Document renamed.');
                changed({ value: await tools.open({ ref }) });
            } catch (error) { status.textContent = error instanceof Error ? error.message : String(error); }
        };
        toolbar.append(title.wrapper, officeAction({ root, label: t('Rename'), run: () => { void rename(); } }),
            officeAction({ root, label: t('Duplicate'), run: submit({ name: 'duplicate', input: () => ({ id: ref, title: title.input.value }) }) }),
            officeAction({ root, label: t('Move to Trash'), run: () => {
                void current().then(({ revision }) => tools.run({ name: 'trash', input: { id: ref, revision } }))
                    .then(() => { if (!signal.aborted) openOfficeRecord({ piece: 'docs' }); })
                    .catch((error: unknown) => { if (!signal.aborted) status.textContent = error instanceof Error ? error.message : String(error); });
            } }));
    } else {
        const source = await officeLibraryPicker({ root, label: t('Word file from Library'), connection, kind: 'word' });
        const importWord = officeAction({ root, label: t('Import Word file'), run: submit({ name: 'import_files', input: () => ({ reference: source.select.value }) }) });
        importWord.disabled = source.select.options.length === 0;
        toolbar.append(title.wrapper, officeAction({ root, label: t('New document'), run: submit({ name: 'create', input: () => ({ title: title.input.value }) }) }),
            source.wrapper, importWord);
    }
    toolbar.append(status);
    return toolbar;
}
