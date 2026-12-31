import type { CallContext, Outcome } from './values/index.js';
import type { UnitOfWork } from './sql.js';

type Identifier = { kind: 'email' | 'phone'; raw: string };
type Subject = { subjectId: string };
type Result<T> = Promise<Outcome<T>>;
export type ContactSyncCall = {
    context: CallContext;
    signal?: AbortSignal;
    binding: { pluginId: string; connectionId: string; accountId: string };
    review?: unknown;
};
export type ContactSyncOperation = { operationId: string; effect: 'read' | 'write'; name: string; args: Record<string, unknown> };

/** Server-bound dependencies for a single preview or reviewed page. */
export type ContactSyncHost = {
    unit: UnitOfWork;
    digest(input: { value: unknown }): string;
    normalizeEmail(input: { raw: string }): Outcome<string>;
    normalizePhoneE164(input: { raw: string }): Outcome<string>;
    identifiersFor(input: Subject): Result<readonly { kind: string; normalizedValue: string }[]>;
    resolve(input: { identifier: Identifier }): Result<Subject>;
    list(input: { page: { limit: number; cursor?: string } }): Result<{ items: readonly Subject[]; cursor: string | null }>;
    upsert(input: { identifiers: Identifier[] }): Result<Subject>;
    editAddress(input: Subject & { kind: Identifier['kind']; oldValue: string; newValue: string }): Result<Subject>;
    invoke(input: ContactSyncOperation): Result<unknown>;
};
export type ContactSync = (call: ContactSyncCall, host: ContactSyncHost) => Result<unknown>;
