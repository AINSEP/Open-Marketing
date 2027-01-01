import { captureOfficeSave } from './office-save-guard.js';
import { z } from 'zod';
import { watchChatWrites } from '../../../shared/api/plugin-page.js';
import { withDocsIcons } from './docs-icons.js';
import { downloadOfficeFile, importOfficePage, lastingSignal, officeImport, officeLibraryPicker, listOfficeFiles, officeListNavigation, openOfficeRecord, pieceInvoke, readOfficePiece, runOfficeTool } from './office-piece.js';
import type { PieceAdapter, PieceConnection, PieceScope } from './office-piece.js';
import type { OfficeHeader, PublishHeader } from './office-header.js';
import { mirrorPageButtons, savedUndoButton } from './office-header.js';
import type { OfficeProblem } from './office-problem.hooks.js';
import { forgetOpenFile } from './office-tabs.hooks.js';

const listenerSchema = z.function({ input: [z.unknown()] });
const id = z.object({ id: z.string() });
const listCreate = z.object({ title: z.string() });
const listChange = z.object({ id: z.string(), revision: z.number(), title: z.string().optional(), trashed: z.boolean().optional() });
const documentSnapshot = z.object({ title: z.string(), revision: z.number() }).passthrough();
const navigation = officeListNavigation({ piece: 'docs' });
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
            const ref = scope.route.params?.ref;
            const header = ref ? await documentHeader({ scope, tools, ref, publish: state => connection.onHeader?.(state), changed: ({ value }) => { publish?.(value); } }) : undefined;
            const controls = ref ? undefined : await importControls({ scope, tools, connection });
            const page = createDocsPage({
                docs: { ...tools.docPort, edit },
                tools: ['doc_create', 'doc_rename', 'doc_duplicate', 'doc_trash'],
                subscribe,
                loadEditor: async () => {
                    await import('@jini-ai/office/docs/styles.css');
                    return withDocsIcons({ adapter: await import('@jini-ai/office/docs/tiptap') });
                },
                delivery: { download: z.function({ input: [z.unknown()] }).implement(file => downloadOfficeFile({ file, root: scope.root })) },
            });
            const release = await page.mount({ ...scope, ...navigation, ...captureOfficeSave(scope) });
            if (controls) scope.root.prepend(controls);
            if (!ref) return release;
            // Jini's page keeps unsaved typing and offers the newer revision instead of replacing it.
            const follow = () => {
                void tools.open({ ref }).then(value => {
                    if (scope.signal.aborted) return;
                    header?.retitle({ next: documentSnapshot.parse(value).title });
                    publish?.(value);
                })
                    .catch(() => header?.fail({ message: "Couldn't load the latest version of this document.", actionLabel: 'Try again', run: follow }));
            };
            const unwatch = watchChatWrites({ session: connection.session, changes: docWrites, refresh: follow });
            return () => { unwatch(); header?.release(); if (typeof release === 'function') release(); };
        },
    };
}

