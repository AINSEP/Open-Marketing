import { ForbiddenError, InvalidKeyGrammarError } from '@jini-ai/cms/content-types';
import { expect, it } from 'vitest';
import { collectionFailure } from '../src/collections/errors.js';

it('distinguishes workspace refusals from invalid keys and unexpected storage errors without echoing input', () => {
    const detail = { message: 'private content' };
    const denied = collectionFailure({ error: new ForbiddenError(detail) });
    expect(denied).toMatchObject({ ok: false, error: { code: 'forbidden', retryable: false } });
    const invalid = collectionFailure({ error: new InvalidKeyGrammarError(detail) });
    expect(invalid).toMatchObject({ error: { code: 'invalid_input' } });
    const failed = collectionFailure({ error: new Error(detail.message) });
    expect(failed).toMatchObject({ error: { code: 'unavailable' } });
    expect(JSON.stringify([denied, invalid, failed])).not.toContain(detail.message);
});
