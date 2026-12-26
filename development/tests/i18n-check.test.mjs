import { expect, it } from 'vitest';
import { wordProblems } from '../scripts/i18n-check.mjs';

const key = 'Hello {name}, meet {name}';
const sourceKeys = new Set([key, 'Close']);
const problems = ({ words, locale = 'es' }, { allow } = {}) => wordProblems({ words, locale, sourceKeys }, { allow });

it.each([
  { fault: 'a stale key', words: { Stale: 'Obsoleta' }, problem: 'es: stale key "Stale"' },
  { fault: 'an empty translation', words: { [key]: ' ' }, problem: 'es: empty or invalid translation ' + JSON.stringify(key) },
  { fault: 'a dropped placeholder', words: { [key]: 'Hola {name}' }, problem: 'es: placeholder mismatch ' + JSON.stringify(key) },
  { fault: 'a renamed placeholder', words: { [key]: 'Hola {name}, {other}' }, problem: 'es: placeholder mismatch ' + JSON.stringify(key) },
  { fault: 'a file without words', words: {}, problem: 'es: no words' },
  { fault: 'a file that is not a list of words', words: ['Hola'], problem: 'es: not a list of words' },
])('rejects $fault', ({ words, problem }) => {
  expect(problems({ words })).toEqual([problem]);
});

it('accepts reordered placeholders and text that is not translated yet', () => {
  const move = 'Move {source} to {target}';
  expect(wordProblems({ words: { [move]: '{target} ← {source}' }, locale: 'es', sourceKeys: new Set([move, 'New text']) })).toEqual([]);
});

it('limits English-identical copy to reviewed locale and key pairs', () => {
  const options = { allow: [{ locale: 'es', key, reason: 'Test fixture' }] };
  expect(problems({ words: { [key]: key } }, options)).toEqual([]);
  expect(problems({ words: { [key]: key }, locale: 'de' }, options)).toEqual(['de: identical to English without a reviewed exception ' + JSON.stringify(key)]);
});

it.each(['Results overview', 'Check my messages', 'Save reply', 'Request data erasure'])(
  'requires a reviewed translation exception for %s',
  label => {
    const issues = wordProblems({ locale: 'es', words: { [label]: label }, sourceKeys: new Set([label]) });
    expect(issues).toEqual(['es: identical to English without a reviewed exception ' + JSON.stringify(label)]);
  },
);
