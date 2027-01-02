import type { FailureReporter as Reporter } from '@open-marketing/contracts';
export { reportFailure as report, type FailureReporter as Reporter } from '@open-marketing/contracts';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { errorClass, errorCode, keepError } from './errors.js';

// The driver's fixed result names. A prefix alone would admit arbitrary text.
const sqliteCodes = new Set(`SQLITE_OK SQLITE_ERROR SQLITE_INTERNAL SQLITE_PERM SQLITE_ABORT SQLITE_BUSY SQLITE_LOCKED SQLITE_NOMEM
SQLITE_READONLY SQLITE_INTERRUPT SQLITE_IOERR SQLITE_CORRUPT SQLITE_NOTFOUND SQLITE_FULL SQLITE_CANTOPEN
SQLITE_PROTOCOL SQLITE_EMPTY SQLITE_SCHEMA SQLITE_TOOBIG SQLITE_CONSTRAINT SQLITE_MISMATCH SQLITE_MISUSE
SQLITE_NOLFS SQLITE_AUTH SQLITE_FORMAT SQLITE_RANGE SQLITE_NOTADB SQLITE_NOTICE SQLITE_WARNING SQLITE_ROW
SQLITE_DONE SQLITE_ERROR_MISSING_COLLSEQ SQLITE_ERROR_RETRY SQLITE_ERROR_SNAPSHOT SQLITE_IOERR_READ
SQLITE_IOERR_SHORT_READ SQLITE_IOERR_WRITE SQLITE_IOERR_FSYNC SQLITE_IOERR_DIR_FSYNC SQLITE_IOERR_TRUNCATE
SQLITE_IOERR_FSTAT SQLITE_IOERR_UNLOCK SQLITE_IOERR_RDLOCK SQLITE_IOERR_DELETE SQLITE_IOERR_BLOCKED
SQLITE_IOERR_NOMEM SQLITE_IOERR_ACCESS SQLITE_IOERR_CHECKRESERVEDLOCK SQLITE_IOERR_LOCK SQLITE_IOERR_CLOSE
SQLITE_IOERR_DIR_CLOSE SQLITE_IOERR_SHMOPEN SQLITE_IOERR_SHMSIZE SQLITE_IOERR_SHMLOCK SQLITE_IOERR_SHMMAP
SQLITE_IOERR_SEEK SQLITE_IOERR_DELETE_NOENT SQLITE_IOERR_MMAP SQLITE_IOERR_GETTEMPPATH SQLITE_IOERR_CONVPATH
SQLITE_IOERR_VNODE SQLITE_IOERR_AUTH SQLITE_IOERR_BEGIN_ATOMIC SQLITE_IOERR_COMMIT_ATOMIC
SQLITE_IOERR_ROLLBACK_ATOMIC SQLITE_IOERR_DATA SQLITE_IOERR_CORRUPTFS SQLITE_IOERR_IN_PAGE
SQLITE_LOCKED_SHAREDCACHE SQLITE_LOCKED_VTAB SQLITE_BUSY_RECOVERY SQLITE_BUSY_SNAPSHOT SQLITE_CANTOPEN_NOTEMPDIR
SQLITE_CANTOPEN_ISDIR SQLITE_CANTOPEN_FULLPATH SQLITE_CANTOPEN_CONVPATH SQLITE_CANTOPEN_DIRTYWAL
SQLITE_CANTOPEN_SYMLINK SQLITE_CORRUPT_VTAB SQLITE_CORRUPT_SEQUENCE SQLITE_CORRUPT_INDEX SQLITE_READONLY_RECOVERY
SQLITE_READONLY_CANTLOCK SQLITE_READONLY_ROLLBACK SQLITE_READONLY_DBMOVED SQLITE_READONLY_CANTINIT
SQLITE_READONLY_DIRECTORY SQLITE_ABORT_ROLLBACK SQLITE_CONSTRAINT_CHECK SQLITE_CONSTRAINT_COMMITHOOK
SQLITE_CONSTRAINT_FOREIGNKEY SQLITE_CONSTRAINT_FUNCTION SQLITE_CONSTRAINT_NOTNULL SQLITE_CONSTRAINT_PRIMARYKEY
SQLITE_CONSTRAINT_TRIGGER SQLITE_CONSTRAINT_UNIQUE SQLITE_CONSTRAINT_VTAB SQLITE_CONSTRAINT_ROWID
SQLITE_CONSTRAINT_PINNED SQLITE_CONSTRAINT_DATATYPE SQLITE_NOTICE_RECOVER_WAL SQLITE_NOTICE_RECOVER_ROLLBACK
SQLITE_NOTICE_RBU SQLITE_WARNING_AUTOINDEX SQLITE_AUTH_USER SQLITE_OK_LOAD_PERMANENTLY SQLITE_OK_SYMLINK`.split(/\s+/));

