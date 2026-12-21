import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createGuardedFileReader, FsFilePathError, type GuardedReaderFilesystem } from '@jini-ai/platform/fs/guarded-reader';
import { z } from 'zod';
import type { CallContext, CallOptions, Outcome } from '@open-marketing/contracts';
import { localFailure } from './local-auth.js';

export const localImportPath = z.string().min(1).max(4096).regex(/^[^\u0000-\u001f]+$/u)
    .describe('Absolute path from the user, or a path inside this conversation’s runtime workspace.');

export type ReadLocalImport = (required: { context: CallContext; path: string; maxBytes: number },
    optional?: CallOptions) => Promise<Outcome<{ name: string; bytes: Uint8Array }>>;
type RunScope = { conversationId: string; prompt: string };
type Input = Parameters<ReadLocalImport>[0];

export function bindLocalImport(deps: { stateRoot: string; filesystem: GuardedReaderFilesystem;
    runScope(input: { context: CallContext }): Promise<RunScope | undefined> }): ReadLocalImport {
    return async (input, options) => {
        const source = await importLocation({ ...input, ...deps });
        if (!source) return localFailure({ code: 'forbidden', message: 'Use a path named by the user or a file inside this conversation’s runtime workspace.' });
        if (options?.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Local file import canceled.' });
        try {
            if (source.workspace && deps.filesystem.lstatSync(source.root).isSymbolicLink()) {
                return localFailure({ code: 'forbidden', message: 'The runtime workspace must be a regular directory.' });
            }
            const reader = createGuardedFileReader({ rootPath: source.root, filesystem: deps.filesystem,
                denyRules: { segments: new Set(), filenamePatterns: [] },
                limits: { maxFileBytes: input.maxBytes, binarySniffBytes: 4096, maxListedFiles: 1, maxWalkEntries: 1, maxWalkDepth: 1 },
            }, { descriptorRead: { rejectGrowth: true } });
            const bytes = await reader.readBytes({ relativePath: source.path, maxBytes: input.maxBytes });
            if (options?.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Local file import canceled.' });
            return { ok: true, value: { name: basename(source.path), bytes } };
        } catch (error) {
            return error instanceof FsFilePathError && error.code === 'too_large'
                ? localFailure({ code: 'limit_exceeded', message: 'Local file exceeds the import size limit.' })
                : localFailure({ code: 'invalid_input', message: 'path: has an invalid format' });
        }
    };
}

async function importLocation({ context, path, runScope, stateRoot }: Input & {
    stateRoot: string; runScope(input: { context: CallContext }): Promise<RunScope | undefined>;
}) {
    if (context.principal.kind === 'owner') return isAbsolute(path) ? { root: dirname(path), path: basename(path) } : undefined;
    if (context.principal.kind !== 'agent') return;
    const run = await runScope({ context });
    if (!run) return;
    if (isAbsolute(path) && namedPath({ prompt: run.prompt, path })) return { root: dirname(path), path: basename(path) };
    // Same conversation identity as prepareCliWorkspace. Jini checks both requested and real containment.
    const hash = createHash('sha256').update(JSON.stringify([context.scope, run.conversationId])).digest('hex');
    const root = join(stateRoot, 'cli-workspaces', '.om-session-' + hash);
    return { root, path: relative(root, resolve(root, path)), workspace: true };
}

function namedPath({ prompt, path }: { prompt: string; path: string }): boolean {
    return prompt.split(/\s+/u).includes(path) || [`"${path}"`, `'${path}'`, '`' + path + '`'].some(quoted => prompt.includes(quoted));
}
