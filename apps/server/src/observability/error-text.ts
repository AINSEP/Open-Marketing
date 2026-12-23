/** What a record may say: error text is cleaned before it is saved on this computer; text and host names are removed before one leaves it. */
import { homedir } from 'node:os';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { redactSecrets } from '@jini-ai/core/redaction';
import { errorClass } from './errors.js';

type MaskOptions = { exactSecrets?: readonly string[]; home?: string };

// Epoch seconds or milliseconds. Written as a date first, so it is not taken for a phone number.
const epoch = /(?<![\w.-])1[6-9]\d{8}(?:\d{3})?(?![\w-]|\.\d|:\w)/g;
// The shared rules know North American numbers only. This adds any number written with a leading +.
const phone = /\+\d(?:[\s().-]{0,2}\d){6,14}/g;
const errorCode = /^[A-Za-z0-9_.-]{1,64}$/;

/** The one masking function: keys, passwords, emails, phone numbers and the home folder.
 * To be replaced by the shared Jini one when it covers these. */
export function maskErrorText({ text }: { text: string }, { exactSecrets = [], home = homedir() }: MaskOptions = {}): string {
    const known = redactSecrets({ input: text }, { exactSecrets, policy: 'exact-only' });
    const slashed = home.replaceAll('\\', '/');
    const local = home.length > 1
        ? [home, slashed, encodeURI(slashed)].reduce((rest, form) => rest.replaceAll(form, '~'), known) : known;
    const dated = local.replace(epoch, value => new Date(Number(value.padEnd(13, '0'))).toISOString());
    return redactSecrets({ input: dated.replace(phone, '[REDACTED:phone]') });
}

function codeOf({ error }: { error: unknown }): string | undefined {
    const code: unknown = typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : undefined;
    return typeof code === 'string' && errorCode.test(code) ? code : undefined;
}

function maskedCopy({ error }: { error: unknown }, options: MaskOptions): Error {
    const saved = new Error(maskErrorText({ text: error instanceof Error ? error.message : String(error) }, options));
    saved.name = errorClass({ error });
    if (error instanceof Error && error.stack) saved.stack = maskErrorText({ text: error.stack }, options);
    else delete saved.stack;
    return saved;
}

/** The local store keeps the type, the code and the masked message and stack. Every saved error passes here. */
export function savedErrors({ port }: { port: ObservabilityPort }, { exactSecrets = [], home }: MaskOptions = {}): ObservabilityPort {
    return { ...port, reportError: ({ error, context }) => {
        const secrets = [...exactSecrets, ...(context.exactSecrets ?? [])];
        const code = codeOf({ error });
        const attributes = { 'om.error': errorClass({ error }), ...(code ? { 'om.code': code } : {}), ...context.attributes };
        return port.reportError({ error: maskedCopy({ error }, { exactSecrets: secrets, ...(home ? { home } : {}) }),
            context: { ...context, attributes } });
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

/** An outside export gets the error's type and code only: no message and no stack, masked or not. */
export function typeOnlyErrors({ port }: { port: ObservabilityPort }): ObservabilityPort {
    return { ...port, reportError: ({ error, context }) => {
        const bare = new Error(errorClass({ error }));
        bare.name = bare.message;
        delete bare.stack;
        const code = codeOf({ error });
        return port.reportError({ error: code ? Object.assign(bare, { code }) : bare, context });
    } };
}