/** The list rows name the change. Jini sends no title for a copy, so the copy is named after the original. */
async function listAction({ connection, name, input }: { connection: PieceConnection; name: string; input: unknown }) {
    if (name === 'doc_list') return listOfficeFiles({ connection, name: 'doc.list', query: input });
    const tools = docsTools(connection);
    if (name === 'doc_create') return tools.run({ name: 'create', input: listCreate.parse(input) });
    const { id, revision, title, trashed } = listChange.parse(input);
    if (name === 'doc_rename') return tools.run({ name: 'rename', input: { id, revision, title } });
    if (name === 'doc_duplicate') {
        const original = documentSnapshot.parse(await tools.open({ ref: id }));
        return tools.run({ name: 'duplicate', input: { id, title: original.title.slice(0, 195).replace(/[\uD800-\uDBFF]$/u, '') + ' copy' } });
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

type DocsTools = ReturnType<typeof docsTools>;
type EditorInput = { scope: PieceScope; tools: DocsTools; publish: PublishHeader; ref: string; changed(input: { value: unknown }): void };

/** The open document's name and file commands, shown in the tab row above its editor. */
async function documentHeader({ scope, tools, publish, ref, changed }: EditorInput) {
    const { signal, t } = scope;
    let title = documentSnapshot.parse(await tools.open({ ref })).title;
    let opening = false;
    let message: string | undefined;
    let problem: OfficeProblem | undefined;
    let saved: OfficeHeader['menu'] = [];
    const show = () => {
        if (signal.aborted) return;
        publish({ title, message, problem, rename: ({ title: name }) => { void rename({ name }); }, icons: [], menu: [
            ...saved,
            { id: 'duplicate', label: t('Duplicate'), icon: 'copy', run: duplicate },
            { id: 'trash', label: t('Move to Trash'), icon: 'trash', run: trash },
        ] });
    };
    const fail = (next: OfficeProblem) => {
        message = undefined;
        problem = next;
        show();
    };
    const current = async () => documentSnapshot.parse(await tools.open({ ref }));
    const rename = async ({ name }: { name: string }) => {
        problem = undefined;
        try {
            const { revision } = await current();
            await tools.run({ name: 'rename', input: { id: ref, revision, title: name } });
            const value = await tools.open({ ref });
            title = documentSnapshot.parse(value).title;
            message = t('Document renamed.');
            show();
            changed({ value });
        } catch { fail({ message: "Couldn't rename this document.", actionLabel: 'Try again', run: () => { void rename({ name }); } }); }
    };
    const duplicate = () => {
        if (opening || signal.aborted) return;
        opening = true;
        problem = undefined;
        void tools.run({ name: 'duplicate', input: { id: ref, title } })
            .then(value => { if (!signal.aborted) openOfficeRecord({ piece: 'docs', ref: id.parse(value).id }); })
            .catch(() => { opening = false; fail({ message: "Couldn't copy this document.", actionLabel: 'Try again', run: duplicate }); });
    };
    const trash = () => {
        problem = undefined;
        void current().then(({ revision }) => tools.run({ name: 'trash', input: { id: ref, revision } }))
            .then(() => {
                forgetOpenFile({ piece: 'docs', ref });
                if (!signal.aborted) openOfficeRecord({ piece: 'docs' });
            })
            .catch(() => fail({ message: "Couldn't move this document to Trash.", actionLabel: 'Try again', run: trash }));
    };
    show();
    const unmirror = mirrorPageButtons({ root: scope.root, signal, title: () => '', buttons: [savedUndoButton],
        publish: ({ menu }) => { saved = menu; show(); } });
    return {
        release: unmirror,
        /** Follows a rename made in chat. */
        retitle: ({ next }: { next: string }) => {
            title = next;
            show();
        },
        fail,
    };
}

/** Above the document list: bring in a Word file from the Library. */
async function importControls({ scope, tools, connection }: { scope: PieceScope; tools: DocsTools; connection: PieceConnection }) {
    const { root, signal, t } = scope;
    const toolbar = root.ownerDocument.createElement('div');
    toolbar.className = 'om-office__controls';
    const status = root.ownerDocument.createElement('p');
    status.setAttribute('role', 'status');
    const source = await officeLibraryPicker({ root, label: t('Word file from Library'), connection, kind: 'word' });
    let opening = false;
    const importing = officeImport({ root, source, label: t('Import Word file'), run: () => {
        if (opening || signal.aborted) return;
        opening = true;
        status.textContent = '';
        void tools.run({ name: 'import_files', input: { reference: source.select.value } })
            .then(value => { if (!signal.aborted) openOfficeRecord({ piece: 'docs', ref: id.parse(value).id }); })
            .catch((error: unknown) => {
                opening = false;
                if (!signal.aborted) status.textContent = error instanceof Error ? error.message : String(error);
            });
    } });
    toolbar.append(...importing, status);
    return toolbar;
}
