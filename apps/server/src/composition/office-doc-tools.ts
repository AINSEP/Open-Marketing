import { fromMarkdown, OfficeError, readDocument, type DocRef, type DocSnapshot, type DocumentPatch } from '@jini-ai/office/docs';
import { idSchema, type CallContext, type Outcome } from '@open-marketing/contracts';
import { z } from 'zod';
import { serviceDefinition, workspaceItemReview } from '../om-tools/service-definition.js';
import { localFailure } from './local-auth.js';
import type { bindOfficeDocuments } from './office-docs.js';
import type { OfficeDocumentFiles, listOfficeLibrary } from './office-files.js';

type Documents = Awaited<ReturnType<ReturnType<typeof bindOfficeDocuments>>>;
type DocumentText = { title: string; revision: number } & Pick<ReturnType<typeof readDocument>, 'text' | 'sections'>;
const target = z.strictObject({ id: idSchema.describe('Document ID from om_doc_list.') });
const revision = target.extend({ revision: z.number().int().positive().describe('Current document revision.') });
const title = z.string().trim().min(1).max(200);
const textOffset = z.number().int().nonnegative().optional().describe('Pass the previous nextOffset to continue.');
const textPageSize = 10_000;
const maxSections = 100;
const markdown = z.string().trim().min(1).max(60_000);
export const suggest = z.boolean().optional()
    .describe('Save this as a suggestion that the owner accepts or undoes on the page. Omit it to change the text directly.');
const section = z.number().int().positive().describe('Section number from om_doc_read.');

/** Keep offsets in UTF-16 units, but leave a split character for the next page. */
export function officeTextPage({ text, offset }: { text: string; offset: number }) {
    const end = Math.min(offset + textPageSize, text.length);
    const next = end < text.length && /[\uD800-\uDBFF]/u.test(text.charAt(end - 1)) ? end - 1 : end;
    return { text: text.slice(offset, next), nextOffset: next < text.length ? next : undefined };
}

export function pageDocument({ document, offset }: { document: DocumentText; offset: number }) {
    const { title, revision, text, sections } = document;
    // JSON can escape a single UTF-16 code unit as six bytes.
    const page = officeTextPage({ text, offset });
    const { nextOffset } = page;
    // Later parts leave out the headings: their numbers stay the same within a revision.
    const outline = offset > 0 ? {} : { sectionCount: sections.length,
        sections: sections.slice(0, maxSections).map(({ heading, ...rest }) => ({ ...rest, heading: heading.slice(0, 80).replace(/[\uD800-\uDBFF]$/u, '') })) };
    return { title, revision, ...outline, offset, text: page.text,
        ...(nextOffset !== undefined ? { nextOffset, message: 'Call om_doc_read again with the same ID and revision, and offset equal to nextOffset.' } : {}) };
}

