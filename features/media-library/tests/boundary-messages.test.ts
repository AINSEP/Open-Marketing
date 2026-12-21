import { it, expect } from 'vitest';
import { MediaConflictError, MediaNotFoundError, MediaValidationError, TransformValidationError } from '@jini-ai/cms/media';
import { MediaImportValidationError } from '@jini-ai/cms/media/import';
import { boundary } from '../src/boundary.js';
import { context } from './fixtures.js';

const fail = ({ error }: { error: unknown }) => boundary({ context, operation: 'media.upload', run: async () => { throw error; } });

it.each([
  { error: new MediaValidationError({ message: 'Two documents are already reading. Please try again when one finishes.' }), code: 'invalid_input' },
  { error: new TransformValidationError({ message: 'crop is outside the image' }), code: 'invalid_input' },
  { error: new MediaImportValidationError({ message: 'Redirect destination rejected' }), code: 'invalid_input' },
  { error: new MediaNotFoundError({ message: 'media m1 not found' }), code: 'forbidden' },
  { error: new MediaConflictError({ message: 'digest already stored with other bytes' }), code: 'conflict' },
  { error: new Error('database is locked'), code: 'unavailable' },
])('keeps the real cause of $error.constructor.name visible with code $code', async ({ error, code }) => {
  expect(await fail({ error })).toMatchObject({ ok: false, error: { code, message: (error as Error).message } });
});
