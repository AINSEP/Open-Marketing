import { expect, it } from 'vitest';
import { supportedLocales } from '../../packages/contracts/src/values/index.ts';
import { dictionaryProblems } from '../scripts/i18n-check.mjs';

const key = 'Hello {name}, meet {name}';
const sourceKeys = new Set([key]);
function fixture() {
  return Object.fromEntries(supportedLocales.filter(locale => locale !== 'en')
    .map(locale => [locale, { [key]: locale + ' {name}, {name}' }]));
}

it('rejects missing locales, missing and stale keys, empty translations and mismatched placeholder names or counts', () => {
  const dictionary = fixture();
  delete dictionary.ar;
  dictionary.de = {};
  dictionary.es.Stale = 'Obsoleta';
  dictionary.id[key] = ' ';
  dictionary.fa[key] = 'سلام {name}';
  dictionary.it[key] = 'Ciao {name}, ecco {other}';
  expect(dictionaryProblems({ dictionary, sourceKeys }).issues).toEqual(expect.arrayContaining([
    'ar: missing or invalid locale', 'de: missing key ' + JSON.stringify(key), 'stale key "Stale"',
    'id: empty or invalid translation ' + JSON.stringify(key),
    'fa: placeholder mismatch ' + JSON.stringify(key), 'it: placeholder mismatch ' + JSON.stringify(key),
  ]));
});

it('accepts placeholder reordering and limits English-identical copy to reviewed locale and key pairs', () => {
  const dictionary = fixture();
  dictionary.es[key] = key;
  dictionary.de[key] = key;
  expect(dictionaryProblems({ dictionary, sourceKeys }, { allow: [{ locale: 'es', key, reason: 'Test fixture' }] }).issues)
    .toEqual(['de: identical to English without a reviewed exception ' + JSON.stringify(key)]);
  const anotherKey = 'Move {source} to {target}';
  const reordered = Object.fromEntries(Object.keys(dictionary).map(locale => [locale, { [anotherKey]: '{target} ← {source}' }]));
  expect(dictionaryProblems({ dictionary: reordered, sourceKeys: new Set([anotherKey]) }).issues).toEqual([]);
});
