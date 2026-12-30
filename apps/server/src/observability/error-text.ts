/** What a record may say: error text is cleaned by one function before it is saved on this computer or sent
 * in an export, and host names are removed before a record leaves it. */
import { homedir } from 'node:os';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { appErrorSchema } from '@open-marketing/contracts';
import { exportSafeName, redactSecrets } from '@jini-ai/core/redaction';
import { errorClass } from './errors.js';
import { plainErrorLine } from './plain-error.js';

type MaskOptions = { exactSecrets?: readonly string[]; home?: string };
type ErrorOptions = MaskOptions & { includeText?: false; appRoot?: string };

/** The folder saved stacks give the application's own files. */
export const savedAppRoot = '/app';

// Epoch seconds or milliseconds. Written as a date first, so it is not taken for a phone number.
const epoch = /(?<![\w.-])1[6-9]\d{8}(?:\d{3})?(?![\w-]|\.\d|:\w)/g;
// The shared rules know North American numbers only. This adds any number written with a leading +.
export const internationalPhone = { name: 'phone', regex: /\+\d(?:[\s().-]{0,2}\d){6,14}/g };
const errorCode = /^[A-Za-z0-9_.-]{1,64}$/;
// Any account's home folder, not only this one: the folder name is a person's name.
const homeFolder = /(?<![\w.-])(?:[A-Za-z]:)?[\\/]+(?:Users|home)[\\/]+(?:[^\\/:'"\s]+(?: [\w.'-]+){1,2}(?=[\\/])|[^\\/:\s'"()]+)/g;
// A JSON parse error quotes the text it could not read, which may be chat text or a contact.
const unreadJson = /(?:\.{3})?"[\s\S]{0,100}?"(?:\.{3})? is not valid JSON/g;

/** The one masking function: keys, passwords, emails, phone numbers, home folders and unreadable JSON.
 * To be replaced by the shared Jini one when it covers these. */
export function maskErrorText({ text }: { text: string }, { exactSecrets = [], home = homedir() }: MaskOptions = {}): string {
    const known = redactSecrets({ input: text }, { exactSecrets, policy: 'exact-only' });
    const slashed = home.replaceAll('\\', '/');
    const local = home.length > 1
        ? [home, slashed, encodeURI(slashed)].reduce((rest, form) => rest.replaceAll(form, '~'), known) : known;
    const unnamed = local.replace(homeFolder, '~').replace(unreadJson, '[text] is not valid JSON');
    const dated = unnamed.replace(epoch, value => new Date(Number(value.padEnd(13, '0'))).toISOString());
    return redactSecrets({ input: dated }, { extraPatterns: [internationalPhone] });
}

function codeOf({ error }: { error: unknown }): string | undefined {
    const code: unknown = typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : undefined;
    return typeof code === 'string' && errorCode.test(code) ? code : undefined;
}

function messageOf({ error }: { error: unknown }): string {
    if (error instanceof Error) return error.message;
    if (typeof error === 'string') return error;
    const typed = appErrorSchema.safeParse(error);
    return typed.success ? typed.data.message : 'not an error object';
}

/** The errors directly behind one error: its cause, and the members of a group. */
function behind({ error }: { error: unknown }): unknown[] {
    if (!(error instanceof Error)) return [];
    const members: unknown[] = error instanceof AggregateError ? error.errors : [];
    return [error.cause, ...members].filter(next => next !== undefined && next !== null);
}

const nestedLimit = 8;

/** Every error behind this one, nearest first, each once. */
function nestedErrors({ error }: { error: unknown }): unknown[] {
    const found = [error];
    for (let at = 0; at < found.length && found.length <= nestedLimit; at += 1) {
        found.push(...behind({ error: found[at] }).filter(next => !found.includes(next)));
    }
    return found.slice(1, nestedLimit + 1);
}

function causeText({ error }: { error: unknown }): string {
    const code = codeOf({ error });
    const head = `Caused by: ${errorClass({ error })}${code ? ` [${code}]` : ''}: ${messageOf({ error })}`;
    const frames = error instanceof Error ? (error.stack ?? '').split('\n').filter(line => /^\s+at /.test(line)) : [];
    return [head, ...frames].join('\n');
}

/** The error's own stack, followed by its causes, so they are kept wherever the stack is. */
function fullStack({ error }: { error: unknown }): string | undefined {
    const own = error instanceof Error ? error.stack : undefined;
    const causes = nestedErrors({ error }).map(cause => causeText({ error: cause }));
    if (!causes.length) return own;
    return [own ?? `${errorClass({ error })}: ${messageOf({ error })}`, ...causes].join('\n');
}

/** The stack, plus the whole message when the saved one is only its plain line: the error's detail view shows both. */
function detail({ error, shortened }: { error: unknown; shortened: boolean }): string | undefined {
    const stack = fullStack({ error });
    const whole = messageOf({ error });
    if (!shortened || stack?.includes(whole)) return stack;
    return [stack, `Full message: ${whole}`].filter(Boolean).join('\n');
}

/** Masking writes a home folder as `~`, and Jini reads no frame that starts with it. The app's own folder gets a
 * fixed name first, so errors can be grouped by where they were thrown, with no one's folder name in it. */
function atAppRoot({ stack, appRoot }: { stack: string; appRoot?: string }): string {
    if (!appRoot || appRoot.length < 2) return stack;
    const root = appRoot.replace(/[\\/]+$/, '');
    const slashed = root.replaceAll('\\', '/');
    return [root, slashed, encodeURI(slashed)].reduce((rest, form) => rest.replaceAll(form, savedAppRoot), stack);
}

/** An error that holds the masked message and stack, for this computer only. */
function describedCopy({ error }: { error: unknown }, { appRoot, ...options }: ErrorOptions): Error {
    const clean = ({ text }: { text: string }) => maskErrorText({ text }, options);
    const line = plainErrorLine({ text: messageOf({ error }), clean });
    const saved = new Error(line ?? clean({ text: messageOf({ error }) }));
    const stack = detail({ error, shortened: line !== undefined });
    if (stack) saved.stack = clean({ text: atAppRoot({ stack, appRoot }) });
    else delete saved.stack;
    return saved;
}

function maskedCopy({ error, name, code }: { error: unknown; name: string; code?: string }, options: ErrorOptions): Error {
    const saved = options.includeText === false ? new Error() : describedCopy({ error }, options);
    if (options.includeText === false) delete saved.stack;
    return Object.defineProperties(saved, {
        name: { value: name, writable: true, configurable: true },
        ...(code ? { code: { value: code, writable: true, configurable: true } } : {}),
    });
}

/** Keep type and code for all reports, with masked text for local diagnostics. */
export function maskedErrors({ port }: { port: ObservabilityPort }, { exactSecrets = [], home, includeText, appRoot }: ErrorOptions = {}): ObservabilityPort {
    return { ...port, reportError: ({ error, context }) => {
        const secrets = [...exactSecrets, ...(context.exactSecrets ?? [])];
        const candidate = codeOf({ error });
        const code = includeText === false ? exportSafeName(candidate, { exactSecrets: secrets }) : candidate;
        const name = errorClass({ error }, { exactSecrets: secrets });
        const attributes = { 'om.error': name, ...(code ? { 'om.code': code } : {}), ...context.attributes };
        return port.reportError({ error: maskedCopy({ error, name, code }, { exactSecrets: secrets, home, includeText, appRoot }),
            context: { ...context, attributes } });
    } };
}

// The provider cuts each attribute at 256 characters, so long text goes out in numbered parts.
function inParts({ name, text }: { name: string; text: string }): Record<string, string> {
    const parts = (text.match(/[\s\S]{1,256}/g) ?? []).slice(0, 24);
    return Object.fromEntries(parts.map((part, index) => [index ? `${name}.${index + 1}` : name, part]));
}

/** Temporary, until Jini's OpenTelemetry provider can export masked error text: it records the type only.
 * Each error gets a short span of its own that carries the message and stack, and the provider's error
 * event lands on that span. Give it only errors that `maskedErrors` has already cleaned. */
export function describedErrors({ port }: { port: ObservabilityPort }): ObservabilityPort {
    return { ...port, reportError: ({ error, context }) => {
        const { trace, ...rest } = context;
        const { message, stack = '' } = error as Error;
        try {
            const span = port.trackOperation({ name: `error ${context.operation}`, attributes: { ...context.attributes,
                ...(trace ? { 'om.trace_id': trace.traceId } : {}),
                ...inParts({ name: 'exception.message', text: message }), ...inParts({ name: 'exception.stacktrace', text: stack }) } });
            try { return span.run(() => port.reportError({ error, context: rest })); }
            finally { span.end({ outcome: errorClass({ error }), failed: true }); }
        } catch { return false; /* A broken exporter must not turn a handled failure into another one. */ }
    } };
}

type OutboundEnd = Parameters<ReturnType<ObservabilityPort['trackOutboundCall']>['end']>[0];

function callVerdict({ statusCode, error }: OutboundEnd) {
    return { outcome: error === undefined ? String(statusCode ?? 'completed') : errorClass({ error }),
        failed: error !== undefined || (statusCode ?? 0) >= 400,
        ...(statusCode === undefined ? {} : { attributes: { 'http.response.status_code': statusCode } }) };
}

/** An outside export gets an outbound call's method, status and time. The other side's host stays on this computer:
 * it says which sites the assistant read and which services are in use. */
export function hostlessCalls({ port }: { port: ObservabilityPort }): ObservabilityPort {
    return { ...port, trackOutboundCall: ({ method }) => {
        const span = port.trackOperation({ name: 'http.outbound', attributes: { 'http.request.method': method } });
        return { run: work => span.run(work), end: ended => { span.end(callVerdict(ended)); } };
    } };
}