export function officeDocumentTools({ documents, files }: {
    documents: ReturnType<typeof bindOfficeDocuments>; files: OfficeDocumentFiles;
}) {
    function define<T>(tool: { name: string; capability: string; schema: z.ZodType<T>; policy: 'read' | 'write';
        work(input: { docs: Documents; value: T; context: CallContext; signal?: AbortSignal }): Promise<unknown> }) {
        return serviceDefinition({ ...tool, name: 'om_doc_' + tool.name,
            invoke: async input => officeToolAttempt({ work: async () => tool.work({ ...input, docs: await documents(input) }) }) });
    }

    /** Change part of the document and leave the rest as the owner wrote it. */
    function edit<T extends z.input<typeof revision> & { suggest?: boolean }>(tool: { name: string; capability: string; schema: z.ZodType<T>;
        patch(input: { fields: Omit<T, 'id' | 'revision' | 'suggest'> }): DocumentPatch }) {
        return define({ ...tool, policy: 'write', work: async ({ docs, value }) => {
            const { id, revision, suggest, ...fields } = value;
            return summary({ doc: await docs.edit({ ...revisionTarget({ id, revision }), suggestion: suggest, patch: tool.patch({ fields }) }) });
        } });
    }

    return [
        define({ name: 'list', capability: 'List saved documents in the current workspace', policy: 'read',
            schema: z.strictObject({ after: idSchema.optional().describe('Pass the previous next cursor to continue.'), includeTrashed: z.boolean().optional() }),
            work: async ({ docs, value }) => {
                const { items, next } = await docs.list({ after: value.after as DocRef | undefined, limit: 50, includeTrashed: value.includeTrashed });
                return { items: items.map(({ ref, row, revision, trashed }) => ({ id: ref, title: row.title, revision, trashed })), ...(next === undefined ? {} : { next }) };
            } }),
        define({ name: 'read', capability: 'Read document text and its numbered heading sections, with an offset for the next part of a long document', policy: 'read',
            schema: target.extend({ revision: revision.shape.revision.optional(), offset: textOffset }),
            work: async ({ docs, value }) => {
                const doc = await docs.open({ ref: value.id as DocRef });
                if (value.revision !== undefined && value.revision !== doc.revision) throw new OfficeError('stale-revision', 'The document changed. Read the latest revision from offset zero.');
                return { id: value.id, ...pendingNote(doc), ...pageDocument({ document: { ...doc, ...readDocument(doc) }, offset: value.offset ?? 0 }) };
            } }),
        define({ name: 'create', capability: 'Create a document from Markdown', policy: 'write',
            schema: z.strictObject({ title, markdown: z.string().max(60_000).default('') }),
            work: async ({ docs, value }) => summary({ doc: await docs.create(value) }) }),
        edit({ name: 'edit', capability: 'Replace the contents of a document with editor HTML or Markdown',
            schema: revision.extend({ suggest, html: z.string().max(60_000).optional(), markdown: z.string().max(60_000).optional() })
                .refine(input => (input.html === undefined) !== (input.markdown === undefined), 'Supply either HTML or Markdown.'),
            patch: ({ fields }) => ({ op: 'doc.edit', html: fields.html ?? fromMarkdown(fields.markdown ?? '') }) }),
        edit({ name: 'insert', capability: 'Add Markdown to a document at the start, after a section or at the end',
            schema: revision.extend({ suggest, markdown, afterSection: z.number().int().nonnegative().optional()
                .describe('Section number from om_doc_read. Use 0 for the start, or omit it for the end.') }),
            patch: ({ fields }) => ({ op: 'doc.insert', ...fields }) }),
        edit({ name: 'replace_section', capability: 'Rewrite one numbered section of a document in Markdown',
            schema: revision.extend({ suggest, section, markdown: markdown.describe('New section text. Start with a heading to replace the heading too.') }),
            patch: ({ fields }) => ({ op: 'doc.replace_section', ...fields }) }),
        edit({ name: 'replace_text', capability: 'Find exact text in a document and replace it, keeping the formatting around it',
            schema: revision.extend({ suggest, find: z.string().min(1).max(4096), replace: z.string().max(60_000),
                occurrence: z.union([z.literal('all'), z.number().int().positive()]).optional().describe('Which match to replace. Every match by default.') }),
            patch: ({ fields }) => ({ op: 'doc.replace_text', ...fields }) }),
        edit({ name: 'format', capability: 'Set bold, italic, underline, font or alignment for a section or a whole document',
            schema: revision.extend({ suggest, section: section.optional().describe('Section number from om_doc_read. Omit it for the whole document.'),
                bold: z.boolean().optional(), italic: z.boolean().optional(), underline: z.boolean().optional(),
                font: z.string().trim().min(1).max(120).optional(), align: z.enum(['left', 'center', 'right', 'justify']).optional() }),
            patch: ({ fields }) => ({ op: 'doc.format', ...fields }) }),
        define({ name: 'rename', capability: 'Rename a saved document', policy: 'write', schema: revision.extend({ title }),
            work: async ({ docs, value }) => summary({ doc: await docs.rename({ ...revisionTarget(value), title: value.title }) }) }),
        define({ name: 'duplicate', capability: 'Duplicate a document under a new title', policy: 'write', schema: target.extend({ title }),
            work: async ({ docs, value }) => summary({ doc: await docs.duplicate({ ref: value.id as DocRef, title: value.title }) }) }),
        serviceDefinition({ name: 'om_doc_trash', capability: 'Move a saved document to Trash after owner approval',
            policy: 'destructive', schema: revision,
            prepareReview: async ({ context, value }) => {
                const result = await officeToolAttempt({ work: async () => (await documents({ context })).open(revisionTarget(value)) });
                return result.ok ? workspaceItemReview({ title: 'Move this document to Trash?', name: result.value.title, kind: 'Document' }) : result;
            },
            invoke: ({ context, value }) => officeToolAttempt({ work: async () => (await documents({ context })).trash(revisionTarget(value)) }) }),
        define({ name: 'restore', capability: 'Restore a document from Trash', policy: 'write', schema: revision,
            work: ({ docs, value }) => docs.restore(revisionTarget(value)) }),
        define({ name: 'undo', capability: 'Undo the most recent document content edit', policy: 'write', schema: revision,
            work: async ({ docs, value }) => summary({ doc: await docs.undo(revisionTarget(value)) }) }),
        define({ name: 'accept', capability: 'Accept the suggestions waiting in a document when the owner asks', policy: 'write', schema: revision,
            work: async ({ docs, value }) => summary({ doc: await docs.accept(revisionTarget(value)) }) }),
        define({ name: 'import_files', capability: 'Import a Word document from a Library file into a new document', policy: 'write',
            schema: z.strictObject({ reference: z.string().min(1).max(128) }),
            work: async ({ docs, context, value, signal }) => summary({ doc: await docs.create(await files.importWord({ context, ...value, signal })) }) }),
        define({ name: 'export', capability: 'Export a saved document to Word or PDF in the Library', policy: 'write',
            schema: revision.extend({ format: z.enum(['docx', 'pdf', 'md', 'html']) }),
            work: async ({ docs, context, value, signal }) => {
                const doc = await docs.accepted({ ref: value.id as DocRef });
                if (doc.revision !== value.revision) throw new OfficeError('stale-revision', 'The document changed. Read the latest revision before exporting.');
                return { ...await files.exportDocument({ context, doc, format: value.format, signal }), ...exportNote(doc) };
            } }),
    ];
}

