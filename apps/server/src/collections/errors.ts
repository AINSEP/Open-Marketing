import type { AppError, Outcome } from '@open-marketing/contracts';
import { ToolInputError } from '@jini-ai/core';
import {
    ContentTypeAlreadyExistsError, ContentTypeLifecycleError, ContentTypeNotFoundError as ContentTypeMissing,
    ForbiddenError as ContentTypeForbidden, InvalidFieldKindError, InvalidFieldNameGrammarError, InvalidFieldShapeError,
    InvalidKeyGrammarError, QueryableFieldCapExceededError, ReservedContentTypeKeyError, StorageOnlyFieldNotQueryableError,
    ValidationError as ContentTypeInvalid, VersionConflictError as ContentTypeVersionConflict,
} from '@jini-ai/cms/content-types';
import {
    ContentTypeNotActiveError, ContentTypeNotFoundError as EntryContentTypeMissing, EntryFieldValidationError,
    EntryNotFoundError, EntrySlugConflictError, ForbiddenError as EntryForbidden, VersionConflictError as EntryVersionConflict,
} from '@jini-ai/cms/entries';

type Classification = { matches(required: { error: unknown }): boolean; code: AppError['code']; message: string };

/** Fixed, value-free classifications for every foreign Collections failure. */
const classifications: readonly Classification[] = [
    { matches: ({ error }) => error instanceof ContentTypeForbidden || error instanceof EntryForbidden, code: 'forbidden', message: 'Collection changes are not allowed in this workspace' },
    { matches: ({ error }) => error instanceof ContentTypeVersionConflict || error instanceof EntryVersionConflict, code: 'conflict', message: 'The collection changed; read it again' },
    { matches: ({ error }) => error instanceof ContentTypeMissing || error instanceof EntryContentTypeMissing || error instanceof EntryNotFoundError,
        code: 'unavailable', message: 'Collection or entry not found in this workspace' },
    { matches: ({ error }) => error instanceof ContentTypeAlreadyExistsError || error instanceof EntrySlugConflictError,
        code: 'conflict', message: 'That collection or entry already exists' },
    { matches: ({ error }) => error instanceof ContentTypeNotActiveError || error instanceof ContentTypeLifecycleError,
        code: 'conflict', message: 'The collection is not active' },
    { matches: ({ error }) => error instanceof EntryFieldValidationError || error instanceof ContentTypeInvalid,
        code: 'invalid_input', message: 'The collection input is invalid' },
    { matches: ({ error }) => error instanceof InvalidKeyGrammarError || error instanceof ReservedContentTypeKeyError
            || error instanceof InvalidFieldNameGrammarError || error instanceof InvalidFieldKindError
            || error instanceof InvalidFieldShapeError || error instanceof QueryableFieldCapExceededError
            || error instanceof StorageOnlyFieldNotQueryableError,
        code: 'invalid_input', message: 'The collection key or fields are invalid' },
    // Jini also derives its specific workspace and lifecycle failures from ToolInputError.
    { matches: ({ error }) => error instanceof ToolInputError, code: 'invalid_input', message: 'The collection input is invalid' },
];

export function collectionFailure<T>(required: { error: unknown }): Outcome<T> {
    const found = classifications.find(classification => classification.matches({ error: required.error }));
    return collectionDenied(found ?? { code: 'unavailable', message: 'The collection operation failed' });
}

export function collectionDenied<T>(required: { code: AppError['code']; message: string }): Outcome<T> {
    return { ok: false, error: { code: required.code, message: required.message, retryable: false } };
}
