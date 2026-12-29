import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pagePhotoLog } from './fake-services/c1-vendors.mjs';
import { png } from './fake-services/sites.mjs';

const chosenPage = { path: '/v25.0/456', authorization: /^Bearer EAAFixtureOnly/ };

async function received({ ctx }) {
  const log = await readFile(join(ctx.state, pagePhotoLog), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  return log.split('\n').filter(Boolean).map(line => JSON.parse(line));
}

/** With no caption the Page must have received nothing at all, not even a token read.
 * Otherwise exactly one token read and one upload of the approved bytes and caption to the chosen Page.
 * @param {{ ctx: { state: string }, caption?: string }} required */
export async function pagePhotoWitness({ ctx, caption }) {
  const sent = await received({ ctx });
  if (caption === undefined) return assert.deepEqual(sent, [], 'The Page was contacted without an approval');
  assert.deepEqual(sent.map(({ method, path }) => method + ' ' + path), ['GET ' + chosenPage.path, 'POST ' + chosenPage.path + '/photos'],
    'Expected one token read and one upload for the chosen Page');
  const [lookup, upload] = sent;
  assert.match(lookup.authorization, chosenPage.authorization);
  const { picture, ...fields } = upload;
  assert.deepEqual(fields, { method: 'POST', path: chosenPage.path + '/photos', authorization: 'Bearer fixture-page-token',
    fields: ['picture', 'caption', 'published'], caption, published: 'true', pictureType: 'image/png' });
  assert.deepEqual(Buffer.from(picture, 'base64'), png, 'Uploaded picture differs from the approved file');
}
