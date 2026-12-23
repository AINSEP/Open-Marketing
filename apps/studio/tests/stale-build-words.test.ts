import { expect, it } from 'vitest';
import { STALE_CHUNK_MESSAGE } from '@jini-ai/core/stale-chunk';
import { OM_LOCALES } from '@open-marketing/contracts';
import { studioDictionaries } from './support/words.js';

it.each(OM_LOCALES.filter(({ code }) => code !== 'en'))('words the newer-build notice in $code', ({ code }) => {
  expect(studioDictionaries[code]?.[STALE_CHUNK_MESSAGE]).toBeTruthy();
  expect(studioDictionaries[code]?.Reload).toBeTruthy();
});
