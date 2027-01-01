import { toolFailureDetailSchema, toolFailureReasons, toolResultInvalidDetail, type Outcome } from '@open-marketing/contracts';
import type { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';

/** A record's keys can be submitted data, so only short code-like names are repeated. */
const fieldName = /^[a-z][A-Za-z0-9_]{0,39}$/;

/** Check what a tool returned. The tool already ran, so a bad reply is never reported as an argument error.
 * The field is named by names and indexes only: values and Zod messages can hold document content.
 * `sized` marks the envelope schema, whose only rules beyond JSON are depth and byte limits.
 * @complexity O(n) time and space over the returned value.
 */
export function parseToolOutput<T>({ schema, value }: { schema: z.ZodType<T>; value: unknown }, options?: { sized: true }): Outcome<T> {
    if (options?.sized) value = omitAbsentFields({ value, depth: 0 });
    const parsed = schema.safeParse(value);
    if (parsed.success) return { ok: true, value: parsed.data };
    // The envelope reports a non-JSON entry at its root, so the value is walked to find it.
    const parts = options?.sized ? nonJsonParts({ value, trail: [] }) : parsed.error.issues[0].path;
    if (!parts) return localFailure({ code: 'limit_exceeded', message: toolFailureReasons.limit_exceeded });
    const detail = toolFailureDetailSchema.safeParse(toolResultInvalidDetail + fieldPath({ parts }));
    return localFailure({ code: 'protocol_mismatch', message: detail.data ?? toolFailureReasons.protocol_mismatch });
}

/** Where the first entry JSON cannot carry sits, or undefined when none is found within the depth limit. */
function nonJsonParts({ value, trail }: { value: unknown; trail: readonly PropertyKey[] }): readonly PropertyKey[] | undefined {
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return;
    const entries = jsonEntries({ value });
    if (!entries) return trail;
    if (trail.length >= 16) return;
    for (const [key, entry] of entries) {
        const found = nonJsonParts({ value: entry, trail: [...trail, key] });
        if (found) return found;
    }
}

/** The entries of an array or plain object. Anything else is not JSON. */
function jsonEntries({ value }: { value: unknown }): Iterable<[PropertyKey, unknown]> | undefined {
    if (Array.isArray(value)) return value.entries();
    if (typeof value !== 'object' || value === null) return;
    const prototype: unknown = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null ? Object.entries(value) : undefined;
}

/** `result.slides[0].style`. It stops before the first name that could be data. */
function fieldPath({ parts }: { parts: readonly PropertyKey[] }): string {
    let path = 'result';
    for (const part of parts) {
        if (typeof part === 'number') path += '[' + part + ']';
        else if (typeof part === 'string' && fieldName.test(part)) path += '.' + part;
        else break;
    }
    return path;
}

/** Only the JSON envelope omits absent record fields. Keep array positions, non-records
 * and everything past the envelope depth limit intact for the original validator. */
function omitAbsentFields({ value, depth }: { value: unknown; depth: number }): unknown {
    if (depth >= 16 || value === null || typeof value !== 'object') return value;
    const visit = ({ entry }: { entry: unknown }) => omitAbsentFields({ value: entry, depth: depth + 1 });
    if (Array.isArray(value)) return value.map(entry => visit({ entry }));
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) return value;
    return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)
        .map(([key, entry]) => [key, visit({ entry })]));
}
