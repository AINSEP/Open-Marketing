import { z } from 'zod';
import { watchChatWrites } from '../../../shared/api/plugin-page.js';
import { withDocsIcons } from './docs-icons.js';
import { downloadOfficeFile, importOfficePage, lastingSignal, officeAction, officeField, officeLibraryPicker, listOfficeFiles, openOfficeRecord, pieceInvoke, readOfficePiece, runOfficeTool } from './office-piece.js';
import type { PieceAdapter, PieceConnection, PieceScope } from './office-piece.js';

const listenerSchema = z.function({ input: [z.unknown()] });
const id = z.object({ id: z.string() });
const listChange = z.object({ id: z.string(), revision: z.number(), title: z.string().optional(), trashed: z.boolean().optional() });
const documentSnapshot = z.object({ title: z.string(), revision: z.number() }).passthrough();
const openDocument = z.function({ input: [z.string(), z.string(), z.object({ ref: z.string().optional() }).optional()] })
    .implement((_piece, _view, params) => openOfficeRecord({ piece: 'docs', ref: params?.ref }));
/** Reads and exports leave a document as it is; every other completed om_doc_* call changes one. */
export const docWrites = /^(?:.*__)?om_doc_(?!(?:list|read|export)$)[a-z_]{1,40}$/;
const docCommands = {
    accept: 'om_doc_accept', create: 'om_doc_create', duplicate: 'om_doc_duplicate', edit: 'om_doc_edit', export: 'om_doc_export',
    import_files: 'om_doc_import_files', rename: 'om_doc_rename', restore: 'om_doc_restore', trash: 'om_doc_trash', undo: 'om_doc_undo',
} as const;
type DocCommand = keyof typeof docCommands;
type DocTarget = { ref: string; expectedRevision: number };
type DocPagePatch = { html: string; review?: boolean };
type MountDocs = (hooks: Record<string, unknown>) => PieceAdapter;

export async function connectDocs(connection: PieceConnection) {
    const createDocsPage = await importOfficePage<MountDocs>({ ...connection, piece: 'docs', name: 'createDocsPage' });
    return {
        invoke: pieceInvoke.implementAsync(async (name, input, _options) => listAction({ connection, name, input })),
        async mount(scope: PieceScope) {
            const tools = docsTools({ ...connection, signal: scope.signal });
            const { edit } = docsTools({ ...connection, signal: lastingSignal(connection) }).docPort;
            let publish: ReturnType<typeof listenerSchema.parse> | undefined;
            const subscribe = z.function({ input: [z.unknown(), listenerSchema] }).implement((_target, listener) => {
                publish = listener;
                return () => { publish = undefined; };
            });
            const controls = await documentControls({ scope, tools, connection, changed: ({ value }) => { publish?.(value); } });
            const ref = scope.route.params?.ref;
            const page = createDocsPage({
                docs: { ...tools.docPort, edit },
                // The toolbar above the list already creates.
                tools: ['doc_rename', 'doc_duplicate', 'doc_trash'],
                subscribe,
                loadEditor: async () => {
                    await import('@jini-ai/office/docs/styles.css');
                    return withDocsIcons({ adapter: await import('@jini-ai/office/docs/tiptap') });
                },
                delivery: { download: z.function({ input: [z.unknown()] }).implement(file => downloadOfficeFile({ file, root: scope.root })) },
            });
            const release = await page.mount({ ...scope, open: openDocument });
            scope.root.prepend(controls);
            if (!ref) return release;
            // Jini's page keeps unsaved typing and offers the newer revision instead of replacing it.
            const unwatch = watchChatWrites({ session: connection.session, changes: docWrites, refresh: () => {
                void tools.open({ ref }).then(value => {
                    if (scope.signal.aborted) return;
                    showTitle({ controls, title: documentSnapshot.parse(value).title });
                    publish?.(value);
                })
                    .catch((error: unknown) => { if (!scope.signal.aborted) officeStatus({ controls, error }); });
            } });
            return () => { unwatch(); if (typeof release === 'function') release(); };
        },
    };
}

/** The list rows name the change. Jini sends no title for a copy, so the copy is named after the original. */
async function listAction({ connection, name, input }: { connection: PieceConnection; name: string; input: unknown }) {
    if (name === 'doc_list') return listOfficeFiles({ connection, name: 'doc.list', query: input });
    const { id, revision, title, trashed } = listChange.parse(input);
    const tools = docsTools(connection);
    if (name === 'doc_rename') return tools.run({ name: 'rename', input: { id, revision, title } });
    if (name === 'doc_duplicate') {
        const original = documentSnapshot.parse(await tools.open({ ref: id }));
        return tools.run({ name: 'duplicate', input: { id, title: original.title.slice(0, 195) + ' copy' } });
    }
    return tools.run({ name: trashed ? 'trash' : 'restore', input: { id, revision } });
}

function docsTools(connection: Pick<PieceConnection, 'api' | 'runtime' | 'signal'>) {
    const open = ({ ref }: { ref: string }) => readOfficePiece({ ...connection, name: 'doc.get', input: { id: ref } });
    const run = ({ name, input }: { name: DocCommand; input: unknown }) => runOfficeTool({ ...connection, name: docCommands[name], input });
    const update = async ({ name, target, fields }: { name: DocCommand; target: DocTarget; fields?: Record<string, unknown> }) => {
        await run({ name, input: { id: target.ref, revision: target.expectedRevision, ...fields } });
        return open(target);
    };
    return { open, run, docPort: {
        open, edit: ({ patch, ref, expectedRevision }: DocTarget & { patch: DocPagePatch }) =>
            update({ name: 'edit', target: { ref, expectedRevision }, fields: { html: patch.html, suggest: patch.review } }),
        accept: (target: DocTarget) => update({ name: 'accept', target }),
        // Suggestions are stored when they are made, so saving them again has nothing to write.
        save: open,
        undo: (target: DocTarget) => update({ name: 'undo', target }),
        export: ({ ref, expectedRevision, format }: DocTarget & { format: string }) =>
            run({ name: 'export', input: { id: ref, revision: expectedRevision, format } }),
    } };
}

/** Follow a rename made in chat, but keep a title that the owner is typing. */
function showTitle({ controls, title }: { controls: HTMLElement; title: string }) {
    const input = controls.querySelector<HTMLInputElement>('input[name="title"]')!;
    if (input.value === input.defaultValue) input.value = title;
    input.defaultValue = title;
}

function officeStatus({ controls, error }: { controls: HTMLElement; error: unknown }) {
    controls.querySelector('[role="status"]')!.textContent = error instanceof Error ? error.message : String(error);
}

/** With no Word file in the Library, an empty list and a dead button only look broken: leave both out. */
function wordImport({ root, source, label, run }: { root: HTMLElement; source: { wrapper: HTMLElement; select: HTMLSelectElement }; label: string; run(): void }) {
    if (source.select.options.length === 0) return [];
    const group = root.ownerDocument.createElement('div');
    group.className = 'om-office__import';
    group.append(source.wrapper, officeAction({ root, label, run }));
    return [group];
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
    title.input.defaultValue = snapshot?.title ?? '';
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
        const importing = wordImport({ root, source, label: t('Import Word file'), run: submit({ name: 'import_files', input: () => ({ reference: source.select.value }) }) });
        toolbar.append(title.wrapper, officeAction({ root, label: t('New document'), run: submit({ name: 'create', input: () => ({ title: title.input.value }) }) }),
            ...importing);
    }
    toolbar.append(status);
    return toolbar;
}