function knownCode({ error }: { error: unknown }): string | undefined {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (typeof code !== 'string' || !errorCode.test(code)) return undefined;
    return code.startsWith('SQLITE_') && !sqliteCodes.has(code) ? undefined : code;
}

const identifier = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
// What SQLite says about the schema: the words, then the names they are about.
const aboutNames = /^(no such (?:table|column|index|view|trigger|function|module|savepoint)|ambiguous column name|(?:UNIQUE|NOT NULL) constraint failed): ([\s\S]*)$/;
const aboutCheck = /^CHECK constraint failed: /;
const quoted = /(["'`])(?:(?!\1)[\s\S]|\1\1)*(?:\1|$)/g;
const masked = '[value]';

function namesOnly({ text }: { text: string }): string {
    return text.split(', ').map(name => name.split('.').every(part => identifier.test(part)) ? name : masked).join(', ');
}

/** SQLite's own sentence. Its names come from the schema; a quoted part is a piece of the statement and may
 * be a value, and so may a name that is not written like one. */
function sqliteMessage({ text }: { text: string }): string {
    const named = aboutNames.exec(text);
    if (named) return `${named[1]}: ${namesOnly({ text: named[2] ?? '' })}`;
    const open = text.replace(quoted, masked);
    return aboutCheck.test(text) ? open.slice(0, 200) : open;
}

/** The driver writes these sentences; any other error's text is its own, and is masked where it is kept. */
function messageOf({ error }: { error: unknown }): string {
    if (!(error instanceof Error)) return typeof error === 'string' ? error : 'not an error object';
    return error.name === 'SqliteError' || knownCode({ error })?.startsWith('SQLITE_') ? sqliteMessage({ text: error.message }) : error.message;
}

/** Where it was thrown, without the heading, which repeats the message. */
function framesOf({ error }: { error: unknown }): string[] {
    if (!(error instanceof Error) || !error.stack) return [];
    const body = error.message ? error.stack.split(error.message).slice(1).join(error.message) : error.stack;
    return body.split('\n').filter(line => /^\s+at /.test(line));
}

/** Failures the app recovers from. The step says what was being done. Text is masked by the port that keeps it. */
export function evidence({ port }: { port: ObservabilityPort }): Reporter {
    return { record({ error, operation, step }, options) {
        const runId = options?.attributes?.['om.run_id'];
        const safe = new Error(step + ': ' + messageOf({ error }));
        safe.name = errorClass({ error });
        const frames = framesOf({ error });
        if (frames.length) safe.stack = [`${safe.name}: ${safe.message}`, ...frames].join('\n');
        else delete safe.stack;
        const code = knownCode({ error });
        if (code) Object.assign(safe, { code });
        keepError({ port, operation, error: safe }, { attributes: { 'om.step': step.replaceAll(/[^a-z_]+/g, '_'), ...(typeof runId === 'string' ? { 'om.run_id': runId } : {}) } });
    } };
}