function revisionTarget({ id, revision }: { id: string; revision: number }) {
    return { ref: id as DocRef, expectedRevision: revision };
}

function summary({ doc }: { doc: DocSnapshot }) {
    return { id: doc.target.ref, title: doc.title, revision: doc.revision, canUndo: doc.canUndo, ...pendingNote(doc) };
}

export function pendingNote({ pending }: { pending: number }) {
    return pending ? { pending, review: 'The owner can accept or undo these suggestions on the page.' } : {};
}

export function exportNote({ pending }: { pending: number }) {
    return pending ? { pending, message: 'The file leaves out the suggestions that the owner has not accepted.' } : {};
}

const failureCodes: Partial<Record<string, 'conflict' | 'invalid_input'>> = {
    'stale-revision': 'conflict', 'not-found': 'invalid_input', 'bad-format': 'invalid_input',
    'invalid-range': 'invalid_input', 'invalid-data': 'invalid_input', bad_sql: 'invalid_input',
};

export async function officeToolAttempt<T>({ work }: { work(): Promise<T> }): Promise<Outcome<T>> {
    try {
        return { ok: true, value: await work() };
    } catch (error) {
        const known = knownFailure({ error });
        // Jini's errors name its own read command. The assistant only has ours.
        const message = errorMessage({ error: known?.error ?? error }).replaceAll('doc.read', 'om_doc_read');
        return localFailure({ code: known?.code ?? 'unavailable', message: message.slice(0, 1024) });
    }
}

/** The transaction wraps what its body throws, so the reason the caller can act on may be a cause further down. */
function knownFailure({ error }: { error: unknown }): { error: Error; code: 'conflict' | 'invalid_input' } | undefined {
    if (!(error instanceof Error)) return undefined;
    // SQLite failures carry a code without being an OfficeError.
    const code = 'code' in error ? failureCodes[String(error.code)] : undefined;
    return code ? { error, code } : knownFailure({ error: error.cause });
}

function errorMessage({ error }: { error: unknown }): string {
    if (!(error instanceof Error)) return String(error);
    return error.cause === undefined ? error.message : error.message + ' ' + errorMessage({ error: error.cause });
}

const fileQuery = z.strictObject({ search: z.string().trim().max(240).default(''), trash: z.boolean().default(false) });
type SavedFile = { ref: string; row: { title: string; updatedAt?: number }; revision: number; trashed: boolean };

/** Answer the file lists on the Docs and Spreadsheets pages. */
export async function officeFileList({ value, list }: { value: unknown;
    list(query: { includeTrashed: boolean }): Promise<{ items: readonly SavedFile[] }> }) {
    const { search, trash } = fileQuery.parse(value);
    const wanted = search.toLocaleLowerCase();
    const { items } = await list({ includeTrashed: trash });
    return { items: items.filter(({ row, trashed }) => trashed === trash && row.title.toLocaleLowerCase().includes(wanted))
        .slice(0, 500).map(({ ref, row, revision, trashed }) => ({ id: ref, title: row.title, revision, trashed,
            ...(row.updatedAt === undefined ? {} : { updatedAt: row.updatedAt }) })) };
}

export function readOfficeDocument({ documents, command }: { documents: ReturnType<typeof bindOfficeDocuments>;
    command: { id: string; context: CallContext; value: unknown } }) {
    return officeToolAttempt({ work: async () => {
        const docs = await documents(command);
        if (command.id === 'doc.list') return officeFileList({ value: command.value, list: docs.list });
        const { id } = target.parse(command.value);
        return docs.open({ ref: id as DocRef });
    } });
}

export function readOfficeLibrary({ context, value, listLibrary }: { context: CallContext; value: unknown; listLibrary: ReturnType<typeof listOfficeLibrary> }) {
    const input = z.strictObject({ kind: z.enum(['word', 'sheet', 'pdf', 'slides', 'image']), cursor: idSchema.optional() });
    const patterns = { word: /\.docx?$/iu, sheet: /\.(csv|tsv|xlsx)$/iu, pdf: /\.pdf$/iu, slides: /\.pptx$/iu, image: 'image' as const };
    return officeToolAttempt({ work: () => {
        const { kind, cursor } = input.parse(value);
        return listLibrary({ context, pattern: patterns[kind], cursor });
    } });
}
